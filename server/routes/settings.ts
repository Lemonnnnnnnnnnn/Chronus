import type { Hono } from 'hono'
import { z } from 'zod'
import { ZHIPU_KEY_NAME } from '../ai/service'
import type { AiSettings, SettingsInfo } from '../../shared/types'
import type { ApiDeps } from './index'

// 智谱 API Key 的形态：字母、数字、点、下划线、短横线
const SaveKey = z.object({
  key: z
    .string()
    .trim()
    .min(16, 'Key 看起来不完整')
    .max(256, 'Key 太长了')
    .regex(/^[\w.-]+$/, 'Key 里只能有字母、数字和 . _ -'),
})

/** GET /api/settings、PUT|DELETE /api/settings/ai-key —— 密钥存在系统钥匙串里，接口只回「存没存、末四位」 */
export function registerSettings(api: Hono, deps: ApiDeps): void {
  const ai = async (): Promise<AiSettings> => {
    const key = await deps.secrets.get(ZHIPU_KEY_NAME)
    return { configured: !!key, hint: key ? `····${key.slice(-4)}` : null }
  }

  api.get('/settings', async (c) => {
    const info: SettingsInfo = { ai: await ai() }
    return c.json(info)
  })

  api.put('/settings/ai-key', async (c) => {
    const parsed = SaveKey.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_key', message: parsed.error.issues[0]?.message }, 400)
    await deps.secrets.set(ZHIPU_KEY_NAME, parsed.data.key)
    return c.json({ ai: await ai() })
  })

  api.delete('/settings/ai-key', async (c) => {
    await deps.secrets.delete(ZHIPU_KEY_NAME)
    return c.json({ ai: await ai() })
  })
}
