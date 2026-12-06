import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb, row, rows } from './db'

test('openAppDb 在空目录里建库并跑完迁移', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-test-'))
  const db = openAppDb(path.join(dir, 'app.db'))

  const tables = rows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map(
    (r) => r.name,
  )
  for (const t of ['sessions', 'session_questions', 'attempts', 'favorites', 'notes', 'ai_cache', 'sync_state', 'app_settings', 'ai_sessions', 'ai_messages', 'annotations']) {
    assert.ok(tables.includes(t), `missing table ${t}`)
  }
  assert.equal(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM schema_migrations')?.n, 7)

  db.prepare(
    'INSERT INTO sessions (id, subject, mode, scope_json, total, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('s1', 'xingce', 'mixed', '{}', 5, 1, 1)
  db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, result, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run('a1', 's1', 'q1', 0, 'xingce', '判断推理', 'correct', 1)
  assert.equal(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM attempts')?.n, 1)

  // 同一会话同一题只能有一条作答
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO attempts (id, session_id, qid, seq, subject, result, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('a2', 's1', 'q1', 1, 'xingce', 'wrong', 1),
  )
  db.close()
})

test('迁移重复执行是幂等的', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-test-'))
  const file = path.join(dir, 'app.db')
  openAppDb(file).close()
  const again = openAppDb(file)
  assert.equal(row<{ n: number }>(again, 'SELECT COUNT(*) AS n FROM schema_migrations')?.n, 7)
  again.close()
})
