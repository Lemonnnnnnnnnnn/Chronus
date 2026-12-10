import type { Hono } from 'hono'
import { z } from 'zod'
import { allTags, setTags, tagsOf } from '../tags'
import type { ApiDeps } from './index'
import { subjectOf } from './book'

const Put = z.object({
  /** 这道题的标签全集：界面整单提交，没提到的 = 删掉 */
  tags: z.array(z.string().max(200)).max(100),
})

/**
 * GET /api/tags        所有标签和使用数（侧栏筛选的选项、打标时的补全）
 * GET /api/tags/:qid   这道题的标签
 * PUT /api/tags/:qid   整体设置这道题的标签
 */
export function registerTags(api: Hono, deps: ApiDeps): void {
  api.get('/tags', (c) => c.json({ tags: allTags(deps.db) } satisfies { tags: ReturnType<typeof allTags> }))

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
