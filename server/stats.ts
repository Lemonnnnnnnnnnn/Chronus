import type { DatabaseSync } from 'node:sqlite'
import { rows } from './db'
import { MODULE_ORDER } from './bankinfo'
import { add, finish, newBucket, type AttemptLike, type Bucket } from './buckets'
import { HIDDEN_QTYPES } from '../shared/types'
import type {
  AttemptResult,
  Overview,
  SlowAttempt,
  Stats,
  StatsDay,
  StatsModule,
  Subject,
} from '../shared/types'

/** 「最耗时的题」列几条 */
export const SLOW_LIMIT = 10
/** 「全部」范围的每日趋势最多画这么多天 */
const MAX_SERIES_DAYS = 366
/** 趋势至少画这么多天：刚开始用、只有一两天记录时，图上不至于孤零零一根柱子 */
const MIN_SERIES_DAYS = 7
const UNKNOWN = '未分类'

// 算进统计的作答：没删除、有作答时间、属于这个科目；多选、判断全系统默认不展示（见 HIDDEN_QTYPES），
// 统计页的趋势、明细、最耗时列表里都不出现（历史数据仍在库里）
const LIVE = `deleted = 0 AND ephemeral = 0 AND answered_at IS NOT NULL AND subject = ? AND qtype NOT IN (${HIDDEN_QTYPES.map(() => '?').join(',')})`

/** 本地日期 YYYY-MM-DD */
export function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function dayStart(key: string): number {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

/** n 天后的同一时刻，按本地日历算，跨夏令时也准 */
function addDays(ts: number, n: number): number {
  const d = new Date(ts)
  d.setDate(d.getDate() + n)
  return d.getTime()
}

/** 从今天往前数连续有做题记录的天数；今天还没做题时从昨天起算 */
function streakOf(perDay: Map<string, Bucket>, now: number): number {
  let cursor = startOfDay(now)
  if (!perDay.has(dayKey(cursor))) cursor = addDays(cursor, -1)
  let streak = 0
  while (perDay.has(dayKey(cursor))) {
    streak++
    cursor = addDays(cursor, -1)
  }
  return streak
}

/** 首页概况：今天做了几题、累计多少、连续几天 */
export function computeOverview(db: DatabaseSync, opts: { subject: Subject; now: number }): Overview {
  const perDay = perDayTotals(db, opts.subject)
  const total = newBucket()
  for (const b of perDay.values()) {
    total.answered += b.answered
    total.correct += b.correct
  }
  const today = perDay.get(dayKey(opts.now))
  return {
    today: { answered: today?.answered ?? 0, correct: today?.correct ?? 0 },
    total: { answered: total.answered, correct: total.correct },
    streak: streakOf(perDay, opts.now),
  }
}

interface AttemptRow extends AttemptLike {
  qid: string
  session_id: string
  seq: number
  module: string | null
  category: string | null
  answered_at: number
}

/** 全部历史里每一天的作答，按本地日期归档。extraWhere/extraArgs 给年份、地区筛选用 */
function perDayTotals(
  db: DatabaseSync,
  subject: Subject,
  extraWhere = '',
  extraArgs: (string | number)[] = [],
): Map<string, Bucket> {
  const days = new Map<string, Bucket>()
  for (const r of rows<AttemptLike & { answered_at: number }>(
    db,
    `SELECT result, time_ms, timed_out, answered_at FROM attempts WHERE ${LIVE}${extraWhere}`,
    subject,
    ...HIDDEN_QTYPES,
    ...extraArgs,
  )) {
    const key = dayKey(r.answered_at)
    const b = days.get(key) ?? newBucket()
    add(b, r)
    days.set(key, b)
  }
  return days
}

/**
 * 统计。days 是范围天数（0 = 全部）；years/regions 按题目出处收窄（与 days 是「且」）。
 * bankTotals 是题库里各模块的题数，用来算「已经刷过百分之多少」；题库里有、范围内没做过的模块也会列出。
 */
export function computeStats(
  db: DatabaseSync,
  bankTotals: Record<string, number>,
  opts: { subject: Subject; days: number; now: number; years?: number[]; regions?: string[] },
): Stats {
  const today = startOfDay(opts.now)
  const perDayAll = perDayTotals(db, opts.subject)

  // 年份、地区筛选：趋势和下面的明细都跟着收窄；连续天数仍按全部记录算（卡片上的副标题也是这么说的）
  const scopeWhere: string[] = []
  const scopeArgs: (string | number)[] = []
  const inList = (column: string, values: (string | number)[] | undefined): void => {
    if (!values?.length) return
    scopeWhere.push(` AND ${column} IN (${values.map(() => '?').join(',')})`)
    scopeArgs.push(...values)
  }
  inList('year', opts.years)
  inList('region', opts.regions)
  const scope = scopeWhere.join('')
  const perDay = scope ? perDayTotals(db, opts.subject, scope, scopeArgs) : perDayAll

  // 趋势的起点：按天数取就从 n 天前起；「全部」从第一条记录起，但至少画七天、最多画一年
  let first = dayKey(today)
  for (const key of perDay.keys()) if (key < first) first = key
  const start =
    opts.days > 0
      ? addDays(today, -(opts.days - 1))
      : Math.min(Math.max(dayStart(first), addDays(today, -(MAX_SERIES_DAYS - 1))), addDays(today, -(MIN_SERIES_DAYS - 1)))
  const since = opts.days > 0 ? start : null

  const series: StatsDay[] = []
  for (let t = start; t <= today; t = addDays(t, 1)) {
    const b = perDay.get(dayKey(t))
    series.push({ date: dayKey(t), answered: b?.answered ?? 0, correct: b?.correct ?? 0, timeMs: b?.spent ?? 0 })
  }

  const args: (string | number)[] = [opts.subject, ...HIDDEN_QTYPES]
  let where = LIVE
  if (since !== null) {
    where += ' AND answered_at >= ?'
    args.push(since)
  }
  where += scope
  args.push(...scopeArgs)

  const all = newBucket()
  const byModule = new Map<string, { m: Bucket; c: Map<string, Bucket> }>()
  for (const r of rows<AttemptRow>(
    db,
    `SELECT qid, session_id, seq, module, category, result, time_ms, timed_out, answered_at
       FROM attempts WHERE ${where}`,
    ...args,
  )) {
    add(all, r)
    const moduleName = r.module ?? UNKNOWN
    const entry = byModule.get(moduleName) ?? { m: newBucket(), c: new Map<string, Bucket>() }
    add(entry.m, r)
    const categoryName = r.category ?? UNKNOWN
    const cat = entry.c.get(categoryName) ?? newBucket()
    add(cat, r)
    entry.c.set(categoryName, cat)
    byModule.set(moduleName, entry)
  }

  // 已刷过多少题（按题目去重）不跟筛选走：它衡量的是「题库刷了多少」，不是范围内做了多少
  const seen = new Map<string, number>()
  for (const r of rows<{ module: string | null; n: number }>(
    db,
    `SELECT module, COUNT(DISTINCT qid) AS n FROM attempts WHERE deleted = 0 AND ephemeral = 0 AND subject = ? AND qtype NOT IN (${HIDDEN_QTYPES.map(() => '?').join(',')}) GROUP BY module`,
    opts.subject,
    ...HIDDEN_QTYPES,
  )) {
    seen.set(r.module ?? UNKNOWN, r.n)
  }

  const slow: SlowAttempt[] = rows<AttemptRow>(
    db,
    `SELECT qid, session_id, seq, module, category, result, time_ms, timed_out, answered_at
       FROM attempts
      WHERE ${where} AND timed_out = 0 AND time_ms > 0
      ORDER BY time_ms DESC, answered_at DESC
      LIMIT ?`,
    ...args,
    SLOW_LIMIT,
  ).map((r) => ({
    qid: r.qid,
    sessionId: r.session_id,
    seq: r.seq,
    module: r.module ?? UNKNOWN,
    category: r.category ?? UNKNOWN,
    result: r.result as AttemptResult,
    timeMs: r.time_ms,
    answeredAt: r.answered_at,
  }))

  const rank = (m: string) => {
    const i = MODULE_ORDER.indexOf(m)
    return i < 0 ? MODULE_ORDER.length : i
  }
  const names = new Set([...Object.keys(bankTotals), ...byModule.keys()])
  const modules: StatsModule[] = [...names]
    .map((module) => {
      const e = byModule.get(module)
      return {
        module,
        ...finish(e?.m ?? newBucket()),
        total: bankTotals[module] ?? 0,
        seen: seen.get(module) ?? 0,
        categories: e
          ? [...e.c.entries()]
              .map(([category, b]) => ({ category, ...finish(b) }))
              .sort((a, b) => b.answered - a.answered || a.category.localeCompare(b.category, 'zh'))
          : [],
      }
    })
    .sort((a, b) => rank(a.module) - rank(b.module))

  return {
    days: opts.days,
    answered: all.answered,
    correct: all.correct,
    avgMs: finish(all).avgMs,
    streak: streakOf(perDayAll, opts.now),
    series,
    modules,
    slow,
  }
}
