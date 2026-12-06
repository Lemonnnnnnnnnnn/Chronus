import { toEfforts, type ReasoningEffort } from '../../shared/effort'

/**
 * 服务商的模型列表（OpenAI 兼容的 GET /models）。
 * 多数服务商只给模型名；个别（OpenRouter、xAI）会在每个模型上说明支持哪些参数，思考深度的档位就从那里读。
 * 没有哪家提供了「查模型支持哪些参数」的标准做法，所以这里读不到的不硬猜。
 */

export interface CatalogModel {
  id: string
  /** 模型列表里写明的思考深度档位；没写的是 null */
  efforts: ReasoningEffort[] | null
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * 从模型列表的一个条目里读思考深度的档位。认得几种写法：
 *   supported_parameters 里有 reasoning / reasoning_effort，档位在 reasoning.supported_efforts（OpenRouter）
 *   条目上直接给 reasoning_effort 的取值数组（xAI）
 * 明确列了支持的参数、里面却没有 reasoning 的，是「不能调思考深度」的模型，返回空数组。
 */
function effortsOfEntry(entry: Record<string, unknown>): ReasoningEffort[] | null {
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters.map(String) : []
  const reasoning = isRecord(entry.reasoning) ? entry.reasoning : null
  if (params.length) {
    if (!params.some((p) => p === 'reasoning' || p === 'reasoning_effort')) return []
    return toEfforts(reasoning?.supported_efforts) ?? toEfforts(entry.supported_efforts)
  }
  return toEfforts(entry.reasoning_effort) ?? toEfforts(reasoning?.effort) ?? toEfforts(entry.reasoning_efforts)
}

/** OpenAI 格式的模型列表：兼容 { data: [{ id }] } 和直接返回数组的服务；去重、按名字排序 */
export function parseCatalog(payload: unknown): CatalogModel[] {
  const items = Array.isArray(payload) ? payload : isRecord(payload) ? payload.data : null
  if (!Array.isArray(items)) return []
  const byId = new Map<string, CatalogModel>()
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.trim()) byId.set(item, { id: item, efforts: null })
      continue
    }
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id : typeof item.model === 'string' ? item.model : null
    if (!id?.trim() || byId.has(id)) continue
    byId.set(id, { id, efforts: effortsOfEntry(item) })
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export type CatalogResult = { ok: true; models: CatalogModel[] } | { ok: false; message: string }

interface CatalogDeps {
  baseUrl: string
  apiKey: string
  fetchImpl: typeof fetch
}

const TTL_MS = 10 * 60_000
const TIMEOUT_MS = 15_000
const cache = new Map<string, { at: number; models: CatalogModel[] }>()

/** 拉一次模型列表。十分钟内同一个服务商不再重复问；拉不到的原因写成给用户看的一句话 */
export async function fetchCatalog(deps: CatalogDeps): Promise<CatalogResult> {
  const hit = cache.get(deps.baseUrl)
  if (hit && Date.now() - hit.at < TTL_MS) return { ok: true, models: hit.models }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await deps.fetchImpl(`${deps.baseUrl}/models`, {
      headers: { authorization: `Bearer ${deps.apiKey}` },
      signal: controller.signal,
    })
    const text = await res.text()
    if (!res.ok) {
      let detail = ''
      try {
        const parsed = JSON.parse(text) as { message?: unknown; error?: { message?: unknown } }
        const m = parsed.message ?? parsed.error?.message
        if (typeof m === 'string') detail = `：${m}`
      } catch {}
      return { ok: false, message: `服务没有给出模型列表（HTTP ${res.status}${detail}），可以手动填模型名` }
    }
    const models = parseCatalog(JSON.parse(text))
    if (!models.length) return { ok: false, message: '服务的模型列表是空的，可以手动填模型名' }
    cache.set(deps.baseUrl, { at: Date.now(), models })
    return { ok: true, models }
  } catch (err) {
    const reason = controller.signal.aborted ? `${TIMEOUT_MS / 1000} 秒内没有响应` : err instanceof Error ? err.message : String(err)
    return { ok: false, message: `拿不到模型列表（${reason}），可以手动填模型名` }
  } finally {
    clearTimeout(timer)
  }
}
