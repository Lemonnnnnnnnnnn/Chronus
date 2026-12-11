import type { Hono } from 'hono'
import { z } from 'zod'
import type { SyncService } from '../sync/service'
import { SyncNotConfiguredError } from '../sync/engine'
import { GitHubError } from '../sync/github'
import type { ApiDeps } from './index'
import { setGitHubProxy } from '../sync/proxy'

/** 访问令牌的形态：细粒度令牌以 github_pat_ 开头，字母数字和下划线；经典令牌以 ghp_ 开头 */
const SaveToken = z.object({
  token: z
    .string()
    .trim()
    .min(20, '令牌看起来不完整')
    .max(255, '令牌太长了')
    .regex(/^[\w-]+$/, '令牌里只能有字母、数字、下划线和短横线'),
})

const Install = z.object({ subject: z.enum(['xingce', 'shenlun']) })

/**
 * GET    /api/sync/status          配置情况、上次同步、待推送数、题库版本和下载进度
 * PUT    /api/sync/token           保存令牌（先验证），随即同步一次
 * DELETE /api/sync/token           清除令牌
 * PUT    /api/sync/proxy           保存 GitHub 代理地址（空串改回直连）
 * POST   /api/sync/run             立即同步
 * POST   /api/sync/bank/install    下载安装题库（后台进行，进度看 status）
 */
export function registerSync(api: Hono, deps: ApiDeps): void {
  const sync = (): SyncService => deps.sync

  api.get('/sync/status', (c) => c.json(sync().status()))

  api.put('/sync/token', async (c) => {
    const parsed = SaveToken.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_token', message: parsed.error.issues[0]?.message }, 400)
    try {
      return c.json(await sync().saveToken(parsed.data.token))
    } catch (err) {
      if (err instanceof GitHubError) return c.json({ error: 'github_rejected', message: err.message }, 502)
      throw err
    }
  })

  api.delete('/sync/token', async (c) => c.json(await sync().clearToken()))

  api.put('/sync/proxy', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { url?: unknown }
    const url = typeof body.url === 'string' ? body.url : ''
    if (url.length > 300) return c.json({ error: 'invalid_proxy', message: '代理地址太长了' }, 400)
    if (!setGitHubProxy(deps.db, url)) {
      return c.json({ error: 'invalid_proxy', message: '代理地址要写成 http(s)://… 的形式，例如 http://127.0.0.1:7890' }, 400)
    }
    return c.json(sync().status())
  })

  api.post('/sync/run', async (c) => {
    try {
      const report = await sync().run()
      return c.json({ report, sync: sync().status() })
    } catch (err) {
      if (err instanceof SyncNotConfiguredError) return c.json({ error: 'sync_not_configured' }, 403)
      if (err instanceof GitHubError) return c.json({ error: 'sync_failed', message: err.message, sync: sync().status() }, 502)
      throw err
    }
  })

  api.post('/sync/bank/install', async (c) => {
    const parsed = Install.safeParse(await c.req.json().catch(() => ({})))
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400)
    // 清单里没有这个科目、或者已经有任务在跑
    if (!sync().startBankInstall(parsed.data.subject)) return c.json({ error: 'install_unavailable', sync: sync().status() }, 409)
    return c.json({ sync: sync().status() })
  })
}
