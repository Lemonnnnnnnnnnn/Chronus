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
  {
    id: 2,
    name: 'app-settings',
    // 本机的普通设置（AI 接口地址、模型等）。不同步——同步的只有做题记录和密钥之外没有的东西都不放这
    sql: `
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    id: 3,
    name: 'ai-conversations',
    sql: `
      CREATE TABLE ai_sessions (
        id TEXT PRIMARY KEY,
        practice_session_id TEXT NOT NULL,
        qid TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (practice_session_id, qid)
      );
      CREATE INDEX ai_sessions_qid ON ai_sessions (qid, updated_at);

      CREATE TABLE ai_messages (
        id TEXT PRIMARY KEY,
        ai_session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (ai_session_id, seq)
      );
      CREATE INDEX ai_messages_session ON ai_messages (ai_session_id, seq);
    `,
  },
  {
    id: 4,
    name: 'book',
    // 习题本。favorites 一行是对一道题做过的标记：
    //   state    on = 收录；off = 移出（做错过也不再自动进习题本）
    //   retired  不再练习：怎么组卷都不出
    // 早于这一版的记录没有这两列，并进来时按默认值（收录、照常练习）算
    sql: `
      ALTER TABLE favorites ADD COLUMN state TEXT NOT NULL DEFAULT 'on';
      ALTER TABLE favorites ADD COLUMN retired INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 5,
    name: 'starred-wrong-split',
    // 收藏和错题拆开：starred 是手动收藏的；错题本 = 做错过、且没被移出（wrong_off）。
    // 旧语义里 state='on' 分不清是收藏还是留着错题——给从没做错的题补上 starred；
    // state='off' 而又做错过的是「移出错题本」，补上 wrong_off。state 留着兼容旧版设备，新代码只写不读。
    sql: `
      ALTER TABLE favorites ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE favorites ADD COLUMN wrong_off INTEGER NOT NULL DEFAULT 0;
      UPDATE favorites SET starred = 1
       WHERE deleted = 0 AND state = 'on'
         AND qid NOT IN (SELECT qid FROM attempts WHERE deleted = 0 AND result = 'wrong');
      UPDATE favorites SET wrong_off = 1
       WHERE deleted = 0 AND state = 'off'
         AND qid IN (SELECT qid FROM attempts WHERE deleted = 0 AND result = 'wrong');
    `,
  },
  {
    id: 6,
    name: 'wrong-off-at',
    // 移出错题本记的是时间点：之后哪次又做错了（作答时间晚于移出），题就自动回到错题本。
    // 之前的 wrong_off 是一次性开关，补上移出的时间。
    sql: `
      ALTER TABLE favorites ADD COLUMN wrong_off_at INTEGER NOT NULL DEFAULT 0;
      UPDATE favorites SET wrong_off_at = updated_at WHERE wrong_off = 1;
    `,
  },
  {
    id: 7,
    name: 'annotations',
    // 划词批注：在解析、题干、材料里选一段文字，记下高亮颜色和批注文字。
    // 锚定用「原文 + 前后文」（TextQuote）：重新渲染时按它找回位置，题库更新后找不到就当失效。
    sql: `
      CREATE TABLE annotations (
        id TEXT PRIMARY KEY,
        qid TEXT NOT NULL,
        subject TEXT NOT NULL,
        field TEXT NOT NULL,
        quote TEXT NOT NULL,
        prefix TEXT NOT NULL DEFAULT '',
        suffix TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT 'yellow',
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX annotations_qid ON annotations (qid, updated_at) WHERE deleted = 0;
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
