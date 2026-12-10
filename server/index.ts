import { cors } from 'hono/cors'
import { Hono } from 'hono'
import { existsSync, mkdirSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { Bank } from './bank'
import { backfillAttemptScope } from './backfill'
import { openAppDb } from './db'
import { ImageStore, isImageName } from './images'
import { createApi } from './routes'
import type { SecretStore } from './secrets'
import { serveFile, contentType } from './static'
import { SyncService } from './sync/service'
import type { Health, Subject } from '../shared/types'

export interface CreateAppOptions {
  dataDir: string
  version: string
  /** 每次启动随机生成；为空表示不校验（仅开发用的独立服务） */
  token?: string | null
  /** 界面构建产物的目录；为空则只提供接口 */
  staticDir?: string | null
  secrets: SecretStore
  /** 默认用全局 fetch；Electron 里换成 net.fetch 以跟随系统代理 */
  fetchImpl?: typeof fetch
  /** 同步的自动触发时机（启动后、定时、记录有改动后），默认开启 */
  autoSync?: boolean
  /** 开发和测试用：把 GitHub 接口指到别处、换一个数据仓库 */
  githubEndpoint?: string
  githubRepo?: { owner: string; repo: string }
  /** 仅开发用：页面由 Vite 另起端口提供时，允许这些来源跨源访问接口。正式运行页面与接口同源，不开放。 */
  devOrigins?: string[]
}

export interface ChronusApp {
  app: Hono
  dataDir: string
  version: string
  secrets: SecretStore
  fetchImpl: typeof fetch
  db: DatabaseSync
  banks: Record<Subject, Bank>
  sync: SyncService
  close(): void
}

const subjects: Subject[] = ['xingce', 'shenlun']

function hostIsLocal(host: string | undefined): boolean {
  if (!host) return false
  try {
    const { hostname } = new URL(`http://${host}`)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
  } catch {
    return false
  }
}

/** 路径里的一段。编码不合法时返回 null */
function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

export function createApp(opts: CreateAppOptions): ChronusApp {
  const dataDir = path.resolve(opts.dataDir)
  mkdirSync(dataDir, { recursive: true })

  const fetchImpl = opts.fetchImpl ?? fetch
  const db = openAppDb(path.join(dataDir, 'app.db'))
  const banks = Object.fromEntries(
    subjects.map((s) => [s, new Bank(path.join(dataDir, 'bank', s, `${s}.db`), s)]),
  ) as Record<Subject, Bank>
  for (const b of Object.values(banks)) b.load()
  // 历史作答补上地区、年份（迁移 11 加的列）。幂等，题库没装时跳过；装好后 service.ts 会再触发
  backfillAttemptScope(db, banks)
  // 题库图片：导入脚本解出来的 img/ 目录，或者从私有仓库下载的图片包
  const images = Object.fromEntries(
    subjects.map((s) => [s, new ImageStore(path.join(dataDir, 'bank', s), s)]),
  ) as Record<Subject, ImageStore>

  const sync = new SyncService({
    dataDir,
    db,
    secrets: opts.secrets,
    fetchImpl,
    banks,
    images,
    // 笔记图片（data/uploads）：上传接口和同步引擎共用同一个目录
    uploadsDir: path.join(dataDir, 'uploads'),
    auto: opts.autoSync,
    endpoint: opts.githubEndpoint,
    repo: opts.githubRepo,
  })
  void sync.init().catch((err: unknown) => console.error('[sync] cannot read the saved token:', err))

  const app = new Hono()
  const token = opts.token ?? null

  if (opts.devOrigins?.length) {
    const allowed = new Set(opts.devOrigins)
    app.use(
      '/api/*',
      cors({
        origin: (origin) => (allowed.has(origin) ? origin : null),
        allowHeaders: ['x-chronus-token', 'content-type'],
      }),
    )
  }

  // 只接受本机来源的请求；接口和图片还需要令牌（图片标签带不了请求头，所以也接受 ?t=）。
  app.use('/api/*', async (c, next) => {
    if (!hostIsLocal(c.req.header('host'))) return c.json({ error: 'forbidden host' }, 403)
    if (token) {
      const given = c.req.header('x-chronus-token') ?? c.req.query('t')
      if (given !== token) return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })

  app.get('/api/health', (c) => {
    const body: Health = {
      ok: true,
      version: opts.version,
      dataDir,
      bank: { xingce: banks.xingce.info, shenlun: banks.shenlun.info },
    }
    return c.json(body)
  })

  app.route(
    '/api',
    createApi({
      db,
      banks,
      secrets: opts.secrets,
      fetchImpl,
      sync,
      // 只认「科目/文件名」形式，免得借 AI 解析读到别的文件
      readImage(subject, name) {
        if (!subjects.includes(subject as Subject) || !isImageName(name)) return null
        return images[subject as Subject].read(name)
      },
      uploadsDir: path.join(dataDir, 'uploads'),
    }),
  )

  // 题库图片：/img/<科目>/<文件名>
  app.get('/img/:subject/*', (c) => {
    if (!hostIsLocal(c.req.header('host'))) return c.json({ error: 'forbidden host' }, 403)
    const subject = c.req.param('subject')
    if (token && c.req.query('t') !== token) return c.json({ error: 'unauthorized' }, 401)
    if (!subjects.includes(subject as Subject)) return c.notFound()
    const rel = decodeSegment(c.req.path.slice(`/img/${subject}/`.length))
    if (!rel) return c.notFound()
    // 目录里有的是流式响应；图片包里的按字节读出来
    const res = serveFile(path.join(dataDir, 'bank', subject, 'img'), rel, { immutable: true })
    if (res) return res
    const bytes = images[subject as Subject].read(rel)
    if (!bytes) return c.notFound()
    return new Response(new Uint8Array(bytes), {
      headers: { 'content-type': contentType(rel), 'cache-control': 'public, max-age=31536000, immutable' },
    })
  })

  if (opts.staticDir) {
    const root = path.resolve(opts.staticDir)
    app.get('*', (c) => {
      const rel = decodeSegment(c.req.path.slice(1))
      if (rel === null) return c.notFound()
      const file = rel || 'index.html'
      const immutable = file.startsWith('assets/')
      const res = serveFile(root, file, { immutable })
      if (res) return res
      // 单页应用：没有扩展名的路径都回到 index.html
      if (!path.extname(file)) {
        const index = serveFile(root, 'index.html')
        if (index) return index
      }
      return c.notFound()
    })
  }

  return {
    app,
    dataDir,
    version: opts.version,
    secrets: opts.secrets,
    fetchImpl,
    db,
    banks,
    sync,
    close() {
      sync.stop()
      for (const i of Object.values(images)) i.release()
      for (const b of Object.values(banks)) b.close()
      db.close()
    },
  }
}
