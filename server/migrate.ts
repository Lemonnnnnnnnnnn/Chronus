import type { DatabaseSync } from 'node:sqlite'

// 迁移只追加，不改已发布的条目。
// 用字符串内嵌而不是 .sql 文件，是为了打包后不用再找资源文件。
export const migrations: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'init',
    sql: `
      -- 作答会话（同步）
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        mode TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        total INTEGER NOT NULL,
        limit_kind TEXT NOT NULL DEFAULT 'none',
        limit_seconds INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );

      -- 会话里的题目顺序。创建会话时从题库抄一份模块、题型，之后读会话不再依赖题库；
      -- 只在生成会话的设备上有意义，不同步。
      CREATE TABLE session_questions (
        session_id TEXT NOT NULL,
        qid TEXT NOT NULL,
        seq INTEGER NOT NULL,
        module TEXT,
        category TEXT,
        qtype TEXT NOT NULL DEFAULT 'single',
        has_image INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, qid)
      );

      -- 每次作答（同步）。module/category/qtype 从题库冗余过来，统计时不必联表。
      CREATE TABLE attempts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        qid TEXT NOT NULL,
        seq INTEGER NOT NULL,
        subject TEXT NOT NULL,
        module TEXT,
        category TEXT,
        kind TEXT NOT NULL DEFAULT 'choice',
        qtype TEXT NOT NULL DEFAULT 'single',
        chosen TEXT,
        answer TEXT,
        result TEXT NOT NULL,
        time_ms INTEGER NOT NULL DEFAULT 0,
        timed_out INTEGER NOT NULL DEFAULT 0,
        answer_text TEXT,
        score_json TEXT,
        answered_at INTEGER,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (session_id, qid)
      );
      CREATE INDEX attempts_session ON attempts (session_id, seq);
      CREATE INDEX attempts_qid ON attempts (qid) WHERE deleted = 0;
      CREATE INDEX attempts_answered ON attempts (answered_at) WHERE deleted = 0;
      CREATE INDEX attempts_scope ON attempts (subject, module, category) WHERE deleted = 0;

      CREATE TABLE favorites (
        qid TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE notes (
        qid TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        text TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );

      -- AI 结果缓存（同步）：任务 + 题目 + 作答内容 一样就直接复用
      CREATE TABLE ai_cache (
        id TEXT PRIMARY KEY,
        task TEXT NOT NULL,
        qid TEXT NOT NULL,
        input_hash TEXT NOT NULL,
        model TEXT,
        output_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (task, qid, input_hash)
      );

      CREATE TABLE sync_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
]

export function migrate(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`)
  const rows = db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]
  const applied = new Set(rows.map((r) => Number(r.id)))

  for (const m of migrations) {
    if (applied.has(m.id)) continue
    db.exec('BEGIN')
    try {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)').run(
        m.id,
        m.name,
        Date.now(),
      )
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw new Error(`migration ${m.id} (${m.name}) failed: ${String(err)}`)
    }
  }
}
