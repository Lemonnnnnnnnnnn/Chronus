import { parseCatalog } from './catalog'

export type ChatContent = Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>

export interface ChatMessage {
  role: 'system' | 'user'
  content: string | ChatContent
}

export type AiErrorKind = 'auth' | 'balance' | 'busy' | 'denied' | 'invalid' | 'network' | 'timeout' | 'failed'

export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, message: string, readonly code?: string) {
    super(message)
    this.name = 'AiError'
  }
}

interface UpstreamError {
  code?: unknown
  message?: unknown
}

const BAD_KEY = '接口不认这把 API Key。请检查 Key 是否填对，以及接口地址和 Key 是否配套（Coding Plan 的 Key 要配编码套餐的接口地址）'

const BY_CODE: Record<string, [AiErrorKind, string]> = {
  '401': ['auth', BAD_KEY],
  '1000': ['auth', BAD_KEY],
  '1001': ['auth', BAD_KEY],
  '1002': ['auth', BAD_KEY],
  '1003': ['auth', '这把 API Key 已过期，请到服务商的控制台重新生成一把'],
  '1004': ['auth', BAD_KEY],
  '1113': ['balance', '账户余额不足，请先充值'],
  '1301': ['invalid', '这道题的内容触发了服务商的安全策略，没有生成结果'],
  '1261': ['invalid', '题目内容太长，超出了模型的输入上限'],
  '1302': ['busy', '调用太频繁，稍等一下再试'],
  '1305': ['busy', '服务现在很忙，稍等一下再试'],
  '1308': ['busy', '调用额度到了上限，过一会再试'],
  '1310': ['busy', '调用额度到了上限，过一会再试'],
  '1220': ['denied', '这个接口没有这个模型的权限。请确认模型名写对了，而且这把 Key 能用它'],
  '1311': ['denied', '这把 Key 的套餐不包含这个模型，换一个模型或套餐试试'],
  '1211': ['failed', '服务那边没有这个模型了，请检查模型名或更新应用'],
}

const BY_STATUS: Record<number, [AiErrorKind, string]> = {
  400: ['invalid', '这个服务不接受这次请求'],
  401: ['auth', BAD_KEY],
  403: ['denied', '这把 Key 没有权限调用这个接口，请确认 Key 和接口地址是配套的'],
  429: ['busy', '调用太频繁或额度用完了，稍等一下再试'],
}

export function upstreamError(status: number, body: string): AiError {
  let parsed: UpstreamError | null = null
  try {
    parsed = (JSON.parse(body) as { error?: UpstreamError }).error ?? null
  } catch {
    // 错误正文不一定是 JSON。
  }
  const code = typeof parsed?.code === 'string' || typeof parsed?.code === 'number' ? String(parsed.code) : ''
  const [kind, message] = BY_CODE[code] ?? BY_STATUS[status] ?? ['failed', '服务那边出了点问题']
  return new AiError(kind, message, code || undefined)
}

/** OpenAI 格式的模型列表里都有哪些模型（兼容几种返回形状，去重、排序）。条目上带的参数说明见 parseCatalog */
export function parseModelList(payload: unknown): string[] {
  return parseCatalog(payload).map((m) => m.id)
}
