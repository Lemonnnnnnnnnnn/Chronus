import type { Hono } from 'hono'
import { AI_KEY_NAME } from '../ai/service'
import type { AiSettings, SettingsInfo } from '../../shared/types'
import { applyAiConfig, getAiConfig } from '../settings'
import type { ApiDeps } from './index'

/** GET /api/settings、PUT /api/settings/ai、DELETE /api/settings/ai-key —— 密钥只回「存没存、末四位」 */
export function registerSettings(api: Hono, deps: ApiDeps): void {
  const ai = async (): Promise<AiSettings> => {
    const key = await deps.secrets.get(AI_KEY_NAME)
    const cfg = getAiConfig(deps.db)
    return {
      configured: !!key,
      hint: key ? `····${key.slice(-4)}` : null,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      effort: cfg.effort,
      shenlunModel: cfg.shenlunModel,
      shenlunEffort: cfg.shenlunEffort,
    }
  }

  api.get('/settings', async (c) => {
    const info: SettingsInfo = { ai: await ai() }
    return c.json(info)
  })

  api.put('/settings/ai', async (c) => {
    const r = await applyAiConfig(deps, await c.req.json().catch(() => ({})))
    if (!r.ok) return c.json({ error: r.error, message: r.message }, 400)
    // 配置跟着记录走：保存完让同步尽快把它带去别的设备
    deps.sync.notify()
    return c.json({ ai: await ai() })
  })

  api.delete('/settings/ai-key', async (c) => {
    await deps.secrets.delete(AI_KEY_NAME)
    return c.json({ ai: await ai() })
  })
}
