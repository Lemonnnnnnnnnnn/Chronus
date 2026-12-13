import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from '../migrate'
import { registerAttempts } from './attempts'
import type { ApiDeps } from './index'

const ANSWER_ROW = {
  answer: 'B',
  analysis: '解析',
  doubt: null,
  verified: 1,
  ask_model: null,
  reasoning: null,
  fastest: null,
  pitfalls: null,
  mother: null,
  region: '江苏',
  year: 2023,
}

function setup(db: DatabaseSync) {
  db.exec(`
    INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at)
    VALUES ('s1', 'xingce', 'mixed', '{}', 2, 'active', 1, 1);
    INSERT INTO session_questions (id, session_id, qid, seq, module, category, qtype)
    VALUES ('s1:q1', 's1', 'q1', 0, '判断推理', '逻辑判断', 'single'),
           ('s1:q2', 's1', 'q2', 1, '判断推理', '逻辑判断', 'single'),
           ('s1:q3', 's1', 'q3', 2, '判断推理', '逻辑判断', 'single');
    INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, kind, qtype, chosen, answer, result, time_ms, timed_out, answered_at, updated_at)
    VALUES ('a1', 's1', 'q1', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', 'A', 'B', 'wrong', 30000, 0, 1000, 1000),
           ('a2', 's1', 'q2', 1, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', NULL, 'B', 'timeout', 60000, 1, 2000, 2000);
  `)
  const bank = { ready: true, get: (_sql: string, qid: string) => (['q1', 'q2', 'q3'].includes(qid) ? ANSWER_ROW : null) }
  let notified = 0
  const deps = { db, banks: { xingce: bank }, sync: { notify: () => notified++ } } as unknown as ApiDeps
  const app = new Hono()
  registerAttempts(app, deps)
  const attemptRow = (id: string) => db.prepare('SELECT chosen, answer, result, time_ms, timed_out FROM attempts WHERE id = ?').get(id)
  return { app, attemptRow, wasNotified: () => notified > 0 }
}

const put = (app: Hono, body: unknown) =>
  app.request('/attempts', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

const post = (app: Hono, body: unknown) =>
  app.request('/attempts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('提交作答：题库里的地区、年份冗余进作答，统计和筛选不必联题库', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db)

  const res = await post(app, { sessionId: 's1', qid: 'q3', chosen: 'B', timeMs: 1500 })
  assert.equal(res.status, 201)
  const outcome = (await res.json()) as { attemptCount: number }
  // 解析页的「已练 N 次」：q3 首次作答
  assert.equal(outcome.attemptCount, 1)
  const stored = db.prepare('SELECT result, region, year FROM attempts WHERE qid = ?').get('q3') as {
    result: string
    region: string | null
    year: number | null
  }
  assert.equal(stored.result, 'correct')
  assert.deepEqual([stored.region, stored.year], ['江苏', 2023])
})

test('作答记录筛选带年份、地区参数', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db)
  db.exec("UPDATE attempts SET region = '江苏', year = 2023 WHERE id = 'a1'")

  const res = await app.request('/attempts?years=2023&regions=国考')
  assert.equal(res.status, 200)
  const page = (await res.json()) as { total: number }
  // 年份和地区是「且」：a1 是江苏不是国考
  assert.equal(page.total, 0)

  const ok = await app.request('/attempts?years=2023&regions=江苏')
  assert.equal(((await ok.json()) as { total: number }).total, 1)
})

test('修改已答题的选择：对错重算，第一次的用时保留，超时标记清掉', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app, attemptRow, wasNotified } = setup(db)

  // 答错的题改对
  const r = await put(app, { sessionId: 's1', qid: 'q1', chosen: 'B' })
  assert.equal(r.status, 200)
  const outcome = await r.json()
  assert.deepEqual([outcome.attempt.chosen, outcome.attempt.result, outcome.attempt.timeMs, outcome.attempt.timedOut], ['B', 'correct', 30000, false])
  // 改答案不改次数
  assert.equal(outcome.attemptCount, 1)
  assert.deepEqual({ ...attemptRow('a1') }, { chosen: 'B', answer: 'B', result: 'correct', time_ms: 30000, timed_out: 0 })
  assert.ok(wasNotified(), '修改后应当触发同步')

  // 超时未作答的题补选：超时标记清掉
  const r2 = await put(app, { sessionId: 's1', qid: 'q2', chosen: 'A' })
  assert.equal(r2.status, 200)
  const outcome2 = await r2.json()
  assert.deepEqual([outcome2.attempt.result, outcome2.attempt.timeMs, outcome2.attempt.timedOut], ['wrong', 60000, false])
  assert.equal(attemptRow('a2')?.timed_out, 0)
})

test('修改的边界：会话结束了不能改，没答过的题不存在，空选择是请求错误', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app, attemptRow } = setup(db)

  assert.deepEqual(await (await put(app, { sessionId: 's1', qid: 'q3', chosen: 'B' })).json(), { error: 'not_answered' })
  assert.equal((await put(app, { sessionId: 's1', qid: 'q1', chosen: '' })).status, 400)

  db.prepare("UPDATE sessions SET status = 'done' WHERE id = 's1'").run()
  const finished = await put(app, { sessionId: 's1', qid: 'q1', chosen: 'B' })
  assert.equal(finished.status, 409)
  assert.deepEqual(await finished.json(), { error: 'session_finished' })
  // 原作答没被动过
  assert.deepEqual({ ...attemptRow('a1') }, { chosen: 'A', answer: 'B', result: 'wrong', time_ms: 30000, timed_out: 0 })
})
