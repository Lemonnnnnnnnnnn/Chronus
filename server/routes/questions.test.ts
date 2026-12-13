import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Hono } from 'hono'
import { migrate } from '../migrate'
import { registerQuestions } from './questions'
import type { ApiDeps } from './index'

// 题库内容不入库（仓库红线）：测试里的题干一律用无信息量的占位文本
const placeholder = (n: number) => `<p>占位题干${n}：只有结构没有内容</p>`

// 题库是只读库，测试里用按 qid 查表的小假实现替身；q4 有标签但不在表里，模拟已下架的题。
// answer/analysis 给回看解析接口用（练习次数就跟着这个接口出去）
const BANK_ROWS = new Map(
  [
    { qid: 'q1', module: '判断推理', category: '逻辑判断', region: '国考', year: 2023, qtype: 'single', stem: placeholder(1), has_image: 0, answer: 'B', analysis: '<p>占位解析</p>' },
    { qid: 'q2', module: '判断推理', category: '逻辑判断', region: '国考', year: 2023, qtype: 'single', stem: placeholder(2), has_image: 1, answer: 'B', analysis: '<p>占位解析</p>' },
    { qid: 'q3', module: '判断推理', category: '逻辑判断', region: '江苏', year: 2022, qtype: 'single', stem: placeholder(3), has_image: 0, answer: 'B', analysis: '<p>占位解析</p>' },
    { qid: 'q5', module: '判断推理', category: '逻辑判断', region: null, year: null, qtype: 'single', stem: placeholder(5), has_image: 0, answer: 'B', analysis: '<p>占位解析</p>' },
  ].map((r) => [r.qid, r] as const),
)

function setup(db: DatabaseSync, bankReady = true) {
  db.exec(`
    INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES
      ('s1', 'xingce', 'mixed', '{}', 1, 'active', 1, 1),
      ('s2', 'xingce', 'mixed', '{}', 1, 'closed', 2, 2);
    INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at, deleted) VALUES
      ('q1:甲', 'q1', '甲', 'xingce', '判断推理', 1, 1, 0),
      ('q1:乙', 'q1', '乙', 'xingce', '判断推理', 2, 2, 0),
      ('q1:旧', 'q1', '旧', 'xingce', '判断推理', 3, 3, 0),
      ('q2:甲', 'q2', '甲', 'xingce', '判断推理', 1, 1, 0),
      ('q2:乙', 'q2', '乙', 'xingce', '判断推理', 2, 2, 0),
      ('q2:旧', 'q2', '旧', 'xingce', '判断推理', 3, 3, 1),
      ('q3:甲', 'q3', '甲', 'xingce', '判断推理', 1, 1, 0),
      ('q3:乙', 'q3', '乙', 'xingce', '判断推理', 2, 2, 1),
      ('q4:甲', 'q4', '甲', 'xingce', '判断推理', 1, 1, 0),
      ('q5:甲', 'q5', '甲', 'xingce', '判断推理', 1, 1, 0);
    INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, kind, qtype, chosen, answer, result, time_ms, timed_out, answered_at, updated_at) VALUES
      ('a1', 's1', 'q2', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', 'A', 'B', 'wrong', 30000, 0, 100, 100),
      ('a2', 's2', 'q2', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', 'B', 'B', 'correct', 20000, 0, 200, 200),
      ('a3', 's1', 'q3', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', NULL, 'B', 'timeout', 60000, 1, 300, 300);
  `)
  const bank = {
    ready: bankReady,
    get: (_sql: string, ...params: (string | number | null)[]) => BANK_ROWS.get(String(params[0])) ?? null,
    query: (_sql: string, ...params: (string | number | null)[]) => {
      const wanted = new Set(params.map(String))
      return [...BANK_ROWS.values()].filter((r) => wanted.has(r.qid))
    },
  }
  const deps = { db, banks: { xingce: bank }, sync: { notify: () => {} } } as unknown as ApiDeps
  const app = new Hono()
  registerQuestions(app, deps)
  return { app }
}

test('同类题：共享标签多的在前，软删标签、题库里没有的题、自己都不出现', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db)

  const res = await app.request('/questions/q1/similar')
  assert.equal(res.status, 200)
  const { items } = (await res.json()) as {
    items: {
      qid: string
      stem: string
      hasImage: boolean
      lastResult: string | null
      review: { sessionId: string; seq: number } | null
      sharedTags: string[]
    }[]
  }
  // q2 共享甲+乙排第一；q4 挂着甲但题库里没有；q2 的「旧」已软删，不算共享
  assert.equal(items[0]!.qid, 'q2')
  assert.deepEqual(items.slice(1).map((q) => q.qid).sort(), ['q3', 'q5'])
  assert.deepEqual(items[0]!.sharedTags, ['甲', '乙'])
  // 最近一次正式作答：q2 后来改对了，回看定位指向改对的那次（s2 第 1 题）
  assert.equal(items[0]!.lastResult, 'correct')
  assert.deepEqual(items[0]!.review, { sessionId: 's2', seq: 1 })
  const q3 = items.find((q) => q.qid === 'q3')!
  assert.equal(q3.lastResult, 'timeout')
  // fixture 里 s1 没有题目清单：定位按作答先后数，q3 是该会话第 2 条作答
  assert.deepEqual(q3.review, { sessionId: 's1', seq: 2 })
  // q5 没做过：没有对错标记，也没有解析可跳
  const q5 = items.find((q) => q.qid === 'q5')!
  assert.equal(q5.lastResult, null)
  assert.equal(q5.review, null)
  assert.ok(items[0]!.stem.startsWith('占位题干'))
  assert.equal(items[0]!.hasImage, true)
})

test('同类题：没打标签的题给空数组', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db)

  const res = await app.request('/questions/q9/similar')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { items: [] })
})

test('同类题：题库没装时给空数组，不报错', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db, false)

  const res = await app.request('/questions/q1/similar')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { items: [] })
})

test('回看解析：练习次数只数正式作答，临时重练和软删的不计', async () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)
  const { app } = setup(db)

  // fixture 里 q2 已有 a1、a2 两次正式作答；再加一条临时重练、一条软删的，都不该算进去。
  // attempts 对 (session, qid) 唯一，s1/s2 里 q2 都占了，另开两个会话放
  db.exec(`
    INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES
      ('s3', 'xingce', 'mixed', '{}', 1, 'closed', 3, 3),
      ('s4', 'xingce', 'mixed', '{}', 1, 'closed', 4, 4);
    INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, kind, qtype, chosen, answer, result, time_ms, timed_out, answered_at, updated_at, ephemeral) VALUES
      ('a4', 's3', 'q2', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', 'B', 'B', 'correct', 10000, 0, 400, 400, 1),
      ('a5', 's4', 'q2', 0, 'xingce', '判断推理', '逻辑判断', 'choice', 'single', 'A', 'B', 'wrong', 10000, 0, 500, 500, 0);
    UPDATE attempts SET deleted = 1 WHERE id = 'a5';
  `)

  const res = await app.request('/questions/q2/result')
  assert.equal(res.status, 200)
  assert.equal((await res.json() as { attemptCount: number }).attemptCount, 2)

  // 没做过的题没有解析可看
  assert.equal((await app.request('/questions/q5/result')).status, 403)
})
