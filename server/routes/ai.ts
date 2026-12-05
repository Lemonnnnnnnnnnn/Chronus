import type { Context, Hono } from 'hono'
import { z } from 'zod'
import { row } from '../db'
import { revealQuestion } from '../reveal'
import { AiError, createAiClient } from '../ai/client'
import { htmlToText, imageFileName } from '../ai/html'
import { createImageReader, type PngImage } from '../ai/images'
import { AiNotConfiguredError, ZHIPU_KEY_NAME, getCached, inputHash, runTask, type AiDeps } from '../ai/service'
import { XINGCE_EXPLAIN, type ExplainInput } from '../ai/tasks/xingce-explain'
import type { ExplainResponse, QType } from '../../shared/types'
import type { ApiDeps } from './index'
import { findQuestion } from './questions'

/** 一道题最多附多少张图。智谱允许 50 张；题库里九成以上的题不超过 4 张 */
const MAX_IMAGES = 12

const Target = z.object({
  sessionId: z.string().min(1),
  qid: z.string().min(1),
})

/** POST 的请求体：force 表示不要缓存，重新生成一版 */
const Generate = Target.extend({ force: z.boolean().optional() })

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
 */
function loadContext(deps: ApiDeps, sessionId: string, qid: string): Loaded {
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
      // 题库换了版本（答案或解析可能改过），旧解析不再沿用
      hash: inputHash(XINGCE_EXPLAIN, [reveal.answer, attempt.chosen, attempt.time_ms, timedOut, deps.banks.xingce.info?.version ?? '']),
    },
  }
}

/** 缓存里有的话直接给，不用再调模型 */
const cachedResponse = (c: Context, hit: { output: ExplainResponse['explanation']; model: string }) =>
  c.json({ explanation: hit.output, model: hit.model, cached: true } satisfies ExplainResponse)

/** GET /api/ai/explain —— 以前生成过的解析；POST /api/ai/explain —— 生成（有缓存就直接给）；POST /api/ai/test —— 试一下 Key 能不能用 */
export function registerAi(api: Hono, deps: ApiDeps): void {
  const readImage = createImageReader((name) => deps.readImage('xingce', name))
  const ai = (): AiDeps => ({ db: deps.db, secrets: deps.secrets, fetchImpl: deps.fetchImpl })

  api.get('/ai/explain', (c) => {
    const parsed = Target.safeParse({ sessionId: c.req.query('sessionId'), qid: c.req.query('qid') })
    if (!parsed.success) return c.json({ error: 'invalid_query' }, 400)
    const loaded = loadContext(deps, parsed.data.sessionId, parsed.data.qid)
    if (!loaded.ok) return c.json(loaded.body, loaded.status)
    const hit = getCached(deps.db, XINGCE_EXPLAIN, parsed.data.qid, loaded.context.hash)
    return hit ? cachedResponse(c, hit) : c.json({ error: 'not_cached' }, 404)
  })

  api.post('/ai/explain', async (c) => {
    const parsed = Generate.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    const loaded = loadContext(deps, parsed.data.sessionId, parsed.data.qid)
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

    // 真的要生成了才去读图、转格式
    const images = (await Promise.all(context.imageNames.slice(0, MAX_IMAGES).map(readImage))).filter(
      (img): img is PngImage => img !== null,
    )
    try {
      const r = await runTask(ai(), XINGCE_EXPLAIN, { qid: context.qid, hash: context.hash }, { ...context.facts, images: images.map((img) => img.data) })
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
    const apiKey = await deps.secrets.get(ZHIPU_KEY_NAME)
    if (!apiKey) return c.json({ error: 'ai_not_configured' }, 403)
    const started = Date.now()
    try {
      await createAiClient({ apiKey, fetchImpl: deps.fetchImpl }).complete({
        model: XINGCE_EXPLAIN.model,
        messages: [{ role: 'user', content: '请只回复两个字：收到' }],
        maxTokens: 1024,
        timeoutMs: 30_000,
      })
      return c.json({ ok: true, model: XINGCE_EXPLAIN.model, ms: Date.now() - started })
    } catch (err) {
      if (err instanceof AiError) return c.json({ ok: false, reason: err.kind, message: err.message }, 502)
      throw err
    }
  })
}
