import type { Hono } from 'hono'
import { z } from 'zod'
import { rows } from '../db'
import { newId } from '../ids'
import { pickQuestions } from '../selection'
import type { Session, SessionDetail, SessionScope } from '../../shared/types'
import type { ApiDeps } from './index'
import { finishSession, getSession, listActiveSessions, sessionDetail } from '../sessionStore'

const CreateSession = z.object({
  subject: z.enum(['xingce', 'shenlun']),
  mode: z.enum(['mixed', 'targeted']),
  scope: z
    .object({
      modules: z.array(z.string()).optional(),
      categories: z.array(z.string()).optional(),
      years: z.array(z.number().int()).optional(),
      regions: z.array(z.string()).optional(),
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
  api.get('/sessions/active', (c) => c.json({ sessions: listActiveSessions(deps.db) }))

  api.post('/sessions', async (c) => {
    const parsed = CreateSession.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const body = parsed.data
    const bank = deps.banks[body.subject]
    if (!bank.ready) return c.json({ error: 'bank_not_ready', subject: body.subject }, 503)

    const scope: SessionScope = { ...(body.scope ?? {}), preferUnseen: body.scope?.preferUnseen ?? true }
    const limit: Session['limit'] = {
      kind: body.limit?.kind ?? 'none',
      seconds: body.limit?.seconds ?? null,
    }
    const seen = new Set(
      rows<{ qid: string }>(deps.db, 'SELECT DISTINCT qid FROM attempts WHERE deleted = 0').map((r) => r.qid),
    )
    const qids = pickQuestions(bank, seen, {
      mode: body.mode,
      modules: scope.modules,
      categories: scope.categories,
      years: scope.years,
      regions: scope.regions,
      count: body.count,
      preferUnseen: scope.preferUnseen,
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
        `INSERT INTO session_questions (session_id, qid, seq, module, category, qtype, has_image)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      qids.forEach((qid, seq) => {
        const m = meta.get(qid)
        link.run(id, qid, seq, m?.module ?? null, m?.category ?? null, m?.qtype ?? 'single', m?.has_image ?? 0)
      })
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
