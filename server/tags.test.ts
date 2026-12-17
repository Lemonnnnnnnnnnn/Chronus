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
import { addTag, allTags, classifyTag, deleteTag, normalizeTags, renameTag, retiredTags, setTagRetired, setTags, tagsOf, tagsOfMany } from './tags'
import { applyLines, pendingLines } from './sync/records'
import { registerBank } from './routes/bank'
import { registerTags } from './routes/tags'
import type { ApiDeps } from './routes/index'

/**
 * 自定义标签：一道题可以挂几个自由文本标签，纯筛选项——
 * 错题本/收藏列表按它筛（客户端筛），作答记录在服务端筛，组卷按它收窄范围。
 * 标签按大类（判断推理、资料分析这种一级模块）隔离：打标补全只列同大类的标签，
 * 同名标签可以分属不同大类、各自独立；归类/改名/删除都发生在一个大类里。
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
  const meta = (qids: string[]) =>
    new Map(qids.map((q) => [q, { module: '判断推理', category: '图形推理', qtype: 'single' }]))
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
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 1000)
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画', '对称'], 2000)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  // 换成只留一个：另一个软删，不珠连别的题
  setTags(db, 'q1', 'xingce', '判断推理', ['对称'], 3000)
  assert.deepEqual(tagsOf(db, 'q1'), ['对称'])
  setTags(db, 'q2', 'xingce', '判断推理', ['对称'], 3000)
  assert.deepEqual(tagsOf(db, 'q2'), ['对称'])
  // 加回来：行被复活，created_at 还是第一次的（列表按添加顺序排）
  setTags(db, 'q1', 'xingce', '判断推理', ['对称', '图推-一笔画'], 4000)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  const row = db.prepare("SELECT created_at, module FROM question_tags WHERE qid = 'q1' AND tag = '对称'").get() as {
    created_at: number
    module: string
  }
  assert.equal(row.created_at, 2000)
  assert.equal(row.module, '判断推理')
  db.close()
})

test('打标按题的大类盖 module：新行、复活的行都盖；还挂着的行不动（归类不被保存冲掉）', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['对称'], 1000)
  // 归类到别的大类后，同一道题再保存标签：挂着的行 module 不被冲回
  classifyTag(db, '对称', '判断推理', '资料分析', 1500)
  setTags(db, 'q1', 'xingce', '判断推理', ['对称', '交点'], 2000)
  const kept = db.prepare("SELECT module FROM question_tags WHERE qid = 'q1' AND tag = '对称'").get() as {
    module: string
  }
  assert.equal(kept.module, '资料分析')
  // 复活的行盖当前题的大类
  setTags(db, 'q1', 'xingce', '判断推理', [], 3000)
  setTags(db, 'q1', 'xingce', '判断推理', ['对称'], 4000)
  const revived = db.prepare("SELECT module FROM question_tags WHERE qid = 'q1' AND tag = '对称'").get() as {
    module: string
  }
  assert.equal(revived.module, '判断推理')
  db.close()
})

test('allTags：条目按（大类, 名字）分；带 module 只列该大类的（打标补全的选项池）', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画', '对称'], 1000)
  setTags(db, 'q2', 'xingce', '判断推理', ['图推-一笔画'], 1000)
  setTags(db, 'q3', 'xingce', '资料分析', ['增长率'], 1000)
  // rows() 回来的是 null-prototype 对象，展开成普通对象再比
  assert.deepEqual(allTags(db).map((t) => ({ ...t })), [
    { tag: '图推-一笔画', module: '判断推理', count: 2 },
    { tag: '增长率', module: '资料分析', count: 1 },
    { tag: '对称', module: '判断推理', count: 1 },
  ])
  // 隔离：判断推理的补全看不到资料分析的标签，反之亦然
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [
    { tag: '图推-一笔画', module: '判断推理', count: 2 },
    { tag: '对称', module: '判断推理', count: 1 },
  ])
  assert.deepEqual(allTags(db, '资料分析').map((t) => ({ ...t })), [
    { tag: '增长率', module: '资料分析', count: 1 },
  ])
  // 未归类（存量回填不了的行）不进任何大类的补全
  db.prepare(
    "INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at) VALUES ('q9:粗心', 'q9', '粗心', 'xingce', '', 1, 1)",
  ).run()
  assert.deepEqual(allTags(db, '判断推理').map((t) => t.tag), ['图推-一笔画', '对称'])
  assert.deepEqual(allTags(db).find((t) => t.tag === '粗心')?.module, '')
  const map = tagsOfMany(db, ['q1', 'q3', '没有'])
  assert.deepEqual(map.get('q1'), ['图推-一笔画', '对称'])
  assert.deepEqual(map.get('q3'), ['增长率'])
  assert.equal(map.has('没有'), false)
  db.close()
})

test('同名标签可以分属不同大类，各自独立（计数、改名、删除互不波及）', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['粗心'], 1000)
  setTags(db, 'q3', 'xingce', '资料分析', ['粗心'], 1000)
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [{ tag: '粗心', module: '判断推理', count: 1 }])
  assert.deepEqual(allTags(db, '资料分析').map((t) => ({ ...t })), [{ tag: '粗心', module: '资料分析', count: 1 }])
  // 只删资料分析的：判断推理的还在
  assert.equal(deleteTag(db, '粗心', '资料分析', 2000), 1)
  assert.deepEqual(tagsOf(db, 'q1'), ['粗心'])
  assert.deepEqual(tagsOf(db, 'q3'), [])
  // 只改判断推理的：资料分析的（刚删了）和别的大类都不动
  setTags(db, 'q2', 'xingce', '资料分析', ['粗心'], 3000)
  renameTag(db, '粗心', '马虎', '判断推理', 4000)
  assert.deepEqual(tagsOf(db, 'q1'), ['马虎'])
  assert.deepEqual(tagsOf(db, 'q2'), ['粗心'])
  db.close()
})

test('错题本列表带上标签，邻居链按标签筛（客户端筛选的数据源）', () => {
  const { db, meta } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 1000)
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

test('作答记录按标签筛（服务端 EXISTS）：不分大类，名字命中就行', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 1000)
  setTags(db, 'q3', 'xingce', '资料分析', ['增长率', '图推-一笔画'], 1000)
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
  db.exec("CREATE TABLE questions (qid TEXT, module TEXT, category TEXT, material_id TEXT, region TEXT, broken INTEGER DEFAULT 0, qtype TEXT DEFAULT 'single')")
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

test('标签随做题记录同步：推送行齐全（module 也在），换一个库能原样并回来', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 1000)
  setTags(db, 'q1', 'xingce', '判断推理', [], 2000) // 删掉也是一条记录
  setTags(db, 'q2', 'xingce', '判断推理', ['对称'], 3000)
  setTags(db, 'q3', 'xingce', '资料分析', ['增长率'], 3000)

  const lines = pendingLines(db, 0)
  const tagLines = lines.filter((l) => l.t === 'question_tags')
  // 一行 = 一道题的一个标签；删除是同一条记录的 d=1（新者胜），不是多一条
  assert.equal(tagLines.length, 3)
  assert.equal(tagLines.filter((l) => l.d === 1).length, 1)
  assert.equal(tagLines.find((l) => l.id === 'q3:增长率')?.c.module, '资料分析')

  const other = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-tags-2-')), 'app.db'))
  const r = applyLines(other, lines)
  assert.deepEqual([tagsOf(other, 'q1'), tagsOf(other, 'q2'), tagsOf(other, 'q3')], [[], ['对称'], ['增长率']])
  const module = other.prepare("SELECT module FROM question_tags WHERE id = 'q3:增长率'").get() as { module: string }
  assert.equal(module.module, '资料分析')
  assert.ok(r.applied.length >= tagLines.length)
  other.close()
  db.close()
})

test('大类内改名：全部题上的旧名换成新名；撞上已有标签就合并；同步推「删旧 + 落新」两条', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推', '对称'], 1000)
  setTags(db, 'q2', 'xingce', '判断推理', ['图推'], 1000)
  // 改名到全新标签：q1、q2 都换
  let r = renameTag(db, '图推', '图推-一笔画', '判断推理', 2000)
  assert.deepEqual(r, { renamed: 2, merged: 0 })
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画', '对称'])
  assert.deepEqual(tagsOf(db, 'q2'), ['图推-一笔画'])
  // 改名到同题已有的标签：合并（旧行删，新行不动）
  r = renameTag(db, '对称', '图推-一笔画', '判断推理', 3000)
  assert.deepEqual(r, { renamed: 0, merged: 1 })
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  // 同步记录：旧 id 是删除记录，新 id 是内容行；别的设备并进来不残留旧名
  const lines = pendingLines(db, 0).filter((l) => l.t === 'question_tags')
  const retired = lines.filter((l) => l.id === 'q1:图推' && l.d === 1)
  const placed = lines.find((l) => l.id === 'q1:图推-一笔画' && l.d === 0)
  assert.ok(retired.length >= 1 && placed, '改名要同时推旧 id 的删除和新 id 的内容')
  db.close()
})

test('归类：条目（含池行）整体挪到另一个大类，原地改、同步是普通更新；挪到已有同名条目就合并', () => {
  const { db } = fixture()
  addTag(db, '一笔画', '判断推理', 1000) // 先建池行
  setTags(db, 'q1', 'xingce', '判断推理', ['一笔画'], 1000) // 再挂题：池行还在，题行另建
  setTags(db, 'q3', 'xingce', '资料分析', ['一笔画'], 2000) // 资料分析里碰巧也有同名条目
  // 归类：判断推理的一笔画 → 资料分析；资料分析已有的 q3 行不动，q1 的行原地改
  assert.equal(classifyTag(db, '一笔画', '判断推理', '资料分析', 3000), 2) // q1 的题行 + 池行
  assert.deepEqual(allTags(db, '判断推理'), [])
  assert.deepEqual(allTags(db, '资料分析').map((t) => ({ ...t })), [{ tag: '一笔画', module: '资料分析', count: 2 }])
  // 同步记录是原地的内容更新：id 没变、没有删除记录，别的设备按行覆盖
  const line = pendingLines(db, 0).find((l) => l.t === 'question_tags' && l.id === 'q1:一笔画')
  assert.ok(line && line.d === 0 && line.c.module === '资料分析', '归类要推原地更新，不是删旧建新')
  // 未归类的存量标签靠归类归队
  db.prepare(
    "INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at) VALUES ('q9:粗心', 'q9', '粗心', 'xingce', '', 1, 1)",
  ).run()
  assert.equal(classifyTag(db, '粗心', '', '判断推理', 4000), 1)
  const careless = allTags(db, '判断推理').find((t) => t.tag === '粗心')
  assert.deepEqual({ ...careless! }, { tag: '粗心', module: '判断推理', count: 1 })
  db.close()
})

test('新增进标签池：不挂题也出现在该大类的列表里（数目 0），打标时可选；改名删除都波及池行', () => {
  const { db } = fixture()
  // 空库新增：count 0；重复新增不报错也不重复
  assert.deepEqual(addTag(db, '图推-一笔画', '判断推理', 1000), { tag: '图推-一笔画', existed: false })
  assert.deepEqual(addTag(db, '  图推-一笔画  ', '判断推理', 1001), { tag: '图推-一笔画', existed: true })
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [{ tag: '图推-一笔画', module: '判断推理', count: 0 }])
  assert.deepEqual(allTags(db, '资料分析'), [])
  // 在某道题上打标：真实题行建起来，数目变 1，池行不重复计
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 2000)
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [{ tag: '图推-一笔画', module: '判断推理', count: 1 }])
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  // 池行也能改名、删除
  assert.deepEqual(renameTag(db, '图推-一笔画', '一笔画', '判断推理', 3000), { renamed: 2, merged: 0 }) // 池行 + q1 的题行
  assert.deepEqual(tagsOf(db, 'q1'), ['一笔画'])
  setTags(db, 'q1', 'xingce', '判断推理', [], 4000)
  assert.equal(deleteTag(db, '一笔画', '判断推理', 5000), 1) // 只剩池行
  assert.deepEqual(allTags(db), [])
  // 池行也随同步走
  const poolLine = pendingLines(db, 0).find((l) => l.t === 'question_tags' && l.id === ':一笔画')
  assert.ok(poolLine, '池行要进同步记录')
  db.close()
})

test('新增到别的大类：同名池行已挂在别处时挪过来；池行没了就新建一条（附着行不掺和）', () => {
  const { db } = fixture()
  // 池行在判断推理；再到资料分析去建同名的 → 池行挪到资料分析
  addTag(db, '粗心', '判断推理', 1000)
  assert.deepEqual(addTag(db, '粗心', '资料分析', 1001), { tag: '粗心', existed: false })
  assert.deepEqual(allTags(db, '判断推理'), [])
  assert.deepEqual(allTags(db, '资料分析').map((t) => ({ ...t })), [{ tag: '粗心', module: '资料分析', count: 0 }])
  // 池行不在了，只有别的题上的附着行：再建就是独立条目
  setTags(db, 'q1', 'xingce', '判断推理', ['对称'], 2000)
  assert.deepEqual(addTag(db, '对称', '资料分析', 2001), { tag: '对称', existed: false })
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [{ tag: '对称', module: '判断推理', count: 1 }])
  assert.deepEqual(allTags(db, '资料分析').map((t) => ({ ...t })), [
    { tag: '对称', module: '资料分析', count: 0 },
    { tag: '粗心', module: '资料分析', count: 0 },
  ])
  db.close()
})

test('全局删除：该大类里所有题上的这个标签都软删，同步有删除记录', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['对称', '图推-一笔画'], 1000)
  setTags(db, 'q2', 'xingce', '判断推理', ['对称'], 1000)
  assert.equal(deleteTag(db, '对称', '判断推理', 2000), 2)
  assert.deepEqual(tagsOf(db, 'q1'), ['图推-一笔画'])
  assert.deepEqual(tagsOf(db, 'q2'), [])
  assert.deepEqual(allTags(db, '判断推理').map((t) => ({ ...t })), [{ tag: '图推-一笔画', module: '判断推理', count: 1 }])
  const del = pendingLines(db, 0).find((l) => l.t === 'question_tags' && l.id === 'q2:对称')
  assert.equal(del?.d, 1)
  db.close()
})

function apiFixture() {
  const { db } = fixture()
  const bank = { ready: true, get: () => null } as never
  const deps = { db, banks: { xingce: bank }, secrets: {}, fetchImpl: fetch, sync: { notify() {} } } as unknown as ApiDeps
  const app = new Hono()
  registerTags(app, deps)
  return { db, app }
}

test('接口：大类内改名和删除；参数不合法给 400', async () => {
  const { db, app } = apiFixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['旧名'], 1000)

  const put = await app.request('/tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: '旧名', to: '新名', module: '判断推理' }),
  })
  assert.equal(put.status, 200)
  assert.deepEqual(await put.json(), { renamed: 1, merged: 0 })
  // module 对不上就改不到：别的.module 里同名条目不受影响
  assert.deepEqual(allTags(db, '判断推理').map((t) => t.tag), ['新名'])

  const del = await app.request('/tags?tag=%E6%96%B0%E5%90%8D&module=%E5%88%A4%E6%96%AD%E6%8E%A8%E7%90%86', { method: 'DELETE' })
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

test('接口：新增带 module、?module= 过滤、归类；参数不合法给 400', async () => {
  const { db, app } = apiFixture()
  const add = await app.request('/tags', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '一笔画', module: '判断推理' }),
  })
  assert.equal(add.status, 200)
  assert.deepEqual(await add.json(), { tag: '一笔画', existed: false })
  assert.deepEqual(allTags(db, '判断推理').map((t) => t.tag), ['一笔画'])

  const list = await (await app.request('/tags?module=%E5%88%A4%E6%96%AD%E6%8E%A8%E7%90%86')).json()
  assert.deepEqual(list.tags.map((t: { tag: string }) => t.tag), ['一笔画'])
  const empty = await (await app.request('/tags?module=%E8%B5%84%E6%96%99%E5%88%86%E6%9E%90')).json()
  assert.deepEqual(empty.tags, [])

  setTags(db, 'q1', 'xingce', '判断推理', ['一笔画'], 1000)
  const classify = await app.request('/tags/classify', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '一笔画', from: '判断推理', to: '资料分析' }),
  })
  assert.equal(classify.status, 200)
  assert.deepEqual(await classify.json(), { moved: 2 }) // q1 的题行 + 池行
  assert.deepEqual(allTags(db, '判断推理'), [])

  const bad = await app.request('/tags/classify', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '一笔画', from: '资料分析', to: '资料分析' }),
  })
  assert.equal(bad.status, 400)
  db.close()
})

test('接口：列出全部标签、看/改一道题的标签（module 服务端解析）；题库里没有的题不改', async () => {
  const { db, app } = apiFixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['图推-一笔画'], 1000)

  const list = await (await app.request('/tags')).json()
  assert.deepEqual(list.tags.map((t: { tag: string; module: string }) => [t.tag, t.module]), [
    ['图推-一笔画', '判断推理'],
  ])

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
  // 题库 mock 返回 null：module 退回作答记录里冗余的（q1 判断推理）
  const module = db.prepare("SELECT module FROM question_tags WHERE qid = 'q1' AND tag = '对称'").get() as {
    module: string
  }
  assert.equal(module.module, '判断推理')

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

test('双科标签严格隔离：同名标签与池行主键互不冲突，申论改名/归类/删除不波及行测', () => {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-tags-sl-')), 'app.db'))

  // 两科分别新增同名池行，验证主键规则（xingce 用 ":name"，shenlun 用 "shenlun::name"）
  addTag(db, '高频', '判断推理', 1000, 'xingce')
  addTag(db, '高频', '归纳概括', 1100, 'shenlun')
  const ids = (
    db.prepare('SELECT id, subject, module FROM question_tags WHERE deleted = 0 ORDER BY id').all() as {
      id: string
      subject: string
      module: string
    }[]
  ).map((r) => [r.id, r.subject, r.module])
  assert.deepEqual(ids, [
    [':高频', 'xingce', '判断推理'],
    ['shenlun::高频', 'shenlun', '归纳概括'],
  ])

  // 两科分别挂题，并验证各自查询互不可见
  setTags(db, 'q1', 'xingce', '判断推理', ['高频', '行测独有'], 1200)
  setTags(db, 'slq:1', 'shenlun', '归纳概括', ['高频', '基层治理'], 1300)
  setTags(db, 'slq:2', 'shenlun', '文章写作', ['范文立意'], 1400)

  assert.deepEqual(
    allTags(db, undefined, 'xingce').map((t) => `${t.module}:${t.tag}:${t.count}`),
    ['判断推理:行测独有:1', '判断推理:高频:1'],
  )
  // 申论查全量（不带 module）返回跨题型的全部申论标签，供答题页补全池共享
  assert.deepEqual(
    allTags(db, undefined, 'shenlun').map((t) => `${t.module}:${t.tag}:${t.count}`),
    ['归纳概括:基层治理:1', '文章写作:范文立意:1', '归纳概括:高频:1'],
  )

  // 申论内改名、归类、删除同名标签，行测同名标签完好无损
  renameTag(db, '高频', '重点', '归纳概括', 2000, 'shenlun')
  classifyTag(db, '重点', '归纳概括', '综合分析', 2100, 'shenlun')
  assert.deepEqual(
    allTags(db, undefined, 'xingce').map((t) => `${t.module}:${t.tag}:${t.count}`),
    ['判断推理:行测独有:1', '判断推理:高频:1'],
  )
  assert.ok(allTags(db, undefined, 'shenlun').some((t) => t.module === '综合分析' && t.tag === '重点'))

  deleteTag(db, '重点', '综合分析', 2200, 'shenlun')
  assert.ok(allTags(db, undefined, 'xingce').some((t) => t.tag === '高频' && t.count === 1))
  assert.ok(!allTags(db, undefined, 'shenlun').some((t) => t.tag === '重点'))
  db.close()
})

test('接口：申论标签管理带 subject 隔离，申论补全查询不按题型隔离', async () => {
  const { db, app } = apiFixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['对称'], 1000)
  setTags(db, 'slq:1', 'shenlun', '归纳概括', ['民生'], 1000)
  setTags(db, 'slq:2', 'shenlun', '贯彻执行', ['格式'], 1000)

  // 新增申论池行
  const addRes = await app.request('/tags', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '金句', module: '文章写作', subject: 'shenlun' }),
  })
  assert.equal(addRes.status, 200)

  // 申论不带 module 查全科目（跨题型补全与管理列表）
  const slList = await (await app.request('/tags?subject=shenlun')).json()
  assert.deepEqual(
    slList.tags.map((t: { tag: string }) => t.tag).sort(),
    ['民生', '格式', '金句'].sort(),
  )

  // 行测默认不带 subject，绝对看不到申论标签
  const xcList = await (await app.request('/tags')).json()
  assert.deepEqual(xcList.tags.map((t: { tag: string }) => t.tag), ['对称'])

  // 申论归类与改名、删除均带 subject=shenlun，不影响行测
  const clsRes = await app.request('/tags/classify', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '金句', from: '文章写作', to: '综合分析', subject: 'shenlun' }),
  })
  assert.equal(clsRes.status, 200)
  const renRes = await app.request('/tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: '金句', to: '名言', module: '综合分析', subject: 'shenlun' }),
  })
  assert.equal(renRes.status, 200)
  const delRes = await app.request('/tags?tag=%E5%90%8D%E8%A8%80&module=%E7%BB%BC%E5%90%88%E5%88%86%E6%9E%90&subject=shenlun', {
    method: 'DELETE',
  })
  assert.equal(delRes.status, 200)
  assert.deepEqual((await (await app.request('/tags')).json()).tags.map((t: { tag: string }) => t.tag), ['对称'])
  db.close()
})

test('停练标签：读写、allTags 标记、改名迁移、删除清理与跨设备同步', () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['平面拼合'], 1000)
  setTags(db, 'q2', 'xingce', '判断推理', ['对称'], 1000)

  assert.equal(retiredTags(db).size, 0)
  const on = setTagRetired(db, '平面拼合', true, 'xingce', 2000)
  assert.equal(on.changed, true)
  assert.equal(setTagRetired(db, '平面拼合', true, 'xingce', 2001).changed, false)
  assert.deepEqual([...retiredTags(db)], ['平面拼合'])
  assert.equal(allTags(db).find((t) => t.tag === '平面拼合')?.retired, true)
  assert.equal(allTags(db).find((t) => t.tag === '对称')?.retired, undefined)

  // 同步到另一台设备：通过 app_settings 记录同步过去
  const other = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-tags-sync-')), 'app.db'))
  applyLines(other, pendingLines(db, 0))
  assert.deepEqual([...retiredTags(other)], ['平面拼合'])

  // 改名后停练状态迁到新名
  renameTag(db, '平面拼合', '仅平移拼合', '判断推理', 3000)
  assert.deepEqual([...retiredTags(db)], ['仅平移拼合'])

  // 删除标签后同步清理停练标记
  deleteTag(db, '仅平移拼合', '判断推理', 4000)
  assert.equal(retiredTags(db).size, 0)

  // 同步删除记录到另一台设备：停练状态也随之取消
  applyLines(other, pendingLines(db, 2500))
  assert.equal(retiredTags(other).size, 0)

  other.close()
  db.close()
})

test('接口：/bank/manage 与 /bank/retired-tags 切换停练标签并触发同步', async () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['平面拼合'], 1000)
  setTags(db, 'q2', 'xingce', '判断推理', ['平面拼合'], 1000)
  let notified = 0
  const app = new Hono()
  const deps = {
    db,
    banks: {
      xingce: { ready: false, info: null },
      shenlun: { ready: false, info: null },
    },
    sync: { notify: () => { notified++ } },
  } as unknown as ApiDeps
  registerBank(app, deps)

  const r1 = await (await app.request('/bank/manage')).json()
  assert.deepEqual(r1.retiredTags, [])
  assert.equal(r1.retiredByTagsCount, 0)

  const put1 = await app.request('/bank/retired-tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '平面拼合', retired: true }),
  })
  assert.equal(put1.status, 200)
  const body1 = await put1.json()
  assert.deepEqual(body1.retiredTags, ['平面拼合'])
  assert.equal(body1.retiredByTagsCount, 2)
  assert.equal(notified, 1)

  const put2 = await app.request('/bank/retired-tags', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag: '平面拼合', retired: false }),
  })
  assert.equal(put2.status, 200)
  const body2 = await put2.json()
  assert.deepEqual(body2.retiredTags, [])
  assert.equal(body2.retiredByTagsCount, 0)
  assert.equal(notified, 2)
  db.close()
})

test('接口：GET /tags 不返回停练标签（标签管理与打标补全都隐藏），恢复后重现', async () => {
  const { db } = fixture()
  setTags(db, 'q1', 'xingce', '判断推理', ['平面拼合', '对称'], 1000)
  setTagRetired(db, '平面拼合', true, 'xingce', 2000)
  const app = new Hono()
  const deps = {
    db,
    banks: {
      xingce: { ready: false, info: null },
      shenlun: { ready: false, info: null },
    },
    sync: { notify: () => {} },
  } as unknown as ApiDeps
  registerTags(app, deps)

  // 全量列表（标签管理）：停练条目消失
  const all = await (await app.request('/tags')).json()
  assert.deepEqual(all.tags.map((t: { tag: string }) => t.tag), ['对称'])
  // 大类选项池（打标补全）同样隐藏
  const pool = await (await app.request(`/tags?module=${encodeURIComponent('判断推理')}`)).json()
  assert.deepEqual(pool.tags.map((t: { tag: string }) => t.tag), ['对称'])

  // 恢复练习后重新出现
  setTagRetired(db, '平面拼合', false, 'xingce', 3000)
  const again = await (await app.request('/tags')).json()
  assert.deepEqual(again.tags.map((t: { tag: string }) => t.tag).sort(), ['对称', '平面拼合'])
  db.close()
})
