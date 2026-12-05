import { createHash } from 'node:crypto'
import { mkdirSync, openSync, closeSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { Subject } from '../../shared/types'
import type { GitHubClient } from './github'

/**
 * 题库包怎么分发。
 *
 * 题库文件超过 GitHub 普通文件 100 MB 的上限，所以放在私有仓库的 Release 附件里：
 *   bank/manifest.json（仓库里的普通文件）—— 每个科目的版本、对应的 Release 标签、各附件的大小和 SHA-256
 *   Release bank-<科目>-<版本>         —— <科目>.db 和 <科目>.imgpack
 * 应用先读清单，版本和本地不一样再去下载；下载完逐个核对大小和 SHA-256，都对上了才替换本地文件。
 */

export const BANK_MANIFEST_PATH = 'bank/manifest.json'

const Asset = z.object({
  /** Release 里的附件名 */
  asset: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})

export const BankPackageSchema = z.object({
  version: z.string().min(1),
  builtAt: z.string().optional(),
  questions: z.number().int().nonnegative(),
  releaseTag: z.string().min(1),
  files: z.object({
    db: Asset,
    /** 没有图片的科目可以没有图片包 */
    images: Asset.extend({ count: z.number().int().nonnegative() }).optional(),
  }),
})

export const BankManifestSchema = z.object({
  subjects: z.record(z.string(), BankPackageSchema),
})

export type BankPackage = z.infer<typeof BankPackageSchema>
export type BankManifest = z.infer<typeof BankManifestSchema>

/** 清单里的某个科目；没有这个科目、清单读不了都返回 null */
export async function readBankPackage(gh: GitHubClient, subject: Subject): Promise<BankPackage | null> {
  const text = await gh.getText(BANK_MANIFEST_PATH).catch((err: unknown) => {
    // 读不到清单不该让记录同步跟着失败
    console.warn('[bank] cannot read manifest:', err)
    return null
  })
  if (text === null) return null
  try {
    const manifest = BankManifestSchema.parse(JSON.parse(text))
    const pkg = manifest.subjects[subject]
    return pkg ? BankPackageSchema.parse(pkg) : null
  } catch {
    console.warn('[bank] manifest is malformed')
    return null
  }
}

/** 整个题库包要下载多少字节 */
export const packageBytes = (pkg: BankPackage): number => pkg.files.db.bytes + (pkg.files.images?.bytes ?? 0)

export type InstallEvent =
  | { step: 'connecting' }
  | { step: 'downloading'; file: 'db' | 'images'; received: number; total: number }
  | { step: 'verifying'; file: 'db' | 'images' }
  | { step: 'installing' }
  | { step: 'done'; version: string }

/** 60 秒收不到数据就当作连接断了 */
const IDLE_MS = 60_000

/**
 * 下载一个附件到 out，边下边算 SHA-256。
 * 失败时不留半截文件。
 */
export async function downloadAsset(
  open: (signal: AbortSignal) => Promise<Response>,
  out: string,
  onProgress: (received: number) => void,
): Promise<{ bytes: number; sha256: string }> {
  const controller = new AbortController()
  let idle: NodeJS.Timeout | undefined
  const touch = () => {
    clearTimeout(idle)
    idle = setTimeout(() => controller.abort(), IDLE_MS)
  }
  let fd: number | null = null
  try {
    touch()
    const res = await open(controller.signal)
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    fd = openSync(out, 'w')
    const hash = createHash('sha256')
    const reader = res.body.getReader()
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      received += value.byteLength
      writeSync(fd, value)
      onProgress(received)
      touch()
    }
    return { bytes: received, sha256: hash.digest('hex') }
  } catch (err) {
    rmSync(out, { force: true })
    const reason = controller.signal.aborted ? '网络一直没有响应，下载中断了' : err instanceof Error ? err.message : String(err)
    throw new Error(`下载失败（${reason}）`)
  } finally {
    clearTimeout(idle)
    if (fd !== null) closeSync(fd)
  }
}

/** 换掉一个文件。Windows 上文件刚关掉时可能还被别的进程占着，稍等再试 */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (err) {
      if (attempt >= 7) throw err
      await sleep(250)
    }
  }
}

export interface InstallOptions {
  subject: Subject
  /** data/bank/<科目> */
  dir: string
  gh: GitHubClient
  pkg: BankPackage
  on(event: InstallEvent): void
  /** 替换文件之前：关掉题库连接和图片包 */
  release(): void
  /** 文件换好之后：重新打开题库 */
  reload(): void
}

/** 下载并安装一个科目的题库包。两个文件都下载、核对完才一起换上，中途失败不影响现在能用的题库 */
export async function installBank(opts: InstallOptions): Promise<void> {
  const { subject, dir, pkg } = opts
  mkdirSync(dir, { recursive: true })
  opts.on({ step: 'connecting' })
  const assets = await opts.gh.releaseAssets(pkg.releaseTag)

  const parts: { db: string; images?: string } = { db: path.join(dir, `${subject}.db.part`) }
  if (pkg.files.images) parts.images = path.join(dir, `${subject}.imgpack.part`)
  const total = packageBytes(pkg)
  let before = 0
  try {
    for (const kind of ['db', 'images'] as const) {
      const info = pkg.files[kind]
      if (!info) continue
      const part = parts[kind]!
      const asset = assets.find((a) => a.name === info.asset)
      if (!asset) throw new Error(`Release ${pkg.releaseTag} 里没有附件 ${info.asset}`)
      const r = await downloadAsset(
        (signal) => opts.gh.openAsset(asset.url, signal),
        part,
        (received) => opts.on({ step: 'downloading', file: kind, received: before + received, total }),
      )
      before += info.bytes
      opts.on({ step: 'verifying', file: kind })
      if (r.sha256 !== info.sha256 || r.bytes !== info.bytes) {
        throw new Error(`${info.asset} 下载后和清单对不上（大小或校验值不符），没有安装`)
      }
    }

    opts.on({ step: 'installing' })
    opts.release()
    await replace(parts.db, path.join(dir, `${subject}.db`))
    if (parts.images) await replace(parts.images, path.join(dir, `${subject}.imgpack`))
    opts.reload()
    opts.on({ step: 'done', version: pkg.version })
  } catch (err) {
    for (const part of Object.values(parts)) rmSync(part, { force: true })
    throw err
  }
}
