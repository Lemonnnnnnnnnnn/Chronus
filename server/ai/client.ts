/**
 * 智谱对话接口的最小客户端（OpenAI 兼容协议，非流式）。
 * 接口事实（2026-12，docs.bigmodel.cn）：
 *   POST https://open.bigmodel.cn/api/paas/v4/chat/completions   Authorization: Bearer <API Key>
 *   thinking.type 默认 enabled；GLM-5.4 / 5.3 / 5.3-Flash 不能关闭，思考深度用 reasoning_effort（low / high / max）
 *   response_format.type = json_object：按 JSON 返回，结构写在提示词里，接口不替你校验
 *   图片：messages[].content 里的 image_url，可以放 Base64 Data URL；只支持 jpg / png / jpeg，单张 5MB 以内
 */

export type ChatContent = Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>

export interface ChatMessage {
  role: 'system' | 'user'
  content: string | ChatContent
}

/** 错误的种类：界面按它决定说什么、能不能重试 */
export type AiErrorKind = 'auth' | 'balance' | 'busy' | 'denied' | 'invalid' | 'network' | 'timeout' | 'failed'

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    /** 智谱返回的业务错误码 */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'AiError'
  }
}

export interface CompleteOptions {
  model: string
  messages: ChatMessage[]
  /** 要 JSON 对象。调用方自己负责校验结构 */
  json?: boolean
  /** 思考深度。GLM-5.x 只认 low / high / max */
  reasoningEffort?: 'low' | 'high' | 'max'
  maxTokens?: number
  timeoutMs?: number
}

export interface AiClient {
  /** 返回助手消息里的正文 */
  complete(opts: CompleteOptions): Promise<string>
}

export const ZHIPU_CHAT_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions'

interface UpstreamError {
  code?: unknown
  message?: unknown
}

// 业务错误码 → 错误种类和给用户看的话。没列到的按 HTTP 状态归类
const BAD_KEY = '智谱不认这把 API Key，请检查是否填对（要用智谱开放平台的标准 API Key，不能用 Coding Plan 的 Key）'

const BY_CODE: Record<string, [AiErrorKind, string]> = {
  // Key 不对时智谱实际返回的是 code "401"
  '401': ['auth', BAD_KEY],
  '1000': ['auth', BAD_KEY],
  '1001': ['auth', BAD_KEY],
  '1002': ['auth', BAD_KEY],
  '1003': ['auth', '这把 API Key 已过期，请到智谱开放平台重新生成一把'],
  '1004': ['auth', BAD_KEY],
  '1113': ['balance', '智谱账户余额不足，请先到智谱开放平台充值'],
  '1301': ['invalid', '这道题的内容触发了智谱的安全策略，没有生成结果'],
  '1261': ['invalid', '题目内容太长，超出了模型的输入上限'],
  '1302': ['busy', '智谱那边的调用太频繁，稍等一下再试'],
  '1305': ['busy', '智谱那边现在很忙，稍等一下再试'],
  '1308': ['busy', '这把 API Key 的用量到了上限，过一会再试'],
  '1310': ['busy', '这把 API Key 的用量到了上限，过一会再试'],
  '1220': ['denied', '这把 API Key 没有这个模型的权限（要用智谱开放平台的标准 API Key，不能用 Coding Plan 的 Key）'],
  '1311': ['denied', '这把 API Key 所属的套餐不包含这个模型（要用智谱开放平台的标准 API Key，不能用 Coding Plan 的 Key）'],
  '1211': ['failed', '智谱那边没有这个模型了，请更新应用'],
}

const BY_STATUS: Record<number, [AiErrorKind, string]> = {
  400: ['invalid', '智谱不接受这次请求'],
  401: ['auth', BAD_KEY],
  403: ['denied', '这把 API Key 没有权限，请确认用的是智谱开放平台的标准 API Key'],
  429: ['busy', '智谱那边的调用太频繁或额度用完了，稍等一下再试'],
}

function upstreamError(status: number, body: string): AiError {
  let parsed: UpstreamError | null = null
  try {
    parsed = (JSON.parse(body) as { error?: UpstreamError }).error ?? null
  } catch {
    /* 不是 JSON 就只看状态码 */
  }
  const code = typeof parsed?.code === 'string' || typeof parsed?.code === 'number' ? String(parsed.code) : ''
  const [kind, message] = BY_CODE[code] ?? BY_STATUS[status] ?? ['failed', '智谱服务出了点问题']
  return new AiError(kind, message, code || undefined)
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
}

export function createAiClient(deps: { apiKey: string; fetchImpl: typeof fetch; endpoint?: string }): AiClient {
  const endpoint = deps.endpoint ?? ZHIPU_CHAT_URL

  return {
    async complete(opts: CompleteOptions): Promise<string> {
      const timeoutMs = opts.timeoutMs ?? 90_000
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await deps.fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${deps.apiKey}` },
          body: JSON.stringify({
            model: opts.model,
            messages: opts.messages,
            stream: false,
            max_tokens: opts.maxTokens ?? 4096,
            thinking: { type: 'enabled' },
            reasoning_effort: opts.reasoningEffort ?? 'low',
            ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
          }),
          signal: controller.signal,
        })
        const text = await res.text()
        if (!res.ok) throw upstreamError(res.status, text)

        let data: { choices?: { finish_reason?: string | null; message?: { content?: unknown } }[] }
        try {
          data = JSON.parse(text) as typeof data
        } catch {
          throw new AiError('failed', '智谱返回的内容看不懂')
        }
        const choice = data.choices?.[0]
        if (choice?.finish_reason === 'sensitive') throw new AiError('invalid', '内容触发了智谱的安全策略，没有生成结果')
        // 输出长度到了上限，后面的内容被截掉了：留着半截不如不要
        if (choice?.finish_reason === 'length') throw new AiError('failed', '模型的输出被截断了，没有采用')
        const content = choice?.message?.content
        if (typeof content !== 'string' || !content.trim()) throw new AiError('failed', '智谱没有返回内容')
        return content
      } catch (err) {
        if (err instanceof AiError) throw err
        if (isAbort(err)) throw new AiError('timeout', `智谱在 ${Math.round(timeoutMs / 1000)} 秒内没有返回`)
        const detail = err instanceof Error && err.message ? `：${err.message}` : ''
        throw new AiError('network', `连接不上智谱，请检查网络${detail}`)
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
