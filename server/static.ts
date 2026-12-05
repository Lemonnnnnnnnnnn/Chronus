import { createReadStream, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

export function contentType(file: string): string {
  return types[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** 从 root 目录读一个文件并转成响应；路径越界或不存在时返回 null。 */
export function serveFile(root: string, rel: string, opts?: { immutable?: boolean }): Response | null {
  const base = path.resolve(root)
  const file = path.resolve(base, rel)
  if (file !== base && !file.startsWith(base + path.sep)) return null
  if (!existsSync(file) || !statSync(file).isFile()) return null

  const headers = new Headers({ 'Content-Type': contentType(file) })
  headers.set('Cache-Control', opts?.immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream
  return new Response(body, { headers })
}
