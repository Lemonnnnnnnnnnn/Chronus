import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from './db'
import { computeOverview, computeStats, SLOW_LIMIT } from './stats'

// 时间都固定在 2026 年 12 月，按本地时区取
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-stats-'))
  const db = openAppDb(path.join(dir, 'app.db'))
  const session = db.prepare(
    'INSERT INTO sessions (id, subject, mode, scope_json, total, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  session.run('s1', 'xingce', 'mixed', '{}', 100, 1, 1)
  session.run('s2', 'shenlun', 'mixed', '{}', 100, 1, 1)
  let n = 0
  const attempt = (
    module: string,
    category: string,
    result: string,
    seconds: number,
    ts: number,
    timedOut = false,
    sessionId = 's1',
    region: string | null = null,
    year: number | null = null,
  ) => {
    const id = `a${++n}`
    const subject = sessionId === 's1' ? 'xingce' : 'shenlun'
    db.prepare(
      `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, timed_out, answered_at, updated_at, region, year)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, sessionId, `q-${sessionId}-${id}`, n, subject, module, category, result, seconds * 1000, timedOut ? 1 : 0, ts, ts, region, year)
  }
  return { db, attempt }
}

test('按模块和大类汇总题数、正确率和平均用时；超时的题不进平均用时', () => {
  const { db, attempt } = fixture()
  attempt('判断推理', '逻辑判断', 'correct', 40, at(3, 10))
  attempt('判断推理', '逻辑判断', 'wrong', 60, at(3, 10, 5))
  attempt('判断推理', '图形推理', 'timeout', 60, at(3, 10, 10), true)
  attempt('资料分析', '增长', 'correct', 90, at(3, 11))
  attempt('综合分析', '归纳概括', 'subjective', 120, at(3, 11), false, 's2')

  const s = computeStats(db, { 判断推理: 100, 数量关系: 50 }, { subject: 'xingce', days: 7, now: at(3, 12) })

  // 申论的记录不算进行测
  assert.equal(s.answered, 4)
  assert.equal(s.correct, 2)
  assert.equal(s.avgMs, 63333)

  // 按固定展示顺序排；题库里有、没做过的模块也列出
  assert.deepEqual(
    s.modules.map((m) => m.module),
    ['判断推理', '资料分析', '数量关系'],
  )
  const [tuili, ziliao, shuliang] = s.modules
  assert.equal(shuliang.answered, 0)
  assert.equal(shuliang.total, 50)
  assert.equal(shuliang.seen, 0)
  assert.deepEqual(shuliang.categories, [])
  assert.deepEqual(tuili, {
    module: '判断推理',
    answered: 3,
    correct: 1,
    avgMs: 50000,
    total: 100,
    seen: 3,
    categories: [
      { category: '逻辑判断', answered: 2, correct: 1, avgMs: 50000 },
      { category: '图形推理', answered: 1, correct: 0, avgMs: null },
    ],
  })
  assert.equal(ziliao.total, 0)
  assert.equal(ziliao.avgMs, 90000)

  // 七天的趋势，没做题的日子补 0；总用时里含超时那条花掉的时间
  assert.equal(s.series.length, 7)
  assert.ok(s.series.slice(0, 6).every((d) => d.answered === 0))
  assert.deepEqual(s.series[6], { date: '2026-12-03', answered: 4, correct: 2, timeMs: 250000 })
  assert.equal(s.streak, 1)

  // 最耗时的题不含超时的那条
  assert.deepEqual(
    s.slow.map((x) => x.timeMs),
    [90000, 60000, 40000],
  )
  assert.equal(s.slow[0]?.seq, 4)
  db.close()
})

test('范围外的记录不进汇总，但连续天数按全部历史算', () => {
  const { db, attempt } = fixture()
  attempt('数量关系', '数学运算', 'correct', 30, at(1, 9))
  attempt('数量关系', '数学运算', 'wrong', 30, at(2, 9))
  attempt('数量关系', '数学运算', 'correct', 30, at(3, 9))

  const day = computeStats(db, {}, { subject: 'xingce', days: 1, now: at(3, 23) })
  assert.equal(day.answered, 1)
  assert.equal(day.correct, 1)
  assert.equal(day.series.length, 1)
  assert.equal(day.streak, 3)

  const all = computeStats(db, {}, { subject: 'xingce', days: 0, now: at(3, 23) })
  assert.equal(all.answered, 3)
  // 「全部」至少画七天：从六天前画到今天
  assert.equal(all.series.length, 7)
  assert.equal(all.series[0]?.date, '2026-11-27')
  assert.equal(all.series.at(-1)?.date, '2026-12-03')
  assert.deepEqual(
    all.series.slice(-3).map((d) => d.answered),
    [1, 1, 1],
  )

  const o = computeOverview(db, { subject: 'xingce', now: at(3, 23) })
  assert.deepEqual(o, {
    today: { answered: 1, correct: 1 },
    total: { answered: 3, correct: 2 },
    streak: 3,
  })

  // 第一条记录比七天还早时，从第一条记录画起
  attempt('数量关系', '数学运算', 'correct', 30, new Date(2026, 10, 1, 9).getTime())
  const wide = computeStats(db, {}, { subject: 'xingce', days: 0, now: at(3, 23) })
  assert.equal(wide.series.length, 30 + 3)
  assert.equal(wide.series[0]?.date, '2026-11-01')
  // 隔了一个月没做，连续天数不受月初那条影响
  assert.equal(wide.streak, 3)
  db.close()
})

test('连续天数：今天没做题就算到昨天；断了一天就重新数', () => {
  const { db, attempt } = fixture()
  attempt('数量关系', '数学运算', 'correct', 30, at(1, 9))
  attempt('数量关系', '数学运算', 'correct', 30, at(2, 9))
  attempt('数量关系', '数学运算', 'correct', 30, at(3, 9))
  // 第二天早上看：昨天为止连续三天
  assert.equal(computeOverview(db, { subject: 'xingce', now: at(4, 8) }).streak, 3)
  assert.deepEqual(computeOverview(db, { subject: 'xingce', now: at(4, 8) }).today, { answered: 0, correct: 0 })
  // 隔了一天没做：归零
  assert.equal(computeOverview(db, { subject: 'xingce', now: at(5, 8) }).streak, 0)

  // 1 日、3 日做了，2 日没做：只算 3 日这一天
  const gapped = fixture()
  gapped.attempt('数量关系', '数学运算', 'correct', 30, at(1, 9))
  gapped.attempt('数量关系', '数学运算', 'correct', 30, at(3, 9))
  assert.equal(computeOverview(gapped.db, { subject: 'xingce', now: at(3, 20) }).streak, 1)
  gapped.db.close()
  db.close()
})

test('最耗时的题按用时从长到短，最多列十条；没有任何记录时各处都是空的', () => {
  const { db, attempt } = fixture()
  const empty = computeStats(db, { 常识判断: 4838 }, { subject: 'xingce', days: 30, now: at(3, 12) })
  assert.equal(empty.answered, 0)
  assert.equal(empty.avgMs, null)
  assert.equal(empty.streak, 0)
  assert.equal(empty.series.length, 30)
  assert.deepEqual(empty.slow, [])
  assert.deepEqual(empty.modules.map((m) => [m.module, m.answered, m.total]), [['常识判断', 0, 4838]])

  for (let i = 1; i <= SLOW_LIMIT + 2; i++) attempt('常识判断', '法律常识', 'wrong', i * 10, at(3, 9))
  attempt('常识判断', '法律常识', 'timeout', 999, at(3, 9), true)
  const s = computeStats(db, { 常识判断: 4838 }, { subject: 'xingce', days: 0, now: at(3, 12) })
  assert.equal(s.slow.length, SLOW_LIMIT)
  assert.deepEqual(
    s.slow.map((x) => x.timeMs),
    Array.from({ length: SLOW_LIMIT }, (_, k) => (SLOW_LIMIT + 2 - k) * 10000),
  )
  // 做过的题按题目去重：超时的那道也算做过
  assert.equal(s.modules[0]?.seen, SLOW_LIMIT + 3)
  db.close()
})

test('按年份、地区筛选：趋势和明细跟着收窄，连续天数仍按全部记录算', () => {
  const { db, attempt } = fixture()
  attempt('判断推理', '逻辑判断', 'correct', 40, at(1, 9), false, 's1', '江苏', 2023)
  attempt('判断推理', '逻辑判断', 'wrong', 60, at(2, 9), false, 's1', '江苏', 2024)
  attempt('资料分析', '增长', 'correct', 90, at(3, 9), false, 's1', '国考', 2024)

  const byYear = computeStats(db, {}, { subject: 'xingce', days: 7, now: at(3, 12), years: [2024] })
  assert.equal(byYear.answered, 2)
  assert.equal(byYear.correct, 1)
  // 趋势跟着收窄：2023 那天的不画进来
  assert.deepEqual(byYear.series.slice(-3).map((d) => d.answered), [0, 1, 1])
  assert.equal(byYear.modules.find((m) => m.module === '判断推理')?.answered, 1)

  const byRegion = computeStats(db, {}, { subject: 'xingce', days: 7, now: at(3, 12), regions: ['国考'] })
  assert.equal(byRegion.answered, 1)
  assert.equal(byRegion.avgMs, 90000)

  // 几组筛选是「且」：2024 年的江苏只剩第二天那条
  const both = computeStats(db, {}, { subject: 'xingce', days: 7, now: at(3, 12), years: [2024], regions: ['江苏'] })
  assert.equal(both.answered, 1)
  assert.equal(both.avgMs, 60000)

  // 连续做题天数不受筛选影响，仍按全部记录算
  assert.equal(byRegion.streak, 3)
  // 没有筛选时一切照旧
  assert.equal(computeStats(db, {}, { subject: 'xingce', days: 7, now: at(3, 12) }).answered, 3)
  db.close()
})

test('慢题清单跟着年份、地区筛选走', () => {
  const { db, attempt } = fixture()
  attempt('判断推理', '逻辑判断', 'wrong', 130, at(2, 9), false, 's1', '江苏', 2023)
  attempt('资料分析', '增长', 'wrong', 90, at(3, 9), false, 's1', '国考', 2024)

  const s = computeStats(db, {}, { subject: 'xingce', days: 7, now: at(3, 12), regions: ['江苏'] })
  assert.deepEqual(
    s.slow.map((x) => [x.module, x.timeMs]),
    [['判断推理', 130000]],
  )
  db.close()
})
