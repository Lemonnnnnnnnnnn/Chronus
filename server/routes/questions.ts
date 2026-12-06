import type { Hono } from 'hono'
import { row } from '../db'
import { htmlToText } from '../ai/html'
import { revealQuestion } from '../reveal'
import type { ApiDeps } from './index'

interface PublicRow {
  qid: string
  module: string
  category: string
  kadian: string | null
  region: string | null
  year: number | null
  paper: string | null
  qtype: string
  stem: string
  options: string
  material: string | null
  has_image: number
  verified: number
}

/** 在已加载的题库里按 id 找题 */
export function findQuestion(deps: ApiDeps, qid: string): PublicRow | null {
  for (const bank of Object.values(deps.banks)) {
    if (!bank.ready) continue
    const r = bank.get<PublicRow>(
      `SELECT qid, module, category, kadian, region, year, paper, qtype, stem, options, material, has_image, verified
         FROM questions WHERE qid = ?`,
      qid,
    )
    if (r) return r
  }
  return null
}

/** 题目内容：提交之前能看到的，不含答案和解析 */
export function registerQuestions(api: Hono, deps: ApiDeps): void {
  api.get('/questions/stems', (c) => {
    // 要放在 /questions/:qid 前面注册
    const qids = [...new Set((c.req.queries('qids') ?? []).filter(Boolean))].slice(0, 100)
    const stems: Record<string, string> = {}
    for (const qid of qids) {
      const r = findQuestion(deps, qid)
      if (r) stems[qid] = htmlToText(r.stem).text
    }
    return c.json({ stems })
  })

  api.get('/questions/:qid', (c) => {
    const r = findQuestion(deps, c.req.param('qid'))
    if (!r) return c.json({ error: 'not_found' }, 404)
    return c.json({
      qid: r.qid,
      module: r.module,
      category: r.category,
      kadian: r.kadian,
      region: r.region,
      year: r.year,
      paper: r.paper,
      qtype: r.qtype,
      stem: r.stem,
      options: JSON.parse(r.options),
      material: r.material,
      hasImage: !!r.has_image,
      verified: !!r.verified,
    })
  })

  // 回看已答过的题时用：这台设备上答过才给
  api.get('/questions/:qid/result', (c) => {
    const qid = c.req.param('qid')
    const answered = row<{ n: number }>(
      deps.db,
      'SELECT 1 AS n FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1',
      qid,
    )
    if (!answered) return c.json({ error: 'not_answered' }, 403)
    const reveal = revealQuestion(deps.banks, qid)
    return reveal ? c.json(reveal) : c.json({ error: 'question_missing' }, 409)
  })
}
