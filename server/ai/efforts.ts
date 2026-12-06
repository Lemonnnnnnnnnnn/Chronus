import { GENERIC_EFFORTS, nearestEffort, type ReasoningEffort } from '../../shared/effort'
import { fetchCatalog } from './catalog'

/**
 * 一个模型认哪几档思考深度（reasoning_effort）。
 *
 * OpenAI 兼容接口没有「问模型支持哪些取值」的标准做法，所以分三步：
 *   1. 内置规则——按服务商的域名和型号，对着各家的文档写死的（2026-12 核对，出处见每条规则）
 *   2. 服务商自己的说明——OpenRouter、xAI 会在模型列表的每个模型上写支持的参数，从那里读
 *   3. 都没有——按通用的三档给，并在界面上说明没能确认
 * 查到的结果按「服务商 + 模型」缓存：规则查到的一直有效，其余的隔一阵再确认一次。
 */

export type EffortSource = 'known' | 'provider' | 'unknown'

export interface EffortSupport {
  /** 由浅到深。空数组表示这个模型不能调思考深度（有的只有开 / 关开关，有的根本不思考） */
  efforts: ReasoningEffort[]
  source: EffortSource
}

const hostOf = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * 智谱。reasoning_effort 只有 GLM-5.2 及以上的型号认，其余型号只有 thinking 开关。
 * https://docs.bigmodel.cn/cn/guide/capabilities/thinking
 */
function zhipuEfforts(model: string): ReasoningEffort[] | null {
  const m = /^glm-(\d+)(?:\.(\d+))?/.exec(model)
  if (!m) return []
  const major = Number(m[1])
  const minor = Number(m[2] ?? 0)
  // GLM-4.x、GLM-5、GLM-5.1：不到 5.2，只有 thinking 开关
  if (major < 5 || (major === 5 && minor < 2)) return []
  // 5.2 把 OpenAI 的叫法都接了（多数是别名）；5.3、5.4 只认这三档，别的取值会报错
  if (major === 5 && minor === 2) return ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  if (major === 5) return ['low', 'high', 'max']
  // 比 5.4 还新的：文档还没见过，不硬猜
  return null
}

/**
 * OpenAI。取值随型号变，发错了直接 400：
 * https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning
 */
function openaiEfforts(model: string): ReasoningEffort[] | null {
  if (/^gpt-5-pro/.test(model)) return ['high']
  if (/^gpt-5\./.test(model)) {
    // gpt-5.1 起多了 none（默认就是 none）；5.4 起多了 xhigh。max 只在 Responses 接口里有，这里走的是 chat/completions
    return Number(/^gpt-5\.(\d+)/.exec(model)?.[1] ?? 0) >= 4
      ? ['none', 'low', 'medium', 'high', 'xhigh']
      : ['none', 'low', 'medium', 'high']
  }
  if (/^gpt-5/.test(model)) return ['minimal', 'low', 'medium', 'high']
  if (/^o1-(mini|preview)/.test(model)) return []
  if (/^o[134](-|$)/.test(model)) return ['low', 'medium', 'high']
  // gpt-4 这些不思考的型号，和没见过的新型号，这里分不清：交给下一步
  return null
}

/** 内置规则。查不到（这个服务商或型号没写过）返回 null */
export function effortsFromRules(baseUrl: string, model: string): ReasoningEffort[] | null {
  const host = hostOf(baseUrl)
  const id = model.toLowerCase()
  if (/(^|\.)bigmodel\.cn$/.test(host)) return zhipuEfforts(id)
  // DeepSeek 的思考 effort 就是 low / high / max，默认 high：https://api-docs.deepseek.com/guides/thinking_mode
  if (/(^|\.)deepseek\.com$/.test(host)) return /^deepseek-/.test(id) ? ['low', 'high', 'max'] : null
  if (/(^|\.)openai\.com$/.test(host)) return openaiEfforts(id)
  // Kimi：只有 k3.1-pro 认 reasoning_effort，K2 系列是 thinking 开关
  if (/(^|\.)moonshot\.(cn|ai)$/.test(host)) return /^kimi-k3\.1-pro/.test(id) ? ['low', 'high', 'max'] : /^kimi-/.test(id) ? [] : null
  // xAI 的模型列表里带每个型号的取值，读得到就用读到的；读不到时按文档里通用的三档
  if (/(^|\.)x\.ai$/.test(host)) return /^grok-/.test(id) ? ['low', 'medium', 'high'] : null
  return null
}

/** 模型列表里带着参数说明的服务商。别家的列表里没有这些，不去问 */
const DISCOVERY = /(^|\.)(openrouter\.ai|x\.ai)$/

interface SupportDeps {
  baseUrl: string
  model: string
  /** 没有密钥就不去问服务商，只用内置规则 */
  apiKey: string | null
  fetchImpl: typeof fetch
}

const TTL_MS = 10 * 60_000
const cache = new Map<string, { at: number; support: EffortSupport }>()

/** 一个模型认哪几档思考深度。见文件开头的三步 */
export async function effortSupport(deps: SupportDeps): Promise<EffortSupport> {
  const model = deps.model.trim()
  const key = `${deps.baseUrl}|${model}`
  const hit = cache.get(key)
  if (hit && (hit.support.source === 'known' || Date.now() - hit.at < TTL_MS)) return hit.support

  let fromProvider: ReasoningEffort[] | null = null
  if (model && deps.apiKey && DISCOVERY.test(hostOf(deps.baseUrl))) {
    const catalog = await fetchCatalog({ baseUrl: deps.baseUrl, apiKey: deps.apiKey, fetchImpl: deps.fetchImpl })
    fromProvider = catalog.ok ? (catalog.models.find((m) => m.id === model)?.efforts ?? null) : null
  }
  const rules = effortsFromRules(deps.baseUrl, model)
  const support: EffortSupport = fromProvider
    ? { efforts: fromProvider, source: 'provider' }
    : rules
      ? { efforts: rules, source: 'known' }
      : { efforts: [...GENERIC_EFFORTS], source: 'unknown' }
  cache.set(key, { at: Date.now(), support })
  return support
}

/**
 * 这次请求实际发的思考深度：
 * 模型认的档位明确时只发它认的（选的那档它不认，就发最接近的一档）；不能调的模型不发；认不出来时照用户选的发。
 */
export function effortToSend(effort: ReasoningEffort, support: EffortSupport): ReasoningEffort | null {
  return support.source === 'unknown' ? effort : nearestEffort(effort, support.efforts)
}
