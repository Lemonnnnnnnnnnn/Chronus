import type { Hono } from 'hono'
import { z } from 'zod'
import { row } from '../db'
import type { ApiDeps } from './index'

const NoteBody = z.object({ qid: z.string().min(1), text: z.string().max(20_000) })

export function registerNotes(api: Hono, deps: ApiDeps): void {
  api.get('/notes/:qid', (c) => {
    const qid = c.req.param('qid')
    const answered = row<{ n: number }>(deps.db,
      'SELECT 1 AS n FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1', qid)
    if (!answered) return c.json({ error: 'not_answered' }, 403)
    const note = row<{ text: string; updated_at: number }>(deps.db,
      'SELECT text, updated_at FROM notes WHERE qid = ? AND deleted = 0', qid)
    return c.json({ qid, text: note?.text ?? '', updatedAt: note?.updated_at ?? 0 })
  })

  api.put('/notes/:qid', async (c) => {
    const parsed = NoteBody.safeParse({ ...(await c.req.json().catch(() => ({}))), qid: c.req.param('qid') })
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const answered = row<{ n: number }>(deps.db,
      'SELECT 1 AS n FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1', parsed.data.qid)
    if (!answered) return c.json({ error: 'not_answered' }, 403)
    const now = Date.now()
    deps.db.prepare(`
      INSERT INTO notes (qid, subject, text, updated_at, deleted)
      SELECT ?, subject, ?, ?, 0 FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1
      ON CONFLICT(qid) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at, deleted = 0
    `).run(parsed.data.qid, parsed.data.text, now, parsed.data.qid)
    deps.sync.notify()
    return c.json({ qid: parsed.data.qid, text: parsed.data.text, updatedAt: now })
  })
}
