import type { Hono } from 'hono'
import { z } from 'zod'
import { bankInfo, papersInfo } from '../bankinfo'
import { questionStatus } from '../book'
import { countCandidates, poolSize } from '../selection'
import { allTags, normalizeTags, setTagRetired } from '../tags'
import { HIDDEN_QTYPES, type BankInfo, type BankManageInfo, type PaperInfo, type Subject } from '../../shared/types'
import type { ApiDeps } from './index'

const Query = z.object({
  subject: z.enum(['xingce', 'shenlun']).default('xingce'),
  // 同一个参数写多次表示多选：?modules=判断推理&modules=资料分析
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  qtypes: z.array(z.enum(['single', 'multi', 'judge'])).optional(),
})

const SetRetiredTag = z.object({
  tag: z.string().min(1).max(200),
  retired: z.boolean(),
  subject: z.enum(['xingce', 'shenlun']).default('xingce'),
})

/** 组装题库管理页所需的完整视图（概况 + 停练标签影响题数 + 标签列表） */
function buildManageInfo(deps: ApiDeps, subject: Subject): BankManageInfo {
  const bank = deps.banks[subject]
  const status = questionStatus(deps.db, subject)
  const retiredSet = status.retiredTags ?? new Set<string>()
  const retiredQids = new Set<string>()
  if (retiredSet.size > 0) {
    for (const [qid, tagSet] of status.tags) {
      for (const t of retiredSet) {
        if (tagSet.has(t)) {
          retiredQids.add(qid)
          break
        }
      }
    }
  }

  // 与题库对齐：只统计当前题库里实际可作答（非坏题、非隐藏题型）的受影响题数
  let retiredByTagsCount = retiredQids.size
  let bankSummary: BankManageInfo['bank'] = null
  let pool: BankManageInfo['pool'] = null
  if (bank?.ready && bank.info) {
    const info = bankInfo(bank)
    bankSummary = {
      version: info.version,
      questions: info.questions,
      modules: info.modules.map((m) => m.module),
    }
    pool = poolSize(bank, status, {})
    if (retiredQids.size > 0) {
      const qidList = [...retiredQids]
      const hidden = HIDDEN_QTYPES.map(() => '?').join(',')
      let valid = 0
      for (let i = 0; i < qidList.length; i += 500) {
        const part = qidList.slice(i, i + 500)
        const r = bank.query<{ n: number }>(
          `SELECT COUNT(*) AS n FROM questions WHERE broken = 0 AND qtype NOT IN (${hidden}) AND qid IN (${part.map(() => '?').join(',')})`,
          ...HIDDEN_QTYPES,
          ...part,
        )[0]
        valid += Number(r?.n ?? 0)
      }
      retiredByTagsCount = valid
    }
  }

  return {
    subject,
    bank: bankSummary,
    pool,
    retiredQuestions: status.retired.size,
    retiredByTagsCount,
    retiredTags: [...retiredSet].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    tags: allTags(deps.db, undefined, subject),
  }
}

/**
 * GET /api/bank               首页选题要用的题库概览
 * GET /api/papers             题库里的整套真题列表（新的在前、题多的在前）
 * GET /api/bank/match         某个范围里的题数，以及其中练习池里还有多少题能出（没做过的、习题本里的）
 * GET /api/bank/manage        题库管理页概览与按标签停练状态
 * PUT /api/bank/retired-tags  切换某个标签的「不再练习」状态（随 app_settings 同步）
 */
export function registerBank(api: Hono, deps: ApiDeps): void {
  api.get('/bank', (c) => {
    const banks: Record<string, BankInfo> = {}
    for (const bank of Object.values(deps.banks)) {
      if (bank.ready && bank.info) banks[bank.info.subject] = bankInfo(bank)
    }
    return c.json({ banks })
  })

  api.get('/papers', (c) => {
    const bank = deps.banks.xingce
    if (!bank?.ready) return c.json({ papers: [] } satisfies { papers: PaperInfo[] })
    return c.json({ papers: papersInfo(bank) } satisfies { papers: PaperInfo[] })
  })

  api.get('/bank/match', (c) => {
    const parsed = Query.safeParse({
      subject: c.req.query('subject') ?? 'xingce',
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      qtypes: c.req.queries('qtypes'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    const { subject, ...scope } = parsed.data
    const bank = deps.banks[subject]
    if (!bank?.ready) return c.json({ error: 'bank_not_ready', subject }, 503)
    return c.json({ count: countCandidates(bank, scope), pool: poolSize(bank, questionStatus(deps.db, subject), scope) })
  })

  api.get('/bank/manage', (c) => {
    const subject: Subject = c.req.query('subject') === 'shenlun' ? 'shenlun' : 'xingce'
    return c.json(buildManageInfo(deps, subject))
  })

  api.put('/bank/retired-tags', async (c) => {
    const parsed = SetRetiredTag.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', details: parsed.error.issues }, 400)
    const [tag] = normalizeTags([parsed.data.tag])
    if (!tag) return c.json({ error: 'invalid_body' }, 400)
    const r = setTagRetired(deps.db, tag, parsed.data.retired, parsed.data.subject)
    if (r.changed) deps.sync.notify()
    return c.json(buildManageInfo(deps, parsed.data.subject))
  })
}
