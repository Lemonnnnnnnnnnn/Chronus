import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ZodType } from 'zod'
import { newId } from '../ids'
import type { SecretStore } from '../secrets'
import { AiError, createAiClient, type ChatMessage } from './client'
import { extractJson, parseJson } from './json'

/** 智谱 API Key 在钥匙串里的名字 */
export const ZHIPU_KEY_NAME = 'zhipu.apiKey'

export class AiNotConfiguredError extends Error {
  constructor() {
    super('还没有配置智谱 API Key')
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
  model: string
  reasoningEffort: 'low' | 'high' | 'max'
  /** 提示词版本：改了提示词就加一，旧缓存自动作废 */
  version: number
  maxTokens?: number
  build(input: Input): ChatMessage[]
  /** 模型返回的 JSON 应有的样子 */
  schema: ZodType<Output>
}

export interface AiDeps {
  db: DatabaseSync
  secrets: SecretStore
  fetchImpl: typeof fetch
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
  return parsed.success ? { output: parsed.data, model: r.model ?? task.model, cached: true } : null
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

  const apiKey = await deps.secrets.get(ZHIPU_KEY_NAME)
  if (!apiKey) throw new AiNotConfiguredError()

  const client = createAiClient({ apiKey, fetchImpl: deps.fetchImpl })
  const raw = await client.complete({
    model: task.model,
    messages: task.build(input),
    json: true,
    reasoningEffort: task.reasoningEffort,
    maxTokens: task.maxTokens,
  })
  const parsed = task.schema.safeParse(extractJson(raw))
  if (!parsed.success) throw new AiError('failed', '模型返回的内容格式不对，没有采用')

  const now = Date.now()
  deps.db
    .prepare(
      `INSERT INTO ai_cache (id, task, qid, input_hash, model, output_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (task, qid, input_hash) DO UPDATE
          SET model = excluded.model, output_json = excluded.output_json, updated_at = excluded.updated_at, deleted = 0`,
    )
    .run(newId(), task.name, key.qid, key.hash, task.model, JSON.stringify(parsed.data), now, now)
  return { output: parsed.data, model: task.model, cached: false }
}
