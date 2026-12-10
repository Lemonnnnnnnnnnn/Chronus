import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import type { ApiDeps } from './index'
import { registerUploads } from './uploads'

function appWith(dir: string, notified: { n: number }[] = []): Hono {
  const deps = {
    uploadsDir: dir,
    sync: { notify: () => notified.push({ n: 1 }) },
  } as unknown as ApiDeps
  const app = new Hono()
  registerUploads(app, deps)
  return app
}

test('上传图片落盘、原样读回来；不合规矩的请求被拒', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-uploads-'))
  const notified: { n: number }[] = []
  const app = appWith(dir, notified)

  const bytes = Buffer.from('%PNG-fake-image-bytes')
  const form = new FormData()
  form.append('file', new File([bytes], '截图.png', { type: 'image/png' }))
  const res = await app.request('/uploads', { method: 'POST', body: form })
  assert.equal(res.status, 200)
  const saved = (await res.json()) as { name: string; url: string }
  // 名字是服务端生成的 uuid + 扩展名，不认客户端的文件名
  assert.match(saved.name, /^[\w-]+\.png$/)
  assert.equal(saved.url, `/api/uploads/${saved.name}`)
  assert.deepEqual(readFileSync(path.join(dir, saved.name)), bytes)
  // 成功上传后招呼同步去推送
  assert.equal(notified.length, 1)

  // 读图：内容一致、缓存给满（单测里路由挂在根上；生产环境 createApi 整体挂在 /api 下）
  const get = await app.request(`/uploads/${saved.name}`)
  assert.equal(get.status, 200)
  assert.equal(Buffer.from(await get.arrayBuffer()).toString(), bytes.toString())
  assert.match(get.headers.get('cache-control') ?? '', /immutable/)

  // 拒绝：不是位图、超过大小上限、读接口里的怪名字
  const svg = new FormData()
  svg.append('file', new File(['<svg onload="1"/>'], 'x.svg', { type: 'image/svg+xml' }))
  assert.equal((await app.request('/uploads', { method: 'POST', body: svg })).status, 400)
  const big = new FormData()
  big.append('file', new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }))
  assert.equal((await app.request('/uploads', { method: 'POST', body: big })).status, 413)
  assert.equal((await app.request('/uploads/no-form')).status, 404)
  assert.equal((await app.request('/uploads/..%2Fescape.png')).status, 404)
})
