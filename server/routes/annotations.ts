import type { Hono } from 'hono'
import { z } from 'zod'
import { createAnnotation, listAnnotations, removeAnnotation, updateAnnotation } from '../annotations'
import { ANNOTATION_COLORS } from '../../shared/types'
import type { Annotation } from '../../shared/types'
import type { ApiDeps } from './index'
import { subjectOf } from './book'

/** 批注挂在题库内容的哪一段；选项是作答按钮，不做 */
const Create = z.object({
  qid: z.string().min(1),
  field: z.enum(['analysis', 'stem', 'material', 'notes', 'ref']),
  quote: z.string().min(1).max(4000),
  prefix: z.string().max(120).default(''),
  suffix: z.string().max(120).default(''),
  color: z.enum(ANNOTATION_COLORS).default('yellow'),
  note: z.string().max(2000).default(''),
})

const Patch = z
  .object({
    color: z.enum(ANNOTATION_COLORS).optional(),
    note: z.string().max(2000).optional(),
  })
  .refine((v) => v.color !== undefined || v.note !== undefined, '至少要改一项')

/**
 * GET    /api/annotations?qid=…  这道题的全部批注
 * POST   /api/annotations        新建一条（划词后选颜色）
 * PUT    /api/annotations/:id    改颜色 / 批注文字
 * DELETE /api/annotations/:id    删除
 */
export function registerAnnotations(api: Hono, deps: ApiDeps): void {
  api.get('/annotations', (c) => {
    const qid = c.req.query('qid')
    if (!qid) return c.json({ error: 'invalid_query' }, 400)
    return c.json({ annotations: listAnnotations(deps.db, qid) } satisfies { annotations: Annotation[] })
  })

  api.post('/annotations', async (c) => {
    const parsed = Create.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const subject = subjectOf(deps, parsed.data.qid)
    if (!subject) return c.json({ error: 'question_missing' }, 404)
    const annotation = createAnnotation(deps.db, { ...parsed.data, subject })
    deps.sync.notify()
    return c.json({ annotation } satisfies { annotation: Annotation }, 201)
  })

  api.put('/annotations/:id', async (c) => {
    const parsed = Patch.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const annotation = updateAnnotation(deps.db, c.req.param('id'), parsed.data)
    if (!annotation) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ annotation } satisfies { annotation: Annotation })
  })

  api.delete('/annotations/:id', (c) => {
    if (!removeAnnotation(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })
}
