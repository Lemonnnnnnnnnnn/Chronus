import type { Hono } from 'hono'
import { z } from 'zod'
import { rows } from '../db'
import { bookNeighbors, getBookMark, guessedQids, listBook, setBookMark } from '../book'
import { durationIds } from '../../shared/duration'
import type { BookMark, BookQuestion } from '../../shared/types'
import type { ApiDeps } from './index'

const Patch = z
  .object({
    /** 收藏（true）或取消收藏（false）。没传就不动 */
    starred: z.boolean().optional(),
    /** 移出错题本（false）或找回来（true）。没传就不动 */
    inWrongBook: z.boolean().optional(),
    /** 标 / 取消「不再练习」。没传就不动 */
    retired: z.boolean().optional(),
    /** 标 / 取消「蒙对」。没传就不动 */
    guessed: z.boolean().optional(),
  })
  .refine(
    (v) => v.starred !== undefined || v.inWrongBook !== undefined || v.retired !== undefined || v.guessed !== undefined,
    '至少要改一项',
  )

/** 列表页进入题目后沿列表浏览：同筛选下某道题的前一道和后一道 */
const Neighbors = z.object({
  source: z.enum(['wrong', 'starred']),
  qid: z.string().min(1),
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  qtypes: z.array(z.enum(['single', 'multi', 'judge'])).optional(),
  durations: z.array(z.enum(durationIds)).optional(),
  tags: z.array(z.string()).optional(),
})

/** 这道题（或申论给定材料 id）属于哪个科目：答过就从作答记录里取，没答过就到题库里找。两边都没有返回 null */
export function subjectOf(deps: ApiDeps, qid: string): string | null {
  const attempted = rows<{ subject: string }>(deps.db, 'SELECT subject FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1', qid)[0]
  if (attempted) return attempted.subject
  for (const [subject, bank] of Object.entries(deps.banks)) {
    if (!bank.ready) continue
    if (bank.get('SELECT 1 AS n FROM questions WHERE qid = ?', qid)) return subject
    // 申论材料的划词批注按套卷+材料维度锚定（qid 传入 material.id）
    if (subject === 'shenlun' && bank.get('SELECT 1 AS n FROM materials WHERE id = ?', qid)) return 'shenlun'
  }
  return null
}

/** 到行测题库里查一批题的模块、大类和题型（申论题库无 qtype 列，按科目分别查） */
function bankMeta(
  deps: ApiDeps,
  qids: string[],
  subject: 'xingce' | 'shenlun' = 'xingce',
): Map<string, { module: string; category: string; qtype?: string }> {
  const out = new Map<string, { module: string; category: string; qtype?: string }>()
  const bank = deps.banks[subject]
  if (!bank?.ready) return out
  for (let i = 0; i < qids.length; i += 500) {
    const part = qids.slice(i, i + 500)
    const placeholders = part.map(() => '?').join(',')
    if (subject === 'xingce') {
      for (const q of bank.query<{ qid: string; module: string; category: string; qtype: string }>(
        `SELECT qid, module, category, qtype FROM questions WHERE qid IN (${placeholders})`,
        ...part,
      )) {
        out.set(q.qid, { module: q.module ?? '', category: q.category ?? '', qtype: q.qtype })
      }
    } else {
      for (const q of bank.query<{ qid: string; module: string; category: string }>(
        `SELECT qid, module, category FROM questions WHERE qid IN (${placeholders})`,
        ...part,
      )) {
        out.set(q.qid, { module: q.module ?? '', category: q.category ?? '' })
      }
    }
  }
  return out
}

/**
 * GET /api/book/neighbors  同筛选下某道题的前一道和后一道（列表里沿列表浏览用）
 * GET /api/book            带标记的题：错题本里的、收藏的、停练的，页面按标记各取所需
 * GET /api/book/guessed    所有标了「蒙对」的题 id（小结页一次拿全）
 * GET /api/book/:qid       这道题的收藏、错题本、停练、蒙对状态
 * PUT /api/book/:qid       收藏 / 移出错题本，标 / 取消「不再练习」「蒙对」
 */
export function registerBook(api: Hono, deps: ApiDeps): void {
  // 要放在 /book/:qid 前面注册
  api.get('/book/neighbors', (c) => {
    const parsed = Neighbors.safeParse({
      source: c.req.query('source'),
      qid: c.req.query('qid'),
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      qtypes: c.req.queries('qtypes'),
      durations: c.req.queries('durations'),
      tags: c.req.queries('tags'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { source, qid, modules, categories, qtypes, durations, tags } = parsed.data
    return c.json(bookNeighbors(deps.db, (qids) => bankMeta(deps, qids), qid, { source, modules, categories, qtypes, durations, tags }))
  })

  api.get('/book', (c) => {
    const subject = c.req.query('subject') === 'shenlun' ? 'shenlun' : 'xingce'
    return c.json({
      questions: listBook(deps.db, (qids) => bankMeta(deps, qids, subject), subject),
    } satisfies { questions: BookQuestion[] })
  })

  api.get('/book/guessed', (c) => c.json({ qids: guessedQids(deps.db) } satisfies { qids: string[] }))

  api.get('/book/:qid', (c) => c.json(getBookMark(deps.db, c.req.param('qid')) satisfies BookMark))

  api.put('/book/:qid', async (c) => {
    const parsed = Patch.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const qid = c.req.param('qid')
    const subject = subjectOf(deps, qid)
    if (!subject) return c.json({ error: 'question_missing' }, 404)
    const mark = setBookMark(deps.db, qid, subject, parsed.data)
    deps.sync.notify()
    return c.json({ mark } satisfies { mark: BookMark })
  })
}
