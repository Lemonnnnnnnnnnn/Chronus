import type { Hono } from 'hono'
import { streamText, type UIMessage } from 'ai'
import { z } from 'zod'
import { AiError } from '../ai/client'
import { deleteMessagesAfter, getConversation, saveConversationMessage } from '../ai/conversations'
import { effortSupport, effortToSend } from '../ai/efforts'
import { htmlToText } from '../ai/html'
import { aiProviderOptions, createAiModel, toModelMessages } from '../ai/sdk'
import { AI_KEY_NAME, AiNotConfiguredError, getCached, inputHash, runTask, type AiDeps } from '../ai/service'
import { SHENLUN_ASK } from '../ai/tasks/shenlun-ask'
import { SHENLUN_GRADE, type ShenlunGradeInput } from '../ai/tasks/shenlun-grade'
import { newId } from '../ids'
import { getShenlunAiConfig, type AiConfig } from '../settings'
import {
  activeRubricsForModule,
  computeShenlunStats,
  createMaterialCategory,
  createRefAnswer,
  createRubric,
  createStudyMaterial,
  deleteMaterialCategory,
  deleteRefAnswer,
  deleteRubric,
  deleteShenlunAttempt,
  deleteStudyMaterial,
  getShenlunAttempt,
  getShenlunPaperDetail,
  getShenlunQuestionDetail,
  listMaterialCategories,
  listRefAnswers,
  listRubrics,
  listShenlunAttempts,
  listShenlunPapers,
  listShenlunQuestions,
  listShenlunStarred,
  listStudyMaterials,
  renameMaterialCategory,
  saveShenlunGradeToAttempt,
  shenlunBankInfo,
  submitShenlunAttempt,
  updateRefAnswer,
  updateRubric,
  updateStudyMaterial,
} from '../shenlun'
import {
  SHENLUN_MODULES,
  type ReasoningEffort,
  type ShenlunGradeBasis,
  type ShenlunGradeRecord,
  type ShenlunGradeResponse,
  type ShenlunRubricScope,
} from '../../shared/types'
import type { ApiDeps } from './index'

const RubricScopeSchema = z.enum(['global', ...SHENLUN_MODULES] as [ShenlunRubricScope, ...ShenlunRubricScope[]])

const PaperListQuery = z.object({
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  paperTypes: z.array(z.string()).optional(),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

const QuestionListQuery = z.object({
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  paperTypes: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  starredOnly: z.boolean().optional(),
  status: z.enum(['all', 'unanswered', 'answered']).default('all'),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
})

const StarredListQuery = z.object({
  modules: z.array(z.string()).optional(),
  categories: z.array(z.string()).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
})

const RefAnswerCreate = z.object({
  source: z.string().max(80).optional(),
  content: z.string().trim().min(1, '参考答案内容不能为空').max(40_000),
})

const RefAnswerPatch = z
  .object({
    source: z.string().max(80).optional(),
    content: z.string().trim().min(1, '参考答案内容不能为空').max(40_000).optional(),
  })
  .refine((v) => v.source !== undefined || v.content !== undefined, '至少要修改一项')

const CategoryBody = z.object({
  name: z.string().trim().min(1, '分类名不能为空').max(60),
})

const StudyMaterialCreate = z.object({
  category: z.string().max(60).optional(),
  title: z.string().trim().min(1, '素材标题不能为空').max(200),
  content: z.string().max(100_000).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
})

const StudyMaterialPatch = z
  .object({
    category: z.string().max(60).optional(),
    title: z.string().trim().min(1, '素材标题不能为空').max(200).optional(),
    content: z.string().max(100_000).optional(),
    tags: z.array(z.string().max(40)).max(20).optional(),
  })
  .refine(
    (v) => v.category !== undefined || v.title !== undefined || v.content !== undefined || v.tags !== undefined,
    '至少要修改一项',
  )

const RubricCreate = z.object({
  scope: RubricScopeSchema.default('global'),
  title: z.string().trim().min(1, '准则标题不能为空').max(120),
  content: z.string().trim().min(1, '准则内容不能为空').max(4_000),
  enabled: z.boolean().optional(),
})

const RubricPatch = z
  .object({
    scope: RubricScopeSchema.optional(),
    title: z.string().trim().min(1, '准则标题不能为空').max(120).optional(),
    content: z.string().trim().min(1, '准则内容不能为空').max(4_000).optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (v) => v.scope !== undefined || v.title !== undefined || v.content !== undefined || v.enabled !== undefined,
    '至少要修改一项',
  )

const SubmitAttemptBody = z.object({
  qid: z.string().min(1),
  answerText: z.string().trim().min(1, '作答内容不能为空').max(30_000),
  timeMs: z.number().int().min(0).max(24 * 3600 * 1000).default(0),
})

const AttemptListQuery = z.object({
  qid: z.string().optional(),
  modules: z.array(z.string()).optional(),
  years: z.array(z.coerce.number().int()).optional(),
  regions: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

const GradeBody = z.object({
  attemptId: z.string().min(1),
  questionNote: z.string().max(1000).optional(),
  allowWithoutRef: z.boolean().optional(),
  force: z.boolean().optional(),
})

const ChatBody = z.object({
  attemptId: z.string().min(1),
  messages: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        role: z.literal('user'),
        parts: z.array(z.object({ type: z.literal('text'), text: z.string().max(1000) })).min(1).max(2),
      }),
    )
    .length(1),
})

/** 组装申论批改与追问共用的完整上下文与缓存键 */
function buildGradeContext(
  deps: ApiDeps,
  attemptId: string,
  opts: { questionNote?: string; allowWithoutRef?: boolean; model: string; effort: ReasoningEffort | null },
):
  | { ok: true; input: ShenlunGradeInput; basis: ShenlunGradeBasis; hash: string; attempt: NonNullable<ReturnType<typeof getShenlunAttempt>> }
  | { ok: false; status: 404 | 422 | 503; body: Record<string, unknown> } {
  const bank = deps.banks.shenlun
  if (!bank?.ready) return { ok: false, status: 503, body: { error: 'bank_not_ready', subject: 'shenlun' } }

  const attempt = getShenlunAttempt(deps.db, bank, attemptId)
  if (!attempt) return { ok: false, status: 404, body: { error: 'attempt_not_found' } }

  const detail = getShenlunQuestionDetail(bank, deps.db, attempt.qid)
  if (!detail) return { ok: false, status: 404, body: { error: 'question_missing' } }

  // 给定材料选择：小题优先只带关联材料；文章写作或未标注关联材料时带全卷材料
  const useAllMaterials = detail.module === '文章写作' || detail.materialRefs.length === 0
  const selectedMaterials = useAllMaterials
    ? detail.materials
    : detail.materials.filter((m) => detail.materialRefs.includes(m.seq))
  const effectiveMaterials = selectedMaterials.length ? selectedMaterials : detail.materials

  const bankRefAnswer = htmlToText(detail.refAnswerHtml).text.trim()
  const bankAnalysis = htmlToText(detail.analysisHtml).text.replace(/\[图\d+\]/g, '').trim()
  const userRefAnswers = listRefAnswers(deps.db, attempt.qid).map((r) => ({ source: r.source, content: r.content }))
  const hasBankRef = bankRefAnswer.length > 0
  const hasAnyRef = hasBankRef || userRefAnswers.length > 0

  if (!hasAnyRef && !opts.allowWithoutRef) {
    return {
      ok: false,
      status: 422,
      body: {
        error: 'no_reference_answer',
        message: '本题既没有题库参考答案，也还没有补充参考答案。建议先补充参考答案，或选择「仅基于材料试评」（低置信度）。',
      },
    }
  }

  const rubrics = activeRubricsForModule(deps.db, detail.module).map((r) => ({
    scope: r.scope,
    title: r.title,
    content: r.content,
  }))
  const questionNote = (opts.questionNote ?? '').trim()

  const input: ShenlunGradeInput = {
    paper: detail.paper,
    module: detail.module,
    category: detail.category,
    score: detail.score,
    wordLimit: detail.wordLimit,
    wordLimitText: detail.wordLimitText,
    stem: htmlToText(detail.stemHtml).text,
    requirements: detail.requirements,
    materials: effectiveMaterials.map((m) => ({ title: m.title, text: htmlToText(m.bodyHtml).text })),
    bankRefAnswer,
    bankAnalysis,
    userRefAnswers,
    materialOnly: !hasAnyRef,
    rubrics,
    questionNote,
    answerText: attempt.answerText,
    wordCount: attempt.wordCount,
  }

  const basis: ShenlunGradeBasis = {
    hasBankRef,
    userRefCount: userRefAnswers.length,
    refMode: hasAnyRef ? 'with_ref' : 'material_only',
    rubricCount: rubrics.length,
    hasQuestionNote: questionNote.length > 0,
    materialScope: useAllMaterials || effectiveMaterials.length === detail.materials.length ? 'all' : 'referenced',
  }

  // input_hash 纳入作答内容 + 参考答案 + 用户补充参考答案 + 评分准则 + 本题补充说明 + 试评模式 + 题库版本 + 模型 + effort
  const hash = inputHash(SHENLUN_GRADE, [
    attempt.answerText,
    bankRefAnswer,
    bankAnalysis,
    userRefAnswers,
    rubrics,
    questionNote,
    !hasAnyRef,
    bank.info?.version ?? '',
    opts.model,
    ...(opts.effort && opts.effort !== 'low' ? [opts.effort] : []),
  ])

  return { ok: true, input, basis, hash, attempt }
}

/**
 * 申论全部 HTTP 接口：/api/shenlun/*
 */
export function registerShenlun(api: Hono, deps: ApiDeps): void {
  const effortFor = async (cfg: Pick<AiConfig, 'baseUrl' | 'model' | 'effort'>): Promise<ReasoningEffort | null> => {
    if (!cfg.model) return null
    return effortToSend(
      cfg.effort,
      await effortSupport({
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        apiKey: (await deps.secrets.get(AI_KEY_NAME)) ?? null,
        fetchImpl: deps.fetchImpl,
      }),
    )
  }

  const aiDeps = async (): Promise<AiDeps> => {
    const cfg = getShenlunAiConfig(deps.db)
    return {
      db: deps.db,
      secrets: deps.secrets,
      fetchImpl: deps.fetchImpl,
      endpoint: cfg.endpoint,
      model: cfg.model,
      reasoningEffort: await effortFor(cfg),
    }
  }

  // ---------- 1. 题库浏览 ----------

  api.get('/shenlun/bank', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ ready: false, bank: null })
    return c.json({ ready: true, bank: shenlunBankInfo(bank) })
  })

  api.get('/shenlun/papers', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ papers: [], total: 0 })
    const parsed = PaperListQuery.safeParse({
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      paperTypes: c.req.queries('paperTypes'),
      q: c.req.query('q'),
      limit: c.req.query('limit') ?? 50,
      offset: c.req.query('offset') ?? 0,
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    return c.json(listShenlunPapers(bank, deps.db, parsed.data))
  })

  api.get('/shenlun/papers/:id', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ error: 'bank_not_ready', subject: 'shenlun' }, 503)
    const detail = getShenlunPaperDetail(bank, deps.db, c.req.param('id'))
    return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
  })

  api.get('/shenlun/questions', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ questions: [], total: 0 })
    const parsed = QuestionListQuery.safeParse({
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      paperTypes: c.req.queries('paperTypes'),
      tags: c.req.queries('tags'),
      starredOnly: c.req.query('starredOnly') === '1' || c.req.query('starredOnly') === 'true',
      status: c.req.query('status') ?? 'all',
      q: c.req.query('q'),
      limit: c.req.query('limit') ?? 30,
      offset: c.req.query('offset') ?? 0,
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    return c.json(listShenlunQuestions(bank, deps.db, parsed.data))
  })

  api.get('/shenlun/questions/:qid', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ error: 'bank_not_ready', subject: 'shenlun' }, 503)
    const detail = getShenlunQuestionDetail(bank, deps.db, c.req.param('qid'))
    return detail ? c.json(detail) : c.json({ error: 'not_found' }, 404)
  })

  api.get('/shenlun/starred', (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) {
      return c.json({ totalAll: 0, total: 0, byModule: [], questions: [], facets: { years: [], regions: [], tags: [] } })
    }
    const parsed = StarredListQuery.safeParse({
      modules: c.req.queries('modules'),
      categories: c.req.queries('categories'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      tags: c.req.queries('tags'),
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    return c.json(listShenlunStarred(bank, deps.db, parsed.data))
  })

  // ---------- 2. 单题补充参考答案 ----------

  api.get('/shenlun/questions/:qid/refs', (c) => {
    return c.json({ refs: listRefAnswers(deps.db, c.req.param('qid')) })
  })

  api.post('/shenlun/questions/:qid/refs', async (c) => {
    const parsed = RefAnswerCreate.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const ref = createRefAnswer(deps.db, { qid: c.req.param('qid'), ...parsed.data })
    deps.sync.notify()
    return c.json({ ref }, 201)
  })

  api.put('/shenlun/refs/:id', async (c) => {
    const parsed = RefAnswerPatch.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const ref = updateRefAnswer(deps.db, c.req.param('id'), parsed.data)
    if (!ref) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ref })
  })

  api.delete('/shenlun/refs/:id', (c) => {
    if (!deleteRefAnswer(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })

  // ---------- 3. 个人自定义 Markdown 素材库 & 分类 ----------

  api.get('/shenlun/material-categories', (c) => {
    return c.json({ categories: listMaterialCategories(deps.db) })
  })

  api.post('/shenlun/material-categories', async (c) => {
    const parsed = CategoryBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const category = createMaterialCategory(deps.db, parsed.data.name)
    deps.sync.notify()
    return c.json({ category }, 201)
  })

  api.put('/shenlun/material-categories/:id', async (c) => {
    const parsed = CategoryBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const category = renameMaterialCategory(deps.db, c.req.param('id'), parsed.data.name)
    if (!category) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ category })
  })

  api.delete('/shenlun/material-categories/:id', (c) => {
    if (!deleteMaterialCategory(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })

  api.get('/shenlun/materials', (c) => {
    const category = c.req.query('category')
    const tag = c.req.query('tag')
    const q = c.req.query('q')
    return c.json({ materials: listStudyMaterials(deps.db, { category, tag, q }) })
  })

  api.post('/shenlun/materials', async (c) => {
    const parsed = StudyMaterialCreate.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const material = createStudyMaterial(deps.db, parsed.data)
    deps.sync.notify()
    return c.json({ material }, 201)
  })

  api.put('/shenlun/materials/:id', async (c) => {
    const parsed = StudyMaterialPatch.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const material = updateStudyMaterial(deps.db, c.req.param('id'), parsed.data)
    if (!material) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ material })
  })

  api.delete('/shenlun/materials/:id', (c) => {
    if (!deleteStudyMaterial(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })

  // ---------- 4. 可选评分准则 ----------

  api.get('/shenlun/rubrics', (c) => {
    return c.json({ rubrics: listRubrics(deps.db) })
  })

  api.post('/shenlun/rubrics', async (c) => {
    const parsed = RubricCreate.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const rubric = createRubric(deps.db, parsed.data)
    deps.sync.notify()
    return c.json({ rubric }, 201)
  })

  api.put('/shenlun/rubrics/:id', async (c) => {
    const parsed = RubricPatch.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const rubric = updateRubric(deps.db, c.req.param('id'), parsed.data)
    if (!rubric) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ rubric })
  })

  api.delete('/shenlun/rubrics/:id', (c) => {
    if (!deleteRubric(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })

  // ---------- 5. 作答提交、历史记录与统计 ----------

  api.post('/shenlun/attempts', async (c) => {
    const bank = deps.banks.shenlun
    if (!bank?.ready) return c.json({ error: 'bank_not_ready', subject: 'shenlun' }, 503)
    const parsed = SubmitAttemptBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const attempt = submitShenlunAttempt(deps.db, bank, parsed.data)
    if (!attempt) return c.json({ error: 'question_missing' }, 404)
    deps.sync.notify()
    return c.json({ attempt }, 201)
  })

  api.get('/shenlun/attempts', (c) => {
    const parsed = AttemptListQuery.safeParse({
      qid: c.req.query('qid'),
      modules: c.req.queries('modules'),
      years: c.req.queries('years'),
      regions: c.req.queries('regions'),
      tags: c.req.queries('tags'),
      limit: c.req.query('limit') ?? 50,
      offset: c.req.query('offset') ?? 0,
    })
    if (!parsed.success) return c.json({ error: 'invalid_query', details: parsed.error.issues }, 400)
    return c.json(listShenlunAttempts(deps.db, deps.banks.shenlun, parsed.data))
  })

  api.get('/shenlun/attempts/:id', (c) => {
    const attempt = getShenlunAttempt(deps.db, deps.banks.shenlun, c.req.param('id'))
    return attempt ? c.json({ attempt }) : c.json({ error: 'not_found' }, 404)
  })

  api.delete('/shenlun/attempts/:id', (c) => {
    if (!deleteShenlunAttempt(deps.db, c.req.param('id'))) return c.json({ error: 'not_found' }, 404)
    deps.sync.notify()
    return c.json({ ok: true })
  })

  api.get('/shenlun/stats', (c) => {
    return c.json(computeShenlunStats(deps.db, deps.banks.shenlun))
  })

  // ---------- 6. 申论 AI 批改与多轮追问 ----------

  api.post('/shenlun/ai/grade', async (c) => {
    const parsed = GradeBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const cfg = getShenlunAiConfig(deps.db)
    if (!cfg.model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    const effort = await effortFor(cfg)
    const ctx = buildGradeContext(deps, parsed.data.attemptId, {
      questionNote: parsed.data.questionNote,
      allowWithoutRef: parsed.data.allowWithoutRef,
      model: cfg.model,
      effort,
    })
    if (!ctx.ok) return c.json(ctx.body, ctx.status)

    if (parsed.data.force) {
      deps.db
        .prepare('UPDATE ai_cache SET deleted = 1, updated_at = ? WHERE task = ? AND qid = ? AND input_hash = ? AND deleted = 0')
        .run(Date.now(), SHENLUN_GRADE.name, ctx.attempt.qid, ctx.hash)
    }

    try {
      const hit = parsed.data.force ? null : getCached(deps.db, SHENLUN_GRADE, ctx.attempt.qid, ctx.hash)
      const result = hit ?? (await runTask(await aiDeps(), SHENLUN_GRADE, { qid: ctx.attempt.qid, hash: ctx.hash }, ctx.input))

      // 估算分严守满分上限，防止模型偶发溢出
      const maxScore = ctx.input.score
      const est = result.output.estimatedScore
      const clampedEst =
        est === null ? null : maxScore !== null ? Math.min(Math.max(est, 0), maxScore) : est

      const record: ShenlunGradeRecord = {
        grade: { ...result.output, estimatedScore: clampedEst },
        model: result.model,
        basis: ctx.basis,
        gradedAt: Date.now(),
        ...(ctx.input.questionNote ? { questionNote: ctx.input.questionNote } : {}),
      }
      const updated = saveShenlunGradeToAttempt(deps.db, deps.banks.shenlun, ctx.attempt.id, record)
      if (!updated) return c.json({ error: 'attempt_not_found' }, 404)
      deps.sync.notify()
      return c.json({ record, cached: result.cached, attempt: updated } satisfies ShenlunGradeResponse)
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: 'ai_not_configured' }, 403)
      if (err instanceof AiError) return c.json({ error: 'ai_failed', reason: err.kind, message: err.message, code: err.code }, 502)
      throw err
    }
  })

  api.get('/shenlun/ai/conversation', (c) => {
    const attemptId = c.req.query('attemptId')
    if (!attemptId) return c.json({ error: 'invalid_query' }, 400)
    const attempt = getShenlunAttempt(deps.db, deps.banks.shenlun, attemptId)
    if (!attempt) return c.json({ error: 'attempt_not_found' }, 404)
    return c.json(getConversation(deps.db, attempt.sessionId, attempt.qid))
  })

  api.post('/shenlun/ai/chat', async (c) => {
    const parsed = ChatBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const { attemptId, messages: rawMessages } = parsed.data
    const latest = rawMessages.at(-1)
    const question =
      latest?.role === 'user'
        ? latest.parts
            .filter((p) => p.type === 'text')
            .map((p) => p.text ?? '')
            .join('')
            .trim()
        : ''
    if (!latest || !question || question.length > 1000) return c.json({ error: 'question_required' }, 400)

    const cfg = getShenlunAiConfig(deps.db)
    if (!cfg.model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    const apiKey = await deps.secrets.get(AI_KEY_NAME)
    if (!apiKey) return c.json({ error: 'ai_not_configured' }, 403)

    const effort = await effortFor(cfg)
    // 追问允许在无参考答案的题上直接问材料与作答思路
    const ctx = buildGradeContext(deps, attemptId, {
      questionNote: undefined,
      allowWithoutRef: true,
      model: cfg.model,
      effort,
    })
    if (!ctx.ok) return c.json(ctx.body, ctx.status)

    const conversation = getConversation(deps.db, ctx.attempt.sessionId, ctx.attempt.qid)
    const resend = conversation.messages.find((m) => m.id === latest.id)
    if (resend) {
      deleteMessagesAfter(deps.db, conversation.id, resend.seq)
    } else {
      saveConversationMessage(deps.db, conversation.id, {
        id: latest.id,
        role: 'user',
        content: question,
        createdAt: Date.now(),
      })
    }

    try {
      const facts = SHENLUN_ASK.build({
        ...ctx.input,
        grade: ctx.attempt.grade?.grade ?? null,
        question,
      })
      const [system, current] = toModelMessages(facts)
      const history = conversation.messages
        .filter((m) => m.id !== latest.id && (!resend || m.seq <= resend.seq))
        .slice(-30)
      const prompt = [...history.map(({ role, content }) => ({ role, content })), current!]
      const sdk = { apiKey, endpoint: cfg.endpoint, fetchImpl: deps.fetchImpl, reasoningEffort: effort }
      const response = streamText({
        model: createAiModel(sdk, cfg.model),
        instructions: system?.role === 'system' ? system.content : undefined,
        messages: prompt,
        abortSignal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90_000)]),
        maxRetries: 0,
        providerOptions: aiProviderOptions(sdk),
      })
      return response.toUIMessageStreamResponse({
        originalMessages: rawMessages as UIMessage[],
        sendReasoning: false,
        generateMessageId: () => newId(),
        onError: () => 'AI 回复失败，请检查服务配置后重试',
        onEnd: ({ responseMessage: assistant, isAborted }) => {
          if (isAborted) return
          const content = assistant.parts
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
          if (!content) return
          saveConversationMessage(deps.db, conversation.id, {
            id: assistant.id,
            role: 'assistant',
            content,
            createdAt: Date.now(),
          })
          deps.sync.notify()
        },
      })
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: 'ai_not_configured' }, 403)
      if (err instanceof AiError) return c.json({ error: 'ai_failed', reason: err.kind, message: err.message, code: err.code }, 502)
      throw err
    }
  })
}
