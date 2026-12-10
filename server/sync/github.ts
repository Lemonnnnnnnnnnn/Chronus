/**
 * GitHub REST 接口的最小客户端，只做同步和题库分发用到的那几件事。
 *
 *   GET  /repos/{o}/{r}                         仓库信息（默认分支、是否私有）
 *   GET  /repos/{o}/{r}/git/trees/{ref}         文件清单（含全部子目录，笔记图片也在这里）
 *   GET  /repos/{o}/{r}/contents/{path}         文件内容（Raw 媒体类型直接给正文，文本和二进制都走它）
 *   PUT  /repos/{o}/{r}/contents/{path}         写文件，带上原文件的 sha，被别人改过会 409
 *   GET  /repos/{o}/{r}/releases/tags/{tag}     题库包所在的 Release
 *   GET  /repos/{o}/{r}/releases/assets/{id}    下载附件（Accept: application/octet-stream，会 302 到对象存储）
 */

export const GITHUB_API = 'https://api.github.com'

/** 访问令牌在钥匙串里的名字 */
export const GITHUB_TOKEN_NAME = 'github.pat'

/** 存做题记录和题库包的私有仓库 */
export const DATA_REPO = { owner: 'Lemonnnnnnnnnnn', repo: 'chronus-data' } as const

const API_VERSION = '2022-11-28'
const TIMEOUT_MS = 30_000

/** status 为 0 表示没拿到 GitHub 的响应（断网、超时） */
export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'GitHubError'
  }
}

export interface ReleaseAsset {
  id: number
  name: string
  size: number
  /** 接口地址，带令牌、按附件类型请求即可下载 */
  url: string
}

export interface GitHubClient {
  /** owner/repo */
  readonly name: string
  repo(): Promise<{ defaultBranch: string; isPrivate: boolean }>
  /** 仓库里全部文件（递归）：路径 → 内容指纹（git blob sha）。空仓库返回空表 */
  tree(branch: string): Promise<Map<string, string>>
  /** 文本文件的内容；不存在返回 null */
  getText(path: string): Promise<string | null>
  /** 二进制文件（上传的笔记图片）的内容；不存在返回 null */
  getBinary(path: string): Promise<Buffer | null>
  /** 新建或覆盖一个文件（文本或二进制）。文件已存在时必须带上它当前的 sha */
  putFile(path: string, content: string | Uint8Array, sha: string | null, message: string): Promise<{ sha: string }>
  releaseAssets(tag: string): Promise<ReleaseAsset[]>
  /** 开始下载一个附件，响应体是流。大文件下载多久算超时由调用方用 signal 决定 */
  openAsset(url: string, signal?: AbortSignal): Promise<Response>
}

export interface GitHubOptions {
  token: string
  fetchImpl: typeof fetch
  repo?: { owner: string; repo: string }
  /** 开发和测试用：把接口指到本机的仿制服务。正式环境不传 */
  endpoint?: string
}

function describe(status: number, body: string): string {
  let upstream = ''
  try {
    const message = (JSON.parse(body) as { message?: unknown }).message
    if (typeof message === 'string') upstream = message
  } catch {
    /* 不是 JSON */
  }
  if (status === 401) return 'GitHub 不认这枚令牌，它可能填错了或者已被吊销'
  if (status === 403) {
    return /rate limit/i.test(upstream)
      ? 'GitHub 的接口调用次数用完了，过一个小时再同步'
      : '这枚令牌没有读写数据仓库的权限。请确认授权时选中了 chronus-data，并把 Contents 设为 Read and write'
  }
  if (status === 404) return '找不到数据仓库，或者这枚令牌没有权限访问它。请确认授权时选中了 chronus-data'
  if (status === 409) return 'GitHub 上的文件刚被别处改过，再同步一次就好'
  if (status === 422) return `GitHub 不接受这次写入${upstream ? `：${upstream}` : ''}`
  return `GitHub 返回了 ${status}${upstream ? `：${upstream}` : ''}`
}

const isAbort = (err: unknown): boolean => err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')

const encodePath = (p: string): string => p.split('/').map(encodeURIComponent).join('/')

export function createGitHub(opts: GitHubOptions): GitHubClient {
  const owner = opts.repo?.owner ?? DATA_REPO.owner
  const repo = opts.repo?.repo ?? DATA_REPO.repo
  const endpoint = (opts.endpoint ?? GITHUB_API).replace(/\/+$/, '')
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const headers = (accept: string): Record<string, string> => ({
    authorization: `Bearer ${opts.token}`,
    accept,
    'x-github-api-version': API_VERSION,
  })

  /** binary 为 true 时把响应体读成 Buffer（笔记图片）；出错时仍然拿文本来描述原因 */
  async function call(method: 'GET' | 'PUT', path: string, body?: unknown, accept = 'application/vnd.github+json', binary = false): Promise<string | Buffer> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      const res = await opts.fetchImpl(endpoint + path, {
        method,
        headers: { ...headers(accept), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      if (!res.ok) throw new GitHubError(res.status, describe(res.status, await res.text()))
      return binary ? Buffer.from(await res.arrayBuffer()) : await res.text()
    } catch (err) {
      if (err instanceof GitHubError) throw err
      if (isAbort(err)) throw new GitHubError(0, '连接 GitHub 超时了，请检查网络')
      const detail = err instanceof Error && err.message ? `：${err.message}` : ''
      throw new GitHubError(0, `连接不上 GitHub，请检查网络${detail}`)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    name: `${owner}/${repo}`,

    async repo() {
      const r = JSON.parse((await call('GET', base)) as string) as { default_branch?: string; private?: boolean }
      return { defaultBranch: r.default_branch || 'main', isPrivate: r.private === true }
    },

    async tree(branch) {
      // 空仓库（一次提交都没有）返回 409，没有这个分支返回 404，都当作没有文件
      let text: string
      try {
        text = await call('GET', `${base}/git/trees/${encodeURIComponent(branch)}?recursive=1`) as string
      } catch (err) {
        if (err instanceof GitHubError && (err.status === 404 || err.status === 409)) return new Map()
        throw err
      }
      const data = JSON.parse(text) as { tree?: { path?: string; type?: string; sha?: string }[]; truncated?: boolean }
      const tree = new Map<string, string>()
      // 不按目录筛：records/（同步记录）和 uploads/（笔记图片）都从这一份清单里对账
      for (const item of data.tree ?? []) {
        if (item.type === 'blob' && item.path && item.sha) tree.set(item.path, item.sha)
      }
      return tree
    },

    async getText(path) {
      try {
        // 大文件（1 MB 以上）只能用 Raw 媒体类型取正文，小文件用它也一样
        return await call('GET', `${base}/contents/${encodePath(path)}`, undefined, 'application/vnd.github.raw+json') as string
      } catch (err) {
        if (err instanceof GitHubError && err.status === 404) return null
        throw err
      }
    },

    async getBinary(path) {
      try {
        const bytes = await call('GET', `${base}/contents/${encodePath(path)}`, undefined, 'application/vnd.github.raw+json', true)
        return bytes as Buffer
      } catch (err) {
        if (err instanceof GitHubError && err.status === 404) return null
        throw err
      }
    },

    async putFile(path, content, sha, message) {
      const text = await call('PUT', `${base}/contents/${encodePath(path)}`, {
        message,
        content: Buffer.from(content).toString('base64'),
        ...(sha ? { sha } : {}),
      }) as string
      const data = JSON.parse(text) as { content?: { sha?: string } }
      return { sha: data.content?.sha ?? '' }
    },

    async releaseAssets(tag) {
      const text = (await call('GET', `${base}/releases/tags/${encodeURIComponent(tag)}`)) as string
      const data = JSON.parse(text) as { assets?: { id: number; name: string; size: number; url: string }[] }
      return (data.assets ?? []).map((a) => ({ id: a.id, name: a.name, size: a.size, url: a.url }))
    },

    // 跨站跳转时 fetch 会自动去掉 Authorization，令牌不会泄露给对象存储
    async openAsset(url, signal) {
      const target = endpoint !== GITHUB_API && url.startsWith(GITHUB_API) ? endpoint + url.slice(GITHUB_API.length) : url
      return opts.fetchImpl(target, { headers: headers('application/octet-stream'), signal })
    },
  }
}

/** 访问令牌的形态：细粒度令牌是 github_pat_ 开头、带下划线和字母数字；经典的以 ghp_ 开头 */
export function validTokenShape(token: string): boolean {
  return token.length >= 20 && token.length <= 255 && /^[\w-]+$/.test(token)
}
