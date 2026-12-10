import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb, row, rows } from './db'
import { backfillAttemptScope, type ScopeBank } from './backfill'

/** 假题库：按 qid 返回地区、年份，够 backfill 用 */
function fakeBank(list: { qid: string; region: string | null; year: number | null }[], ready = true): ScopeBank {
  return {
    ready,
    query: <T,>(_sql: string, ...params: (string | number | null)[]) =>
      list.filter((q) => params.includes(q.qid)) as T[],
  }
}

function fixture() {
  const db = openAppDb(path.join(mkdtempSync(path.join(tmpdir(), 'chronus-backfill-')), 'app.db'))
  db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, started_at, updated_at) VALUES ('s1', 'xingce', 'mixed', '{}', 5, 1, 1)",
  ).run()
  const attempt = db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at)
     VALUES (?, 's1', ?, ?, 'xingce', '判断推理', '逻辑判断', 'correct', 1000, 0, 10, 10)`,
  )
  return { db, attempt }
}

test('回填把作答里缺的地区、年份按 qid 从题库补上', () => {
  const { db, attempt } = fixture()
  attempt.run('a1', 'q1', 0)
  attempt.run('a2', 'q2', 1)
  attempt.run('a3', 'q3', 2)

  const bank = fakeBank([
    { qid: 'q1', region: '江苏', year: 2023 },
    // 题库里本来就没有地区年份的题：补不上
    { qid: 'q2', region: null, year: null },
    // q3 不在题库里
  ])
  assert.equal(backfillAttemptScope(db, { xingce: bank, shenlun: { ready: false, query: () => [] } }), 1)

  const back = rows<{ id: string; region: string | null; year: number | null; updated_at: number }>(
    db,
    'SELECT id, region, year, updated_at FROM attempts ORDER BY id',
  )
  // a1 补上了，updated_at 往后拨（随同步扩散）；a2、a3 留 NULL 且不动
  assert.deepEqual(
    back.map((b) => [b.id, b.region, b.year, b.updated_at > 10]),
    [
      ['a1', '江苏', 2023, true],
      ['a2', null, null, false],
      ['a3', null, null, false],
    ],
  )

  // 幂等：再跑一遍没有可补的
  assert.equal(backfillAttemptScope(db, { xingce: bank, shenlun: { ready: false, query: () => [] } }), 0)
  db.close()
})

test('题库没装、没有缺地区年份的记录时什么都不动', () => {
  const { db, attempt } = fixture()
  assert.equal(backfillAttemptScope(db, {}), 0)

  attempt.run('a1', 'q1', 0)
  // 题库不在：跳过，下次启动再试
  assert.equal(backfillAttemptScope(db, { xingce: fakeBank([{ qid: 'q1', region: '江苏', year: 2023 }], false) }), 0)
  assert.equal(row<{ region: string | null }>(db, 'SELECT region FROM attempts WHERE id = ?', 'a1')?.region, null)

  // 装好后能补上
  assert.equal(backfillAttemptScope(db, { xingce: fakeBank([{ qid: 'q1', region: '江苏', year: 2023 }]) }), 1)
  assert.equal(row<{ region: string | null }>(db, 'SELECT region FROM attempts WHERE id = ?', 'a1')?.region, '江苏')
  db.close()
})
