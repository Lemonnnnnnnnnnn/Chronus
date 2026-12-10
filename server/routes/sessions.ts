import type { Hono } from 'hono'
import { z } from 'zod'
import { questionStatus } from '../book'
import { newId } from '../ids'
import { pickPaperQuestions, pickQuestions } from '../selection'
import type { Session, SessionDetail, SessionScope } from '../../shared/types'
import type { ApiDeps } from './index'
import { finishSession, getSession, listActiveSessions, listDoneSessions, sessionDetail } from '../sessionStore'

const CreateSession = z.object({
  subject: z.enum(['xingce', 'shenlun']),
  mode: z.enum(['mixed', 'targeted']),
  scope: z
    .object({
      modules: z.array(z.string()).optional(),
      categories: z.array(z.string()).optional(),
      years: z.array(z.number().int()).optional(),
      regions: z.array(z.string()).optional(),
      qtypes: z.array(z.enum(['single', 'multi', 'judge'])).optional(),
      tags: z.array(z.string()).optional(),
      paper: z.string().min(1).max(200).optional(),
      source: z.enum(['book', 'wrong', 'starred']).optional(),
      // 旧版本的「优先没做过的题」开关。练习池现在是固定的，收下来但不再生效
      preferUnseen: z.boolean().optional(),
    })
    .optional(),
  count: z.number().int().min(1).max(200),
  limit: z
    .object({
      kind: z.enum(['none', 'per_question', 'session']).optional(),
      seconds: z.number().int().min(10).max(24 * 3600).nullable().optional(),
    })
    .optional(),
})

interface MetaRow {
  qid: string
  module: string
  category: string
  qtype: string
  has_image: number
}

/** 会话：组卷、查看、继续未完成的、结束 */
export function registerSessions(api: Hono, deps: ApiDeps): void {
  const SessionListQuery = z.object({
    limit: z.coerce.number().int().min(1).max(50).catch(10),
    offset: z.coerce.number().int().min(0).catch(0),
    modules: z.array(z.string()).optional(),
    categories: z.array(z.string()).optional(),
  })

  api.get('/sessions/active', (c) => c.json({ sessions: listActiveSessions(deps.db) }))

  /** 已结束的练习（题组）：首页的「最近题组」和历史页的「按题组」都用它；模块、大类可收窄列表 */
  api.get('/sessions/done', (c) => {
    const q = SessionListQuery.parse({
      limit: c.req.query('limit') ?? undefined,
      offset: c.req.query('offset') ?? undefined,
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
    })
    return c.json(listDoneSessions(deps.db, q.limit, q.offset, { modules: q.modules, categories: q.categories }))
  })

  api.post('/sessions', async (c) => {
    const parsed = CreateSession.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const body = parsed.data
    const bank = deps.banks[body.subject]
    if (!bank.ready) return c.json({ error: 'bank_not_ready', subject: body.subject }, 503)

    // 新会话不再保存 preferUnseen：它已经不起作用，留着只会让人以为还能选
    const { preferUnseen: _legacy, ...rest } = body.scope ?? {}
    const scope: SessionScope = rest
    const limit: Session['limit'] = {
      kind: body.limit?.kind ?? 'none',
      seconds: body.limit?.seconds ?? null,
    }
    const status = questionStatus(deps.db)
    // 模拟卷：一套真题按卷面顺序整卷出，排除停练；其余按练习池组卷
    const qids = scope.paper
      ? pickPaperQuestions(bank, scope.paper, status.retired)
      : pickQuestions(bank, status, {
          modules: scope.modules,
          categories: scope.categories,
          years: scope.years,
          regions: scope.regions,
          qtypes: scope.qtypes,
          tags: scope.tags,
          source: scope.source,
          count: body.count,
        })
    if (!qids.length) return c.json({ error: 'no_questions', subject: body.subject }, 422)

    // 从题库抄一份模块、题型，之后读会话不再依赖题库
    const meta = new Map(
      bank
        .query<MetaRow>(
          `SELECT qid, module, category, qtype, has_image FROM questions WHERE qid IN (${qids.map(() => '?').join(',')})`,
          ...qids,
        )
        .map((m) => [m.qid, m]),
    )
    const id = newId()
    const now = Date.now()
    const db = deps.db
    db.exec('BEGIN')
    try {
      db.prepare(
        `INSERT INTO sessions (id, subject, mode, scope_json, total, limit_kind, limit_seconds, status, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      ).run(id, body.subject, body.mode, JSON.stringify(scope), qids.length, limit.kind, limit.seconds, now, now)
      const link = db.prepare(
        `INSERT INTO session_questions (id, session_id, qid, seq, module, category, qtype, has_image, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      qids.forEach((qid, seq) => {
        const m = meta.get(qid)
        link.run(`${id}:${qid}`, id, qid, seq, m?.module ?? null, m?.category ?? null, m?.qtype ?? 'single', m?.has_image ?? 0, now)
      })
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    deps.sync.notify()
    return c.json(mustDetail(deps.db, id), 201)
  })

  /** 临时重练一道题：单题会话、重新计时；作答带 ephemeral 标记，不进任何记录和调度 */
  const Drill = z.object({
    qid: z.string().min(1),
    // 每题限时秒数；不传或 null = 不限时
    seconds: z.number().int().min(10).max(24 * 3600).nullish(),
  })

  api.post('/sessions/drill', async (c) => {
    const parsed = Drill.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const { qid, seconds } = parsed.data
    const bank = deps.banks.xingce
    if (!bank.ready) return c.json({ error: 'bank_not_ready', subject: 'xingce' }, 503)
    // 从题库抄一份模块、题型；题库里没有的题（申论、已下架）不能重练
    const m = bank.get<MetaRow>('SELECT qid, module, category, qtype, has_image FROM questions WHERE qid = ?', qid)
    if (!m) return c.json({ error: 'question_missing' }, 404)

    const id = newId()
    const now = Date.now()
    const db = deps.db
    db.exec('BEGIN')
    try {
      db.prepare(
        `INSERT INTO sessions (id, subject, mode, scope_json, total, limit_kind, limit_seconds, status, started_at, updated_at, ephemeral)
         VALUES (?, 'xingce', 'targeted', '{}', 1, ?, ?, 'active', ?, ?, 1)`,
      ).run(id, seconds ? 'per_question' : 'none', seconds ?? null, now, now)
      db.prepare(
        `INSERT INTO session_questions (id, session_id, qid, seq, module, category, qtype, has_image, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      ).run(`${id}:${qid}`, id, qid, m.module, m.category, m.qtype, m.has_image, now)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    deps.sync.notify()
    return c.json(mustDetail(deps.db, id), 201)
  })

  // 要放在 /sessions/:id 前面注册
  api.get('/sessions/:id', (c) => {
    const detail = sessionDetail(deps.db, c.req.param('id'))
    return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
  })

  api.post('/sessions/:id/finish', (c) => {
    const r = getSession(deps.db, c.req.param('id'))
    if (!r) return c.json({ error: 'not_found' }, 404)
    finishSession(deps.db, r)
    deps.sync.notify()
    return c.json(mustDetail(deps.db, r.id))
  })
}

/** 刚写入或刚更新过的会话，读回来一定存在；不存在说明出了程序错误 */
function mustDetail(db: ApiDeps['db'], id: string): SessionDetail {
  const detail = sessionDetail(db, id)
  if (!detail) throw new Error(`session ${id} missing after write`)
  return detail
}
