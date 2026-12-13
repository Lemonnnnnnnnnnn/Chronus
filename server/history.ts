import type { DatabaseSync } from 'node:sqlite'
import { row, rows } from './db'
import { MODULE_ORDER } from './bankinfo'
import { add, finish, newBucket, type AttemptLike, type Bucket } from './buckets'
import { DURATIONS } from '../shared/duration'
import { HIDDEN_QTYPES } from '../shared/types'
import type {
  AttemptBucket,
  AttemptCompare,
  AttemptCompareMode,
  AttemptFacets,
  AttemptFilter,
  AttemptPage,
  AttemptRecord,
  AttemptStat,
  AttemptStatGroup,
  AttemptResult,
  QType,
  Subject,
} from '../shared/types'

/** 作答记录：按条件列出做过的题，回看时能直接跳到那一次作答。 */

interface AttemptRow {
  id: string
  qid: string
  session_id: string
  seq: number
  module: string
  category: string
  qtype: string
  result: string
  time_ms: number
  timed_out: number
  answered_at: number | null
  position: number
}

/**
 * position 是这道题在会话里排第几（从 1 数）：
 * 会话有题目清单（本机创建的、或同步来的）就按清单数；还没有清单的（旧版本设备创建的、同步未拉到）只能按作答先后数。
 */
const COLUMNS = `
  a.id, a.qid, a.session_id, a.seq, COALESCE(a.module, '') AS module, COALESCE(a.category, '') AS category,
  COALESCE(a.qtype, 'single') AS qtype,
  a.result, a.time_ms, a.timed_out, COALESCE(a.answered_at, a.updated_at) AS answered_at,
  CASE WHEN EXISTS (SELECT 1 FROM session_questions q WHERE q.session_id = a.session_id AND q.qid = a.qid)
       THEN (SELECT COUNT(*) FROM session_questions q WHERE q.session_id = a.session_id AND q.seq <= a.seq)
       ELSE (SELECT COUNT(*) FROM attempts b WHERE b.session_id = a.session_id AND b.deleted = 0 AND b.seq <= a.seq)
  END AS position`

const FROM = 'FROM attempts a JOIN sessions s ON s.id = a.session_id'

function toAttemptRecord(a: AttemptRow): AttemptRecord {
  return {
    id: a.id,
    qid: a.qid,
    sessionId: a.session_id,
    position: a.position,
    seq: a.seq,
    module: a.module,
    category: a.category,
    qtype: (a.qtype as QType) ?? 'single',
    result: a.result as AttemptResult,
    timeMs: a.time_ms,
    timedOut: !!a.timed_out,
    answeredAt: a.answered_at ?? 0,
  }
}

/** SQLite 一条语句里绑定的参数有上限，一次最多问这么多道题 */
const CHUNK = 500

/** 按记录 id 取作答；传进来的 id 可能不存在（被删了），结果里就没有它 */
export function attemptsById(db: DatabaseSync, ids: string[]): Map<string, AttemptRecord> {
  const out = new Map<string, AttemptRecord>()
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK)
    for (const a of rows<AttemptRow>(
      db,
      `SELECT ${COLUMNS} ${FROM} WHERE a.deleted = 0 AND s.deleted = 0 AND a.id IN (${part.map(() => '?').join(',')})`,
      ...part,
    )) {
      out.set(a.id, toAttemptRecord(a))
    }
  }
  return out
}

/** 软删一批作答记录（留删除记录随同步走）。被删的题回到没做过，会重新进练习池 */
export function deleteAttempts(db: DatabaseSync, ids: string[]): number {
  const now = Date.now()
  let n = 0
  db.exec('BEGIN')
  try {
    const stmt = db.prepare('UPDATE attempts SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0')
    for (const id of ids) n += Number(stmt.run(now, id).changes)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return n
}

function filterWhere(f: AttemptFilter): { sql: string; args: (string | number)[] } {
  // 临时重练的作答不进作答记录页；按科目隔离（默认行测），防止申论作答混入行测记录
  const where: string[] = ['a.deleted = 0', 's.deleted = 0', 'a.ephemeral = 0', 'a.subject = ?']
  const args: (string | number)[] = [f.subject ?? 'xingce']
  // 多选、判断全系统默认不展示（见 HIDDEN_QTYPES）：历史作答还在库里，只是列表、统计里不再出现
  where.push(`COALESCE(a.qtype, 'single') NOT IN (${HIDDEN_QTYPES.map(() => '?').join(',')})`)
  args.push(...HIDDEN_QTYPES)
  const inList = (column: string, values: (string | number)[] | undefined): void => {
    if (!values?.length) return
    where.push(`${column} IN (${values.map(() => '?').join(',')})`)
    args.push(...values)
  }
  inList('a.module', f.modules)
  inList('a.category', f.categories)
  inList("COALESCE(a.qtype, 'single')", f.qtypes)
  inList('a.result', f.results)
  inList('a.year', f.years)
  inList('a.region', f.regions)
  // 标签挂在题上不在作答上：子查询任一命中就算（多选「或」，和模块同款）
  if (f.tags?.length) {
    where.push(`EXISTS (SELECT 1 FROM question_tags t WHERE t.qid = a.qid AND t.deleted = 0 AND t.tag IN (${f.tags.map(() => '?').join(',')}))`)
    args.push(...f.tags)
  }
  if (f.durations?.length) {
    const ranges = DURATIONS.filter((d) => f.durations!.includes(d.id))
    where.push(`(${ranges.map(() => '(a.time_ms >= ? AND a.time_ms < ?)').join(' OR ')})`)
    for (const r of ranges) args.push(r.minMs, r.maxMs)
  }
  return { sql: where.join(' AND '), args }
}

/** 一页作答记录，最近的在前；byModule 是同一条件下的模块 / 大类汇总（进页面的第一层统计用） */
export function listAttempts(db: DatabaseSync, f: AttemptFilter): AttemptPage {
  const { sql, args } = filterWhere(f)
  const total = row<{ n: number }>(db, `SELECT COUNT(*) AS n ${FROM} WHERE ${sql}`, ...args)?.n ?? 0
  const attempts =
    f.offset < total
      ? rows<AttemptRow>(
          db,
          `SELECT ${COLUMNS} ${FROM} WHERE ${sql} ORDER BY a.answered_at DESC, a.id DESC LIMIT ? OFFSET ?`,
          ...args,
          f.limit,
          f.offset,
        ).map(toAttemptRecord)
      : []
  return { attempts, total, byModule: attemptStats(db, f) }
}

/** 同一条件下按模块、大类汇总的作答（正确率、平均用时），给列表页的统计层。
 *  分桶口径与统计页共用 server/buckets.ts；模块按卷面顺序排，大类作答多的在前 */
export function attemptStats(db: DatabaseSync, f: AttemptFilter): AttemptStatGroup[] {
  const { sql, args } = filterWhere(f)
  const byModule = new Map<string, { m: Bucket; c: Map<string, Bucket> }>()
  for (const r of rows<{ module: string | null; category: string | null } & AttemptLike>(
    db,
    `SELECT a.module, a.category, a.result, a.time_ms, a.timed_out ${FROM} WHERE ${sql}`,
    ...args,
  )) {
    const moduleName = r.module ?? ''
    const entry = byModule.get(moduleName) ?? { m: newBucket(), c: new Map<string, Bucket>() }
    add(entry.m, r)
    const categoryName = r.category ?? ''
    const cat = entry.c.get(categoryName) ?? newBucket()
    add(cat, r)
    entry.c.set(categoryName, cat)
    byModule.set(moduleName, entry)
  }
  const rank = (m: string): number => {
    const i = MODULE_ORDER.indexOf(m)
    return i < 0 ? MODULE_ORDER.length : i
  }
  return [...byModule.entries()]
    .map(([module, e]) => ({
      module,
      ...finish(e.m),
      categories: [...e.c.entries()]
        .map(([category, b]) => ({ module, category, ...finish(b) }))
        .sort((a, b) => b.answered - a.answered || a.category.localeCompare(b.category, 'zh')),
    }))
    .sort((a, b) => rank(a.module) - rank(b.module) || a.module.localeCompare(b.module, 'zh'))
}

/**
 * 同一筛选下的纵向对比（统计层右侧的对比卡用），恰好两列：
 * - 按时间（range）：任意两段日期区间，旧段/新段，起止都可以不填（不限）；预设口径由前端填区间实现；
 * - 按体量（volume）：按作答时间从新到旧排，前 count 条为「最近 N」，再前 count 条为「之前 N」，更早的忽略。
 * 口径与 attemptStats 一致：次数含超时，平均用时不含超时。
 */
export interface AttemptRange {
  /** 旧段的起（含当天零点）与止（排他上界）；null = 不限 */
  aStart: number | null
  aEnd: number | null
  /** 新段的起止，同上 */
  bStart: number | null
  bEnd: number | null
}

export function attemptCompare(
  db: DatabaseSync,
  f: AttemptFilter,
  opts: { mode: AttemptCompareMode; range?: AttemptRange; count?: number },
): AttemptCompare {
  const { sql, args } = filterWhere(f)
  const rs = rows<{ session_id: string; seq: number } & AttemptLike & { answered_at: number | null }>(
    db,
    `SELECT a.session_id, a.seq, a.result, a.time_ms, a.timed_out, COALESCE(a.answered_at, a.updated_at) AS answered_at ${FROM} WHERE ${sql}`,
    ...args,
  )
  const periodBuckets = [newBucket(), newBucket()]
  if (opts.mode === 'volume') {
    // 最近 count 条进右列，再往前 count 条进左列，更早的忽略
    const n = Math.max(1, Math.min(1000, opts.count ?? 100))
    ;[...rs]
      .sort((a, b) => (b.answered_at ?? 0) - (a.answered_at ?? 0))
      .forEach((r, i) => {
        if (i < n * 2) add(periodBuckets[i < n ? 1 : 0], r)
      })
  } else {
    const r = opts.range ?? { aStart: null, aEnd: null, bStart: null, bEnd: null }
    for (const row of rs) {
      const at = row.answered_at
      if (at == null) continue
      if (at >= (r.aStart ?? Number.NEGATIVE_INFINITY) && at < (r.aEnd ?? Number.POSITIVE_INFINITY)) add(periodBuckets[0], row)
      if (at >= (r.bStart ?? Number.NEGATIVE_INFINITY) && at < (r.bEnd ?? Number.POSITIVE_INFINITY)) add(periodBuckets[1], row)
    }
  }
  return {
    periods: [finish(periodBuckets[0]), finish(periodBuckets[1])] as [AttemptBucket, AttemptBucket],
  }
}

/** 作答过的年份、地区（题目出处，按作答次数算）：统计页和侧栏筛选的选项。
 *  选项永远从全部作答算，不跟着筛选变，不然筛到 2023 年就看不到 2024 年的选项了 */
export function attemptFacets(db: DatabaseSync, subject: Subject): AttemptFacets {
  const live = 'a.deleted = 0 AND s.deleted = 0 AND a.ephemeral = 0 AND a.subject = ?'
  // rows 返回的是 null 原型对象，这里平一下，保证给出去的是普通对象
  const plain = <T>(list: T[]): T[] => list.map((r) => ({ ...r }))
  return {
    years: plain(
      rows<{ value: number; count: number }>(
        db,
        `SELECT a.year AS value, COUNT(*) AS count ${FROM}
          WHERE ${live} AND a.year IS NOT NULL GROUP BY a.year ORDER BY a.year DESC`,
        subject,
      ),
    ),
    regions: plain(
      rows<{ value: string; count: number }>(
        db,
        `SELECT a.region AS value, COUNT(*) AS count ${FROM}
          WHERE ${live} AND a.region IS NOT NULL GROUP BY a.region ORDER BY count DESC, value`,
        subject,
      ),
    ),
  }
}

/**
 * 同一条件下某次作答的前一条和后一条（列表页进入题目后沿列表浏览用）。
 * 顺序和列表一致：最近作答在前。「前」是列表里更上面的一条（更新的），「后」是更下面的一条（更早的）。
 */
export function attemptNeighbors(
  db: DatabaseSync,
  f: AttemptFilter,
  session: string,
  seq: number,
): { prev: AttemptRecord | null; next: AttemptRecord | null } {
  const target = row<{ id: string }>(db, 'SELECT id FROM attempts WHERE session_id = ? AND seq = ? AND deleted = 0', session, seq)
  if (!target) return { prev: null, next: null }
  const { sql, args } = filterWhere(f)
  const ordered = rows<{ id: string }>(db, `SELECT a.id ${FROM} WHERE ${sql} ORDER BY a.answered_at DESC, a.id DESC`, ...args)
  const idx = ordered.findIndex((o) => o.id === target.id)
  if (idx < 0) return { prev: null, next: null }
  const prevId = ordered[idx - 1]?.id
  const nextId = ordered[idx + 1]?.id
  const found = attemptsById(db, [prevId, nextId].filter((x): x is string => !!x))
  return { prev: (prevId && found.get(prevId)) || null, next: (nextId && found.get(nextId)) || null }
}
