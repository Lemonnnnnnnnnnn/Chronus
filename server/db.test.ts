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
  // 迁移 12 之后：标签表在，作答带着题目出处的地区、年份（迁移 11）；标签带大类列（迁移 13）；迁移 14 新增四张申论同步表
  assert.ok(tables.includes('question_tags'), 'missing table question_tags')
  for (const t of ['shenlun_ref_answers', 'shenlun_material_categories', 'shenlun_materials', 'shenlun_rubrics']) {
    assert.ok(tables.includes(t), `missing table ${t}`)
  }
  const columnsOf = (t: string) =>
    rows<{ name: string }>(db, `SELECT name FROM pragma_table_info('${t}') ORDER BY name`).map((r) => r.name)
  assert.deepEqual(columnsOf('attempts').filter((c) => c === 'region' || c === 'year'), ['region', 'year'])
  assert.ok(columnsOf('question_tags').includes('module'), 'question_tags missing module')
  assert.equal(row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM schema_migrations')?.n, 14)

  // 迁移 8 与 14 之后：同步表均为单列主键且带 updated_at / deleted
  assert.ok(columnsOf('session_questions').includes('id'))
  for (const t of [
    'session_questions',
    'app_settings',
    'ai_sessions',
    'ai_messages',
    'shenlun_ref_answers',
    'shenlun_material_categories',
    'shenlun_materials',
    'shenlun_rubrics',
  ]) {
    for (const col of ['updated_at', 'deleted']) assert.ok(columnsOf(t).includes(col), `${t} missing ${col}`)
  }
  // 重建后复合唯一约束还在：同一会话同一题一行
  db.prepare(
    `INSERT INTO session_questions (id, session_id, qid, seq) VALUES ('s1:q1', 's1', 'q1', 0)`,
  ).run()
  assert.throws(() =>
    db.prepare(`INSERT INTO session_questions (id, session_id, qid, seq) VALUES ('s1:q1-again', 's1', 'q1', 1)`).run(),
  )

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
  assert.equal(row<{ n: number }>(again, 'SELECT COUNT(*) AS n FROM schema_migrations')?.n, 14)
  again.close()
})
