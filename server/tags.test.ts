import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { openAppDb } from './db'
import { bookNeighbors, listBook } from './book'
import { listAttempts } from './history'
import { pickQuestions, type QuestionStatus } from './selection'
import { addTag, allTags, deleteTag, normalizeTags, renameTag, setTags, tagsOf, tagsOfMany } from './tags'
import { applyLines, pendingLines } from './sync/records'
import { registerTags } from './routes/tags'
import type { ApiDeps } from './routes/index'

/**
 * 自定义标签：一道题可以挂几个自由文本标签，纯筛选项——
 * 错题本/收藏列表按它筛（客户端筛），作答记录在服务端筛，组卷按它收窄范围。
 * 随做题记录同步，删除是软删记录，多设备按 updated_at 合并。
 */
function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-tags-')), 'app.db'))
  const session = db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES (?, 'xingce', 'mixed', '{}', 3, 'done', 1, 1)",
  )
  const question = db.prepare(
    "INSERT INTO session_questions (session_id, qid, seq, module, category, qtype, has_image) VALUES (?, ?, ?, ?, ?, 'single', 1)",
  )
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at)
     VALUES (?, ?, ?, ?, 'xingce', ?, ?, ?, ?, 0, ?, ?)`,
  )
  session.run('s1')
  question.run('s1', 'q1', 0, '判断推理', '图形推理')
  question.run('s1', 'q2', 1, '判断推理', '图形推理')
  question.run('s1', 'q3', 2, '资料分析', '增长')
  attempt.run('a1', 's1', 'q1', 0, '判断推理', '图形推理', 'wrong', 30_000, 10, 10)
  attempt.run('a2', 's1', 'q2', 1, '判断推理', '图形推理', 'correct', 40_000, 20, 20)
  attempt.run('a3', 's1', 'q3', 2, '资料分析', '增长', 'wrong', 50_000, 30, 30)
  /** 没答过的题到题库里查模块、大类（题库不在测试里，给个固定值） */
  const meta = (qids: string[]) => new Map(qids.map((q) => [q, { module: '判断推理', category: '图形推理', qtype: 'single' }]))
  return { db, meta }
}

test('normalizeTags：去空白、去重、截断到上限', () => {
  assert.deepEqual(normalizeTags(['  图推-一笔画  ', '图推-一笔画', '', '   ', '增长率']), ['图推-一笔画', '增长率'])
  assert.deepEqual(normalizeTags(['x'.repeat(50)]), ['x'.repeat(40)])
  assert.deepEqual(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`)).length, 20)
})

test('setTags / tagsOf：整体替换，重新加回的标签保留最初的添加时间', () => {
  const { db } = fixture()
  assert.deepEqual(tagsOf(db, 'q1'), [])
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 1000)
  setTags(db, 'q1', 'xingce', ['图推-一笔画', '对称'], 2000)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  // 换成只留一个：另一个软删，不珠连别的题
  setTags(db, 'q1', 'xingce', ['对称'], 3000)
  assert.deepEqual(tagsOf(db, 'q1'), ['对称'])
  setTags(db, 'q2', 'xingce', ['对称'], 3000)
  assert.deepEqual(tagsOf(db, 'q2'), ['对称'])
  // 加回来：行被复活，created_at 还是第一次的（列表按添加顺序排）
  setTags(db, 'q1', 'xingce', ['对称', '图推-一笔画'], 4000)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  const row = db.prepare("SELECT created_at FROM question_tags WHERE qid = 'q1' AND tag = '对称'").get() as { created_at: number }
  assert.equal(row.created_at, 2000)
  db.close()
})

test('allTags / tagsOfMany：数目多的在前；一次查一批题', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['图推-一笔画', '对称'], 1000)
  setTags(db, 'q2', 'xingce', ['图推-一笔画'], 1000)
  setTags(db, 'q3', 'xingce', ['增长率'], 1000)
  // rows() 回来的是 null-prototype 对象，展开成普通对象再比
  assert.deepEqual(allTags(db).map((t) => ({ ...t })), [
    { tag: '图推-一笔画', count: 2 },
    { tag: '增长率', count: 1 },
    { tag: '对称', count: 1 },
  ])
  const map = tagsOfMany(db, ['q1', 'q3', '没有'])
  assert.deepEqual(map.get('q1'), ['图推-一笔画', '对称'])
  assert.deepEqual(map.get('q3'), ['增长率'])
  assert.equal(map.has('没有'), false)
  db.close()
})

test('错题本列表带上标签，邻居链按标签筛（客户端筛选的数据源）', () => {
  const { db, meta } = fixture()
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 1000)
  // q1、q3 做错：都在错题本里，按时间倒序 [q3, q1]
  const book = listBook(db, meta)
  assert.deepEqual(book.map((q) => q.qid), ['q3', 'q1'])
  assert.deepEqual(book.find((q) => q.qid === 'q1')?.tags, ['图推-一笔画'])
  assert.deepEqual(book.find((q) => q.qid === 'q3')?.tags, [])

  // 不筛标签：q1 的前一道是 q3；筛「图推-一笔画」：链上只剩 q1 自己
  const all = bookNeighbors(db, meta, 'q1', { source: 'wrong' })
  assert.equal(all.prev?.qid, 'q3')
  const tagged = bookNeighbors(db, meta, 'q1', { source: 'wrong', tags: ['图推-一笔画'] })
  assert.equal(tagged.prev, null)
  assert.equal(tagged.next, null)
  db.close()
})

test('作答记录按标签筛（服务端 EXISTS）', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 1000)
  setTags(db, 'q3', 'xingce', ['增长率', '图推-一笔画'], 1000)
  const page = (tags?: string[]) =>
    listAttempts(db, { limit: 50, offset: 0, tags }).attempts.map((a) => `${a.sessionId}/${a.qid}`)
  assert.deepEqual(page(), ['s1/q3', 's1/q2', 's1/q1'])
  assert.deepEqual(page(['图推-一笔画']), ['s1/q3', 's1/q1'])
  assert.deepEqual(page(['增长率']), ['s1/q3'])
  assert.deepEqual(page(['图推-一笔画', '增长率']), ['s1/q3', 's1/q1'])
  assert.deepEqual(listAttempts(db, { limit: 50, offset: 0, tags: ['没有'] }).total, 0)
  db.close()
})

test('组卷按标签收窄：只出打了标签的题，但不停练、练习池规则照旧', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE questions (qid TEXT, module TEXT, category TEXT, material_id TEXT, region TEXT, broken INTEGER DEFAULT 0)')
  db.exec('CREATE TABLE papers (qid TEXT, paper TEXT, region TEXT, year INTEGER, seq INTEGER)')
  const ins = db.prepare('INSERT INTO questions (qid, module, category, material_id, region, broken) VALUES (?, ?, ?, ?, ?, ?)')
  for (const q of ['g1', 'g2', 'g3']) ins.run(q, '判断推理', '图形推理', null, '', 0)
  ins.run('s1', '数量关系', '数学运算', null, '', 0)
  const query = <T>(sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as T[]

  const status: QuestionStatus = {
    seen: new Set(),
    wrong: new Set(),
    starred: new Set(),
    book: new Set(),
    guessed: new Set(),
    retired: new Set(['g3']),
    tags: new Map([
      ['g1', new Set(['图推-一笔画'])],
      ['s1', new Set(['图推-一笔画'])],
    ]),
  }
  // 标签命中 g1、s1；g3 标了同款标签但停练，怎么都不出；g2 没标签，筛标签时不出
  const picked = pickQuestions({ query }, status, { count: 10, tags: ['图推-一笔画'] })
  assert.deepEqual([...picked].sort(), ['g1', 's1'])
  // 不带标签：练习池照旧（g3 停练不出，其余都在）
  const plain = pickQuestions({ query }, status, { count: 10 })
  assert.deepEqual([...plain].sort(), ['g1', 'g2', 's1'])
  db.close()
})

test('标签随做题记录同步：推送行齐全，换一个库能原样并回来', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 1000)
  setTags(db, 'q1', 'xingce', [], 2000) // 删掉也是一条记录
  setTags(db, 'q2', 'xingce', ['对称'], 3000)

  const lines = pendingLines(db, 0)
  const tagLines = lines.filter((l) => l.t === 'question_tags')
  // 一行 = 一道题的一个标签；删除是同一条记录的 d=1（新者胜），不是多一条
  assert.equal(tagLines.length, 2)
  assert.equal(tagLines.filter((l) => l.d === 1).length, 1)

  const other = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-tags-2-')), 'app.db'))
  const r = applyLines(other, lines)
  assert.deepEqual([tagsOf(other, 'q1'), tagsOf(other, 'q2')], [[], ['对称']])
  assert.ok(r.applied.length >= tagLines.length)
  other.close()
  db.close()
})

test('全局改名：全部题上的旧名换成新名；撞上已有标签就合并；同步推「删旧 + 落新」两条', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['图推', '对称'], 1000)
  setTags(db, 'q2', 'xingce', ['图推'], 1000)
  // 改名到全新标签：q1、q2 都换
  let r = renameTag(db, '图推', '图推-一笔画', 2000)
  assert.deepEqual(r, { renamed: 2, merged: 0 })
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  assert.deepEqual(tagsOf(db, 'q2'), ['图推-一笔画'])
  // 改名到同题已有的标签：合并（旧行删，新行不动）
  r = renameTag(db, '对称', '图推-一笔画', 3000)
  assert.deepEqual(r, { renamed: 0, merged: 1 })
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  // 同步记录：旧 id 是删除记录，新 id 是内容行；别的设备并进来不残留旧名
  const lines = pendingLines(db, 0).filter((l) => l.t === 'question_tags')
  const retired = lines.filter((l) => l.id === 'q1:图推' && l.d === 1)
  const placed = lines.find((l) => l.id === 'q1:图推-一笔画' && l.d === 0)
  assert.ok(retired.length >= 1 && placed, '改名要同时推旧 id 的删除和新 id 的内容')
  db.close()
})

test('新增进标签池：不挂题也出现在列表里（数目 0），打标时可选；改名删除都波及池行', () => {
  const { db } = fixture()
  // 空库新增：count 0；重复新增不报错也不重复
  assert.deepEqual(addTag(db, '图推-一笔画', 1000), { tag: '图推-一笔画', existed: false })
  assert.deepEqual(addTag(db, '  图推-一笔画  ', 1001), { tag: '图推-一笔画', existed: true })
  assert.deepEqual(allTags(db).map((t) => ({ ...t })), [{ tag: '图推-一笔画', count: 0 }])
  // 在某道题上打标：真实题行建起来，数目变 1，池行不重复计
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 2000)
  assert.deepEqual(allTags(db).map((t) => ({ ...t })), [{ tag: '图推-一笔画', count: 1 }])
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  // 池行也能改名、删除
  assert.deepEqual(renameTag(db, '图推-一笔画', '一笔画', 3000), { renamed: 2, merged: 0 }) // 池行 + q1 的题行
  assert.deepEqual(tagsOf(db, 'q1'), ['一笔画'])
  setTags(db, 'q1', 'xingce', [], 4000)
  assert.equal(deleteTag(db, '一笔画', 5000), 1) // 只剩池行
  assert.deepEqual(allTags(db), [])
  // 池行也随同步走
  const poolLine = pendingLines(db, 0).find((l) => l.t === 'question_tags' && l.id === ':一笔画')
  assert.ok(poolLine, '池行要进同步记录')
  db.close()
})

test('全局删除：所有题上的这个标签都软删，同步有删除记录', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['对称', '图推-一笔画'], 1000)
  setTags(db, 'q2', 'xingce', ['对称'], 1000)
  assert.equal(deleteTag(db, '对称', 2000), 2)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  assert.deepEqual(tagsOf(db, 'q2'), [])
  assert.deepEqual(allTags(db).map((t) => ({ ...t })), [{ tag: '图推-一笔画', count: 1 }])
  const del = pendingLines(db, 0).find((l) => l.t === 'question_tags' && l.id === 'q2:对称')
  assert.equal(del?.d, 1)
  db.close()
})

test('接口：全局改名和删除；参数不合法给 400', async () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['旧名'], 1000)
  const bank = { ready: true, get: () => null } as never
  const deps = { db, banks: { xingce: bank }, secrets: {}, fetchImpl: fetch, sync: { notify() {} } } as unknown as ApiDeps
  const app = new Hono()
  registerTags(app, deps)

  const put = await app.request('/tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: '旧名', to: '新名' }),
  })
  assert.equal(put.status, 200)
  assert.deepEqual(await put.json(), { renamed: 1, merged: 0 })

  const del = await app.request('/tags?tag=%E6%96%B0%E5%90%8D', { method: 'DELETE' })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { deleted: 1 })
  assert.deepEqual(tagsOf(db, 'q1'), [])

  const bad = await app.request('/tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: '旧名', to: '旧名' }),
  })
  assert.equal(bad.status, 400)
  db.close()
})

test('接口：列出全部标签、看/改一道题的标签；题库里没有的题不改', async () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', ['图推-一笔画'], 1000)
  const bank = { ready: true, get: () => null } as never
  const deps = { db, banks: { xingce: bank }, secrets: {}, fetchImpl: fetch, sync: { notify() {} } } as unknown as ApiDeps
  const app = new Hono()
  registerTags(app, deps)

  const list = await (await app.request('/tags')).json()
  assert.deepEqual(list.tags.map((t: { tag: string }) => t.tag), ['图推-一笔画'])

  const get = await (await app.request('/tags/q1')).json()
  assert.deepEqual(get.tags, ['图推-一笔画'])

  const put = await app.request('/tags/q1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tags: ['图推-一笔画', '对称'] }),
  })
  assert.equal(put.status, 200)
  assert.deepEqual((await put.json()).tags, ['图推-一笔画', '对称'])
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])

  const missing = await app.request('/tags/q9', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tags: ['x'] }),
  })
  assert.equal(missing.status, 404)

  const bad = await app.request('/tags/q1', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tags: '图推-一笔画' }),
  })
  assert.equal(bad.status, 400)
  db.close()
})
