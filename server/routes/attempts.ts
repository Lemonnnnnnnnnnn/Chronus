import type { Hono } from 'hono'
import { z } from 'zod'
import { row } from '../db'
import { attemptFacets, attemptNeighbors, attemptCompare, deleteAttempts, listAttempts } from '../history'
import { newId } from '../ids'
import { revealQuestion } from '../reveal'
import { durationIds } from '../../shared/duration'
import type { AttemptFilter, AttemptOutcome, AttemptPage, AttemptResult, QType, Subject } from '../../shared/types'
import type { ApiDeps } from './index'
import { findQuestion } from './questions'
import { getSession, toSession, type QuestionInSession } from '../sessionStore'

const Submit = z.object({
  sessionId: z.string().min(1),
  qid: z.string().min(1),
  chosen: z.string().regex(/^[A-H]*$/).nullable().optional(),
  timeMs: z.number().int().min(0).max(24 * 3600 * 1000),
  timedOut: z.boolean().optional(),
})

/** 修改一次作答的选择。只带新选择：用时保留第一次的，对错服务端重算 */
const Modify = z.object({
  sessionId: z.string().min(1),
  qid: z.string().min(1),
  chosen: z.string().regex(/^[A-H]*$/),
})

/** 作答记录的筛选。同一个参数写多次表示多选：?modules=判断推理&modules=资料分析 */
const List = z.object({
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  qtypes: z.array(z.enum(['single', 'multi', 'judge'])).optional(),
  durations: z.array(z.enum(durationIds)).optional(),
  results: z.array(z.enum(['correct', 'wrong', 'timeout'])).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

const Subject = z.enum(['xingce', 'shenlun'])

/** 列表页进入题目后沿列表浏览：同筛选下某次作答的前一条和后一条 */
const Neighbors = List.extend({
  session: z.string().min(1),
  seq: z.coerce.number().int().min(0),
})

/** 批量软删作答记录 */
const Delete = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
})

/** 对比卡的口径：任意两段时间区间或按体量；同筛选，不带分页 */
const CompareQuery = List.omit({ limit: true, offset: true }).extend({
  compare: z.enum(['range', 'volume']).default('range'),
  aStart: z.coerce.number().int().optional(),
  aEnd: z.coerce.number().int().optional(),
  bStart: z.coerce.number().int().optional(),
  bEnd: z.coerce.number().int().optional(),
  count: z.coerce.number().int().min(1).max(1000).optional(),
})

/** 把作答整理成规范形式：字母大写、去重、按字母序；没有选择就是 null */
function normalizeChosen(chosen: string | null | undefined): string | null {
  const letters = [...new Set((chosen ?? '').toUpperCase().match(/[A-H]/g) ?? [])].sort()
  return letters.length ? letters.join('') : null
}

/**
 * GET  /api/attempts —— 作答记录，最近的在前。可以按模块、大类、解题时长、结果筛，分页取
 * POST /api/attempts —— 提交一次作答。答案在服务端判定，提交之后才返回答案和解析。
 * PUT  /api/attempts —— 改一道已答题的选择：会话进行中才能改，对错重算，用时保留第一次的
 */
export function registerAttempts(api: Hono, deps: ApiDeps): void {
  // 要放在 /attempts/:id 这类带参数的路由前面；本文件里没有，顺序无妨
  /** 同一筛选下的纵向对比：任意两段日期区间或最近 N 题 */
  api.get('/attempts/compare', (c) => {
    const parsed = CompareQuery.safeParse({
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      qtypes: c.req.queries('qtypes'),
      durations: c.req.queries('durations'),
      results: c.req.queries('results'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      tags: c.req.queries('tags'),
      compare: c.req.query('compare') ?? undefined,
      aStart: c.req.query('aStart') ?? undefined,
      aEnd: c.req.query('aEnd') ?? undefined,
      bStart: c.req.query('bStart') ?? undefined,
      bEnd: c.req.query('bEnd') ?? undefined,
      count: c.req.query('count') ?? undefined,
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { compare } = parsed.data
    if (compare === 'volume' && parsed.data.count == null) return c.json({ error: 'invalid_query' }, 400)
    const range =
      compare === 'range' &&
      [parsed.data.aStart, parsed.data.aEnd, parsed.data.bStart, parsed.data.bEnd].some((v) => v != null)
        ? {
            aStart: parsed.data.aStart ?? null,
            aEnd: parsed.data.aEnd ?? null,
            bStart: parsed.data.bStart ?? null,
            bEnd: parsed.data.bEnd ?? null,
          }
        : undefined
    if (compare === 'range' && range === undefined) return c.json({ error: 'invalid_query' }, 400)
    // attemptCompare 不看分页字段，补上字面默认值以满足 AttemptFilter 的形状
    return c.json(attemptCompare(deps.db, { ...parsed.data, limit: 50, offset: 0 }, { mode: compare, range, count: parsed.data.count }))
  })
  api.get('/attempts/neighbors', (c) => {
    const parsed = Neighbors.safeParse({
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      qtypes: c.req.queries('qtypes'),
      durations: c.req.queries('durations'),
      results: c.req.queries('results'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      tags: c.req.queries('tags'),
      session: c.req.query('session'),
      seq: c.req.query('seq'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { session, seq, ...filter } = parsed.data
    return c.json(attemptNeighbors(deps.db, filter, session, seq))
  })

  // POST /attempts/delete —— 软删一批作答记录（随同步走；被删的题回到没做过）
  api.post('/attempts/delete', async (c) => {
    const parsed = Delete.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const deleted = deleteAttempts(deps.db, parsed.data.ids)
    if (deleted) deps.sync.notify()
    return c.json({ deleted })
  })

  // GET /attempts/facets —— 作答过的年份、地区，给统计页和侧栏筛选当选项
  api.get('/attempts/facets', (c) => {
    const parsed = Subject.safeParse(c.req.query('subject') ?? 'xingce')
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    return c.json(attemptFacets(deps.db, parsed.data))
  })

  api.get('/attempts', (c) => {
    const parsed = List.safeParse({
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      qtypes: c.req.queries('qtypes'),
      durations: c.req.queries('durations'),
      results: c.req.queries('results'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      tags: c.req.queries('tags'),
      limit: c.req.query('limit') ?? 50,
      offset: c.req.query('offset') ?? 0,
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const filter: AttemptFilter = parsed.data
    return c.json(listAttempts(deps.db, filter) satisfies AttemptPage)
  })

  api.post('/attempts', async (c) => {
    const parsed = Submit.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const body = parsed.data
    const db = deps.db

    const session = row<{ id: string; subject: string; total: number; status: string; ephemeral: number }>(
      db,
      'SELECT id, subject, total, status, ephemeral FROM sessions WHERE id = ? AND deleted = 0',
      body.sessionId,
    )
    if (!session) return c.json({ error: 'session_not_found' }, 404)
    if (session.status !== 'active') return c.json({ error: 'session_finished' }, 409)

    const q = row<QuestionInSession>(
      db,
      'SELECT qid, seq, module, category, qtype, has_image FROM session_questions WHERE session_id = ? AND qid = ?',
      body.sessionId,
      body.qid,
    )
    // 题目清单随会话同步，别的设备创建的会话在这台设备上也能接着答；查不到的是旧版本设备创建、清单还没同步过来的
    if (!q) return c.json({ error: 'not_in_session' }, 400)
    const dup = row<{ id: string }>(
      db,
      'SELECT id FROM attempts WHERE session_id = ? AND qid = ? AND deleted = 0',
      body.sessionId,
      body.qid,
    )
    if (dup) return c.json({ error: 'already_answered' }, 409)

    const reveal = revealQuestion(deps.banks, body.qid)
    if (!reveal) return c.json({ error: 'question_missing' }, 409)
    // 地区、年份也从题库冗余过来（module/category 同款），统计和筛选不必联题库
    const bankQ = findQuestion(deps, body.qid)
    const qtype = (q.qtype ?? bankQ?.qtype ?? 'single') as QType

    const timedOut = body.timedOut ?? false
    const chosen = normalizeChosen(body.chosen)
    // 单选必须恰好选一个，多选至少选一个；没选就提交是请求错误。超时按没选处理。
    const validChoice = chosen !== null && (qtype === 'multi' || chosen.length === 1)
    if (!timedOut && !validChoice) return c.json({ error: 'no_choice' }, 400)
    const result: AttemptResult = timedOut ? 'timeout' : chosen === reveal.answer ? 'correct' : 'wrong'
    const effectiveChosen = timedOut ? null : chosen

    // 本模块的历史平均用时（不含这一次；不足 3 条不给，免得「平均」没有意义）。
    // 临时重练的作答不进来：那是补练，不是正式的解题速度。
    const avg = q.module
      ? row<{ ms: number | null; n: number }>(
          db,
          `SELECT AVG(time_ms) AS ms, COUNT(*) AS n FROM attempts
            WHERE module = ? AND deleted = 0 AND ephemeral = 0 AND timed_out = 0 AND time_ms > 0`,
          q.module,
        )
      : null
    const moduleAvgMs = avg && avg.n >= 3 ? Math.round(avg.ms ?? 0) : null

    const now = Date.now()
    db.prepare(
      `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, kind, qtype, chosen, answer,
                             result, time_ms, timed_out, answered_at, updated_at, ephemeral, region, year)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'choice', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      newId(),
      body.sessionId,
      body.qid,
      q.seq,
      session.subject,
      q.module,
      q.category,
      qtype,
      effectiveChosen,
      reveal.answer,
      result,
      body.timeMs,
      timedOut ? 1 : 0,
      now,
      now,
      session.ephemeral,
      bankQ?.region ?? null,
      bankQ?.year ?? null,
    )

    // 这组的题全部答完：会话结束
    const answered =
      row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM attempts WHERE session_id = ? AND deleted = 0', body.sessionId)
        ?.n ?? 0
    if (answered >= session.total) {
      db.prepare("UPDATE sessions SET status = 'done', ended_at = ?, updated_at = ? WHERE id = ?").run(
        now,
        now,
        body.sessionId,
      )
    }

    deps.sync.notify()

    const updated = getSession(db, body.sessionId)
    if (!updated) throw new Error('session disappeared mid-request')

    // 解析页的「已练 N 次」：含刚提交的这次；软删、临时重练不计（与错题本/收藏聚合同口径）
    const attemptCount =
      row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM attempts WHERE qid = ? AND deleted = 0 AND ephemeral = 0', body.qid)?.n ?? 0

    const outcome: AttemptOutcome = {
      attempt: {
        qid: body.qid,
        seq: q.seq,
        module: q.module ?? '',
        category: q.category ?? '',
        qtype,
        chosen: effectiveChosen,
        answer: reveal.answer,
        result,
        timeMs: body.timeMs,
        timedOut,
        answeredAt: now,
      },
      correct: result === 'correct',
      ...reveal,
      attemptCount,
      moduleAvgMs,
      session: toSession(db, updated),
    }
    return c.json(outcome, 201)
  })

  // PUT /attempts —— 回看时改选择。一题一条作答记录，改就更新这一条：
  // 对错按新选择重算，第一次的用时保留（练习统计看的是首答用时），超时标记清掉。
  api.put('/attempts', async (c) => {
    const parsed = Modify.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const body = parsed.data
    const db = deps.db

    const session = row<{ id: string; subject: string; total: number; status: string }>(
      db,
      'SELECT id, subject, total, status FROM sessions WHERE id = ? AND deleted = 0',
      body.sessionId,
    )
    if (!session) return c.json({ error: 'session_not_found' }, 404)
    if (session.status !== 'active') return c.json({ error: 'session_finished' }, 409)

    const q = row<QuestionInSession>(
      db,
      'SELECT qid, seq, module, category, qtype, has_image FROM session_questions WHERE session_id = ? AND qid = ?',
      body.sessionId,
      body.qid,
    )
    if (!q) return c.json({ error: 'not_in_session' }, 400)

    const prev = row<{ id: string; kind: string; time_ms: number }>(
      db,
      'SELECT id, kind, time_ms FROM attempts WHERE session_id = ? AND qid = ? AND deleted = 0',
      body.sessionId,
      body.qid,
    )
    // 没答过的题走 POST 去答；主观题的作答是打分不是选择，不给改
    if (!prev) return c.json({ error: 'not_answered' }, 404)
    if (prev.kind !== 'choice') return c.json({ error: 'not_choice' }, 400)

    const reveal = revealQuestion(deps.banks, body.qid)
    if (!reveal) return c.json({ error: 'question_missing' }, 409)
    const qtype = (q.qtype ?? findQuestion(deps, body.qid)?.qtype ?? 'single') as QType

    const chosen = normalizeChosen(body.chosen)
    const validChoice = chosen !== null && (qtype === 'multi' || chosen.length === 1)
    if (!validChoice) return c.json({ error: 'no_choice' }, 400)
    const result: AttemptResult = chosen === reveal.answer ? 'correct' : 'wrong'

    const now = Date.now()
    db.prepare(
      'UPDATE attempts SET chosen = ?, answer = ?, result = ?, timed_out = 0, answered_at = ?, updated_at = ? WHERE id = ?',
    ).run(chosen, reveal.answer, result, now, now, prev.id)

    deps.sync.notify()

    const updated = getSession(db, body.sessionId)
    if (!updated) throw new Error('session disappeared mid-request')

    // 改答案不影响次数，但前端拿这个响应当解析数据用，字段得补齐
    const attemptCount =
      row<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM attempts WHERE qid = ? AND deleted = 0 AND ephemeral = 0', body.qid)?.n ?? 0

    const outcome: AttemptOutcome = {
      attempt: {
        qid: body.qid,
        seq: q.seq,
        module: q.module ?? '',
        category: q.category ?? '',
        qtype,
        chosen,
        answer: reveal.answer,
        result,
        timeMs: prev.time_ms,
        timedOut: false,
        answeredAt: now,
      },
      correct: result === 'correct',
      ...reveal,
      attemptCount,
      moduleAvgMs: null,
      session: toSession(db, updated),
    }
    return c.json(outcome)
  })
}
