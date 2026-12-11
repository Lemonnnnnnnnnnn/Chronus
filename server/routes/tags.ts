import type { Hono } from 'hono'
import { z } from 'zod'
import { addTag, allTags, deleteTag, normalizeTags, renameTag, setTags, tagsOf } from '../tags'
import type { ApiDeps } from './index'
import { subjectOf } from './book'

const Put = z.object({
  /** 这道题的标签全集：界面整单提交，没提到的 = 删掉 */
  tags: z.array(z.string().max(200)).max(100),
})

/** 标签管理的全局改名 */
const Rename = z.object({
  from: z.string().min(1).max(200),
  to: z.string().min(1).max(200),
})

/** 标签管理的新增：只进标签池，不挂题 */
const Add = z.object({
  tag: z.string().min(1).max(200),
})

/**
 * GET    /api/tags           所有标签和使用数（侧栏筛选的选项、打标时的补全；含没挂题的池内标签）
 * POST   /api/tags           新增一个标签进池（标签管理；不挂题）
 * PUT    /api/tags           全局改名（标签管理；目标已存在时合并）
 * DELETE /api/tags?tag=…     全局删除（标签管理）
 * GET    /api/tags/:qid      这道题的标签
 * PUT    /api/tags/:qid      整体设置这道题的标签
 */
export function registerTags(api: Hono, deps: ApiDeps): void {
  api.get('/tags', (c) => c.json({ tags: allTags(deps.db) } satisfies { tags: ReturnType<typeof allTags> }))

  api.post('/tags', async (c) => {
    const parsed = Add.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const r = addTag(deps.db, parsed.data.tag)
    if (!r.existed) deps.sync.notify()
    return c.json(r)
  })

  api.put('/tags', async (c) => {
    const parsed = Rename.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const [from] = normalizeTags([parsed.data.from])
    const [to] = normalizeTags([parsed.data.to])
    if (!from || !to || from === to) return c.json({ error: 'invalid_body' }, 400)
    const r = renameTag(deps.db, from, to)
    if (r.renamed + r.merged) deps.sync.notify()
    return c.json(r)
  })

  api.delete('/tags', (c) => {
    const [tag] = normalizeTags([c.req.query('tag') ?? ''])
    if (!tag) return c.json({ error: 'invalid_query' }, 400)
    const deleted = deleteTag(deps.db, tag)
    if (deleted) deps.sync.notify()
    return c.json({ deleted })
  })

  api.get('/tags/:qid', (c) => c.json({ tags: tagsOf(deps.db, c.req.param('qid')) } satisfies { tags: string[] }))

  api.put('/tags/:qid', async (c) => {
    const parsed = Put.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const qid = c.req.param('qid')
    const subject = subjectOf(deps, qid)
    if (!subject) return c.json({ error: 'question_missing' }, 404)
    const tags = setTags(deps.db, qid, subject, parsed.data.tags)
    deps.sync.notify()
    return c.json({ tags } satisfies { tags: string[] })
  })
}
