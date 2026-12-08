import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from './db'
import { listBook } from './book'
import { listActiveSessions, listDoneSessions, sessionDetail } from './sessionStore'

// 题目清单（session_questions）不同步：别的设备创建的会话在这台设备上只有会话本身和作答记录
function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-session-')), 'app.db'))
  const session = db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, updated_at) VALUES (?, 'xingce', 'mixed', '{}', 3, ?, ?, ?)",
  )
  const question = db.prepare(
    "INSERT INTO session_questions (session_id, qid, seq, module, category, qtype, has_image) VALUES (?, ?, ?, '判断推理', '逻辑判断', 'single', 1)",
  )
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, answered_at, updated_at)
     VALUES (?, ?, ?, ?, 'xingce', '判断推理', '逻辑判断', 'correct', 1000, ?, ?)`,
  )
  return { db, session, question, attempt }
}

test('未完成的会话只列本机创建的；别的设备创建的没有题目清单，接不上，不列', () => {
  const { db, session, question } = fixture()
  session.run('local', 'active', 1, 1)
  question.run('local', 'q1', 0)
  question.run('local', 'q2', 1)
  session.run('remote', 'active', 2, 2)
  session.run('remote-done', 'done', 3, 3)

  assert.deepEqual(
    listActiveSessions(db).map((s) => s.id),
    ['local'],
  )
  db.close()
})

test('别的设备创建的会话：回看列表由作答记录拼出来，按原来的题号排', () => {
  const { db, session, question, attempt } = fixture()
  session.run('local', 'done', 1, 1)
  question.run('local', 'q1', 0)
  question.run('local', 'q2', 1)
  question.run('local', 'q3', 2)
  attempt.run('a1', 'local', 'q2', 1, 10, 10)

  session.run('remote', 'done', 2, 2)
  attempt.run('b3', 'remote', 'q9', 2, 20, 20)
  attempt.run('b1', 'remote', 'q7', 0, 21, 21)

  const local = sessionDetail(db, 'local')!
  assert.deepEqual(
    local.questions.map((q) => q.qid),
    ['q1', 'q2', 'q3'],
  )
  assert.equal(local.questions.every((q) => q.hasImage), true)

  const remote = sessionDetail(db, 'remote')!
  assert.deepEqual(
    remote.questions.map((q) => [q.qid, q.seq, q.hasImage]),
    [
      ['q7', 0, false],
      ['q9', 2, false],
    ],
  )
  assert.deepEqual(Object.keys(remote.attempts), ['q7', 'q9'])
  assert.equal(remote.session.answered, 2)

  db.exec("UPDATE attempts SET result = 'wrong' WHERE id IN ('a1', 'b3')")
  assert.deepEqual(listDoneSessions(db, 10, 0).groups.map((g) => g.session.id), ['remote', 'local'])
  // 习题本按题去重，回看地址是「哪一组里的第几题」：本机的会话按题目清单数，别的设备的按作答先后数
  assert.deepEqual(listBook(db, () => new Map()).map((q) => [q.qid, q.last?.position]), [['q9', 2], ['q2', 2]])

  session.run('later', 'done', 30, 31)
  db.prepare(`INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, answered_at, updated_at)
    VALUES ('later-correct', 'later', 'q9', 0, 'xingce', '判断推理', '逻辑判断', 'correct', 1000, 31, 31)`).run()
  // 后来做对了也还留在习题本里
  assert.deepEqual(listBook(db, () => new Map()).map((q) => [q.qid, q.last?.sessionId, q.wrongs]), [
    ['q9', 'later', 1],
    ['q2', 'local', 1],
  ])

  // 一道都没答过的远端会话：什么也回看不了
  session.run('remote-empty', 'abandoned', 3, 3)
  assert.deepEqual(sessionDetail(db, 'remote-empty')!.questions, [])
  assert.equal(sessionDetail(db, 'missing'), null)
  db.close()
})

test('已结束的题组：新的在前，带每组的模块清单和总数，可翻页', () => {
  const { db, session, question, attempt } = fixture()
  session.run('old', 'done', 1, 2)
  question.run('old', 'q1', 0)
  question.run('old', 'q2', 1)
  attempt.run('a-old', 'old', 'q1', 0, 1, 1)

  session.run('new', 'abandoned', 5, 6)
  attempt.run('a-new', 'new', 'q6', 0, 5, 5)

  // 别的设备创建的：没有题目清单，模块从作答记录里来
  session.run('remote', 'done', 2, 3)
  attempt.run('a-r1', 'remote', 'q7', 0, 2, 2)
  attempt.run('a-r2', 'remote', 'q8', 1, 3, 3)
  db.prepare("UPDATE attempts SET module = '资料分析' WHERE session_id = 'remote' AND qid = 'q8'").run()

  // 没答过任何一题的会话不列（没有可回看的东西）
  session.run('empty', 'done', 4, 5)

  const page = listDoneSessions(db, 2, 0)
  assert.equal(page.total, 3)
  assert.deepEqual(page.groups.map((g) => g.session.id), ['new', 'remote'])
  assert.deepEqual(page.groups.find((g) => g.session.id === 'remote')?.modules, ['判断推理', '资料分析'])

  const last = listDoneSessions(db, 2, 2)
  assert.deepEqual(last.groups.map((g) => g.session.id), ['old'])
  assert.deepEqual(last.groups[0].modules, ['判断推理'])
  db.close()
})

test('已结束的题组按模块、大类筛选：题面清单或作答记录任一命中就算，两组之间是且', () => {
  const { db, session, question, attempt } = fixture()
  // 纯判断推理的组
  session.run('judge', 'done', 1, 2)
  question.run('judge', 'q1', 0)
  attempt.run('a-j', 'judge', 'q1', 0, 1, 1)
  // 混合组：题面里还有资料分析（未答的题也算，题面清单命中）
  session.run('mixed', 'done', 2, 3)
  question.run('mixed', 'q2', 0)
  question.run('mixed', 'q3', 1)
  db.prepare("UPDATE session_questions SET module = '资料分析', category = '增长率' WHERE session_id = 'mixed' AND qid = 'q3'").run()
  attempt.run('a-m', 'mixed', 'q2', 0, 2, 2)
  // 别的设备的组：没有题目清单，只有作答记录里有资料分析
  session.run('remote', 'done', 3, 4)
  attempt.run('a-r', 'remote', 'q9', 0, 3, 3)
  db.prepare("UPDATE attempts SET module = '资料分析', category = '增长率' WHERE id = 'a-r'").run()
  // 完全不沾边的组
  session.run('other', 'done', 4, 5)
  question.run('other', 'q4', 0)
  attempt.run('a-o', 'other', 'q4', 0, 4, 4)
  db.prepare("UPDATE session_questions SET module = '政治', category = '时政' WHERE session_id = 'other' AND qid = 'q4'").run()
  db.prepare("UPDATE attempts SET module = '政治', category = '时政' WHERE id = 'a-o'").run()

  // 模块筛选：三种命中姿势各验一遍
  assert.deepEqual(listDoneSessions(db, 10, 0, { modules: ['判断推理'] }).groups.map((g) => g.session.id), ['mixed', 'judge'])
  assert.deepEqual(listDoneSessions(db, 10, 0, { modules: ['资料分析'] }).groups.map((g) => g.session.id), ['remote', 'mixed'])
  assert.deepEqual(listDoneSessions(db, 10, 0, { modules: ['政治'] }).groups.map((g) => g.session.id), ['other'])
  // 大类筛选
  assert.deepEqual(listDoneSessions(db, 10, 0, { categories: ['增长率'] }).groups.map((g) => g.session.id), ['remote', 'mixed'])
  // 模块且大类：同时命中两组才留
  assert.deepEqual(listDoneSessions(db, 10, 0, { modules: ['判断推理'], categories: ['增长率'] }).groups.map((g) => g.session.id), ['mixed'])
  // 筛不到任何组：total 是 0
  assert.deepEqual(listDoneSessions(db, 10, 0, { modules: ['言语理解'] }), { groups: [], total: 0 })
  // 不筛还是全部
  assert.equal(listDoneSessions(db, 10, 0).total, 4)
  db.close()
})
