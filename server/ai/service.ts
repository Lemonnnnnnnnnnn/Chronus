import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z, type ZodType } from 'zod'
import { newId } from '../ids'
import type { SecretStore } from '../secrets'
import type { ReasoningEffort } from '../../shared/effort'
import { AiError, type ChatMessage } from './client'
import { generateAiText } from './sdk'
import { extractJson, parseJson } from './json'

/** AI 密钥在钥匙串里的名字 */
export const AI_KEY_NAME = 'ai.key'

export class AiNotConfiguredError extends Error {
  constructor() {
    super('还没有配置 AI 接口')
    this.name = 'AiNotConfiguredError'
  }
}

/**
 * 一个 AI 任务：提示词、模型、输出结构写在一起。
 * 结果按「任务 + 题目 + 会影响输出的事实」缓存，同一道题、同样的作答只生成一次。
 */
export interface AiTask<Input, Output> {
  /** 缓存里的任务名 */
  name: string
  /** 任务自带的模型只是备选；真正生效的是设置里配的模型 */
  model?: string
  /** 任务自带的思考深度只是备选；真正生效的是设置里配的 */
  reasoningEffort: ReasoningEffort
  /** 提示词版本：改了提示词就加一，旧缓存自动作废 */
  version: number
  /** 单次请求超时（毫秒）；思考深度较高或长文批改任务可放宽 */
  timeoutMs?: number
  /** 纯文本任务：模型直接回正文，不走 JSON 提取 */
  plain?: boolean
  build(input: Input): ChatMessage[]
  /** 模型返回的 JSON 应有的样子；纯文本任务是 z.string() */
  schema: ZodType<Output>
}

export interface AiDeps {
  db: DatabaseSync
  secrets: SecretStore
  fetchImpl: typeof fetch
  /** 完整的 chat/completions 地址；不填用默认服务（智谱） */
  endpoint?: string
  /** 手动指定的模型，覆盖各任务自带的 */
  model?: string | null
  /** null 表示这个模型不认 reasoning_effort，不发；不填（undefined）才用任务自带的 */
  reasoningEffort?: ReasoningEffort | null
}

export interface TaskResult<Output> {
  output: Output
  model: string
  /** true 表示是以前生成过、直接取出来的 */
  cached: boolean
}

/** 缓存键：任务、版本，加上所有会影响输出的事实 */
export function inputHash(task: AiTask<unknown, unknown>, parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify([task.name, task.version, ...parts])).digest('hex')
}

interface CacheRow {
  output_json: string
  model: string | null
}

/** 取缓存。存着的结构和现在要求的不一致时当作没有 */
export function getCached<Input, Output>(
  db: DatabaseSync,
  task: AiTask<Input, Output>,
  qid: string,
  hash: string,
): TaskResult<Output> | null {
  const r = db
    .prepare('SELECT output_json, model FROM ai_cache WHERE task = ? AND qid = ? AND input_hash = ? AND deleted = 0')
    .get(task.name, qid, hash) as CacheRow | undefined
  if (!r) return null
  const parsed = task.schema.safeParse(parseJson(r.output_json))
  return parsed.success ? { output: parsed.data, model: r.model ?? '', cached: true } : null
}

/** 先查缓存，没有才调模型；调完存进缓存 */
export async function runTask<Input, Output>(
  deps: AiDeps,
  task: AiTask<Input, Output>,
  key: { qid: string; hash: string },
  input: Input,
): Promise<TaskResult<Output>> {
  const hit = getCached(deps.db, task, key.qid, key.hash)
  if (hit) return hit

  const apiKey = await deps.secrets.get(AI_KEY_NAME)
  if (!apiKey) throw new AiNotConfiguredError()

  const model = deps.model || task.model
  if (!model) throw new AiError('invalid', '还没有选择模型，请到「设置 → AI 解析」里选择')
  const raw = await generateAiText(
    {
      apiKey,
      fetchImpl: deps.fetchImpl,
      endpoint: deps.endpoint ?? 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
      reasoningEffort: deps.reasoningEffort === undefined ? task.reasoningEffort : deps.reasoningEffort,
    },
    {
      model,
      messages: task.build(input),
      json: !task.plain,
      timeoutMs: task.timeoutMs,
    },
  )
  let data: Output
  if (task.plain) {
    // 纯文本任务：正文直接采用
    const text = raw.trim()
    if (!text) throw new AiError('failed', '模型没有返回内容')
    data = text as Output
  } else {
    const parsed = task.schema.safeParse(extractJson(raw))
    if (!parsed.success) throw new AiError('failed', '模型返回的内容格式不对，没有采用')
    data = parsed.data
  }

  const now = Date.now()
  deps.db
    .prepare(
      `INSERT INTO ai_cache (id, task, qid, input_hash, model, output_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (task, qid, input_hash) DO UPDATE
          SET model = excluded.model, output_json = excluded.output_json, updated_at = excluded.updated_at, deleted = 0`,
    )
    .run(newId(), task.name, key.qid, key.hash, model, JSON.stringify(data), now, now)
  return { output: data, model, cached: false }
}
