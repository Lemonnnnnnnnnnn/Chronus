import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from './db'
import { attemptsById, listAttempts } from './history'

/**
 * 作答记录。s1 是本机创建的会话（有题目清单）：
 *   q1 资料分析 · 增长        答错   20 秒   t=10   题号 0
 *   q2 资料分析 · 增长        答对   75 秒   t=20   题号 1
 *   q3 判断推理 · 逻辑判断    答错   130 秒  t=30   题号 2
 *   q4 判断推理 · 定义判断    超时   60 秒   t=40   题号 3
 *   q5 常识判断 · 法律常识    答对   5 秒    t=50   题号 4
 * remote 是别的设备创建的（这里没有题目清单，题号按作答先后数）：
 *   q7 判断推理 · 定义判断    答错   90 秒   t=60   题号 0
 *   q6 判断推理 · 逻辑判断    答对   30 秒   t=45   题号 1
 */
function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-history-')), 'app.db'))
  const session = db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES (?, 'xingce', 'mixed', '{}', ?, 'done', 1, 1)",
  )
  const question = db.prepare(
    "INSERT INTO session_questions (session_id, qid, seq, module, category, qtype, has_image) VALUES (?, ?, ?, ?, ?, 'single', 1)",
  )
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at)
     VALUES (?, ?, ?, ?, 'xingce', ?, ?, ?, ?, ?, ?, ?)`,
  )
  /** 往某个会话里放一次作答。local 的会话同时登记题目清单 */
  const answer = (
    id: string, sid: string, qid: string, seq: number, module: string, category: string, result: string, seconds: number, at: number,
    local = true,
  ) => {
    if (local) question.run(sid, qid, seq, module, category)
    attempt.run(id, sid, qid, seq, module, category, result, seconds * 1000, result === 'timeout' ? 1 : 0, at, at)
  }
  session.run('s1', 5)
  answer('a-q1', 's1', 'q1', 0, '资料分析', '增长', 'wrong', 20, 10)
  answer('a-q2', 's1', 'q2', 1, '资料分析', '增长', 'correct', 75, 20)
  answer('a-q3', 's1', 'q3', 2, '判断推理', '逻辑判断', 'wrong', 130, 30)
  answer('a-q4', 's1', 'q4', 3, '判断推理', '定义判断', 'timeout', 60, 40)
  answer('a-q5', 's1', 'q5', 4, '常识判断', '法律常识', 'correct', 5, 50)
  session.run('remote', 2)
  answer('a-q7', 'remote', 'q7', 0, '判断推理', '定义判断', 'wrong', 90, 60, false)
  answer('a-q6', 'remote', 'q6', 1, '判断推理', '逻辑判断', 'correct', 30, 45, false)
  return { db, session, answer }
}

type Filter = Partial<Parameters<typeof listAttempts>[1]>
const page = (attempts: { qid: string; sessionId: string }[]) => attempts.map((a) => `${a.sessionId}/${a.qid}`)
const all = ['remote/q7', 's1/q5', 'remote/q6', 's1/q4', 's1/q3', 's1/q2', 's1/q1']

test('按时间倒序列出，带上是哪一组里的第几题', () => {
  const { db } = fixture()
  const r = listAttempts(db, { limit: 50, offset: 0 })
  assert.equal(r.total, 7)
  assert.deepEqual(page(r.attempts), all)
  const [latest, , remote] = r.attempts
  // 别的设备创建的会话没有题目清单：题号按作答先后数（从 1 数）
  assert.deepEqual(
    [latest?.id, latest?.sessionId, latest?.position, latest?.seq, latest?.module, latest?.category, latest?.answeredAt],
    ['a-q7', 'remote', 1, 0, '判断推理', '定义判断', 60],
  )
  assert.deepEqual([remote?.id, remote?.position], ['a-q6', 2])
  const local = r.attempts.find((a) => a.qid === 'q4')
  assert.deepEqual([local?.position, local?.result, local?.timeMs, local?.timedOut], [4, 'timeout', 60_000, true])
  db.close()
})

test('按模块、大类、解题时长、结果筛选；几组条件之间是「且」', () => {
  const { db } = fixture()
  const f = (x: Filter) => page(listAttempts(db, { limit: 50, offset: 0, ...x }).attempts)
  assert.deepEqual(f({ modules: ['判断推理'] }), ['remote/q7', 'remote/q6', 's1/q4', 's1/q3'])
  assert.deepEqual(f({ modules: ['判断推理', '常识判断'] }), ['remote/q7', 's1/q5', 'remote/q6', 's1/q4', 's1/q3'])
  assert.deepEqual(f({ categories: ['增长'] }), ['s1/q2', 's1/q1'])
  assert.deepEqual(f({ modules: ['判断推理'], categories: ['逻辑判断'] }), ['remote/q6', 's1/q3'])
  // 档位左闭右开：正好 30 秒算「30 秒 – 1 分钟」，正好 60 秒（超时的那道）算「1 – 2 分钟」
  assert.deepEqual(f({ durations: ['under30'] }), ['s1/q5', 's1/q1'])
  assert.deepEqual(f({ durations: ['to60'] }), ['remote/q6'])
  assert.deepEqual(f({ durations: ['to120'] }), ['remote/q7', 's1/q4', 's1/q2'])
  assert.deepEqual(f({ durations: ['over120'] }), ['s1/q3'])
  assert.deepEqual(f({ durations: ['to60', 'to120'] }), ['remote/q7', 'remote/q6', 's1/q4', 's1/q2'])
  assert.deepEqual(f({ results: ['wrong'] }), ['remote/q7', 's1/q3', 's1/q1'])
  assert.deepEqual(f({ results: ['correct', 'timeout'] }), ['s1/q5', 'remote/q6', 's1/q4', 's1/q2'])
  assert.deepEqual(f({ modules: ['资料分析'], results: ['wrong'] }), ['s1/q1'])
  assert.deepEqual(f({ modules: ['言语理解与表达'] }), [])
  db.close()
})

test('分页：total 是条件下的总数，翻过头就是空的', () => {
  const { db } = fixture()
  const first = listAttempts(db, { limit: 3, offset: 0 })
  assert.deepEqual([first.total, page(first.attempts)], [7, all.slice(0, 3)])
  const second = listAttempts(db, { limit: 3, offset: 3 })
  assert.deepEqual([second.total, page(second.attempts)], [7, all.slice(3, 6)])
  const third = listAttempts(db, { limit: 3, offset: 6 })
  assert.deepEqual([third.total, page(third.attempts)], [7, all.slice(6)])
  const empty = listAttempts(db, { limit: 3, offset: 7 })
  assert.deepEqual([empty.attempts.length, empty.total], [0, 7])
  assert.equal(listAttempts(db, { limit: 3, offset: 0, results: ['wrong'] }).total, 3)
  db.close()
})

test('删掉的作答、删掉的会话不列；题号只数没删的作答', () => {
  const { db, session, answer } = fixture()
  db.prepare("UPDATE attempts SET deleted = 1 WHERE id = 'a-q3'").run()
  assert.deepEqual(page(listAttempts(db, { limit: 50, offset: 0 }).attempts), all.filter((x) => x !== 's1/q3'))

  session.run('remote2', 3)
  answer('b1', 'remote2', 'x1', 0, '判断推理', '', 'correct', 1, 70, false)
  answer('b2', 'remote2', 'x2', 5, '判断推理', '', 'correct', 1, 71, false)
  db.prepare("UPDATE attempts SET deleted = 1 WHERE id = 'b1'").run()
  // 别的设备的会话里删掉一条后，后面的题号往前挪
  assert.equal(listAttempts(db, { limit: 50, offset: 0 }).attempts.find((a) => a.id === 'b2')?.position, 1)

  db.prepare("UPDATE sessions SET deleted = 1 WHERE id = 'remote'").run()
  assert.deepEqual(page(listAttempts(db, { limit: 50, offset: 0 }).attempts), ['remote2/x2', 's1/q5', 's1/q4', 's1/q2', 's1/q1'])
  db.close()
})

test('按记录 id 取作答，不存在的 id 不占位', () => {
  const { db } = fixture()
  const found = attemptsById(db, ['a-q1', 'nope', 'a-q6'])
  assert.deepEqual([...found.keys()], ['a-q1', 'a-q6'])
  assert.equal(found.get('a-q1')?.timeMs, 20_000)
  assert.equal(attemptsById(db, []).size, 0)
  db.close()
})
