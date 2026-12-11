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

      -- 会话里的题目顺序。创建会话时从题库抄一份模块、题型，之后读会话不再依赖题库。
      -- 原本只有 (session_id, qid) 复合主键、只在本机有意义；迁移 8 重建成单列主键并加同步列，随做题记录同步。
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
    // 本机的普通设置（AI 接口地址、模型等）。不是秘密，跟着做题记录一起同步（迁移 8 加了同步要用的列）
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
  {
    id: 8,
    name: 'sync-more-tables',
    // 让新设备开箱即用：AI 配置（app_settings）、追问对话（ai_sessions/ai_messages）、
    // 会话题目清单（session_questions）也随做题记录一起同步。同步层要求每张表都有
    // updated_at / deleted，且按单列主键对记录——session_questions 从复合主键重建。
    // 存量行的 updated_at 统一拨到迁移时刻：pendingLines 按 updated_at > 上次推送 增量推，
    // 拨过之后老数据会在下一次同步时整体推出去一次。
    sql: `
      ALTER TABLE app_settings ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE app_settings ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      UPDATE app_settings SET updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000;

      ALTER TABLE ai_sessions ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      UPDATE ai_sessions SET updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000;

      ALTER TABLE ai_messages ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ai_messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      UPDATE ai_messages SET updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000;

      CREATE TABLE session_questions_new (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        qid TEXT NOT NULL,
        seq INTEGER NOT NULL,
        module TEXT,
        category TEXT,
        qtype TEXT NOT NULL DEFAULT 'single',
        has_image INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (session_id, qid)
      );
      INSERT INTO session_questions_new (id, session_id, qid, seq, module, category, qtype, has_image, updated_at, deleted)
        SELECT session_id || ':' || qid, session_id, qid, seq, module, category, qtype, has_image,
               CAST(strftime('%s','now') AS INTEGER) * 1000, 0
          FROM session_questions;
      DROP TABLE session_questions;
      ALTER TABLE session_questions_new RENAME TO session_questions;
    `,
  },
  {
    id: 9,
    name: 'guessed-mark',
    // 「蒙对」标记：答对但其实是猜的。标了的题留在练习池里继续出（和错题本、收藏同级），
    // 手动取消才离开。挂在 favorites 上，随做题记录同步。
    sql: `
      ALTER TABLE favorites ADD COLUMN guessed INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 10,
    name: 'ephemeral-drill',
    // 临时重练：小结页可以对答坏/超时的题重新计时练一次。会话和作答都标 ephemeral，
    // 不进作答记录、不进练习池和错题本、不进统计。列带默认值，旧设备同步时忽略未知列。
    sql: `
      ALTER TABLE sessions ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE attempts ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 11,
    name: 'attempt-scope',
    // 作答冗余题库里的地区、年份，统计和筛选不必联题库（module/category 同款做法）。
    // 列不带默认值：旧设备同步来的记录没有这两列也能插入；历史数据由启动时的回填补上。
    sql: `
      ALTER TABLE attempts ADD COLUMN region TEXT;
      ALTER TABLE attempts ADD COLUMN year INTEGER;
    `,
  },
  {
    id: 12,
    name: 'question-tags',
    // 自定义标签：一行 = 一道题的一个标签。纯筛选项——错题本、收藏、作答记录按它筛，
    // 组卷时也能按它收窄；不扩大练习池、不改变出题逻辑。打标在答题页 / 回看页。
    // id = qid + ':' + tag：同步层要单列主键（session_questions 同款做法），随做题记录同步。
    sql: `
      CREATE TABLE question_tags (
        id TEXT PRIMARY KEY,
        qid TEXT NOT NULL,
        tag TEXT NOT NULL,
        subject TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX question_tags_qid ON question_tags (qid, updated_at) WHERE deleted = 0;
      CREATE INDEX question_tags_tag ON question_tags (tag) WHERE deleted = 0;
    `,
  },
  {
    id: 13,
    name: 'tag-module',
    // 标签按大类（题库一级模块：判断推理、资料分析……）隔离：打标补全只列同大类的标签。
    // module 存在标签行上：附着行打标时盖题目的 module，之后只能靠「归类」整体搬家；
    // '' = 未归类，只出现在标签管理里，不进任何打标补全。二级模块暂不隔离，不参与。
    // 存量行按作答/会话清单里冗余的模块回填（两处都来自题库，作答优先）；池行没有题可查，留空待归类。
    // updated_at 拨到迁移时刻：回填结果要随同步散到其他设备（迁移 8 同款做法）。
    sql: `
      ALTER TABLE question_tags ADD COLUMN module TEXT NOT NULL DEFAULT '';
      UPDATE question_tags SET
        module = COALESCE(
          (SELECT a.module FROM attempts a WHERE a.qid = question_tags.qid AND a.deleted = 0 AND a.module IS NOT NULL AND a.module != '' LIMIT 1),
          (SELECT s.module FROM session_questions s WHERE s.qid = question_tags.qid AND s.deleted = 0 AND s.module IS NOT NULL AND s.module != '' LIMIT 1),
          module
        ),
        updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
      WHERE qid != '' AND module = '';
    `,
  },
  {
    id: 14,
    name: 'shenlun-module',
    // 申论模块持久化表（均采用单列主键 id + updated_at + deleted，接入跨设备同步）：
    //   shenlun_ref_answers          —— 单题补充参考答案（用户自填，绝不修改只读题库）
    //   shenlun_material_categories  —— 个人素材库自定义分类
    //   shenlun_materials            —— 个人自定义 Markdown 素材（正文支持 uploads 配图）
    //   shenlun_rubrics              —— 可选评分准则（global 通用或五大题型，AI 批改时读取）
    sql: `
      CREATE TABLE shenlun_ref_answers (
        id TEXT PRIMARY KEY,
        qid TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX shenlun_ref_answers_qid ON shenlun_ref_answers (qid, created_at) WHERE deleted = 0;

      CREATE TABLE shenlun_material_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX shenlun_material_categories_order ON shenlun_material_categories (sort_order, created_at) WHERE deleted = 0;

      CREATE TABLE shenlun_materials (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX shenlun_materials_updated ON shenlun_materials (updated_at DESC) WHERE deleted = 0;
      CREATE INDEX shenlun_materials_category ON shenlun_materials (category) WHERE deleted = 0;

      CREATE TABLE shenlun_rubrics (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL DEFAULT 'global',
        title TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX shenlun_rubrics_scope ON shenlun_rubrics (scope, sort_order, created_at) WHERE deleted = 0;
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
