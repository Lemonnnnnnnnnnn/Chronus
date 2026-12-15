import type { DatabaseSync } from 'node:sqlite'
import { row, rows } from './db'
import { attemptsById } from './history'
import { retiredTags, tagsOfMany } from './tags'
import { durationOf } from '../shared/duration'
import { HIDDEN_QTYPES } from '../shared/types'
import type { QuestionStatus } from './selection'
import type { AttemptNeighbors, BookMark, BookQuestion } from '../shared/types'

/**
 * 收藏和错题本。错题本自动收：最近一次做错就会在（答对不移出）；「移出」只是现在不列出，
 * 移出之后哪次又做错了（作答时间晚于移出），题就自动回到错题本。
 * 收藏只来自手动打星，和错题本互不相干，一道题可以同时在两边。
 * 「不再练习」是独立的标记：怎么组卷都不出，但题还在列表里，随时恢复。
 * 「蒙对」是答对题的标记：这道题其实还没真会，留在练习池里继续出，手动取消才离开。
 * 标记存在 favorites 表里，随做题记录同步；state 列是旧版语义，写给旧设备看，新代码只写不读。
 */

interface MarkRow {
  qid: string
  state: string
  retired: number
  starred: number
  wrong_off: number
  wrong_off_at: number
  guessed: number
}

/** 最近一次做错的时间（毫秒）；没做错过是 0 */
const lastWrongAt = (db: DatabaseSync, qid: string): number =>
  row<{ at: number | null }>(
    db,
    "SELECT MAX(COALESCE(answered_at, updated_at)) AS at FROM attempts WHERE qid = ? AND deleted = 0 AND ephemeral = 0 AND result = 'wrong'",
    qid,
  )?.at ?? 0

/** 错题本成员：最近一次做错晚于移出的时间。没移出过（wrong_off_at = 0）的做错过就在 */
const inWrongBookOf = (m: MarkRow | null, wrongAt: number): boolean => wrongAt > (m?.wrong_off_at ?? 0)

/** 每道题的练习状态，组卷时用：做没做过、在错题本/收藏里、是不是不再练习；标签用来按范围收窄（默认只查行测，避免被申论污染） */
export function questionStatus(db: DatabaseSync, subject: 'xingce' | 'shenlun' = 'xingce'): QuestionStatus {
  const seen = new Set<string>()
  const wrong = new Set<string>()
  const wrongAt = new Map<string, number>()
  for (const r of rows<{ qid: string; wrong: number; wrong_at: number }>(
    db,
    `SELECT qid, MAX(result = 'wrong') AS wrong,
            MAX(CASE WHEN result = 'wrong' THEN COALESCE(answered_at, updated_at) ELSE 0 END) AS wrong_at
       FROM attempts WHERE deleted = 0 AND ephemeral = 0 AND subject = ? GROUP BY qid`,
    subject,
  )) {
    seen.add(r.qid)
    if (r.wrong) {
      wrong.add(r.qid)
      wrongAt.set(r.qid, r.wrong_at)
    }
  }
  const starred = new Set<string>()
  const retired = new Set<string>()
  const guessed = new Set<string>()
  const marks = rows<MarkRow>(
    db,
    'SELECT qid, state, retired, starred, wrong_off, wrong_off_at, guessed FROM favorites WHERE deleted = 0 AND subject = ?',
    subject,
  )
  for (const m of marks) {
    if (m.starred) starred.add(m.qid)
    // 移出之后又做错过：自动回到错题本
    if (m.wrong_off_at && (wrongAt.get(m.qid) ?? 0) <= m.wrong_off_at) wrong.delete(m.qid)
    if (m.retired) retired.add(m.qid)
    if (m.guessed) guessed.add(m.qid)
  }
  const book = new Set([...wrong, ...starred])
  // 标签是筛选维度：组卷带 tags 范围时用它判断候选题；首页组卷还会跳过停练标签命中的题
  const tags = new Map<string, Set<string>>()
  for (const r of rows<{ qid: string; tag: string }>(
    db,
    "SELECT qid, tag FROM question_tags WHERE deleted = 0 AND subject = ? AND qid != ''",
    subject,
  )) {
    const set = tags.get(r.qid)
    if (set) set.add(r.tag)
    else tags.set(r.qid, new Set([r.tag]))
  }
  return { seen, wrong, starred, book, guessed, retired, tags, retiredTags: retiredTags(db, subject) }
}

export function getBookMark(db: DatabaseSync, qid: string): BookMark {
  const m = row<MarkRow>(
    db,
    'SELECT qid, state, retired, starred, wrong_off, wrong_off_at, guessed FROM favorites WHERE qid = ? AND deleted = 0',
    qid,
  )
  return {
    qid,
    starred: !!m?.starred,
    inWrongBook: inWrongBookOf(m, lastWrongAt(db, qid)),
    retired: !!m?.retired,
    guessed: !!m?.guessed,
  }
}

/**
 * 改一道题的标记：收藏 / 取消收藏，移出错题本 / 找回来，标 / 取消「不再练习」、标 / 取消「蒙对」。没传的字段不动。
 * 移出记的是时间点（wrong_off_at）：之后哪次又做错了，这道题自动回错题本，不用再管。
 * 取消后什么都不剩的行删掉（留删除记录，同步用）。
 */
export function setBookMark(
  db: DatabaseSync,
  qid: string,
  subject: string,
  patch: { starred?: boolean; inWrongBook?: boolean; retired?: boolean; guessed?: boolean },
  /** 移出错题本的时刻；测试里注入，好构造「移出之后又做错」的先后 */
  now: number = Date.now(),
): BookMark {
  const m = row<MarkRow>(
    db,
    'SELECT qid, state, retired, starred, wrong_off, wrong_off_at, guessed FROM favorites WHERE qid = ? AND deleted = 0',
    qid,
  )
  const wrongAt = lastWrongAt(db, qid)
  const starred = patch.starred ?? !!m?.starred
  // 没动移出这回事时，沿用已有的移出记录；动了才改，并把移出时刻记成现在
  const wrongOff = patch.inWrongBook === undefined ? !!m?.wrong_off : !patch.inWrongBook
  const wrongOffAt = wrongOff ? (patch.inWrongBook === undefined ? (m?.wrong_off_at ?? 0) || now : now) : 0
  const retired = patch.retired ?? !!m?.retired
  const guessed = patch.guessed ?? !!m?.guessed
  const at = now

  if (starred || wrongOffAt || retired || guessed) {
    // state 按旧语义推导，给还在跑旧版本的设备看：on = 在（错题本或收藏）里
    const inBook = starred || (wrongAt > wrongOffAt)
    db.prepare(
      `INSERT INTO favorites (qid, subject, created_at, updated_at, state, retired, starred, wrong_off, wrong_off_at, guessed, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(qid) DO UPDATE
          SET updated_at = excluded.updated_at, state = excluded.state, retired = excluded.retired,
              starred = excluded.starred, wrong_off = excluded.wrong_off, wrong_off_at = excluded.wrong_off_at,
              guessed = excluded.guessed, deleted = 0`,
    ).run(qid, subject, at, at, inBook ? 'on' : 'off', retired ? 1 : 0, starred ? 1 : 0, wrongOff ? 1 : 0, wrongOffAt, guessed ? 1 : 0)
  } else if (m) {
    // 收藏、移出、停练、蒙对都没有，也没做错过：没有要记的东西了
    db.prepare('UPDATE favorites SET deleted = 1, updated_at = ? WHERE qid = ?').run(at, qid)
  }
  const saved: MarkRow = {
    qid,
    state: '',
    retired: retired ? 1 : 0,
    starred: starred ? 1 : 0,
    wrong_off: wrongOff ? 1 : 0,
    wrong_off_at: wrongOffAt,
    guessed: guessed ? 1 : 0,
  }
  return { qid, starred, inWrongBook: inWrongBookOf(saved, wrongAt), retired, guessed }
}

/** 所有标了「蒙对」的行测题：小结页打开时一次性拿全，标记过的行亮着开关 */
export function guessedQids(db: DatabaseSync): string[] {
  return rows<{ qid: string }>(db, "SELECT qid FROM favorites WHERE guessed = 1 AND deleted = 0 AND subject = 'xingce'").map(
    (r) => r.qid,
  )
}

interface AggRow {
  qid: string
  attempts: number
  correct: number
  wrongs: number
  /** 最近一次做错的时间；移出错题本之后又做错的，靠它回到错题本 */
  wrong_at: number
  /** 有效用时（不含超时）的合计和条数 */
  ms: number
  timed: number
  last_id: string | null
}

/** 每道题的作答汇总，按科目隔离，带上最近一次作答的记录 id */
const AGGREGATE = `
  WITH ranked AS (
    SELECT id, qid, result, time_ms, timed_out, COALESCE(answered_at, updated_at) AS at,
           ROW_NUMBER() OVER (PARTITION BY qid ORDER BY COALESCE(answered_at, updated_at) DESC, id DESC) AS rank
    FROM attempts WHERE deleted = 0 AND ephemeral = 0 AND subject = ?
  )
  SELECT qid, COUNT(*) AS attempts, SUM(result = 'correct') AS correct, SUM(result = 'wrong') AS wrongs,
         MAX(CASE WHEN result = 'wrong' THEN at ELSE 0 END) AS wrong_at,
         SUM(CASE WHEN timed_out = 0 AND time_ms > 0 THEN time_ms ELSE 0 END) AS ms,
         SUM(timed_out = 0 AND time_ms > 0) AS timed,
         MAX(CASE WHEN rank = 1 THEN id END) AS last_id
  FROM ranked GROUP BY qid`

/**
 * 所有带标记的题：错题本里的、收藏的、停练的。按科目隔离（默认行测，防止申论数据混入行测错题本与收藏）。
 * meta 是到题库里查模块和大类用的——没答过的题，作答记录里没有它的模块和大类。
 */
export function listBook(
  db: DatabaseSync,
  meta: (qids: string[]) => Map<string, { module: string; category: string; qtype?: string }>,
  subject: 'xingce' | 'shenlun' = 'xingce',
): BookQuestion[] {
  const marks = new Map(
    rows<MarkRow>(
      db,
      'SELECT qid, state, retired, starred, wrong_off, wrong_off_at FROM favorites WHERE deleted = 0 AND subject = ?',
      subject,
    ).map((m) => [m.qid, m]),
  )
  const out: BookQuestion[] = []
  const lastIds = new Map<string, string>()

  for (const a of rows<AggRow>(db, AGGREGATE, subject)) {
    const m = marks.get(a.qid) ?? null
    const starred = !!m?.starred
    const inWrongBook = inWrongBookOf(m, a.wrong_at)
    const retired = !!m?.retired
    if (!starred && !inWrongBook && !retired) continue
    out.push({
      qid: a.qid,
      module: '',
      category: '',
      qtype: 'single',
      starred,
      inWrongBook,
      retired,
      tags: [],
      attempts: a.attempts,
      correct: a.correct,
      wrongs: a.wrongs,
      // 超时的题用时就是限时本身，不代表做题快慢，不进用时统计
      timeMs: a.ms,
      timed: a.timed,
      last: null,
    })
    if (a.last_id) lastIds.set(a.qid, a.last_id)
  }

  // 收藏了但一次都没答过的题：答之前就点了收藏，或者别的设备答了、记录还没同步过来
  const answered = new Set(lastIds.keys())
  for (const [qid, m] of marks) {
    if (answered.has(qid)) continue
    const starred = !!m.starred
    const retired = !!m.retired
    if (!starred && !retired) continue
    out.push({ qid, module: '', category: '', qtype: 'single', starred, inWrongBook: false, retired, tags: [], attempts: 0, correct: 0, wrongs: 0, timeMs: 0, timed: 0, last: null })
  }

  // 手动标签：纯筛选维度，列表带上它，页面按它筛
  const tagMap = tagsOfMany(db, out.map((q) => q.qid))
  for (const q of out) q.tags = tagMap.get(q.qid) ?? []

  const last = attemptsById(db, [...lastIds.values()])
  // 作答记录里没带模块、大类（很早的记录），或者这道题根本没答过：到题库里查
  const missing = out.filter((q) => {
    q.last = last.get(lastIds.get(q.qid) ?? '') ?? null
    return !q.last?.module || !q.last?.qtype
  })
  const fromBank = missing.length ? meta(missing.map((q) => q.qid)) : new Map()
  for (const q of out) {
    const bank = fromBank.get(q.qid)
    q.module = q.last?.module || bank?.module || ''
    q.category = q.last?.category || bank?.category || ''
    // 题型以题库为准；题库里没有（很早的同步记录）再用作答记录里的，最后兜底按单选
    q.qtype = (bank?.qtype || q.last?.qtype || 'single') as BookQuestion['qtype']
  }

  // 最近做过的在前，还没答过的排最后；多选、判断全系统默认不展示（见 HIDDEN_QTYPES），错题本、收藏不再有它们
  return out.filter((q) => !HIDDEN_QTYPES.includes(q.qtype)).sort((a, b) => (b.last?.answeredAt ?? -1) - (a.last?.answeredAt ?? -1))
}

/**
 * 同一块（错题本或收藏 + 模块、大类、时长筛选）里，某道题的前一道和后一道。
 * 顺序和列表一致：最近做过的在前。还没答过的收藏题不进这条链（没有可回看的作答）。
 */
export function bookNeighbors(
  db: DatabaseSync,
  meta: (qids: string[]) => Map<string, { module: string; category: string; qtype?: string }>,
  qid: string,
  opts: { source: 'wrong' | 'starred'; modules?: string[]; categories?: string[]; qtypes?: string[]; durations?: string[]; tags?: string[] },
): AttemptNeighbors {
  const chain = listBook(db, meta).filter((q) => {
    if (q.retired || !q.last) return false
    if (opts.source === 'wrong' ? !q.inWrongBook : !q.starred) return false
    if (opts.modules?.length && !opts.modules.includes(q.module)) return false
    if (opts.categories?.length && !opts.categories.includes(q.category)) return false
    if (opts.qtypes?.length && !opts.qtypes.includes(q.qtype)) return false
    if (opts.durations?.length && !opts.durations.includes(durationOf(q.last.timeMs))) return false
    // 标签任一命中就算（多选是「或」，和模块、大类同款）
    if (opts.tags?.length && !opts.tags.some((t) => q.tags.includes(t))) return false
    return true
  })
  const idx = chain.findIndex((q) => q.qid === qid)
  if (idx < 0) return { prev: null, next: null }
  return { prev: chain[idx - 1]?.last ?? null, next: chain[idx + 1]?.last ?? null }
}
