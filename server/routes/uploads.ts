import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import { isUploadName, newId } from '../ids'
import { serveFile } from '../static'
import type { ApiDeps } from './index'

/**
 * 笔记图片：粘贴/上传本地图片，存进 data/uploads/，随同步进私有仓库。
 * markdown 里写的是站内相对路径（/api/uploads/<名字>），跟着笔记文本同步到哪台设备都能解析；
 * 渲染时才补上接口地址和令牌（img 标签带不了请求头，见 src/lib/api.ts 的 imgUrl）。
 */

/** 笔记图片上限：前端已压成 webp，截图一般几十到几百 KB；给没压成的大图留足余量 */
const MAX_BYTES = 5 * 1024 * 1024

/** mime → 扩展名。只收真正的位图；svg 能夹脚本，不收 */
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export function registerUploads(api: Hono, deps: ApiDeps): void {
  api.post('/uploads', async (c) => {
    const body = await c.req.parseBody().catch(() => null)
    const file = body?.file
    if (!(file instanceof File)) return c.json({ error: 'invalid_body' }, 400)
    const ext = EXT[file.type]
    if (!ext) return c.json({ error: 'unsupported_type' }, 400)
    if (file.size > MAX_BYTES) return c.json({ error: 'too_large' }, 413)
    // 名字在服务端生成：不信任客户端的文件名
    const name = `${newId()}.${ext}`
    mkdirSync(deps.uploadsDir, { recursive: true })
    writeFileSync(path.join(deps.uploadsDir, name), Buffer.from(await file.arrayBuffer()))
    // 图已经本地可见、内容不变，推送交给下一趟同步（防抖 8 秒）
    deps.sync.notify()
    return c.json({ name, url: `/api/uploads/${name}` })
  })

  api.get('/uploads/:name', (c) => {
    const name = c.req.param('name')
    if (!isUploadName(name)) return c.notFound()
    // 内容永不变，缓存给满；令牌校验在外层 /api/* 中间件（也接受 ?t=）
    return serveFile(deps.uploadsDir, name, { immutable: true }) ?? c.notFound()
  })
}
