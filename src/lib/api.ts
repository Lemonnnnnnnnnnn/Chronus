import type { Bootstrap } from '../bridge'

let cached: Promise<Bootstrap> | null = null
let current: Bootstrap | null = null

/** 取得接口地址和令牌：Electron 里问主进程要，浏览器开发模式下走同源代理。 */
export function bootstrap(): Promise<Bootstrap> {
  cached ??= (async () => {
    current = window.Chronus
      ? await window.Chronus.bootstrap()
      : { baseUrl: '', token: null, platform: 'browser', version: 'dev' }
    return current
  })()
  return cached
}

/**
 * 题库图片的完整地址。图片标签带不了请求头，令牌放在 ?t=。
 * 界面渲染开始前 bootstrap 已经完成；没完成说明调用时机不对，直接报错。
 */
export function imgUrl(path: string): string {
  if (!current) throw new Error('imgUrl called before bootstrap')
  const url = current.baseUrl + path
  return current.token ? `${url}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(current.token)}` : url
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(typeof body === 'object' && body && 'error' in body ? String((body as { error: unknown }).error) : `HTTP ${status}`)
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const b = await bootstrap()
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (b.token) headers['x-chronus-token'] = b.token
  const res = await fetch(b.baseUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const parsed: unknown = text ? JSON.parse(text) : null
  if (!res.ok) throw new ApiError(res.status, parsed)
  return parsed as T
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const b = await bootstrap()
  const headers = new Headers(init.headers)
  if (b.token) headers.set('x-chronus-token', b.token)
  const rawUrl = input instanceof Request ? input.url : String(input)
  const url = b.baseUrl && rawUrl.startsWith('/') ? `${b.baseUrl}${rawUrl}` : rawUrl
  return fetch(url, { ...init, headers })
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
}
