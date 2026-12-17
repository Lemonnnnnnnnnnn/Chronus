import type { Hono } from 'hono'
import { z } from 'zod'
import { rows } from '../db'
import { addTag, allTags, classifyTag, deleteTag, normalizeTags, renameTag, setTags, tagsOf } from '../tags'
import type { ApiDeps } from './index'
import { subjectOf } from './book'

const Put = z.object({
  /** 这道题的标签全集：界面整单提交，没提到的 = 删掉 */
  tags: z.array(z.string().max(200)).max(100),
})

const SubjectSchema = z.enum(['xingce', 'shenlun']).default('xingce')

/** 标签管理的改名：module 是标签所在的大类（'' = 未归类），改名只发生在这个大类里 */
const Rename = z.object({
  from: z.string().min(1).max(200),
  to: z.string().min(1).max(200),
  module: z.string().max(100).optional(),
  subject: SubjectSchema.optional(),
})

/** 标签管理的新增：只进标签池，不挂题；module 是要归到的大类 */
const Add = z.object({
  tag: z.string().min(1).max(200),
  module: z.string().max(100).optional(),
  subject: SubjectSchema.optional(),
})

/** 归类：把某大类下的标签（含池行）整体挪到另一个大类；from/to 都是 '' 表示未归类 */
const Classify = z.object({
  tag: z.string().min(1).max(200),
  from: z.string().max(100),
  to: z.string().max(100),
  subject: SubjectSchema.optional(),
})

/** 大类名来自题库，不是用户手打的自由文本，只去空白 */
const trimModule = (value: string | undefined): string => (value ?? '').trim().slice(0, 100)

/** 这道题属于哪个大类：题库里查得到就用题库的，查不到再退回作答记录里冗余的 */
function moduleOf(deps: ApiDeps, qid: string): string {
  for (const bank of Object.values(deps.banks)) {
    if (!bank.ready) continue
    const r = bank.get<{ module: string | null }>('SELECT module FROM questions WHERE qid = ?', qid)
    if (r) return r.module ?? ''
  }
  const a = rows<{ module: string | null }>(
    deps.db,
    'SELECT module FROM attempts WHERE qid = ? AND deleted = 0 AND module IS NOT NULL LIMIT 1',
    qid,
  )[0]
  return a?.module ?? ''
}

/**
 * GET    /api/tags                 标签条目 = (大类, 名字) 的使用数；?module=… 只列该大类的
 *                                  （打标补全的选项池）。不传 = 全部（标签管理分组展示、侧栏聚合）。
 *                                  停练标签一律不返回：标签管理、做题打标补全、各列表侧栏筛选都
 *                                  隐藏它，停练/恢复只在题库管理页（/api/bank/manage 带全量）
 * POST   /api/tags                 新增一个标签条目进池（标签管理；不挂题），body 带 module 归到大类
 * PUT    /api/tags                 大类内改名（标签管理；同大类撞名合并，跨大类同名不受影响）
 * PUT    /api/tags/classify        归类：把某大类下的标签整体挪到另一个大类（含池行，原地改）
 * DELETE /api/tags?tag=…&module=…  删除某大类下的标签条目（别的.module 同名标签是独立条目）
 * GET    /api/tags/:qid            这道题的标签
 * PUT    /api/tags/:qid            整体设置这道题的标签（新行盖题目的.module，服务端从题库解析）
 */
export function registerTags(api: Hono, deps: ApiDeps): void {
  api.get('/tags', (c) => {
    const module = c.req.query('module')
    const subject = c.req.query('subject') === 'shenlun' ? 'shenlun' : 'xingce'
    const list = module === undefined ? allTags(deps.db, undefined, subject) : allTags(deps.db, module, subject)
    // 停练标签全站隐藏：题目上已挂的还在（回看、按标签筛历史不受影响），只是不再作为可选条目出现
    const tags = list.filter((t) => !t.retired)
    return c.json({ tags } satisfies { tags: ReturnType<typeof allTags> })
  })

  api.post('/tags', async (c) => {
    const parsed = Add.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const r = addTag(deps.db, parsed.data.tag, trimModule(parsed.data.module), Date.now(), parsed.data.subject ?? 'xingce')
    if (!r.existed) deps.sync.notify()
    return c.json(r)
  })

  api.put('/tags', async (c) => {
    const parsed = Rename.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const [from] = normalizeTags([parsed.data.from])
    const [to] = normalizeTags([parsed.data.to])
    if (!from || !to || from === to) return c.json({ error: 'invalid_body' }, 400)
    const r = renameTag(deps.db, from, to, trimModule(parsed.data.module), Date.now(), parsed.data.subject ?? 'xingce')
    if (r.renamed + r.merged) deps.sync.notify()
    return c.json(r)
  })

  // 要注册在 /tags/:qid 前面：:qid 会把 classify 当成题目 id 吃掉
  api.put('/tags/classify', async (c) => {
    const parsed = Classify.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const [tag] = normalizeTags([parsed.data.tag])
    const from = trimModule(parsed.data.from)
    const to = trimModule(parsed.data.to)
    if (!tag || from === to) return c.json({ error: 'invalid_body' }, 400)
    const moved = classifyTag(deps.db, tag, from, to, Date.now(), parsed.data.subject ?? 'xingce')
    if (moved) deps.sync.notify()
    return c.json({ moved })
  })

  api.delete('/tags', (c) => {
    const [tag] = normalizeTags([c.req.query('tag') ?? ''])
    if (!tag) return c.json({ error: 'invalid_query' }, 400)
    const subject = c.req.query('subject') === 'shenlun' ? 'shenlun' : 'xingce'
    const deleted = deleteTag(deps.db, tag, trimModule(c.req.query('module')), Date.now(), subject)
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
    const tags = setTags(deps.db, qid, subject, moduleOf(deps, qid), parsed.data.tags)
    deps.sync.notify()
    return c.json({ tags } satisfies { tags: string[] })
  })
}
