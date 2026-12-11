import type { Hono } from 'hono'
import { z } from 'zod'
import { row } from '../db'
import type { ApiDeps } from './index'
import { subjectOf } from './book'

const NoteBody = z.object({ qid: z.string().min(1), text: z.string().max(20_000) })

export function registerNotes(api: Hono, deps: ApiDeps): void {
  api.get('/notes/:qid', (c) => {
    const qid = c.req.param('qid')
    const answered = row<{ subject: string }>(
      deps.db,
      'SELECT subject FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1',
      qid,
    )
    const subject = answered?.subject ?? subjectOf(deps, qid)
    // 行测题保持原有约束：答过才能看/写笔记；申论题在工作台随时可记笔记
    if (!answered && subject !== 'shenlun') return c.json({ error: 'not_answered' }, 403)
    const note = row<{ text: string; updated_at: number }>(
      deps.db,
      'SELECT text, updated_at FROM notes WHERE qid = ? AND deleted = 0',
      qid,
    )
    return c.json({ qid, text: note?.text ?? '', updatedAt: note?.updated_at ?? 0 })
  })

  api.put('/notes/:qid', async (c) => {
    const parsed = NoteBody.safeParse({ ...(await c.req.json().catch(() => ({}))), qid: c.req.param('qid') })
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const answered = row<{ subject: string }>(
      deps.db,
      'SELECT subject FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1',
      parsed.data.qid,
    )
    const subject = answered?.subject ?? subjectOf(deps, parsed.data.qid)
    if (!answered && subject !== 'shenlun') return c.json({ error: 'not_answered' }, 403)
    const now = Date.now()
    deps.db
      .prepare(
        `INSERT INTO notes (qid, subject, text, updated_at, deleted)
         VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(qid) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at, deleted = 0`,
      )
      .run(parsed.data.qid, subject ?? 'xingce', parsed.data.text, now)
    deps.sync.notify()
    return c.json({ qid: parsed.data.qid, text: parsed.data.text, updatedAt: now })
  })
}
