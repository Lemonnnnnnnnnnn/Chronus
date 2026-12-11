import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { migrate, migrations } from './migrate'

/**
 * 迁移 13（tag-module）：给标签行补 module 列（标签按大类隔离），存量附着行按
 * 作答、会话清单里冗余的模块回填；两边都没有的行和池行留空（未归类，管理页里归）。
 * 迁移只追加不改历史条目，所以测试做法是：预置「1..12 已应用」的版本表 + 旧版三张表，
 * 再跑 migrate，让它只执行迁移 13。
 */
test('迁移 13：标签行补 module，存量行按作答/会话清单回填，updated_at 拨到迁移时刻', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)')
  const mark = db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)')
  for (let i = 1; i <= 12; i++) mark.run(i, `m${i}`, 0)
  db.exec(`
    CREATE TABLE attempts (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, qid TEXT NOT NULL, seq INTEGER NOT NULL,
      subject TEXT NOT NULL, module TEXT, category TEXT, result TEXT NOT NULL,
      updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE session_questions (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, qid TEXT NOT NULL, seq INTEGER NOT NULL,
      module TEXT, category TEXT, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE question_tags (
      id TEXT PRIMARY KEY, qid TEXT NOT NULL, tag TEXT NOT NULL, subject TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
    );
  `)
  const attempt = db.prepare(
    "INSERT INTO attempts (id, session_id, qid, seq, subject, module, result, updated_at) VALUES (?, 's1', ?, 0, 'xingce', ?, 'wrong', 1)",
  )
  const sessionQuestion = db.prepare(
    "INSERT INTO session_questions (id, session_id, qid, seq, module, updated_at) VALUES (?, 's1', ?, 0, ?, 1)",
  )
  const tag = db.prepare(
    "INSERT INTO question_tags (id, qid, tag, subject, created_at, updated_at) VALUES (?, ?, ?, 'xingce', 1, 1)",
  )
  // q1：作答里有模块 → 按作答回填
  attempt.run('a1', 'q1', '判断推理')
  tag.run('q1:一笔画', 'q1', '一笔画')
  // q2：没作答过，只有会话清单里有模块 → 按清单回填
  sessionQuestion.run('s1:q2', 'q2', '资料分析')
  tag.run('q2:增长率', 'q2', '增长率')
  // q3：两边都没有 → 留空（未归类）
  tag.run('q3:粗心', 'q3', '粗心')
  // 池行（qid = ''）：没有题可查 → 留空
  tag.run(':对称', '', '对称')

  migrate(db)

  const tagRows = db.prepare('SELECT id, qid, module, updated_at FROM question_tags ORDER BY id').all() as {
    id: string
    qid: string
    module: string
    updated_at: number
  }[]
  assert.deepEqual(
    tagRows.map((r) => [r.id, r.module]),
    [
      [':对称', ''],
      ['q1:一笔画', '判断推理'],
      ['q2:增长率', '资料分析'],
      ['q3:粗心', ''],
    ],
  )
  // 拨过 updated_at 的行会在下一次同步时整体推出去一次，回填结果才散得到其他设备（池行没回填，不拨）
  assert.ok(tagRows.filter((r) => r.qid !== '').every((r) => r.updated_at > 1), 'updated_at 要拨到迁移时刻')
  db.close()
})

test('迁移对已是最新结构的库是空操作（幂等）', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)')
  const mark = db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)')
  for (const m of migrations) mark.run(m.id, m.name, 0)
  migrate(db)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n, migrations.length)
  db.close()
})
