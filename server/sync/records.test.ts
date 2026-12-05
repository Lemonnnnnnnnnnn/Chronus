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
