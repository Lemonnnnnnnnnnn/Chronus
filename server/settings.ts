import { z } from 'zod'
import { effortSupport } from './ai/efforts'
import { AI_KEY_NAME } from './ai/service'
import { isEffort, nearestEffort, type ReasoningEffort } from '../shared/effort'
import { row } from './db'
import type { ApiDeps } from './routes'

/**
 * AI 的配置分两处：
 *   密钥在系统钥匙串（secrets），接口地址和模型在本地库 app_settings（不是秘密）。
 *   app_settings 随做题记录一起同步，换一台设备地址和模型不用重填；密钥不同步，还是要填一次。
 *
 * 接口是 OpenAI 兼容的（智谱、DeepSeek 等都行）：存一个基地址，各服务自己的默认值见设置页的快捷项。
 */

export const DEFAULT_AI_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4'

const SaveKey = z.object({
  key: z
    .string()
    .trim()
    .min(16, 'Key 看起来不完整')
    .max(256, 'Key 太长了')
    .regex(/^[\w.-]+$/, 'Key 里只能有字母、数字和 . _ -'),
})

const SaveConfig = z.object({
  /** 不填或空字符串表示重置成默认地址 */
  baseUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => {
      if (!v) return true
      try {
        const u = new URL(v)
        return (u.protocol === 'https:' || u.protocol === 'http:') && !u.search && !u.hash && !/\s/.test(v)
      } catch {
        return false
      }
    }, '接口地址要写成 http(s)://… 的形式'),
  /** 空字符串表示清除手动指定的模型 */
  model: z
    .string()
    .trim()
    .max(80)
    .refine((v) => !v || /^[\w.:-]+$/.test(v), '模型名里只能有字母、数字和 . : - _')
    .optional(),
  effort: z.custom<ReasoningEffort>((v) => isEffort(v), '思考深度的取值不对').default('low'),
  /** 申论专用模型；不传表示不动，空字符串表示跟随通用模型 */
  shenlunModel: z
    .string()
    .trim()
    .max(80)
    .refine((v) => !v || /^[\w.:-]+$/.test(v), '申论模型名里只能有字母、数字和 . : - _')
    .optional(),
  shenlunEffort: z.custom<ReasoningEffort>((v) => isEffort(v), '申论思考深度的取值不对').optional(),
})

/** 保存设置接口的请求体：密钥只在真填了的时候保存，方便只改地址或模型 */
export const SaveAiBody = z.object({
  key: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
})

/** 某个本地设置；没存过返回 null */
const setting = (db: ApiDeps['db'], key: string): string | null =>
  (row<{ value: string }>(db, 'SELECT value FROM app_settings WHERE key = ?', key) ?? null)?.value ?? null

const setSetting = (db: ApiDeps['db'], key: string, value: string): void => {
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at, deleted) VALUES (?, ?, ?, 0)').run(
    key,
    value,
    Date.now(),
  )
}

export interface AiConfig {
  baseUrl: string
  model: string | null
  effort: ReasoningEffort
  /** 申论专用模型（null 表示跟随通用 model） */
  shenlunModel: string | null
  /** 申论专用思考深度（仅在 shenlunModel 非空时生效） */
  shenlunEffort: ReasoningEffort
  /** 完整的 chat/completions 地址，AI 客户端直接用 */
  endpoint: string
}

/** 读出当前生效的 AI 配置（没配过就给默认值），路由和 AI 客户端共用 */
export function getAiConfig(db: ApiDeps['db']): AiConfig {
  const baseUrl = (setting(db, 'ai.baseUrl') || DEFAULT_AI_BASE_URL).replace(/\/+$/, '')
  const stored = setting(db, 'ai.effort')
  const storedShenlunEffort = setting(db, 'ai.shenlun.effort')
  return {
    baseUrl,
    model: setting(db, 'ai.model') || null,
    effort: stored && isEffort(stored) ? stored : 'low',
    shenlunModel: setting(db, 'ai.shenlun.model') || null,
    shenlunEffort: storedShenlunEffort && isEffort(storedShenlunEffort) ? storedShenlunEffort : 'low',
    endpoint: `${baseUrl}/chat/completions`,
  }
}

/** 读出申论实际生效的 AI 配置：配置了申论专用模型时用专用模型+深度，否则跟随通用配置 */
export function getShenlunAiConfig(db: ApiDeps['db']): Pick<AiConfig, 'baseUrl' | 'endpoint' | 'model' | 'effort'> {
  const cfg = getAiConfig(db)
  if (cfg.shenlunModel) {
    return {
      baseUrl: cfg.baseUrl,
      endpoint: cfg.endpoint,
      model: cfg.shenlunModel,
      effort: cfg.shenlunEffort,
    }
  }
  return {
    baseUrl: cfg.baseUrl,
    endpoint: cfg.endpoint,
    model: cfg.model,
    effort: cfg.effort,
  }
}

/** PUT /api/settings/ai 的实际动作：校验、写库、写钥匙串，返回保存后的 AI 设置 */
export async function applyAiConfig(deps: ApiDeps, body: unknown): Promise<{ ok: true } | { ok: false; error: string; message: string }> {
  const config = SaveConfig.safeParse(body)
  if (!config.success) return { ok: false, error: 'invalid_config', message: config.error.issues[0]?.message ?? '配置不对' }
  const key = SaveAiBody.safeParse(body).data?.key?.trim() ?? ''
  if (key) {
    const parsed = SaveKey.safeParse({ key })
    if (!parsed.success) return { ok: false, error: 'invalid_key', message: parsed.error.issues[0]?.message ?? 'Key 不对' }
    await deps.secrets.set(AI_KEY_NAME, parsed.data.key)
  }

  const baseUrl = config.data.baseUrl || DEFAULT_AI_BASE_URL
  const model = config.data.model || ''
  let effort = config.data.effort
  if (model) {
    // 换了模型之后，原来选的档位它可能不认：换成最接近的一档。
    // 不能调思考深度的模型原样留着，换回别的模型时还用得上（发请求时会跳过）；认不出这个型号时也不替用户改
    const support = await effortSupport({
      baseUrl,
      model,
      apiKey: (await deps.secrets.get(AI_KEY_NAME)) ?? null,
      fetchImpl: deps.fetchImpl,
    })
    if (support.source !== 'unknown' && support.efforts.length) effort = nearestEffort(effort, support.efforts)!
  }

  setSetting(deps.db, 'ai.baseUrl', baseUrl)
  setSetting(deps.db, 'ai.model', model)
  setSetting(deps.db, 'ai.effort', effort)

  // 申论独立模型/深度：仅当调用方传入时更新，保持未传旧客户端的同步记录精简
  if (config.data.shenlunModel !== undefined || config.data.shenlunEffort !== undefined) {
    const prev = getAiConfig(deps.db)
    const shenlunModel = config.data.shenlunModel !== undefined ? config.data.shenlunModel : (prev.shenlunModel ?? '')
    let shenlunEffort = config.data.shenlunEffort ?? prev.shenlunEffort
    if (shenlunModel) {
      const support = await effortSupport({
        baseUrl,
        model: shenlunModel,
        apiKey: (await deps.secrets.get(AI_KEY_NAME)) ?? null,
        fetchImpl: deps.fetchImpl,
      })
      if (support.source !== 'unknown' && support.efforts.length) {
        shenlunEffort = nearestEffort(shenlunEffort, support.efforts)!
      }
    }
    if (config.data.shenlunModel !== undefined) setSetting(deps.db, 'ai.shenlun.model', shenlunModel)
    if (config.data.shenlunEffort !== undefined || shenlunModel) setSetting(deps.db, 'ai.shenlun.effort', shenlunEffort)
  }

  return { ok: true }
}
