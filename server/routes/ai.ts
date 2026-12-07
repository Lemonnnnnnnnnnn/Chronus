import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { streamText, type UIMessage } from 'ai'
import { row } from '../db'
import { revealQuestion } from '../reveal'
import { AiError } from '../ai/client'
import { fetchCatalog } from '../ai/catalog'
import { effortSupport, effortToSend } from '../ai/efforts'
import { htmlToText, imageFileName } from '../ai/html'
import { createImageReader, type PngImage } from '../ai/images'
import { AiNotConfiguredError, AI_KEY_NAME, getCached, inputHash, runTask, type AiDeps, type AiTask } from '../ai/service'
import { getAiConfig, type AiConfig } from '../settings'
import { deleteMessagesAfter, getConversation, saveConversationMessage } from '../ai/conversations'
import { newId } from '../ids'
import { aiProviderOptions, createAiModel, generateAiText, toModelMessages } from '../ai/sdk'
import { XINGCE_EXPLAIN, type ExplainInput } from '../ai/tasks/xingce-explain'
import { XINGCE_ASK } from '../ai/tasks/xingce-ask'
import type { ExplainResponse, ModelEfforts, QType, ReasoningEffort } from '../../shared/types'
import type { ApiDeps } from './index'
import { findQuestion } from './questions'

/** 一道题最多附多少张图。各家服务一般允许几十张；题库里九成以上的题不超过 4 张 */
const MAX_IMAGES = 12

const Target = z.object({
  sessionId: z.string().min(1),
  qid: z.string().min(1),
})

/** POST 的请求体：force 表示不要缓存，重新生成一版 */
const Generate = Target.extend({ force: z.boolean().optional() })

const AskBody = Target.extend({
  question: z.string().trim().min(2, '问题太短了').max(500, '问题太长了（最多 500 字）'),
})

interface AttemptRow {
  chosen: string | null
  time_ms: number
  timed_out: number
}

interface ExplainContext {
  qid: string
  /** 生成解析要用的事实，不含图片 */
  facts: Omit<ExplainInput, 'images'>
  /** 题目里的图片文件名，按材料、题干、选项里出现的顺序 */
  imageNames: string[]
  hash: string
}

type Loaded = { ok: true; context: ExplainContext } | { ok: false; status: 404 | 409; body: unknown }

/**
 * 把「这道题 + 这一次作答」整理成模型的输入。
 * 只有在这台设备上答过的题才给生成解析——没答过的题不能借 AI 提前看到答案。
 * 模型名进缓存键：换了模型，同一道题的旧解析不再沿用。
 * effort 是这次实际发出去的思考深度（模型不认时是 null）。
 */
function loadContext(deps: ApiDeps, sessionId: string, qid: string, task: AiTask<unknown, unknown>, model: string, effort: ReasoningEffort | null = 'low'): Loaded {
  const attempt = row<AttemptRow>(
    deps.db,
    'SELECT chosen, time_ms, timed_out FROM attempts WHERE session_id = ? AND qid = ? AND deleted = 0',
    sessionId,
    qid,
  )
  if (!attempt) return { ok: false, status: 404, body: { error: 'not_answered' } }
  const q = findQuestion(deps, qid)
  const reveal = revealQuestion(deps.banks, qid)
  if (!q || !reveal) return { ok: false, status: 409, body: { error: 'question_missing' } }

  // 图片编号在材料、题干、选项里是连着数的：每转一段，先把这一段的编号接着上一段往后移
  const imageNames: string[] = []
  const convert = (html: string): string => {
    const { text, images } = htmlToText(html)
    const offset = imageNames.length
    for (const src of images) {
      const name = imageFileName(src)
      if (name) imageNames.push(name)
    }
    return text.replace(/\[图(\d+)\]/g, (_whole: string, n: string) => `[图${Number(n) + offset}]`)
  }

  const material = q.material ? convert(q.material) : null
  const stem = convert(q.stem)
  const options = (JSON.parse(q.options) as { key: string; html: string }[]).map((o) => ({ key: o.key, html: convert(o.html) }))
  // 官方解析里引用的图不单独附上，去掉占位
  const analysis = htmlToText(reveal.analysis).text.replace(/\[图\d+\]/g, '')
  const timedOut = !!attempt.timed_out

  return {
    ok: true,
    context: {
      qid,
      imageNames,
      facts: {
        module: q.module,
        category: q.category,
        qtype: (q.qtype as QType) ?? 'single',
        stem,
        material,
        options,
        answer: reveal.answer,
        chosen: attempt.chosen,
        timedOut,
        timeMs: attempt.time_ms,
        analysis,
      },
      // 题库换了版本（答案或解析可能改过）、换了模型或思考深度，旧解析不再沿用。
      // low 一直是不写进键的默认档，老缓存照常命中
      hash: inputHash(task, [reveal.answer, attempt.chosen, attempt.time_ms, timedOut, deps.banks.xingce.info?.version ?? '', model, ...(effort && effort !== 'low' ? [effort] : [])]),
    },
  }
}

/** 缓存里有的话直接给，不用再调模型 */
const cachedResponse = (c: Context, hit: { output: ExplainResponse['explanation']; model: string }) =>
  c.json({ explanation: hit.output, model: hit.model, cached: true } satisfies ExplainResponse)

/**
 * GET  /api/ai/explain     以前生成过的解析
 * POST /api/ai/explain     生成（有缓存就直接给）
 * POST /api/ai/chat        就这道题追问（流式）
 * POST /api/ai/ask         就这道题追问（整段返回）
 * GET  /api/ai/models      服务商的模型列表
 * GET  /api/ai/efforts     一个模型认哪几档思考深度
 * POST /api/ai/test        试一下这把 Key 和地址能不能用
 */
export function registerAi(api: Hono, deps: ApiDeps): void {
  const readImage = createImageReader((name) => deps.readImage('xingce', name))
  /** 这次请求实际发的思考深度：按「服务商 + 模型」查它认哪几档，结果在 effortSupport 里缓存 */
  const effortFor = async (cfg: AiConfig): Promise<ReasoningEffort | null> => {
    if (!cfg.model) return null
    return effortToSend(
      cfg.effort,
      await effortSupport({ baseUrl: cfg.baseUrl, model: cfg.model, apiKey: (await deps.secrets.get(AI_KEY_NAME)) ?? null, fetchImpl: deps.fetchImpl }),
    )
  }
  const ai = async (): Promise<AiDeps> => {
    const cfg = getAiConfig(deps.db)
    return { db: deps.db, secrets: deps.secrets, fetchImpl: deps.fetchImpl, endpoint: cfg.endpoint, model: cfg.model, reasoningEffort: await effortFor(cfg) }
  }

  const ChatBody = Target.extend({
    messages: z.array(z.object({
      id: z.string().min(1).max(128),
      role: z.literal('user'),
      parts: z.array(z.object({ type: z.literal('text'), text: z.string().max(500) })).min(1).max(2),
    })).length(1),
  })

  api.get('/ai/conversation', (c) => {
    const parsed = Target.safeParse({ sessionId: c.req.query('sessionId'), qid: c.req.query('qid') })
    if (!parsed.success) return c.json({ error: 'invalid_query' }, 400)
    const answered = row<{ n: number }>(deps.db,
      'SELECT 1 AS n FROM attempts WHERE session_id = ? AND qid = ? AND deleted = 0',
      parsed.data.sessionId, parsed.data.qid)
    if (!answered) return c.json({ error: 'not_answered' }, 404)
    return c.json(getConversation(deps.db, parsed.data.sessionId, parsed.data.qid))
  })

  api.post('/ai/chat', async (c) => {
    const parsed = ChatBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const { sessionId, qid, messages: rawMessages } = parsed.data
    const latest = rawMessages.at(-1)
    const question = latest?.role === 'user'
      ? latest.parts.filter((part) => part.type === 'text').map((part) => part.text ?? '').join('').trim()
      : ''
    if (!latest || latest.role !== 'user' || !question || question.length > 500) return c.json({ error: 'question_required' }, 400)

    const cfg = getAiConfig(deps.db)
    if (!cfg.model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    const effort = await effortFor(cfg)
    const loaded = loadContext(deps, sessionId, qid, XINGCE_ASK, cfg.model, effort)
    if (!loaded.ok) return c.json(loaded.body, loaded.status)
    const apiKey = await deps.secrets.get(AI_KEY_NAME)
    if (!apiKey) return c.json({ error: 'ai_not_configured' }, 403)

    const conversation = getConversation(deps.db, sessionId, qid)
    // 同一条提问被重发（同 id）：客户端在重新生成，或上次发送失败后重试；新提问则正常落库
    const resend = conversation.messages.find((message) => message.id === latest.id)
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
      const images = (await Promise.all(loaded.context.imageNames.slice(0, MAX_IMAGES).map(readImage))).filter(
        (img): img is PngImage => img !== null,
      )
      const facts = XINGCE_ASK.build({
        ...loaded.context.facts,
        question,
        images: images.map((img) => img.data),
      })
      const [system, current] = toModelMessages(facts)
      // 重新生成时只带这条提问之前的记录当历史，别把刚作废的回答发给模型
      const history = conversation.messages
        .filter((message) => message.id !== latest.id && (!resend || message.seq <= resend.seq))
        .slice(-30)
      const prompt = [...history.map(({ role, content }) => ({ role, content })), current!]
      const sdk = { apiKey, endpoint: cfg.endpoint, fetchImpl: deps.fetchImpl, reasoningEffort: effort }
      const response = streamText({
        model: createAiModel(sdk, cfg.model),
        instructions: system?.role === 'system' ? system.content : undefined,
        messages: prompt,
        maxOutputTokens: XINGCE_ASK.maxTokens ?? 4096,
        abortSignal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(90_000)]),
        maxRetries: 0,
        providerOptions: aiProviderOptions(sdk),
      })
      return response.toUIMessageStreamResponse({
        originalMessages: rawMessages as UIMessage[],
        sendReasoning: false,
        // 不指定的话响应消息没有 id，历史库里所有回答都撞同一个空串主键，第二条起存不进去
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
        },
      })
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: 'ai_not_configured' }, 403)
      if (err instanceof AiError) return c.json({ error: 'ai_failed', reason: err.kind, message: err.message, code: err.code }, 502)
      throw err
    }
  })

  api.get('/ai/explain', async (c) => {
    const parsed = Target.safeParse({ sessionId: c.req.query('sessionId'), qid: c.req.query('qid') })
    if (!parsed.success) return c.json({ error: 'invalid_query' }, 400)
    const cfg = getAiConfig(deps.db)
    const loaded = loadContext(deps, parsed.data.sessionId, parsed.data.qid, XINGCE_EXPLAIN, cfg.model ?? '', await effortFor(cfg))
    if (!loaded.ok) return c.json(loaded.body, loaded.status)
    const hit = getCached(deps.db, XINGCE_EXPLAIN, parsed.data.qid, loaded.context.hash)
    return hit ? cachedResponse(c, hit) : c.json({ error: 'not_cached' }, 404)
  })

  api.post('/ai/explain', async (c) => {
    const parsed = Generate.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const cfg = getAiConfig(deps.db)
    const effort = await effortFor(cfg)
    const loaded = loadContext(deps, parsed.data.sessionId, parsed.data.qid, XINGCE_EXPLAIN, cfg.model ?? '', effort)
    if (!loaded.ok) return c.json(loaded.body, loaded.status)
    const { context } = loaded

    if (parsed.data.force) {
      // 重新生成：先把这一条缓存作废，生成成功后会写回同一行
      deps.db
        .prepare('UPDATE ai_cache SET deleted = 1, updated_at = ? WHERE task = ? AND qid = ? AND input_hash = ? AND deleted = 0')
        .run(Date.now(), XINGCE_EXPLAIN.name, context.qid, context.hash)
    } else {
      const hit = getCached(deps.db, XINGCE_EXPLAIN, context.qid, context.hash)
      if (hit) return cachedResponse(c, hit)
    }

    // 没选模型就不生成
    if (!cfg.model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    // 真的要生成了才去读图、转格式
    const images = (await Promise.all(context.imageNames.slice(0, MAX_IMAGES).map(readImage))).filter(
      (img): img is PngImage => img !== null,
    )
    try {
      const r = await runTask(await ai(), XINGCE_EXPLAIN, { qid: context.qid, hash: context.hash }, { ...context.facts, images: images.map((img) => img.data) })
      // 解析生成一次三台设备都能用：缓存记录也要同步出去
      if (!r.cached) deps.sync.notify()
      return c.json({ explanation: r.output, model: r.model, cached: r.cached } satisfies ExplainResponse)
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: 'ai_not_configured' }, 403)
      if (err instanceof AiError) return c.json({ error: 'ai_failed', reason: err.kind, message: err.message, code: err.code }, 502)
      throw err
    }
  })

  api.post('/ai/test', async (c) => {
    const apiKey = await deps.secrets.get(AI_KEY_NAME)
    if (!apiKey) return c.json({ error: 'ai_not_configured' }, 403)
    const { baseUrl, model, effort: configured } = getAiConfig(deps.db)
    if (!model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    const effort = effortToSend(configured, await effortSupport({ baseUrl, model, apiKey, fetchImpl: deps.fetchImpl }))
    const started = Date.now()
    try {
      await generateAiText({ apiKey, fetchImpl: deps.fetchImpl, endpoint: `${baseUrl}/chat/completions`, reasoningEffort: effort }, {
        model,
        messages: [{ role: 'user', content: '请只回复两个字：收到' }],
        maxTokens: 1024,
        timeoutMs: 30_000,
      })
      return c.json({ ok: true, model, ms: Date.now() - started })
    } catch (err) {
      if (err instanceof AiError) return c.json({ ok: false, reason: err.kind, message: err.message }, 502)
      throw err
    }
  })

  // POST /api/ai/ask —— 就一道已答过的题自由提问（回答纯文本，按提问内容缓存）
  api.post('/ai/ask', async (c) => {
    const parsed = AskBody.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body', message: parsed.error.issues[0]?.message }, 400)
    const cfg = getAiConfig(deps.db)
    const model = cfg.model ?? ''
    if (!model) return c.json({ error: 'model_not_configured', message: '请先在「设置 → AI 解析」里选择模型' }, 400)
    const effort = await effortFor(cfg)
    const loaded = loadContext(deps, parsed.data.sessionId, parsed.data.qid, XINGCE_ASK, model, effort)
    if (!loaded.ok) return c.json(loaded.body, loaded.status)
    const { context } = loaded
    const question = parsed.data.question

    const hit = getCached(deps.db, XINGCE_ASK, context.qid, context.hash)
    if (hit) return c.json({ text: hit.output, model: hit.model, cached: true })

    const images = (await Promise.all(context.imageNames.slice(0, MAX_IMAGES).map(readImage))).filter(
      (img): img is PngImage => img !== null,
    )
    try {
      const r = await runTask(await ai(), XINGCE_ASK, { qid: context.qid, hash: context.hash }, { ...context.facts, question, images: images.map((img) => img.data) })
      if (!r.cached) deps.sync.notify()
      return c.json({ text: r.output, model: r.model, cached: r.cached })
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: 'ai_not_configured' }, 403)
      if (err instanceof AiError) return c.json({ error: 'ai_failed', reason: err.kind, message: err.message, code: err.code }, 502)
      throw err
    }
  })

  // GET /api/ai/models —— 拉取服务商的模型列表（OpenAI 兼容的 /models 端点）。不是每家都支持，失败就手动填
  api.get('/ai/models', async (c) => {
    const apiKey = await deps.secrets.get(AI_KEY_NAME)
    if (!apiKey) return c.json({ error: 'ai_not_configured' }, 403)
    const { baseUrl } = getAiConfig(deps.db)
    const catalog = await fetchCatalog({ baseUrl, apiKey, fetchImpl: deps.fetchImpl })
    return catalog.ok ? c.json({ models: catalog.models.map((m) => m.id) }) : c.json({ error: 'models_failed', message: catalog.message }, 502)
  })

  // GET /api/ai/efforts?model=… —— 这个模型认哪几档思考深度。先用内置规则，再用服务商模型列表里的说明，结果有缓存
  api.get('/ai/efforts', async (c) => {
    const model = (c.req.query('model') ?? '').trim()
    if (!model) return c.json({ error: 'invalid_query' }, 400)
    const { baseUrl } = getAiConfig(deps.db)
    const support = await effortSupport({
      baseUrl,
      model,
      apiKey: (await deps.secrets.get(AI_KEY_NAME)) ?? null,
      fetchImpl: deps.fetchImpl,
    })
    return c.json({ model, ...support } satisfies ModelEfforts)
  })
}
