import type { Hono } from 'hono'
import { z } from 'zod'
import { bankInfo } from '../bankinfo'
import { computeOverview, computeStats } from '../stats'
import type { Subject } from '../../shared/types'
import type { ApiDeps } from './index'

const Query = z.object({
  subject: z.enum(['xingce', 'shenlun']).default('xingce'),
  days: z.coerce.number().int().min(0).max(365).default(30),
  /** 题目出处的年份、地区，多选用逗号外的重复参数：?years=2023&years=2024 */
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
})

/** GET /api/overview —— 首页概况；GET /api/stats?days=30 —— 统计页（days=0 表示全部） */
export function registerStats(api: Hono, deps: ApiDeps): void {
  api.get('/overview', (c) => {
    const subject = (c.req.query('subject') ?? 'xingce') as Subject
    return c.json(computeOverview(deps.db, { subject, now: Date.now() }))
  })

  api.get('/stats', (c) => {
    const parsed = Query.safeParse({
      subject: c.req.query('subject') ?? 'xingce',
      days: c.req.query('days') ?? 30,
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { subject, days, years, regions } = parsed.data
    const bank = deps.banks[subject]
    const totals = Object.fromEntries(bank?.ready ? bankInfo(bank).modules.map((m) => [m.module, m.count]) : [])
    return c.json(computeStats(deps.db, totals, { subject, days, years, regions, now: Date.now() }))
  })
}
