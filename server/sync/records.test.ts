import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from '../db'
import { applyLines, encodeLines, mergeFile, monthOf, parseLines, pendingLines, type RecordLine } from './records'

/** 断言时只看计数和写进去的记录 */
const outcome = (r: { added: number; updated: number; skipped: number; applied: { id: string }[] }) => ({
  added: r.added,
  updated: r.updated,
  skipped: r.skipped,
  applied: r.applied.map((l) => l.id),
})

function freshDb() {
  return openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-records-')), 'app.db'))
}

const SESSION = {
  t: 'sessions',
  id: 's1',
  u: 1000,
  d: 0,
  c: {
    subject: 'xingce',
    mode: 'mixed',
    scope_json: '{}',
    total: 10,
    limit_kind: 'none',
    limit_seconds: null,
    status: 'active',
    started_at: 900,
    ended_at: null,
  },
} as RecordLine

const ATTEMPT = {
  t: 'attempts',
  id: 'a1',
  u: 1100,
  d: 0,
  c: {
    session_id: 's1',
    qid: 'q1',
    seq: 0,
    subject: 'xingce',
    module: '判断推理',
    category: '逻辑判断',
    kind: 'choice',
    qtype: 'single',
    chosen: 'A',
    answer: 'B',
    result: 'wrong',
    time_ms: 42000,
    timed_out: 0,
    answered_at: 1100,
  },
} as RecordLine

test('本地记录写成行、再并进另一个库，各列保持原样', () => {
  const source = freshDb()
  const r = applyLines(source, [SESSION, ATTEMPT])
  assert.deepEqual(outcome(r), { added: 2, updated: 0, skipped: 0, applied: ['s1', 'a1'] })

  // 首次同步：全部记录都要推送，之后只有更新过的
  assert.equal(pendingLines(source, 0).length, 2)
  assert.equal(pendingLines(source, 1050).length, 1)
  source.prepare("UPDATE sessions SET status = 'done', updated_at = ? WHERE id = 's1'").run(1200)
  assert.deepEqual(
    pendingLines(source, 1050)
      .map((l) => l.id)
      .sort(),
    ['a1', 's1'],
  )
  assert.equal(pendingLines(source, 1200).length, 0)

  const lines = pendingLines(source, 0)
  const target = freshDb()
  const applied = applyLines(target, parseLines(encodeLines(lines)))
  assert.deepEqual(outcome(applied), { added: 2, updated: 0, skipped: 0, applied: ['s1', 'a1'] })

  for (const table of ['sessions', 'attempts'] as const) {
    const a = source.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
    const b = target.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
    assert.deepEqual(b, a)
  }
})

test('合并以更新时间新的为准：远端更旧或一样新都不动本地的', () => {
  const db = freshDb()
  applyLines(db, [SESSION])
  assert.equal((db.prepare("SELECT status FROM sessions WHERE id = 's1'").get() as { status: string }).status, 'active')

  // 远端更旧
  applyLines(db, [{ ...SESSION, u: 900, c: { ...SESSION.c, status: 'abandoned' } }])
  // 一样新
  applyLines(db, [{ ...SESSION, u: 1000, c: { ...SESSION.c, status: 'done' } }])
  assert.equal((db.prepare("SELECT status FROM sessions WHERE id = 's1'").get() as { status: string }).status, 'active')

  // 远端更新：整行覆盖
  const r = applyLines(db, [{ ...SESSION, u: 2000, c: { ...SESSION.c, status: 'done', ended_at: 1500 } }])
  assert.deepEqual(outcome(r), { added: 0, updated: 1, skipped: 0, applied: ['s1'] })
  const row = db.prepare("SELECT status, ended_at, updated_at FROM sessions WHERE id = 's1'").get()
  assert.deepEqual({ ...row }, { status: 'done', ended_at: 1500, updated_at: 2000 })
})

test('删除也是一条记录，能同步过去', () => {
  const a = freshDb()
  applyLines(a, [ATTEMPT])
  a.prepare('UPDATE attempts SET deleted = 1, updated_at = ? WHERE id = ?').run(5000, 'a1')
  const b = freshDb()
  applyLines(b, [ATTEMPT])
  applyLines(b, pendingLines(a, 0))
  assert.equal((b.prepare('SELECT deleted FROM attempts WHERE id = ?').get('a1') as { deleted: number }).deleted, 1)
})

test('远端记录带着本地没有的列时丢掉；缺了本地必需的列时沿用本地已有的值', () => {
  const db = freshDb()
  applyLines(db, [ATTEMPT])
  const r = applyLines(db, [
    {
      ...ATTEMPT,
      u: 3000,
      c: { ...ATTEMPT.c, result: 'correct', some_future_column: 'x' },
    },
  ])
  assert.deepEqual(outcome(r), { added: 0, updated: 1, skipped: 0, applied: ['a1'] })
  const row = db.prepare('SELECT result FROM attempts WHERE id = ?').get('a1') as { result: string }
  assert.equal(row.result, 'correct')

  // 本地没有这条记录，而记录里缺了不允许为空的列：只能跳过，不能写进半条
  const { session_id: _dropped, ...rest } = ATTEMPT.c
  const skipped = applyLines(freshDb(), [{ ...ATTEMPT, id: 'a2', c: rest }])
  assert.deepEqual(outcome(skipped), { added: 0, updated: 0, skipped: 1, applied: [] })

  // 本地有旧版本：缺的列沿用本地的值
  const kept = applyLines(db, [{ ...ATTEMPT, u: 4000, c: { ...rest, chosen: 'C' } }])
  assert.deepEqual(outcome(kept), { added: 0, updated: 1, skipped: 0, applied: ['a1'] })
  const full = db.prepare('SELECT session_id, chosen FROM attempts WHERE id = ?').get('a1') as { session_id: string; chosen: string }
  assert.deepEqual({ ...full }, { session_id: 's1', chosen: 'C' })
})

const FAVORITE = {
  t: 'favorites',
  id: 'q1',
  u: 1200,
  d: 0,
  c: { subject: 'xingce', created_at: 1200, state: 'on', retired: 1 },
} as RecordLine

test('favorites、notes 一题一条：主键是 qid，推出去再并回来还是这道题', () => {
  const source = freshDb()
  const at = 1300
  source
    .prepare("INSERT INTO favorites (qid, subject, created_at, updated_at, state, retired) VALUES ('q1', 'xingce', ?, ?, 'on', 1), ('q2', 'xingce', ?, ?, 'off', 0)")
    .run(at, at, at, at)
  source.prepare("INSERT INTO notes (qid, subject, text, updated_at) VALUES ('q1', 'xingce', '笔记', ?)").run(at)

  // 每条记录的 id 是自己的 qid，不再是 undefined
  const lines = pendingLines(source, 0)
  assert.deepEqual(
    lines.map((l) => `${l.t}:${l.id}`).sort(),
    ['favorites:q1', 'favorites:q2', 'notes:q1'],
  )

  const target = freshDb()
  assert.deepEqual(outcome(applyLines(target, parseLines(encodeLines(lines)))), { added: 3, updated: 0, skipped: 0, applied: ['q1', 'q2', 'q1'] })
  assert.deepEqual({ ...target.prepare("SELECT * FROM favorites WHERE qid = 'q1'").get() }, { ...source.prepare("SELECT * FROM favorites WHERE qid = 'q1'").get() })
  assert.equal((target.prepare("SELECT text FROM notes WHERE qid = 'q1'").get() as { text: string }).text, '笔记')

  // 早于「习题本」那一版的记录没有 state、retired：并进来用列的默认值
  const { state: _state, retired: _retired, ...old } = FAVORITE.c
  applyLines(target, [{ ...FAVORITE, id: 'q9', u: 900, c: old }])
  assert.deepEqual({ ...target.prepare("SELECT state, retired FROM favorites WHERE qid = 'q9'").get() }, { state: 'on', retired: 0 })
})

test('早期版本把 favorites、notes 的 id 写成了 "undefined"：按键所在的 qid 读回来，同一道题只留最新的一条', () => {
  const broken = [
    JSON.stringify({ t: 'notes', id: 'undefined', u: 100, d: 0, c: { qid: 'q1', subject: 'xingce', text: '旧笔记' } }),
    JSON.stringify({ t: 'notes', id: 'undefined', u: 200, d: 0, c: { qid: 'q2', subject: 'xingce', text: '另一条' } }),
    JSON.stringify({ t: 'notes', id: 'undefined', u: 150, d: 0, c: { qid: 'q1', subject: 'xingce', text: '新笔记' } }),
    // 缺了 qid 的坏行只能跳过
    JSON.stringify({ t: 'notes', id: 'undefined', u: 150, d: 0, c: { subject: 'xingce', text: '没有题号' } }),
  ].join('\n')

  const parsed = parseLines(broken)
  assert.deepEqual(parsed.map((l) => [l.id, (l.c as { text: string }).text]), [
    ['q1', '旧笔记'],
    ['q2', '另一条'],
    ['q1', '新笔记'],
  ])
  // 并进文件时按 qid 去重，写回去的 id 已经是 qid
  const merged = parseLines(mergeFile(broken, [{ ...FAVORITE, c: { ...FAVORITE.c } }]))
  assert.deepEqual(
    merged.map((l) => `${l.t}:${l.id}:${l.u}`),
    ['notes:q1:150', 'notes:q2:200', 'favorites:q1:1200'],
  )

  const db = freshDb()
  assert.deepEqual(outcome(applyLines(db, parsed)), { added: 2, updated: 1, skipped: 0, applied: ['q1', 'q2', 'q1'] })
  const notes = db.prepare('SELECT qid, text, updated_at FROM notes ORDER BY qid').all()
  assert.deepEqual(notes.map((n) => ({ ...n })), [
    { qid: 'q1', text: '新笔记', updated_at: 150 },
    { qid: 'q2', text: '另一条', updated_at: 200 },
  ])
})

const ANNOTATION = {
  t: 'annotations',
  id: 'anno-1',
  u: 1300,
  d: 0,
  c: { qid: 'q1', subject: 'xingce', field: 'analysis', quote: '正确答案', prefix: '所以选', suffix: '，因为', color: 'yellow', note: '划重点', created_at: 1300 },
} as RecordLine

test('annotations（划词批注）也走同一套同步', () => {
  const source = freshDb()
  const at = 1400
  source
    .prepare(
      "INSERT INTO annotations (id, qid, subject, field, quote, prefix, suffix, color, note, created_at, updated_at) VALUES ('anno-1', 'q1', 'xingce', 'analysis', '正确答案', '所以选', '，因为', 'rose', '划重点', ?, ?)",
    )
    .run(at, at)
  const lines = pendingLines(source, 0)
  assert.deepEqual(lines.map((l) => `${l.t}:${l.id}`), ['annotations:anno-1'])

  const target = freshDb()
  assert.deepEqual(outcome(applyLines(target, parseLines(encodeLines(lines)))), { added: 1, updated: 0, skipped: 0, applied: ['anno-1'] })
  const row = { ...target.prepare('SELECT * FROM annotations WHERE id = ?').get('anno-1') }
  assert.deepEqual({ ...row, updated_at: undefined }, {
    id: 'anno-1', qid: 'q1', subject: 'xingce', field: 'analysis', quote: '正确答案',
    prefix: '所以选', suffix: '，因为', color: 'rose', note: '划重点', created_at: at, updated_at: undefined, deleted: 0,
  })

  // 批注文字改动也同步过去；软删同样
  source.prepare("UPDATE annotations SET note = '改过的批注', updated_at = ? WHERE id = 'anno-1'").run(at + 10)
  applyLines(target, pendingLines(source, at))
  assert.equal((target.prepare('SELECT note FROM annotations WHERE id = ?').get('anno-1') as { note: string }).note, '改过的批注')
  source.prepare("UPDATE annotations SET deleted = 1, updated_at = ? WHERE id = 'anno-1'").run(at + 20)
  applyLines(target, pendingLines(source, at + 10))
  assert.equal((target.prepare('SELECT deleted FROM annotations WHERE id = ?').get('anno-1') as { deleted: number }).deleted, 1)
})

test('会话题单、追问对话、AI 配置也走同一套同步', () => {
  const source = freshDb()
  const at = 1500
  source
    .prepare(
      "INSERT INTO session_questions (id, session_id, qid, seq, module, qtype, updated_at) VALUES ('s1:q1', 's1', 'q1', 0, '判断推理', 'single', ?)",
    )
    .run(at)
  source
    .prepare("INSERT INTO ai_sessions (id, practice_session_id, qid, created_at, updated_at) VALUES ('ai1', 's1', 'q1', ?, ?)")
    .run(at, at)
  source
    .prepare(
      "INSERT INTO ai_messages (id, ai_session_id, seq, role, content, created_at, updated_at) VALUES ('m1', 'ai1', 0, 'user', '为什么选 C', ?, ?)",
    )
    .run(at, at)
  source.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('ai.model', 'glm-5.3', ?)").run(at)

  const lines = pendingLines(source, 0)
  assert.deepEqual(
    lines.map((l) => `${l.t}:${l.id}`).sort(),
    ['ai_messages:m1', 'ai_sessions:ai1', 'app_settings:ai.model', 'session_questions:s1:q1'],
  )

  const target = freshDb()
  assert.deepEqual(outcome(applyLines(target, parseLines(encodeLines(lines)))), {
    added: 4,
    updated: 0,
    skipped: 0,
    applied: ['s1:q1', 'ai1', 'm1', 'ai.model'],
  })
  // 配置按 key 对记录，能读回来
  assert.equal(
    (target.prepare("SELECT value FROM app_settings WHERE key = 'ai.model'").get() as { value: string }).value,
    'glm-5.3',
  )
  // 题单按 (session_id, qid) 查，答题时能用
  assert.ok(target.prepare("SELECT qid FROM session_questions WHERE session_id = 's1' AND qid = 'q1'").get())
  assert.equal(
    (target.prepare('SELECT content FROM ai_messages WHERE ai_session_id = ? ORDER BY seq').get('ai1') as { content: string })
      .content,
    '为什么选 C',
  )

  // 配置改动也同步过去
  source.prepare("UPDATE app_settings SET value = 'glm-4.6', updated_at = ? WHERE key = 'ai.model'").run(at + 10)
  applyLines(target, pendingLines(source, at))
  assert.equal(
    (target.prepare("SELECT value FROM app_settings WHERE key = 'ai.model'").get() as { value: string }).value,
    'glm-4.6',
  )
})

test('坏行跳过；不认识的表跳过', () => {
  const lines = parseLines(['not json', '{"t":"users","id":"x","u":1,"d":0,"c":{}}', JSON.stringify(SESSION), ''].join('\n'))
  assert.deepEqual(lines, [SESSION])
  assert.deepEqual(parseLines(JSON.stringify({ ...SESSION, u: 'soon' })), [])
})

test('并入远端文件：同一条记录留新的，其余保持原样、新记录排后面', () => {
  const file = encodeLines([SESSION, ATTEMPT])
  const merged = parseLines(mergeFile(file, [{ ...SESSION, u: 1500, c: { ...SESSION.c, status: 'done' } }, { ...ATTEMPT, id: 'a2' }]))
  assert.deepEqual(
    merged.map((l) => `${l.id}:${l.u}`),
    ['s1:1500', 'a1:1100', 'a2:1100'],
  )
  assert.equal((merged[0]!.c as { status: string }).status, 'done')
  // 比文件里旧的记录不往下覆盖
  assert.deepEqual(parseLines(mergeFile(file, [{ ...SESSION, u: 500 }])), [SESSION, ATTEMPT])
  assert.equal(mergeFile('', []), '')
})

test('记录按自己的时间分到月份文件', () => {
  const d = new Date(2026, 0, 15, 10).getTime()
  assert.equal(monthOf({ ...SESSION, u: 1000, c: { ...SESSION.c, started_at: d } }), '2026-01')
  // 没有时间列的记录按更新时间
  assert.equal(monthOf({ t: 'notes', id: 'n', u: d, d: 0, c: {} }), '2026-01')
})
