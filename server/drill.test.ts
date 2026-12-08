import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from './db'
import { listAttempts } from './history'
import { questionStatus } from './book'
import { listActiveSessions, listDoneSessions, sessionDetail } from './sessionStore'
import { computeOverview } from './stats'

// 临时重练：小结页对答坏/超时的题重新计时练一次，会话和作答都带 ephemeral 标记。
// 题目在它自己的会话里照常可回看，但不进作答记录、不进练习池和错题本、不进统计、题组列表里也不出现。

// 时间固定在 2026-12-03（本地时区），和 stats.test.ts 同一套写法
const at = (hour: number, minute = 0) => new Date(2026, 11, 3, hour, minute).getTime()

function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-drill-')), 'app.db'))
  const session = db.prepare(
    'INSERT INTO sessions (id, subject, mode, scope_json, total, status, started_at, ended_at, updated_at, ephemeral) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at, ephemeral)
     VALUES (?, ?, ?, ?, 'xingce', '判断推理', '逻辑判断', ?, ?, 0, ?, ?, ?)`,
  )
  return { db, session, attempt }
}

test('临时重练的会话和作答不进任何记录、列表和统计', () => {
  const { db, session, attempt } = fixture()
  // 正式练习：q1 答错——该算见过、进错题本
  session.run('real', 'xingce', 'mixed', '{}', 1, 'done', at(9), at(9, 30), at(9, 30), 0)
  attempt.run('a1', 'real', 'q1', 1, 'wrong', 30000, at(9, 20), at(9, 20), 0)
  // 小结页对 q1 临时重练，这次答对了
  session.run('drill', 'xingce', 'targeted', '{}', 1, 'done', at(10), at(10, 5), at(10, 5), 1)
  attempt.run('d1', 'drill', 'q1', 1, 'correct', 45000, at(10, 4), at(10, 4), 1)

  // 作答记录页只有正式那条；重练不出现
  const page = listAttempts(db, { limit: 50, offset: 0 })
  assert.deepEqual(page.attempts.map((a) => a.id), ['a1'])

  // 练习池调度：q1 是见过的错题，重练的答对不改变它的状态
  const status = questionStatus(db)
  assert.equal(status.seen.has('q1'), true)
  assert.equal(status.wrong.has('q1'), true)

  // 题组列表：临时会话不出现
  assert.deepEqual(listActiveSessions(db).map((s) => s.id), [])
  assert.deepEqual(listDoneSessions(db, 10, 0).groups.map((g) => g.session.id), ['real'])

  // 统计：今天只有正式练习那 1 题
  const overview = computeOverview(db, { subject: 'xingce', now: at(12) })
  assert.equal(overview.today.answered, 1)
  assert.equal(overview.total.answered, 1)

  db.close()
})

test('临时重练的会话本身可以照常回看', () => {
  const { db, session, attempt } = fixture()
  session.run('drill', 'xingce', 'targeted', '{}', 1, 'done', at(10), at(10, 5), at(10, 5), 1)
  attempt.run('d1', 'drill', 'q1', 1, 'correct', 45000, at(10, 4), at(10, 4), 1)

  const detail = sessionDetail(db, 'drill')!
  assert.equal(detail.session.ephemeral, true)
  assert.equal(detail.attempts['q1'].result, 'correct')
  db.close()
})
