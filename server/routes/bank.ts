import type { Hono } from 'hono'
import { z } from 'zod'
import { bankInfo } from '../bankinfo'
import { countCandidates } from '../selection'
import type { BankInfo } from '../../shared/types'
import type { ApiDeps } from './index'

const Query = z.object({
  subject: z.enum(['xingce', 'shenlun']).default('xingce'),
  // 同一个参数写多次表示多选：?modules=判断推理&modules=资料分析
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
})

/** GET /api/bank —— 首页选题要用的题库概览；GET /api/bank/match —— 某个范围里可出的题数 */
export function registerBank(api: Hono, deps: ApiDeps): void {
  api.get('/bank', (c) => {
    const banks: Record<string, BankInfo> = {}
    for (const bank of Object.values(deps.banks)) {
      if (bank.ready && bank.info) banks[bank.info.subject] = bankInfo(bank)
    }
    return c.json({ banks })
  })

  api.get('/bank/match', (c) => {
    const parsed = Query.safeParse({
      subject: c.req.query('subject') ?? 'xingce',
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { subject, ...scope } = parsed.data
    const bank = deps.banks[subject]
    if (!bank?.ready) return c.json({ error: 'bank_not_ready', subject }, 503)
    return c.json({ count: countCandidates(bank, scope) })
  })
}
