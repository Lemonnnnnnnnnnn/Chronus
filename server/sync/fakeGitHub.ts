import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'

/**
 * 仿制的 GitHub 接口，只实现同步和题库分发会调用的那几个端点，行为照着真的来：
 * 令牌不对 401、令牌管不到的仓库 404、只读令牌写文件 403、文件指纹不对 409、空仓库列文件 409、附件下载 302。
 * 单元测试用它验证整条同步链路，开发时也可以把它单独跑起来，在浏览器里验收设置页。
 * 它不进正式产物：应用代码没有任何地方引用它。
 */

export interface FakeToken {
  /** 这枚令牌能访问的仓库（owner/repo） */
  repos: string[]
  contents: 'read' | 'write'
}

export interface FakeAsset {
  name: string
  bytes: Buffer
}

interface Repo {
  isPrivate: boolean
  defaultBranch: string
  /** 路径 → 内容 */
  files: Map<string, Buffer>
  releases: Map<string, FakeAsset[]>
}

type MaybeResponse<T> = T | Response

const blobSha = (bytes: Buffer): string =>
  createHash('sha1').update(`blob ${bytes.length}\u0000`).update(bytes).digest('hex')

export function createFakeGitHub(opts: {
  tokens: Record<string, FakeToken>
  repos: string[]
  /** 其中是公开的仓库 */
  publicRepos?: string[]
  /** 每个请求处理之前调用：用来在请求中途改动仓库，模拟「文件刚被别处改过」 */
  beforeRequest?: (method: string, path: string) => void
}) {
  const repos = new Map<string, Repo>()
  for (const name of opts.repos) {
    repos.set(name, { isPrivate: !opts.publicRepos?.includes(name), defaultBranch: 'main', files: new Map(), releases: new Map() })
  }
  let nextAssetId = 1000
  const assetOwner = new Map<number, { repo: string; asset: FakeAsset }>()
  /** 收到的写文件请求，用来断言提交内容 */
  const commits: { repo: string; path: string; message: string }[] = []

  const app = new Hono()
  app.use('*', async (c, next) => {
    opts.beforeRequest?.(c.req.method, c.req.path)
    await next()
  })

  const authenticate = (c: Context): MaybeResponse<FakeToken> => {
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '')
    return opts.tokens[token] ?? c.json({ message: 'Bad credentials' }, 401)
  }

  const resolve = (c: Context, token: FakeToken): MaybeResponse<Repo> => {
    const name = `${c.req.param('owner')}/${c.req.param('repo')}`
    if (!token.repos.includes(name)) return c.json({ message: 'Not Found' }, 404)
    return repos.get(name) ?? c.json({ message: 'Not Found' }, 404)
  }

  const needWrite = (c: Context, token: FakeToken): Response | null =>
    token.contents === 'write' ? null : c.json({ message: 'Resource not accessible by personal access token' }, 403)

  const repoName = (c: Context): string => `${c.req.param('owner')}/${c.req.param('repo')}`

  app.get('/repos/:owner/:repo', (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    return c.json({ full_name: repoName(c), private: repo.isPrivate, default_branch: repo.defaultBranch })
  })

  app.get('/repos/:owner/:repo/git/trees/:ref', (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    if (repo.files.size === 0) return c.json({ message: 'Git Repository is empty.' }, 409)
    const entries = [...repo.files].map(([path, bytes]) => ({ path, mode: '100644', type: 'blob', sha: blobSha(bytes), size: bytes.length }))
    return c.json({ sha: createHash('sha1').update(entries.map((e) => e.sha).join('')).digest('hex'), tree: entries, truncated: false })
  })

  // 通配参数要能跨过斜杠：bank/manifest.json、records/<设备>/<年-月>.jsonl
  app.get('/repos/:owner/:repo/contents/:path{.+}', (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    const path = decodeURIComponent(c.req.param('path'))
    const bytes = repo.files.get(path)
    if (!bytes) return c.json({ message: 'Not Found' }, 404)
    if ((c.req.header('accept') ?? '').includes('raw')) {
      return c.body(new Uint8Array(bytes), 200, { 'content-type': 'application/vnd.github.raw+json; charset=utf-8' })
    }
    return c.json({ type: 'file', path, sha: blobSha(bytes), size: bytes.length, encoding: 'base64', content: bytes.toString('base64') })
  })

  app.put('/repos/:owner/:repo/contents/:path{.+}', async (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const denied = needWrite(c, token)
    if (denied) return denied
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    const path = decodeURIComponent(c.req.param('path'))
    const body = (await c.req.json().catch(() => ({}))) as { message?: string; content?: string; sha?: string }
    if (!body.message || typeof body.content !== 'string') return c.json({ message: 'Invalid request' }, 422)

    const current = repo.files.get(path)
    // 已有的文件必须带上它现在的指纹；新文件不能带
    if (current ? body.sha !== blobSha(current) : !!body.sha) return c.json({ message: 'sha does not match', status: 'conflict' }, 409)
    const bytes = Buffer.from(body.content, 'base64')
    repo.files.set(path, bytes)
    commits.push({ repo: repoName(c), path, message: body.message })
    return c.json({ content: { type: 'file', path, sha: blobSha(bytes), size: bytes.length } }, current ? 200 : 201)
  })

  app.get('/repos/:owner/:repo/releases/tags/:tag', (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    const tag = c.req.param('tag')
    const assets = repo.releases.get(tag)
    if (!assets) return c.json({ message: 'Not Found' }, 404)
    const name = repoName(c)
    return c.json({
      tag_name: tag,
      assets: assets.map((asset) => {
        const id = [...assetOwner].find(([, v]) => v.repo === name && v.asset === asset)?.[0]
        return {
          id,
          name: asset.name,
          size: asset.bytes.length,
          url: `https://api.github.com/repos/${name}/releases/assets/${id}`,
        }
      }),
    })
  })

  app.get('/repos/:owner/:repo/releases/assets/:id', (c) => {
    const token = authenticate(c)
    if (token instanceof Response) return token
    const repo = resolve(c, token)
    if (repo instanceof Response) return repo
    const id = Number(c.req.param('id'))
    const entry = assetOwner.get(id)
    if (!entry || entry.repo !== repoName(c)) return c.json({ message: 'Not Found' }, 404)
    // 真的 GitHub 会跳到对象存储的域名；这里跳到同一个人的另一个路径，令牌照样不会被带过去
    if ((c.req.header('accept') ?? '').includes('octet-stream')) return c.redirect(`/release-blob/${id}`, 302)
    return c.json({ id, name: entry.asset.name, size: entry.asset.bytes.length })
  })

  // 对象存储：不认令牌
  app.get('/release-blob/:id', (c) => {
    const entry = assetOwner.get(Number(c.req.param('id')))
    if (!entry) return c.json({ message: 'Not Found' }, 404)
    return c.body(new Uint8Array(entry.asset.bytes), 200, { 'content-type': 'application/octet-stream' })
  })

  return {
    app,
    commits,
    /** 直接往仓库里放一个文件（模拟别的设备或者发布脚本写的） */
    putFile(repo: string, path: string, content: string | Buffer): void {
      repos.get(repo)!.files.set(path, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'))
    },
    getFile(repo: string, path: string): Buffer | undefined {
      return repos.get(repo)?.files.get(path)
    },
    files(repo: string): string[] {
      return [...(repos.get(repo)?.files.keys() ?? [])]
    },
    addRelease(repo: string, tag: string, assets: FakeAsset[]): void {
      repos.get(repo)!.releases.set(tag, assets)
      for (const asset of assets) assetOwner.set(nextAssetId++, { repo, asset })
    },
  }
}

export type FakeGitHub = ReturnType<typeof createFakeGitHub>

/**
 * 把仿制服务包装成 fetch。和真的 fetch 一样会跟随跳转，跳到别的域名时去掉 Authorization。
 */
export function fetchFromFake(app: Hono): typeof fetch {
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let req = new Request(input, init)
    for (let hop = 0; hop < 5; hop++) {
      const res = await app.request(req)
      const location = res.headers.get('location')
      if (res.status < 300 || res.status >= 400 || !location) return res
      const target = new URL(location, req.url)
      const headers = new Headers(req.headers)
      if (target.origin !== new URL(req.url).origin) headers.delete('authorization')
      req = new Request(target, { method: 'GET', headers })
    }
    throw new Error('too many redirects')
  }
  return fetchImpl as typeof fetch
}
