import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from './db'
import { listActiveSessions, sessionDetail } from './sessionStore'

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

  // 一道都没答过的远端会话：什么也回看不了
  session.run('remote-empty', 'abandoned', 3, 3)
  assert.deepEqual(sessionDetail(db, 'remote-empty')!.questions, [])
  assert.equal(sessionDetail(db, 'missing'), null)
  db.close()
})
