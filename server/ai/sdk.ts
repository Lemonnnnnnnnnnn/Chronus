import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { APICallError, generateText, streamText, type ModelMessage } from 'ai'
import type { ReasoningEffort } from '../../shared/effort'
import { AiError, type ChatMessage, upstreamError } from './client'

const PROVIDER_NAME = 'chronus'

export interface SdkAiConfig {
  apiKey: string
  endpoint: string
  fetchImpl: typeof fetch
  /** 这次请求的思考深度；null 表示这个模型不认 reasoning_effort，整个字段都不发 */
  reasoningEffort: ReasoningEffort | null
}

export interface SdkTextOptions {
  model: string
  messages: ChatMessage[]
  maxTokens?: number
  timeoutMs?: number
  signal?: AbortSignal
  json?: boolean
}

export function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  return messages.map((message) => ({
    role: message.role,
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => {
            if (part.type === 'text') return part
            const dataUrl = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(part.image_url.url)
            return dataUrl
              ? { type: 'file' as const, data: Buffer.from(dataUrl[2]!, 'base64'), mediaType: dataUrl[1]! }
              : { type: 'file' as const, data: new URL(part.image_url.url), mediaType: 'image/png' }
          }),
  })) as ModelMessage[]
}

function makeProvider(config: SdkAiConfig, json = false) {
  const baseURL = config.endpoint.replace(/\/chat\/completions\/?$/, '')
  const host = new URL(baseURL).hostname
  const zhipu = host.endsWith('.bigmodel.cn')
  const openrouter = /(^|\.)openrouter\.ai$/.test(host)
  return createOpenAICompatible({
    name: PROVIDER_NAME,
    apiKey: config.apiKey,
    baseURL,
    fetch: config.fetchImpl,
    transformRequestBody: (body) => {
      const { reasoning_effort, ...rest } = body as Record<string, unknown>
      return {
        ...rest,
        // 智谱用 thinking 开关思考；选「不思考」就是关掉它
        ...(zhipu ? { thinking: { type: reasoning_effort === 'none' ? 'disabled' : 'enabled' } } : {}),
        // OpenRouter 自己的写法是 reasoning.effort；顶层的 reasoning_effort 是各家自己的叫法，不留
        ...(openrouter
          ? typeof reasoning_effort === 'string'
            ? { reasoning: { effort: reasoning_effort } }
            : {}
          : reasoning_effort === undefined
            ? {}
            : { reasoning_effort }),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }
    },
  })
}

function providerOptions(config: SdkAiConfig) {
  // 不发的时候连 reasoningEffort 这个选项都不给：给了 null，SDK 会原样发出 "reasoning_effort": null
  return { [PROVIDER_NAME]: config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {} }
}

export function createAiModel(config: SdkAiConfig, model: string, json = false) {
  return makeProvider(config, json).chatModel(model)
}

export const aiProviderOptions = providerOptions

function toAiError(error: unknown, timeoutSignal: AbortSignal): AiError {
  if (error instanceof AiError) return error
  if (error instanceof APICallError) {
    if (error.responseBody) return upstreamError(error.statusCode ?? 500, error.responseBody)
    const kind = error.statusCode === 401 ? 'auth' : error.statusCode === 429 ? 'busy' : 'failed'
    const message = error.message || 'AI 服务请求失败'
    return new AiError(kind, message, undefined)
  }
  if (timeoutSignal.aborted) return new AiError('timeout', '等待模型响应超时')
  if (error instanceof TypeError) return new AiError('network', '连接不上 AI 服务，请检查网络和接口地址')
  return new AiError('failed', error instanceof Error ? error.message : 'AI 服务请求失败')
}

export async function* streamAiText(config: SdkAiConfig, options: SdkTextOptions): AsyncGenerator<string> {
  const { signal, timeout } = requestSignal(options)
  try {
    const result = streamText({
      model: createAiModel(config, options.model, options.json),
      instructions: options.messages.filter((message) => message.role === 'system').map((message) => String(message.content)).join('\n') || undefined,
      messages: toModelMessages(options.messages.filter((message) => message.role !== 'system')),
      maxOutputTokens: options.maxTokens ?? 4096,
      abortSignal: signal,
      maxRetries: 0,
      providerOptions: providerOptions(config),
    })
    for await (const delta of result.textStream) yield delta
  } catch (error) {
    if (options.signal?.aborted) return
    throw toAiError(error, timeout)
  }
}

function requestSignal(config: SdkTextOptions): { signal: AbortSignal; timeout: AbortSignal } {
  const timeout = AbortSignal.timeout(config.timeoutMs ?? 90_000)
  return { signal: config.signal ? AbortSignal.any([config.signal, timeout]) : timeout, timeout }
}

export async function generateAiText(config: SdkAiConfig, options: SdkTextOptions): Promise<string> {
  const { signal, timeout } = requestSignal(options)
  try {
    const result = await generateText({
      model: createAiModel(config, options.model, options.json),
      instructions: options.messages.filter((message) => message.role === 'system').map((message) => String(message.content)).join('\n') || undefined,
      messages: toModelMessages(options.messages.filter((message) => message.role !== 'system')),
      maxOutputTokens: options.maxTokens ?? 4096,
      abortSignal: signal,
      maxRetries: 0,
      providerOptions: providerOptions(config),
    })
    if (result.finishReason === 'content-filter') throw new AiError('invalid', '内容触发了服务商的安全策略，没有生成结果')
    if (result.finishReason === 'length') throw new AiError('failed', '模型的输出被截断了，没有采用')
    if (!result.text.trim()) throw new AiError('failed', '服务没有返回内容')
    return result.text
  } catch (error) {
    throw toAiError(error, timeout)
  }
}
