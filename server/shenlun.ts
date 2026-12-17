import type { DatabaseSync } from 'node:sqlite'
import type { Bank } from './bank'
import { htmlToText } from './ai/html'
import { row, rows } from './db'
import { newId } from './ids'
import { tagsOfMany } from './tags'
import {
  SHENLUN_MODULES,
  type ShenlunAttempt,
  type ShenlunBankInfo,
  type ShenlunGradeRecord,
  type ShenlunMaterial,
  type ShenlunMaterialCategory,
  type ShenlunPaperDetail,
  type ShenlunPaperQuestionNav,
  type ShenlunPaperSummary,
  type ShenlunQuestionDetail,
  type ShenlunQuestionSummary,
  type ShenlunRefAnswer,
  type ShenlunRubric,
  type ShenlunRubricScope,
  type ShenlunStarredModuleStat,
  type ShenlunStarredPage,
  type ShenlunStats,
  type ShenlunStatsModule,
  type ShenlunStudyMaterial,
} from '../shared/types'

/**
 * 申论模块服务端数据与业务层：
 * - 题库只读查询（套卷列表、套卷详情、题型专项检索、单题详情）
 * - 单题补充参考答案 CRUD（app.db，同步）
 * - 个人自定义 Markdown 素材库与分类 CRUD（app.db，同步）
 * - 可选评分准则 CRUD（app.db，同步）
 * - 申论作答持久化与历史/统计汇总（复用 sessions + attempts，subject = 'shenlun'）
 */

const MODULE_RANK = new Map<string, number>(SHENLUN_MODULES.map((m, i) => [m, i]))
const rankModule = (m: string) => MODULE_RANK.get(m) ?? SHENLUN_MODULES.length

/** 申论字数统计：去掉所有空白字符（换行、空格）后的字符数，贴合答题卡标点占格口径 */
export function countShenlunWords(text: string): number {
  return text.replace(/\s+/g, '').length
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export function parseGradeRecord(scoreJson: string | null | undefined): ShenlunGradeRecord | null {
  if (!scoreJson) return null
  try {
    const parsed = JSON.parse(scoreJson) as Partial<ShenlunGradeRecord>
    if (!parsed || typeof parsed !== 'object' || !parsed.grade || !parsed.basis) return null
    return parsed as ShenlunGradeRecord
  } catch {
    return null
  }
}

function stemSnippet(html: string, maxLen = 120): string {
  const plain = htmlToText(html).text.replace(/\s+/g, ' ').trim()
  return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain
}

// ============================================================================
// 1. 申论题库只读查询
// ============================================================================

export function shenlunBankInfo(bank: Bank): ShenlunBankInfo {
  const modRows = bank.query<{ module: string; category: string; n: number }>(
    'SELECT module, category, COUNT(*) AS n FROM questions GROUP BY 1, 2 ORDER BY 3 DESC',
  )
  const byModule = new Map<string, { category: string; count: number }[]>()
  for (const r of modRows) {
    byModule.set(r.module, [...(byModule.get(r.module) ?? []), { category: r.category, count: r.n }])
  }
  const modules = [...byModule.entries()]
    .sort((a, b) => rankModule(a[0]) - rankModule(b[0]))
    .map(([module, categories]) => ({
      module,
      count: categories.reduce((s, c) => s + c.count, 0),
      categories,
    }))
  const years = bank.query<{ value: number; count: number }>(
    'SELECT year AS value, COUNT(*) AS count FROM papers WHERE year > 0 GROUP BY year ORDER BY year DESC',
  )
  const regions = bank.query<{ value: string; count: number }>(
    "SELECT region AS value, COUNT(*) AS count FROM papers WHERE region != '' GROUP BY region ORDER BY count DESC, value",
  )
  const paperTypes = bank.query<{ value: string; count: number }>(
    "SELECT paper_type AS value, COUNT(*) AS count FROM papers WHERE paper_type != '' GROUP BY paper_type ORDER BY count DESC, value",
  )
  const papers = Number(bank.get<{ n: number }>('SELECT COUNT(*) AS n FROM papers')?.n ?? 0)
  return {
    version: bank.info?.version ?? '',
    papers,
    questions: modules.reduce((s, m) => s + m.count, 0),
    modules,
    years,
    regions,
    paperTypes,
  }
}

export interface PaperQuery {
  years?: number[]
  regions?: string[]
  paperTypes?: string[]
  q?: string
  limit?: number
  offset?: number
}

interface PaperRow {
  id: string
  paper: string
  region: string
  year: number
  paper_type: string
  question_count: number
}

/** 查每个套卷下已作答的不同题数（从 app.db 里拿所有做过的申论 qid，再在题库按 paper_id 归组） */
function answeredCountByPaper(db: DatabaseSync, bank: Bank): Map<string, number> {
  const answered = rows<{ qid: string }>(
    db,
    "SELECT DISTINCT qid FROM attempts WHERE subject = 'shenlun' AND deleted = 0 AND ephemeral = 0",
  ).map((r) => r.qid)
  const counts = new Map<string, number>()
  for (let i = 0; i < answered.length; i += 500) {
    const part = answered.slice(i, i + 500)
    for (const r of bank.query<{ paper_id: string; n: number }>(
      `SELECT paper_id, COUNT(*) AS n FROM questions WHERE qid IN (${part.map(() => '?').join(',')}) GROUP BY paper_id`,
      ...part,
    )) {
      counts.set(r.paper_id, (counts.get(r.paper_id) ?? 0) + Number(r.n))
    }
  }
  return counts
}

export function listShenlunPapers(
  bank: Bank,
  db: DatabaseSync,
  query: PaperQuery = {},
): { papers: ShenlunPaperSummary[]; total: number } {
  const where: string[] = ['1 = 1']
  const args: (string | number)[] = []
  if (query.years?.length) {
    where.push(`year IN (${query.years.map(() => '?').join(',')})`)
    args.push(...query.years)
  }
  if (query.regions?.length) {
    where.push(`region IN (${query.regions.map(() => '?').join(',')})`)
    args.push(...query.regions)
  }
  if (query.paperTypes?.length) {
    where.push(`paper_type IN (${query.paperTypes.map(() => '?').join(',')})`)
    args.push(...query.paperTypes)
  }
  if (query.q?.trim()) {
    const like = `%${query.q.trim()}%`
    where.push('(paper LIKE ? OR region LIKE ? OR paper_type LIKE ?)')
    args.push(like, like, like)
  }
  const whereSql = where.join(' AND ')
  const total = Number(bank.get<{ n: number }>(`SELECT COUNT(*) AS n FROM papers WHERE ${whereSql}`, ...args)?.n ?? 0)
  const limit = Math.min(Math.max(query.limit ?? 40, 1), 200)
  const offset = Math.max(query.offset ?? 0, 0)
  const list = bank.query<PaperRow>(
    `SELECT id, paper, region, year, paper_type, question_count
       FROM papers WHERE ${whereSql}
      ORDER BY year DESC, CASE WHEN region = '国考' THEN 0 ELSE 1 END, region, paper_type, paper
      LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  )
  const answeredMap = answeredCountByPaper(db, bank)
  return {
    total,
    papers: list.map((p) => ({
      id: p.id,
      paper: p.paper,
      region: p.region,
      year: p.year,
      paperType: p.paper_type,
      questionCount: p.question_count,
      answeredCount: answeredMap.get(p.id) ?? 0,
    })),
  }
}

interface BankQuestionRow {
  qid: string
  paper_id: string
  seq: number
  module: string
  category: string
  stem_html: string
  requirements: string
  score: number | null
  word_limit: number | null
  word_limit_text: string | null
  ref_answer_html: string
  analysis_html: string
  material_refs_json: string
  region: string
  year: number
  paper: string
  paper_type: string
}

interface BankMaterialRow {
  id: string
  paper_id: string
  seq: number
  title: string
  body_html: string
}

/** 批量给一组申论题拼上作答次数、最近得分、收藏状态、个人标签 */
function enrichQuestions(db: DatabaseSync, list: BankQuestionRow[]): ShenlunQuestionSummary[] {
  if (!list.length) return []
  const qids = list.map((q) => q.qid)

  const attemptStats = new Map<
    string,
    { count: number; lastAt: number | null; scoreRange: string | null; estimatedScore: number | null }
  >()
  for (let i = 0; i < qids.length; i += 500) {
    const part = qids.slice(i, i + 500)
    const placeholders = part.map(() => '?').join(',')
    for (const r of rows<{ qid: string; answered_at: number | null; score_json: string | null }>(
      db,
      `SELECT qid, COALESCE(answered_at, updated_at) AS answered_at, score_json
         FROM attempts
        WHERE subject = 'shenlun' AND deleted = 0 AND ephemeral = 0 AND qid IN (${placeholders})
        ORDER BY COALESCE(answered_at, updated_at) DESC, id DESC`,
      ...part,
    )) {
      const prev = attemptStats.get(r.qid)
      const grade = parseGradeRecord(r.score_json)
      if (!prev) {
        attemptStats.set(r.qid, {
          count: 1,
          lastAt: r.answered_at ?? null,
          scoreRange: grade?.grade.scoreRange ?? null,
          estimatedScore: grade?.grade.estimatedScore ?? null,
        })
      } else {
        prev.count++
      }
    }
  }

  const starredSet = new Set<string>()
  for (let i = 0; i < qids.length; i += 500) {
    const part = qids.slice(i, i + 500)
    for (const r of rows<{ qid: string }>(
      db,
      `SELECT qid FROM favorites WHERE subject = 'shenlun' AND starred = 1 AND deleted = 0 AND qid IN (${part.map(() => '?').join(',')})`,
      ...part,
    )) {
      starredSet.add(r.qid)
    }
  }

  const tagMap = tagsOfMany(db, qids)

  return list.map((q) => {
    const st = attemptStats.get(q.qid)
    return {
      qid: q.qid,
      paperId: q.paper_id,
      seq: q.seq,
      module: q.module,
      category: q.category,
      stemPreview: stemSnippet(q.stem_html),
      requirements: q.requirements,
      score: q.score,
      wordLimit: q.word_limit,
      wordLimitText: q.word_limit_text,
      materialRefs: parseJsonArray<number>(q.material_refs_json),
      region: q.region,
      year: q.year,
      paper: q.paper,
      paperType: q.paper_type,
      hasRefAnswer: Boolean(q.ref_answer_html.trim()),
      attemptCount: st?.count ?? 0,
      lastAnsweredAt: st?.lastAt ?? null,
      lastScoreRange: st?.scoreRange ?? null,
      lastEstimatedScore: st?.estimatedScore ?? null,
      starred: starredSet.has(q.qid),
      tags: tagMap.get(q.qid) ?? [],
    }
  })
}

export function getShenlunPaperDetail(bank: Bank, db: DatabaseSync, paperId: string): ShenlunPaperDetail | null {
  const p = bank.get<PaperRow>(
    'SELECT id, paper, region, year, paper_type, question_count FROM papers WHERE id = ?',
    paperId,
  )
  if (!p) return null
  const materials: ShenlunMaterial[] = bank
    .query<BankMaterialRow>('SELECT id, paper_id, seq, title, body_html FROM materials WHERE paper_id = ? ORDER BY seq', paperId)
    .map((m) => ({ id: m.id, paperId: m.paper_id, seq: m.seq, title: m.title, bodyHtml: m.body_html }))
  const qRows = bank.query<BankQuestionRow>(
    `SELECT qid, paper_id, seq, module, category, stem_html, requirements, score, word_limit, word_limit_text,
            ref_answer_html, analysis_html, material_refs_json, region, year, paper, paper_type
       FROM questions WHERE paper_id = ? ORDER BY seq`,
    paperId,
  )
  const questions = enrichQuestions(db, qRows)
  const answeredCount = questions.filter((q) => q.attemptCount > 0).length
  return {
    paper: {
      id: p.id,
      paper: p.paper,
      region: p.region,
      year: p.year,
      paperType: p.paper_type,
      questionCount: p.question_count,
      answeredCount,
    },
    materials,
    questions,
  }
}

export interface ShenlunQuestionFilter {
  modules?: string[]
  categories?: string[]
  years?: number[]
  regions?: string[]
  paperTypes?: string[]
  tags?: string[]
  starredOnly?: boolean
  status?: 'all' | 'unanswered' | 'answered'
  q?: string
  limit?: number
  offset?: number
}

export function listShenlunQuestions(
  bank: Bank,
  db: DatabaseSync,
  filter: ShenlunQuestionFilter = {},
): { questions: ShenlunQuestionSummary[]; total: number } {
  const where: string[] = ['1 = 1']
  const args: (string | number)[] = []

  const addIn = (col: string, vals?: (string | number)[]) => {
    if (!vals?.length) return
    where.push(`${col} IN (${vals.map(() => '?').join(',')})`)
    args.push(...vals)
  }

  addIn('module', filter.modules)
  addIn('category', filter.categories)
  addIn('year', filter.years)
  addIn('region', filter.regions)
  addIn('paper_type', filter.paperTypes)

  if (filter.q?.trim()) {
    const like = `%${filter.q.trim()}%`
    where.push('(stem_html LIKE ? OR paper LIKE ? OR category LIKE ? OR requirements LIKE ?)')
    args.push(like, like, like, like)
  }

  // 来自 app.db 的筛选维度（收藏、标签、作答状态）：交集计算后在内存/参数过滤
  const intersectSet = (prev: Set<string> | null, next: Set<string>): Set<string> =>
    prev === null ? next : new Set([...prev].filter((id) => next.has(id)))
  let allowedQids: Set<string> | null = null

  if (filter.starredOnly) {
    const starred = new Set(
      rows<{ qid: string }>(
        db,
        "SELECT qid FROM favorites WHERE subject = 'shenlun' AND starred = 1 AND deleted = 0",
      ).map((r) => r.qid),
    )
    allowedQids = intersectSet(allowedQids, starred)
  }

  if (filter.tags?.length) {
    const tagged = new Set(
      rows<{ qid: string }>(
        db,
        `SELECT DISTINCT qid FROM question_tags
          WHERE subject = 'shenlun' AND deleted = 0 AND qid != '' AND tag IN (${filter.tags.map(() => '?').join(',')})`,
        ...filter.tags,
      ).map((r) => r.qid),
    )
    allowedQids = intersectSet(allowedQids, tagged)
  }

  const answeredSet =
    filter.status && filter.status !== 'all'
      ? new Set(
          rows<{ qid: string }>(
            db,
            "SELECT DISTINCT qid FROM attempts WHERE subject = 'shenlun' AND deleted = 0 AND ephemeral = 0",
          ).map((r) => r.qid),
        )
      : null

  if (filter.status === 'answered' && answeredSet) {
    allowedQids = intersectSet(allowedQids, answeredSet)
  }

  if (allowedQids !== null && allowedQids.size === 0) {
    return { questions: [], total: 0 }
  }

  const limit = Math.min(Math.max(filter.limit ?? 30, 1), 100)
  const offset = Math.max(filter.offset ?? 0, 0)
  const whereSql = where.join(' AND ')

  // 当需要按 app.db 状态过滤（收藏/标签/未做已做）时，由于题库只有 3562 题，先按 SQL 筛出 qid 列表再精准过滤分页，速度快且无 SQLite 参数上限问题
  if (allowedQids !== null || filter.status === 'unanswered') {
    const allMatching = bank.query<{ qid: string }>(
      `SELECT qid FROM questions WHERE ${whereSql}
        ORDER BY year DESC, CASE WHEN region = '国考' THEN 0 ELSE 1 END, region, paper, seq`,
      ...args,
    )
    const kept: string[] = []
    for (const r of allMatching) {
      if (allowedQids !== null && !allowedQids.has(r.qid)) continue
      if (filter.status === 'unanswered' && answeredSet?.has(r.qid)) continue
      kept.push(r.qid)
    }
    const pageQids = kept.slice(offset, offset + limit)
    if (!pageQids.length) return { questions: [], total: kept.length }
    const byId = new Map(
      bank
        .query<BankQuestionRow>(
          `SELECT qid, paper_id, seq, module, category, stem_html, requirements, score, word_limit, word_limit_text,
                  ref_answer_html, analysis_html, material_refs_json, region, year, paper, paper_type
             FROM questions WHERE qid IN (${pageQids.map(() => '?').join(',')})`,
          ...pageQids,
        )
        .map((r) => [r.qid, r]),
    )
    const ordered = pageQids.map((id) => byId.get(id)).filter((r): r is BankQuestionRow => Boolean(r))
    return { total: kept.length, questions: enrichQuestions(db, ordered) }
  }

  const total = Number(bank.get<{ n: number }>(`SELECT COUNT(*) AS n FROM questions WHERE ${whereSql}`, ...args)?.n ?? 0)
  const page = bank.query<BankQuestionRow>(
    `SELECT qid, paper_id, seq, module, category, stem_html, requirements, score, word_limit, word_limit_text,
            ref_answer_html, analysis_html, material_refs_json, region, year, paper, paper_type
       FROM questions WHERE ${whereSql}
      ORDER BY year DESC, CASE WHEN region = '国考' THEN 0 ELSE 1 END, region, paper, seq
      LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  )
  return { total, questions: enrichQuestions(db, page) }
}

export interface ShenlunStarredFilter {
  modules?: string[]
  categories?: string[]
  years?: number[]
  regions?: string[]
  tags?: string[]
}

/**
 * 申论收藏汇总与列表：
 * - 第一层统计卡：基于全部申论收藏按五大题型汇总题数、累计作答次数、最近作答时间及细分考点；
 * - 第二层列表：按题型/考点/标签/年份/地区筛选返回收藏题（最近作答或最近收藏在前）。
 * 严格限定 subject = 'shenlun'，与行测收藏完全隔离。
 */
export function listShenlunStarred(
  bank: Bank,
  db: DatabaseSync,
  filter: ShenlunStarredFilter = {},
): ShenlunStarredPage {
  const favRows = rows<{ qid: string; updated_at: number }>(
    db,
    "SELECT qid, updated_at FROM favorites WHERE subject = 'shenlun' AND starred = 1 AND deleted = 0 ORDER BY updated_at DESC",
  )
  if (!favRows.length) {
    return {
      totalAll: 0,
      total: 0,
      byModule: [],
      questions: [],
      facets: { years: [], regions: [], tags: [] },
    }
  }

  const favAt = new Map(favRows.map((r) => [r.qid, r.updated_at]))
  const favQids = favRows.map((r) => r.qid)
  const bankRows: BankQuestionRow[] = []
  for (let i = 0; i < favQids.length; i += 500) {
    const part = favQids.slice(i, i + 500)
    bankRows.push(
      ...bank.query<BankQuestionRow>(
        `SELECT qid, paper_id, seq, module, category, stem_html, requirements, score, word_limit, word_limit_text,
                ref_answer_html, analysis_html, material_refs_json, region, year, paper, paper_type
           FROM questions WHERE qid IN (${part.map(() => '?').join(',')})`,
        ...part,
      ),
    )
  }

  const enriched = enrichQuestions(db, bankRows).sort((a, b) => {
    const ta = a.lastAnsweredAt ?? favAt.get(a.qid) ?? 0
    const tb = b.lastAnsweredAt ?? favAt.get(b.qid) ?? 0
    return tb - ta || b.year - a.year || a.seq - b.seq
  })

  // 第一层统计卡与筛选选项永远基于全部申论收藏计算，不随侧栏筛选萎缩
  const modMap = new Map<
    string,
    { count: number; attempts: number; lastAnsweredAt: number | null; cats: Map<string, number> }
  >()
  const yearCounts = new Map<number, number>()
  const regionCounts = new Map<string, number>()
  const tagCounts = new Map<string, number>()

  for (const q of enriched) {
    const mod = q.module || '归纳概括'
    const entry = modMap.get(mod) ?? { count: 0, attempts: 0, lastAnsweredAt: null, cats: new Map() }
    entry.count++
    entry.attempts += q.attemptCount
    if (q.lastAnsweredAt !== null && (entry.lastAnsweredAt === null || q.lastAnsweredAt > entry.lastAnsweredAt)) {
      entry.lastAnsweredAt = q.lastAnsweredAt
    }
    const cat = q.category || '未细分'
    entry.cats.set(cat, (entry.cats.get(cat) ?? 0) + 1)
    modMap.set(mod, entry)

    if (q.year > 0) yearCounts.set(q.year, (yearCounts.get(q.year) ?? 0) + 1)
    if (q.region) regionCounts.set(q.region, (regionCounts.get(q.region) ?? 0) + 1)
    for (const t of q.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
  }

  const byModule: ShenlunStarredModuleStat[] = [...modMap.entries()]
    .sort((a, b) => rankModule(a[0]) - rankModule(b[0]) || a[0].localeCompare(b[0], 'zh'))
    .map(([module, e]) => ({
      module,
      count: e.count,
      attempts: e.attempts,
      lastAnsweredAt: e.lastAnsweredAt,
      categories: [...e.cats.entries()]
        .map(([category, count]) => ({ category, count }))
        .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category, 'zh')),
    }))

  const filtered = enriched.filter((q) => {
    if (filter.modules?.length && !filter.modules.includes(q.module)) return false
    if (filter.categories?.length && !filter.categories.includes(q.category)) return false
    if (filter.years?.length && !filter.years.includes(q.year)) return false
    if (filter.regions?.length && !filter.regions.includes(q.region)) return false
    if (filter.tags?.length && !filter.tags.some((t) => q.tags.includes(t))) return false
    return true
  })

  return {
    totalAll: enriched.length,
    total: filtered.length,
    byModule,
    questions: filtered,
    facets: {
      years: [...yearCounts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.value - a.value),
      regions: [...regionCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh')),
      tags: [...tagCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh')),
    },
  }
}

export function getShenlunQuestionDetail(bank: Bank, db: DatabaseSync, qid: string): ShenlunQuestionDetail | null {
  const q = bank.get<BankQuestionRow>(
    `SELECT qid, paper_id, seq, module, category, stem_html, requirements, score, word_limit, word_limit_text,
            ref_answer_html, analysis_html, material_refs_json, region, year, paper, paper_type
       FROM questions WHERE qid = ?`,
    qid,
  )
  if (!q) return null

  const materials: ShenlunMaterial[] = bank
    .query<BankMaterialRow>(
      'SELECT id, paper_id, seq, title, body_html FROM materials WHERE paper_id = ? ORDER BY seq',
      q.paper_id,
    )
    .map((m) => ({ id: m.id, paperId: m.paper_id, seq: m.seq, title: m.title, bodyHtml: m.body_html }))

  const siblings = bank.query<{ qid: string; seq: number; module: string; category: string; score: number | null }>(
    'SELECT qid, seq, module, category, score FROM questions WHERE paper_id = ? ORDER BY seq',
    q.paper_id,
  )
  const siblingIds = siblings.map((s) => s.qid)
  const answered = new Set(
    siblingIds.length
      ? rows<{ qid: string }>(
          db,
          `SELECT DISTINCT qid FROM attempts WHERE subject = 'shenlun' AND deleted = 0 AND ephemeral = 0 AND qid IN (${siblingIds.map(() => '?').join(',')})`,
          ...siblingIds,
        ).map((r) => r.qid)
      : [],
  )
  const paperQuestions: ShenlunPaperQuestionNav[] = siblings.map((s) => ({
    qid: s.qid,
    seq: s.seq,
    module: s.module,
    category: s.category,
    score: s.score,
    answered: answered.has(s.qid),
  }))

  return {
    qid: q.qid,
    paperId: q.paper_id,
    seq: q.seq,
    module: q.module,
    category: q.category,
    stemHtml: q.stem_html,
    requirements: q.requirements,
    score: q.score,
    wordLimit: q.word_limit,
    wordLimitText: q.word_limit_text,
    refAnswerHtml: q.ref_answer_html,
    analysisHtml: q.analysis_html,
    materialRefs: parseJsonArray<number>(q.material_refs_json),
    region: q.region,
    year: q.year,
    paper: q.paper,
    paperType: q.paper_type,
    materials,
    paperQuestions,
  }
}

// ============================================================================
// 2. 单题补充参考答案（app.db，同步）
// ============================================================================

interface RefAnswerRow {
  id: string
  qid: string
  source: string
  content: string
  created_at: number
  updated_at: number
}

const toRefAnswer = (r: RefAnswerRow): ShenlunRefAnswer => ({
  id: r.id,
  qid: r.qid,
  source: r.source,
  content: r.content,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export function listRefAnswers(db: DatabaseSync, qid: string): ShenlunRefAnswer[] {
  return rows<RefAnswerRow>(
    db,
    'SELECT id, qid, source, content, created_at, updated_at FROM shenlun_ref_answers WHERE qid = ? AND deleted = 0 ORDER BY created_at ASC',
    qid,
  ).map(toRefAnswer)
}

export function createRefAnswer(
  db: DatabaseSync,
  input: { qid: string; source?: string; content: string },
  now: number = Date.now(),
): ShenlunRefAnswer {
  const id = newId()
  const source = (input.source ?? '').trim() || '补充参考答案'
  const content = input.content.trim()
  db.prepare(
    `INSERT INTO shenlun_ref_answers (id, qid, source, content, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, ?, 0)`,
  ).run(id, input.qid, source, content, now, now)
  return { id, qid: input.qid, source, content, createdAt: now, updatedAt: now }
}

export function updateRefAnswer(
  db: DatabaseSync,
  id: string,
  patch: { source?: string; content?: string },
  now: number = Date.now(),
): ShenlunRefAnswer | null {
  const prev = row<RefAnswerRow>(
    db,
    'SELECT id, qid, source, content, created_at, updated_at FROM shenlun_ref_answers WHERE id = ? AND deleted = 0',
    id,
  )
  if (!prev) return null
  const source = patch.source !== undefined ? patch.source.trim() || '补充参考答案' : prev.source
  const content = patch.content !== undefined ? patch.content.trim() : prev.content
  db.prepare('UPDATE shenlun_ref_answers SET source = ?, content = ?, updated_at = ? WHERE id = ?').run(
    source,
    content,
    now,
    id,
  )
  return { id: prev.id, qid: prev.qid, source, content, createdAt: prev.created_at, updatedAt: now }
}

export function deleteRefAnswer(db: DatabaseSync, id: string, now: number = Date.now()): boolean {
  return (
    Number(db.prepare('UPDATE shenlun_ref_answers SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0').run(now, id).changes) >
    0
  )
}

// ============================================================================
// 3. 个人自定义 Markdown 素材库与分类（app.db，同步）
// ============================================================================

interface CategoryRow {
  id: string
  name: string
  sort_order: number
  updated_at: number
}

interface MaterialItemRow {
  id: string
  category: string
  title: string
  content: string
  tags_json: string
  created_at: number
  updated_at: number
}

function normalizeMaterialTags(tags: string[]): string[] {
  const out: string[] = []
  for (const raw of tags) {
    const t = raw.trim().slice(0, 40)
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= 20) break
  }
  return out
}

export function listMaterialCategories(db: DatabaseSync): ShenlunMaterialCategory[] {
  const cats = rows<CategoryRow>(
    db,
    'SELECT id, name, sort_order, updated_at FROM shenlun_material_categories WHERE deleted = 0 ORDER BY sort_order ASC, created_at ASC',
  )
  const counts = new Map<string, number>()
  for (const r of rows<{ category: string; n: number }>(
    db,
    'SELECT category, COUNT(*) AS n FROM shenlun_materials WHERE deleted = 0 GROUP BY category',
  )) {
    counts.set(r.category, Number(r.n))
  }
  const seen = new Set<string>()
  const result: ShenlunMaterialCategory[] = cats.map((c) => {
    seen.add(c.name)
    return { id: c.id, name: c.name, sortOrder: c.sort_order, count: counts.get(c.name) ?? 0, updatedAt: c.updated_at }
  })
  // 跨设备同步后若出现尚未登记分类表的非空分类名，自动补在末尾，防止素材隐身
  for (const [name, count] of counts) {
    if (name && !seen.has(name)) {
      result.push({ id: `virtual:${name}`, name, sortOrder: 9999, count, updatedAt: 0 })
    }
  }
  return result
}

export function createMaterialCategory(
  db: DatabaseSync,
  name: string,
  now: number = Date.now(),
): ShenlunMaterialCategory {
  const trimmed = name.trim().slice(0, 60)
  if (!trimmed) throw new Error('分类名不能为空')
  const existed = row<CategoryRow>(
    db,
    'SELECT id, name, sort_order, updated_at FROM shenlun_material_categories WHERE name = ? AND deleted = 0',
    trimmed,
  )
  if (existed) {
    const cnt =
      row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM shenlun_materials WHERE category = ? AND deleted = 0', trimmed)
        ?.n ?? 0
    return { id: existed.id, name: existed.name, sortOrder: existed.sort_order, count: Number(cnt), updatedAt: existed.updated_at }
  }
  const maxOrder =
    row<{ m: number | null }>(db, 'SELECT MAX(sort_order) AS m FROM shenlun_material_categories WHERE deleted = 0')?.m ?? -1
  const id = newId()
  const sortOrder = maxOrder + 1
  db.prepare(
    `INSERT INTO shenlun_material_categories (id, name, sort_order, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, 0)`,
  ).run(id, trimmed, sortOrder, now, now)
  return { id, name: trimmed, sortOrder, count: 0, updatedAt: now }
}

export function renameMaterialCategory(
  db: DatabaseSync,
  id: string,
  nextName: string,
  now: number = Date.now(),
): ShenlunMaterialCategory | null {
  const trimmed = nextName.trim().slice(0, 60)
  if (!trimmed) throw new Error('分类名不能为空')
  const prev = row<CategoryRow>(
    db,
    'SELECT id, name, sort_order, updated_at FROM shenlun_material_categories WHERE id = ? AND deleted = 0',
    id,
  )
  if (!prev) return null
  const dup = row<{ id: string }>(
    db,
    'SELECT id FROM shenlun_material_categories WHERE name = ? AND id != ? AND deleted = 0',
    trimmed,
    id,
  )
  db.exec('BEGIN')
  try {
    if (dup) {
      // 目标分类名已存在：合并到已有分类，软删旧分类行
      db.prepare('UPDATE shenlun_material_categories SET deleted = 1, updated_at = ? WHERE id = ?').run(now, id)
    } else {
      db.prepare('UPDATE shenlun_material_categories SET name = ?, updated_at = ? WHERE id = ?').run(trimmed, now, id)
    }
    if (prev.name !== trimmed) {
      db.prepare('UPDATE shenlun_materials SET category = ?, updated_at = ? WHERE category = ? AND deleted = 0').run(
        trimmed,
        now,
        prev.name,
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  const cnt =
    row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM shenlun_materials WHERE category = ? AND deleted = 0', trimmed)?.n ??
    0
  return { id: dup ? dup.id : prev.id, name: trimmed, sortOrder: prev.sort_order, count: Number(cnt), updatedAt: now }
}

/** 删除分类：分类行软删，名下素材归到「未分类」（空串），绝不误删素材正文 */
export function deleteMaterialCategory(db: DatabaseSync, id: string, now: number = Date.now()): boolean {
  const prev = row<CategoryRow>(
    db,
    'SELECT id, name, sort_order, updated_at FROM shenlun_material_categories WHERE id = ? AND deleted = 0',
    id,
  )
  if (!prev) return false
  db.exec('BEGIN')
  try {
    db.prepare('UPDATE shenlun_material_categories SET deleted = 1, updated_at = ? WHERE id = ?').run(now, id)
    db.prepare("UPDATE shenlun_materials SET category = '', updated_at = ? WHERE category = ? AND deleted = 0").run(
      now,
      prev.name,
    )
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return true
}

const toStudyMaterial = (r: MaterialItemRow): ShenlunStudyMaterial => ({
  id: r.id,
  category: r.category,
  title: r.title,
  content: r.content,
  tags: parseJsonArray<string>(r.tags_json),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export function listStudyMaterials(
  db: DatabaseSync,
  filter: { category?: string; tag?: string; q?: string } = {},
): ShenlunStudyMaterial[] {
  const where: string[] = ['deleted = 0']
  const args: string[] = []
  if (filter.category !== undefined) {
    where.push('category = ?')
    args.push(filter.category)
  }
  if (filter.q?.trim()) {
    const like = `%${filter.q.trim()}%`
    where.push('(title LIKE ? OR content LIKE ? OR tags_json LIKE ? OR category LIKE ?)')
    args.push(like, like, like, like)
  }
  let list = rows<MaterialItemRow>(
    db,
    `SELECT id, category, title, content, tags_json, created_at, updated_at
       FROM shenlun_materials WHERE ${where.join(' AND ')}
      ORDER BY updated_at DESC, created_at DESC`,
    ...args,
  ).map(toStudyMaterial)
  if (filter.tag?.trim()) {
    const target = filter.tag.trim()
    list = list.filter((m) => m.tags.includes(target))
  }
  return list
}

export function createStudyMaterial(
  db: DatabaseSync,
  input: { category?: string; title: string; content?: string; tags?: string[] },
  now: number = Date.now(),
): ShenlunStudyMaterial {
  const id = newId()
  const category = (input.category ?? '').trim().slice(0, 60)
  const title = input.title.trim().slice(0, 200)
  if (!title) throw new Error('素材标题不能为空')
  const content = input.content ?? ''
  const tags = normalizeMaterialTags(input.tags ?? [])

  db.exec('BEGIN')
  try {
    // 若指定了新分类名且分类表里还没有，自动补建分类条目
    if (category) {
      const cat = row<{ id: string }>(
        db,
        'SELECT id FROM shenlun_material_categories WHERE name = ? AND deleted = 0',
        category,
      )
      if (!cat) {
        const maxOrder =
          row<{ m: number | null }>(db, 'SELECT MAX(sort_order) AS m FROM shenlun_material_categories WHERE deleted = 0')
            ?.m ?? -1
        db.prepare(
          `INSERT INTO shenlun_material_categories (id, name, sort_order, created_at, updated_at, deleted)
           VALUES (?, ?, ?, ?, ?, 0)`,
        ).run(newId(), category, maxOrder + 1, now, now)
      }
    }
    db.prepare(
      `INSERT INTO shenlun_materials (id, category, title, content, tags_json, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    ).run(id, category, title, content, JSON.stringify(tags), now, now)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { id, category, title, content, tags, createdAt: now, updatedAt: now }
}

export function updateStudyMaterial(
  db: DatabaseSync,
  id: string,
  patch: { category?: string; title?: string; content?: string; tags?: string[] },
  now: number = Date.now(),
): ShenlunStudyMaterial | null {
  const prev = row<MaterialItemRow>(
    db,
    'SELECT id, category, title, content, tags_json, created_at, updated_at FROM shenlun_materials WHERE id = ? AND deleted = 0',
    id,
  )
  if (!prev) return null
  const category = patch.category !== undefined ? patch.category.trim().slice(0, 60) : prev.category
  const title = patch.title !== undefined ? patch.title.trim().slice(0, 200) : prev.title
  if (!title) throw new Error('素材标题不能为空')
  const content = patch.content !== undefined ? patch.content : prev.content
  const tags = patch.tags !== undefined ? normalizeMaterialTags(patch.tags) : parseJsonArray<string>(prev.tags_json)

  db.exec('BEGIN')
  try {
    if (category) {
      const cat = row<{ id: string }>(
        db,
        'SELECT id FROM shenlun_material_categories WHERE name = ? AND deleted = 0',
        category,
      )
      if (!cat) {
        const maxOrder =
          row<{ m: number | null }>(db, 'SELECT MAX(sort_order) AS m FROM shenlun_material_categories WHERE deleted = 0')
            ?.m ?? -1
        db.prepare(
          `INSERT INTO shenlun_material_categories (id, name, sort_order, created_at, updated_at, deleted)
           VALUES (?, ?, ?, ?, ?, 0)`,
        ).run(newId(), category, maxOrder + 1, now, now)
      }
    }
    db.prepare(
      'UPDATE shenlun_materials SET category = ?, title = ?, content = ?, tags_json = ?, updated_at = ? WHERE id = ?',
    ).run(category, title, content, JSON.stringify(tags), now, id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { id: prev.id, category, title, content, tags, createdAt: prev.created_at, updatedAt: now }
}

export function deleteStudyMaterial(db: DatabaseSync, id: string, now: number = Date.now()): boolean {
  return (
    Number(db.prepare('UPDATE shenlun_materials SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0').run(now, id).changes) >
    0
  )
}

// ============================================================================
// 4. 可选评分准则（app.db，同步）
// ============================================================================

interface RubricRow {
  id: string
  scope: string
  title: string
  content: string
  enabled: number
  sort_order: number
  created_at: number
  updated_at: number
}

const toRubric = (r: RubricRow): ShenlunRubric => ({
  id: r.id,
  scope: r.scope as ShenlunRubricScope,
  title: r.title,
  content: r.content,
  enabled: !!r.enabled,
  sortOrder: r.sort_order,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})

export function listRubrics(db: DatabaseSync): ShenlunRubric[] {
  return rows<RubricRow>(
    db,
    'SELECT id, scope, title, content, enabled, sort_order, created_at, updated_at FROM shenlun_rubrics WHERE deleted = 0 ORDER BY sort_order ASC, created_at ASC',
  ).map(toRubric)
}

/** 取某题型生效的评分准则（通用 global + 本题型，仅 enabled = 1） */
export function activeRubricsForModule(db: DatabaseSync, module: string): ShenlunRubric[] {
  return rows<RubricRow>(
    db,
    `SELECT id, scope, title, content, enabled, sort_order, created_at, updated_at
       FROM shenlun_rubrics
      WHERE deleted = 0 AND enabled = 1 AND (scope = 'global' OR scope = ?)
      ORDER BY CASE WHEN scope = 'global' THEN 0 ELSE 1 END, sort_order ASC, created_at ASC`,
    module,
  ).map(toRubric)
}

export function createRubric(
  db: DatabaseSync,
  input: { scope: ShenlunRubricScope; title: string; content: string; enabled?: boolean },
  now: number = Date.now(),
): ShenlunRubric {
  const id = newId()
  const title = input.title.trim().slice(0, 120)
  const content = input.content.trim()
  if (!title) throw new Error('准则标题不能为空')
  const maxOrder =
    row<{ m: number | null }>(db, 'SELECT MAX(sort_order) AS m FROM shenlun_rubrics WHERE deleted = 0')?.m ?? -1
  const sortOrder = maxOrder + 1
  const enabled = input.enabled ?? true
  db.prepare(
    `INSERT INTO shenlun_rubrics (id, scope, title, content, enabled, sort_order, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  ).run(id, input.scope, title, content, enabled ? 1 : 0, sortOrder, now, now)
  return { id, scope: input.scope, title, content, enabled, sortOrder, createdAt: now, updatedAt: now }
}

export function updateRubric(
  db: DatabaseSync,
  id: string,
  patch: { scope?: ShenlunRubricScope; title?: string; content?: string; enabled?: boolean },
  now: number = Date.now(),
): ShenlunRubric | null {
  const prev = row<RubricRow>(
    db,
    'SELECT id, scope, title, content, enabled, sort_order, created_at, updated_at FROM shenlun_rubrics WHERE id = ? AND deleted = 0',
    id,
  )
  if (!prev) return null
  const scope = patch.scope ?? (prev.scope as ShenlunRubricScope)
  const title = patch.title !== undefined ? patch.title.trim().slice(0, 120) : prev.title
  if (!title) throw new Error('准则标题不能为空')
  const content = patch.content !== undefined ? patch.content.trim() : prev.content
  const enabled = patch.enabled !== undefined ? patch.enabled : !!prev.enabled
  db.prepare(
    'UPDATE shenlun_rubrics SET scope = ?, title = ?, content = ?, enabled = ?, updated_at = ? WHERE id = ?',
  ).run(scope, title, content, enabled ? 1 : 0, now, id)
  return { id: prev.id, scope, title, content, enabled, sortOrder: prev.sort_order, createdAt: prev.created_at, updatedAt: now }
}

export function deleteRubric(db: DatabaseSync, id: string, now: number = Date.now()): boolean {
  return (
    Number(db.prepare('UPDATE shenlun_rubrics SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0').run(now, id).changes) >
    0
  )
}

// ============================================================================
// 5. 申论作答记录与统计（复用 sessions + attempts，subject = 'shenlun'）
// ============================================================================

interface AttemptDbRow {
  id: string
  session_id: string
  qid: string
  seq: number
  module: string | null
  category: string | null
  region: string | null
  year: number | null
  answer_text: string | null
  score_json: string | null
  time_ms: number
  answered_at: number | null
  updated_at: number
}

interface BankBrief {
  qid: string
  paper_id: string
  paper: string
  seq: number
  score: number | null
  word_limit: number | null
  stem_html: string
}

function bankBriefs(bank: Bank | null | undefined, qids: string[]): Map<string, BankBrief> {
  const out = new Map<string, BankBrief>()
  if (!bank?.ready || !qids.length) return out
  for (let i = 0; i < qids.length; i += 500) {
    const part = qids.slice(i, i + 500)
    for (const r of bank.query<BankBrief>(
      `SELECT qid, paper_id, paper, seq, score, word_limit, stem_html FROM questions WHERE qid IN (${part.map(() => '?').join(',')})`,
      ...part,
    )) {
      out.set(r.qid, r)
    }
  }
  return out
}

function mapAttempt(a: AttemptDbRow, brief?: BankBrief): ShenlunAttempt {
  const answerText = a.answer_text ?? ''
  return {
    id: a.id,
    sessionId: a.session_id,
    qid: a.qid,
    paperId: brief?.paper_id ?? '',
    paper: brief?.paper ?? '',
    seq: brief?.seq ?? a.seq,
    module: a.module ?? '',
    category: a.category ?? '',
    region: a.region,
    year: a.year,
    score: brief?.score ?? null,
    wordLimit: brief?.word_limit ?? null,
    stemPreview: brief ? stemSnippet(brief.stem_html, 90) : '',
    answerText,
    wordCount: countShenlunWords(answerText),
    timeMs: a.time_ms,
    answeredAt: a.answered_at ?? a.updated_at,
    grade: parseGradeRecord(a.score_json),
  }
}

/** 提交一次申论作答：每次提交建独立 session + attempt，使同一题多次作答各自保留独立 AI 批改与追问历史 */
export function submitShenlunAttempt(
  db: DatabaseSync,
  bank: Bank,
  input: { qid: string; answerText: string; timeMs: number },
  now: number = Date.now(),
): ShenlunAttempt | null {
  const q = bank.get<{
    qid: string
    paper_id: string
    paper: string
    seq: number
    module: string
    category: string
    region: string
    year: number
    score: number | null
    word_limit: number | null
    stem_html: string
    has_image: number
  }>(
    `SELECT qid, paper_id, paper, seq, module, category, region, year, score, word_limit, stem_html, has_image
       FROM questions WHERE qid = ?`,
    input.qid,
  )
  if (!q) return null

  const sessionId = newId()
  const attemptId = newId()
  const answerText = input.answerText.trim()
  const timeMs = Math.max(0, Math.round(input.timeMs))

  db.exec('BEGIN')
  try {
    db.prepare(
      `INSERT INTO sessions (id, subject, mode, scope_json, total, limit_kind, limit_seconds, status, started_at, ended_at, updated_at, deleted, ephemeral)
       VALUES (?, 'shenlun', 'targeted', ?, 1, 'none', NULL, 'done', ?, ?, ?, 0, 0)`,
    ).run(sessionId, JSON.stringify({ paper: q.paper, qid: q.qid }), now, now, now)

    db.prepare(
      `INSERT INTO session_questions (id, session_id, qid, seq, module, category, qtype, has_image, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, 'subjective', ?, ?, 0)`,
    ).run(`${sessionId}:${q.qid}`, sessionId, q.qid, q.seq, q.module, q.category, q.has_image, now)

    db.prepare(
      `INSERT INTO attempts (
         id, session_id, qid, seq, subject, module, category, kind, qtype,
         chosen, answer, result, time_ms, timed_out, answer_text, score_json,
         answered_at, updated_at, deleted, ephemeral, region, year
       ) VALUES (?, ?, ?, ?, 'shenlun', ?, ?, 'subjective', 'subjective', NULL, NULL, 'subjective', ?, 0, ?, NULL, ?, ?, 0, 0, ?, ?)`,
    ).run(attemptId, sessionId, q.qid, q.seq, q.module, q.category, timeMs, answerText, now, now, q.region, q.year)

    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  return {
    id: attemptId,
    sessionId,
    qid: q.qid,
    paperId: q.paper_id,
    paper: q.paper,
    seq: q.seq,
    module: q.module,
    category: q.category,
    region: q.region,
    year: q.year,
    score: q.score,
    wordLimit: q.word_limit,
    stemPreview: stemSnippet(q.stem_html, 90),
    answerText,
    wordCount: countShenlunWords(answerText),
    timeMs,
    answeredAt: now,
    grade: null,
  }
}

export function getShenlunAttempt(db: DatabaseSync, bank: Bank | null | undefined, attemptId: string): ShenlunAttempt | null {
  const a = row<AttemptDbRow>(
    db,
    `SELECT id, session_id, qid, seq, module, category, region, year, answer_text, score_json, time_ms, answered_at, updated_at
       FROM attempts WHERE id = ? AND subject = 'shenlun' AND deleted = 0`,
    attemptId,
  )
  if (!a) return null
  const brief = bankBriefs(bank, [a.qid]).get(a.qid)
  return mapAttempt(a, brief)
}

export function listShenlunAttempts(
  db: DatabaseSync,
  bank: Bank | null | undefined,
  filter: { qid?: string; modules?: string[]; years?: number[]; regions?: string[]; tags?: string[]; limit?: number; offset?: number } = {},
): { attempts: ShenlunAttempt[]; total: number } {
  const where: string[] = ["subject = 'shenlun'", 'deleted = 0', 'ephemeral = 0']
  const args: (string | number)[] = []
  if (filter.qid) {
    where.push('qid = ?')
    args.push(filter.qid)
  }
  if (filter.modules?.length) {
    where.push(`module IN (${filter.modules.map(() => '?').join(',')})`)
    args.push(...filter.modules)
  }
  if (filter.years?.length) {
    where.push(`year IN (${filter.years.map(() => '?').join(',')})`)
    args.push(...filter.years)
  }
  if (filter.regions?.length) {
    where.push(`region IN (${filter.regions.map(() => '?').join(',')})`)
    args.push(...filter.regions)
  }
  // 标签挂在题上不在作答上：子查询任一命中就算（多选「或」，和行测同款）；池行 qid = '' 撞不上真实作答
  if (filter.tags?.length) {
    where.push(
      `EXISTS (SELECT 1 FROM question_tags t WHERE t.qid = attempts.qid AND t.deleted = 0 AND t.subject = 'shenlun' AND t.tag IN (${filter.tags.map(() => '?').join(',')}))`,
    )
    args.push(...filter.tags)
  }
  const whereSql = where.join(' AND ')
  const total = Number(row<{ n: number }>(db, `SELECT COUNT(*) AS n FROM attempts WHERE ${whereSql}`, ...args)?.n ?? 0)
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
  const offset = Math.max(filter.offset ?? 0, 0)
  const list = rows<AttemptDbRow>(
    db,
    `SELECT id, session_id, qid, seq, module, category, region, year, answer_text, score_json, time_ms, answered_at, updated_at
       FROM attempts WHERE ${whereSql}
      ORDER BY COALESCE(answered_at, updated_at) DESC, id DESC
      LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  )
  const briefs = bankBriefs(bank, [...new Set(list.map((a) => a.qid))])
  return { total, attempts: list.map((a) => mapAttempt(a, briefs.get(a.qid))) }
}

export function saveShenlunGradeToAttempt(
  db: DatabaseSync,
  bank: Bank | null | undefined,
  attemptId: string,
  record: ShenlunGradeRecord,
  now: number = Date.now(),
): ShenlunAttempt | null {
  const changes = db
    .prepare("UPDATE attempts SET score_json = ?, updated_at = ? WHERE id = ? AND subject = 'shenlun' AND deleted = 0")
    .run(JSON.stringify(record), now, attemptId).changes
  if (!changes) return null
  return getShenlunAttempt(db, bank, attemptId)
}

export function deleteShenlunAttempt(db: DatabaseSync, attemptId: string, now: number = Date.now()): boolean {
  return (
    Number(
      db
        .prepare("UPDATE attempts SET deleted = 1, updated_at = ? WHERE id = ? AND subject = 'shenlun' AND deleted = 0")
        .run(now, attemptId).changes,
    ) > 0
  )
}

/** 申论记录与基础统计：按五大题型汇总作答量、平均用时、平均字数、已批改估算得分率 */
export function computeShenlunStats(db: DatabaseSync, bank: Bank | null | undefined): ShenlunStats {
  const all = rows<AttemptDbRow>(
    db,
    `SELECT id, session_id, qid, seq, module, category, region, year, answer_text, score_json, time_ms, answered_at, updated_at
       FROM attempts WHERE subject = 'shenlun' AND deleted = 0 AND ephemeral = 0`,
  )
  const briefs = bankBriefs(bank, [...new Set(all.map((a) => a.qid))])

  interface Acc {
    attempts: number
    qids: Set<string>
    timeSum: number
    timeCnt: number
    wordSum: number
    gradedCount: number
    rateSum: number
    rateCnt: number
  }
  const makeAcc = (): Acc => ({
    attempts: 0,
    qids: new Set(),
    timeSum: 0,
    timeCnt: 0,
    wordSum: 0,
    gradedCount: 0,
    rateSum: 0,
    rateCnt: 0,
  })

  const totalAcc = makeAcc()
  const byMod = new Map<string, Acc>(SHENLUN_MODULES.map((m) => [m, makeAcc()]))

  for (const a of all) {
    const mod = a.module || '归纳概括'
    const acc = byMod.get(mod) ?? makeAcc()
    byMod.set(mod, acc)

    const words = countShenlunWords(a.answer_text ?? '')
    const grade = parseGradeRecord(a.score_json)
    const fullScore = briefs.get(a.qid)?.score ?? null
    const est = grade?.grade.estimatedScore ?? null
    const rate = fullScore && fullScore > 0 && est !== null ? Math.min(Math.max(est / fullScore, 0), 1) : null

    for (const target of [totalAcc, acc]) {
      target.attempts++
      target.qids.add(a.qid)
      if (a.time_ms > 0) {
        target.timeSum += a.time_ms
        target.timeCnt++
      }
      target.wordSum += words
      if (grade) target.gradedCount++
      if (rate !== null) {
        target.rateSum += rate
        target.rateCnt++
      }
    }
  }

  const toModule = (module: string, acc: Acc): ShenlunStatsModule => ({
    module,
    attempts: acc.attempts,
    uniqueQuestions: acc.qids.size,
    avgMs: acc.timeCnt ? Math.round(acc.timeSum / acc.timeCnt) : null,
    avgWords: acc.attempts ? Math.round(acc.wordSum / acc.attempts) : null,
    gradedCount: acc.gradedCount,
    avgScoreRate: acc.rateCnt ? Number((acc.rateSum / acc.rateCnt).toFixed(3)) : null,
  })

  const byModule: ShenlunStatsModule[] = [...byMod.entries()]
    .sort((a, b) => rankModule(a[0]) - rankModule(b[0]))
    .map(([m, acc]) => toModule(m, acc))

  return {
    totalAttempts: totalAcc.attempts,
    uniqueQuestions: totalAcc.qids.size,
    totalTimeMs: totalAcc.timeSum,
    avgMs: totalAcc.timeCnt ? Math.round(totalAcc.timeSum / totalAcc.timeCnt) : null,
    avgWords: totalAcc.attempts ? Math.round(totalAcc.wordSum / totalAcc.attempts) : null,
    gradedCount: totalAcc.gradedCount,
    avgScoreRate: totalAcc.rateCnt ? Number((totalAcc.rateSum / totalAcc.rateCnt).toFixed(3)) : null,
    byModule,
  }
}
