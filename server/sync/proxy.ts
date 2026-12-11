/**
 * GitHub 的 HTTP 代理：直连 api.github.com 经常很慢，设置里填一个代理地址
 * （Clash、V2Ray 这类本地工具都会开一个 http 端口），同步和题库下载就从它过。
 *
 * 地址存 app_settings（github.proxy），跟 AI 配置一样随做题记录同步——
 * 通常各台设备上的代理端口是同一个。
 *
 * 实现走 undici 的 ProxyAgent：Node 的全局 fetch 没有按请求挂代理的口子，
 * Electron 的 net.fetch 也没有，所以配了代理时干脆换成 undici 自己的 fetch
 * （连代理的 CONNECT 隧道也是它负责）。没配代理时原样返回，行为不变。
 * 目标在本机（开发用的仿 GitHub 接口）时绕开代理直连。
 */
import type { DatabaseSync } from 'node:sqlite'
import { fetch as undiciFetch, ProxyAgent, type RequestInit as UndiciInit } from 'undici'
import { row } from '../db'

const PROXY_KEY = 'github.proxy'

/** 校验并归一代理地址：http(s) 绝对地址，不带查询和锚点；不合法返回 null */
export function parseProxyUrl(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  try {
    const u = new URL(v)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null
    if (u.search || u.hash || /\s/.test(v)) return null
    return u.toString()
  } catch {
    return null
  }
}

/** 设置里当前配的代理地址，没配返回 null */
export function getGitHubProxy(db: DatabaseSync): string | null {
  // 键值读写和 server/settings.ts 里 app_settings 的助手一致
  const value = row<{ value: string }>(db, 'SELECT value FROM app_settings WHERE key = ?', PROXY_KEY)?.value ?? ''
  return parseProxyUrl(value)
}

/** 保存代理地址（空串表示清除）。返回 false 表示地址不合法，不写入 */
export function setGitHubProxy(db: DatabaseSync, raw: string): boolean {
  const url = parseProxyUrl(raw)
  if (!url && raw.trim()) return false
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at, deleted) VALUES (?, ?, ?, 0)').run(
    PROXY_KEY,
    url ?? '',
    Date.now(),
  )
  return true
}

/** ProxyAgent 自带连接池，同一个地址只建一个，换地址才重建 */
const agents = new Map<string, ProxyAgent>()

function agentFor(proxyUrl: string): ProxyAgent {
  let agent = agents.get(proxyUrl)
  if (!agent) {
    agent = new ProxyAgent(proxyUrl)
    agents.set(proxyUrl, agent)
  }
  return agent
}

/** 目标在本机时绕开代理：开发用的仿 GitHub 接口不能被代理劫走 */
function isLocal(url: string): boolean {
  try {
    const { hostname } = new URL(url)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
  } catch {
    return false
  }
}

/** 走指定代理的 fetch。响应对象和全局 fetch 的形状一致，GitHub 客户端察觉不到区别 */
export function proxiedFetch(proxyUrl: string, base: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (isLocal(url)) return base(input, init)
    // 两边 RequestInit 的 body 类型略有出入，实际只会传 JSON 文本，转一下没问题
    return undiciFetch(input as string, { ...init, dispatcher: agentFor(proxyUrl) } as unknown as UndiciInit) as unknown as Promise<Response>
  }
}

/** GitHub 客户端统一从这里拿 fetch：设置里配了代理就走代理，没配原样直连 */
export function fetchForGitHub(db: DatabaseSync, base: typeof fetch): typeof fetch {
  const proxy = getGitHubProxy(db)
  return proxy ? proxiedFetch(proxy, base) : base
}
