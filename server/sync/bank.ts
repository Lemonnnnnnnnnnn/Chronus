import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createGunzip } from 'node:zlib'
import { z } from 'zod'
import type { Subject } from '../../shared/types'
import type { GitHubClient, ReleaseAsset } from './github'

/**
 * 题库包怎么分发。
 *
 * 题库文件超过 GitHub 普通文件 100 MB 的上限，所以放在私有仓库的 Release 附件里：
 *   bank/manifest.json（仓库里的普通文件）—— 每个科目的版本、对应的 Release 标签、各附件的大小和 SHA-256
 *   Release bank-<科目>-<版本>         —— <科目>.db（或 .db.gz）和 <科目>.imgpack
 * 应用先读清单，版本和本地不一样再去下载；下载完逐个核对大小和 SHA-256，都对上了才替换本地文件。
 * 图片包未变时可以复用旧 Release 的附件（files.images.releaseTag），本地已有同校验值图片包时直接跳过下载。
 */

export const BANK_MANIFEST_PATH = 'bank/manifest.json'

const Asset = z.object({
  /** Release 里的附件名 */
  asset: z.string().min(1),
  /** 附件下载大小（压缩附件为压缩后的传输大小） */
  bytes: z.number().int().positive(),
  /** 附件 SHA-256（压缩附件为传输字节的校验值） */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** 附件所在 Release 标签；省略时使用外层的 pkg.releaseTag，用于复用旧版图片包免重复上传 */
  releaseTag: z.string().min(1).optional(),
  /** 附件压缩方式；目前仅支持 gzip，下载时边校验边解压落盘 */
  encoding: z.literal('gzip').optional(),
})

export type BankAsset = z.infer<typeof Asset>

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

/**
 * 本地和远端的题库谁的新。版本号一样就是一样；不一样时比时间：本地的 built_at 是题库在本机构建或
 * 就地修补的时间，远端的 builtAt 是发布时间，两者都是开发机的时钟打出来的，直接比。
 * 时间读不到或恰好相同就分不出先后，按远端新算——提示一下更新总比漏掉强。
 */
export function compareBank(
  local: { version: string; builtAt: string },
  remote: { version: string; builtAt?: string },
): 'same' | 'remote' | 'local' {
  if (local.version === remote.version) return 'same'
  const localAt = Date.parse(local.builtAt)
  const remoteAt = Date.parse(remote.builtAt ?? '')
  if (Number.isNaN(localAt) || Number.isNaN(remoteAt) || localAt === remoteAt) return 'remote'
  return remoteAt > localAt ? 'remote' : 'local'
}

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

/** 整个题库包名义上的总字节数 */
export const packageBytes = (pkg: BankPackage): number => pkg.files.db.bytes + (pkg.files.images?.bytes ?? 0)

/** 按 (size, mtimeMs) 缓存本地图片包的 SHA-256，避免 status() 轮询反复读盘 */
const shaCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>()

/** 本地未压缩文件是否已与目标附件完全一致（大小 + SHA-256） */
export function isLocalAssetFresh(filePath: string, info: BankAsset, useCache = true): boolean {
  if (info.encoding) return false
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(filePath)
  } catch {
    return false
  }
  if (!st.isFile() || st.size !== info.bytes) return false
  const cached = useCache ? shaCache.get(filePath) : undefined
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    return cached.sha256 === info.sha256
  }
  const digest = createHash('sha256').update(readFileSync(filePath)).digest('hex')
  shaCache.set(filePath, { size: st.size, mtimeMs: st.mtimeMs, sha256: digest })
  return digest === info.sha256
}

/** 本次更新实际需要下载的字节数：若本地图片包已与目标一致，则跳过图片包 */
export function pendingDownloadBytes(pkg: BankPackage, dir: string, subject: Subject): number {
  const images = pkg.files.images
  if (!images) return pkg.files.db.bytes
  const imgFile = path.join(dir, `${subject}.imgpack`)
  return isLocalAssetFresh(imgFile, images, true) ? pkg.files.db.bytes : pkg.files.db.bytes + images.bytes
}

export type InstallEvent =
  | { step: 'connecting' }
  | { step: 'downloading'; file: 'db' | 'images'; received: number; total: number }
  | { step: 'verifying'; file: 'db' | 'images' }
  | { step: 'installing' }
  | { step: 'done'; version: string }

/** 60 秒收不到数据就当作连接断了 */
const IDLE_MS = 60_000

/**
 * 下载一个附件到 out，边下边算传输字节的 SHA-256；若 encoding 为 gzip 则同步流式解压落盘。
 * 失败时不留半截文件。
 */
export async function downloadAsset(
  open: (signal: AbortSignal) => Promise<Response>,
  out: string,
  onProgress: (received: number) => void,
  encoding?: 'gzip',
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

    if (encoding === 'gzip') {
      const gunzip = createGunzip()
      let gunzipErr: Error | null = null
      const gunzipDone = new Promise<void>((resolve, reject) => {
        gunzip.on('data', (chunk: Buffer) => {
          try {
            if (fd !== null) writeSync(fd, chunk)
          } catch (err) {
            const e = err instanceof Error ? err : new Error(String(err))
            gunzipErr = e
            gunzip.destroy(e)
          }
        })
        gunzip.on('end', resolve)
        gunzip.on('error', (err) => {
          gunzipErr = err
          reject(err)
        })
      })
      // 避免在 await gunzipDone 前抛错时触发 unhandledRejection
      gunzipDone.catch(() => {})

      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (gunzipErr) throw gunzipErr
          touch()
          hash.update(value)
          received += value.byteLength
          gunzip.write(value)
          onProgress(received)
        }
        gunzip.end()
        await gunzipDone
      } catch (err) {
        gunzip.destroy()
        throw err
      }
    } else {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        touch()
        hash.update(value)
        received += value.byteLength
        writeSync(fd, value)
        onProgress(received)
      }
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

/**
 * 下载并安装一个科目的题库包。待下载文件都核对完才一起换上，中途失败不影响现在能用的题库。
 * 若本地已有与目标校验值一致的图片包，直接保留本地文件、跳过下载。
 */
export async function installBank(opts: InstallOptions): Promise<void> {
  const { subject, dir, pkg } = opts
  mkdirSync(dir, { recursive: true })
  opts.on({ step: 'connecting' })

  const imgTarget = path.join(dir, `${subject}.imgpack`)
  // 真正安装前不走缓存，完整核对一次本地图片包的 SHA-256
  const skipImages = Boolean(pkg.files.images && isLocalAssetFresh(imgTarget, pkg.files.images, false))
  const kinds: Array<'db' | 'images'> = pkg.files.images && !skipImages ? ['db', 'images'] : ['db']

  const assetsByTag = new Map<string, ReleaseAsset[]>()
  const getAssets = async (tag: string): Promise<ReleaseAsset[]> => {
    let list = assetsByTag.get(tag)
    if (!list) {
      list = await opts.gh.releaseAssets(tag)
      assetsByTag.set(tag, list)
    }
    return list
  }

  const parts: { db: string; images?: string } = { db: path.join(dir, `${subject}.db.part`) }
  if (kinds.includes('images')) parts.images = path.join(dir, `${subject}.imgpack.part`)
  const total = kinds.reduce((sum, kind) => sum + pkg.files[kind]!.bytes, 0)
  let before = 0
  try {
    for (const kind of kinds) {
      const info = pkg.files[kind]!
      const tag = info.releaseTag ?? pkg.releaseTag
      const assets = await getAssets(tag)
      const part = parts[kind]!
      const asset = assets.find((a) => a.name === info.asset)
      if (!asset) throw new Error(`Release ${tag} 里没有附件 ${info.asset}`)
      const r = await downloadAsset(
        (signal) => opts.gh.openAsset(asset.url, signal),
        part,
        (received) => opts.on({ step: 'downloading', file: kind, received: before + received, total }),
        info.encoding,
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
    if (parts.images) await replace(parts.images, imgTarget)
    opts.reload()
    opts.on({ step: 'done', version: pkg.version })
  } catch (err) {
    for (const part of Object.values(parts)) rmSync(part, { force: true })
    throw err
  }
}
