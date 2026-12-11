import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { SyncReport } from '../../shared/types'
import type { SecretStore } from '../secrets'
import { isUploadName } from '../ids'
import { createGitHub, GITHUB_TOKEN_NAME, GitHubError, type GitHubClient, type GitHubOptions } from './github'
import { fetchForGitHub } from './proxy'
import { applyLines, countPending, mergeFile, monthOf, parseLines, pendingLines, type RecordLine } from './records'

/**
 * 一次同步：先拉后推。
 *
 * 拉取——列出仓库里 records/ 下的文件，只下载和上次不一样的，把里面的记录并进本地库。
 * 推送——本地更新时间晚于上次推送的记录，按月份并进本机自己的文件，整份写回去。
 * 每台设备只写自己的文件，所以推送不会互相覆盖；唯一的例外是两台设备用了同一个数据目录，那本来就是一回事。
 *
 * 笔记图片（uploads/）跟着同一趟同步走：它们是不可变的随机名文件，没有合并问题，
 * 只要「远端有的本地也有一颗」。本地、远端按 git blob 指纹对账，缺哪边补哪边。
 */

export class SyncNotConfiguredError extends Error {
  constructor() {
    super('还没有配置同步')
    this.name = 'SyncNotConfiguredError'
  }
}

export interface SyncEngineDeps {
  db: DatabaseSync
  secrets: SecretStore
  fetchImpl: typeof fetch
  /** 本地笔记图片的落盘目录（data/uploads）；推送和拉取都对著它来 */
  uploadsDir: string
  /** 开发和测试用 */
  endpoint?: GitHubOptions['endpoint']
  repo?: GitHubOptions['repo']
  /** 当前时间；测试里固定住 */
  now?: () => number
}

const KEYS = {
  device: 'sync.device',
  pushedAt: 'sync.pushed_at',
  syncedAt: 'sync.synced_at',
  tree: 'sync.tree',
  error: 'sync.error',
} as const

const read = (db: DatabaseSync, key: string): string | null =>
  (db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null

const write = (db: DatabaseSync, key: string, value: string): void => {
  db.prepare('INSERT OR REPLACE INTO sync_state (key, value) VALUES (?, ?)').run(key, value)
}

/** 本机在仓库里的目录名。第一次同步时生成，之后不变 */
export function getDeviceId(db: DatabaseSync): string {
  const existing = read(db, KEYS.device)
  if (existing) return existing
  const id = randomBytes(4).toString('hex')
  write(db, KEYS.device, id)
  return id
}

export const getPushedAt = (db: DatabaseSync): number => Number(read(db, KEYS.pushedAt) ?? 0)

export const getSyncedAt = (db: DatabaseSync): number | null => {
  const v = read(db, KEYS.syncedAt)
  return v === null ? null : Number(v)
}

export const getSyncError = (db: DatabaseSync): { at: number; message: string } | null => {
  const v = read(db, KEYS.error)
  if (!v) return null
  try {
    return JSON.parse(v) as { at: number; message: string }
  } catch {
    return null
  }
}

/** 还没推送到远端的本地记录数 */
export const pendingCount = (db: DatabaseSync): number => countPending(db, getPushedAt(db))

/** git blob 指纹：远端清单里存的就是它。本地算同样的哈希来对账，没变的图不重传 */
const blobSha = (bytes: Buffer): string =>
  createHash('sha1').update(`blob ${bytes.length}\u0000`).update(bytes).digest('hex')

/** 本地 uploads/ 目录里合规的图片。目录不存在（还一张没传过）返回空表 */
function listLocalUploads(dir: string): { name: string; bytes: Buffer }[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter(isUploadName)
    .sort()
    .map((name) => ({ name, bytes: readFileSync(path.join(dir, name)) }))
}

/** 把远端拉下来的图落盘。名字不对（可能是别处写进去的怪文件）不落盘，返回 false */
function saveUpload(dir: string, name: string, bytes: Buffer): boolean {
  if (!isUploadName(name)) return false
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, name), bytes)
  return true
}

export async function runSync(deps: SyncEngineDeps): Promise<SyncReport> {
  const now = deps.now ?? Date.now
  const started = now()
  const token = await deps.secrets.get(GITHUB_TOKEN_NAME)
  if (!token) throw new SyncNotConfiguredError()
  const { db } = deps
  const gh = createGitHub({ token, fetchImpl: fetchForGitHub(db, deps.fetchImpl), endpoint: deps.endpoint, repo: deps.repo })
  try {
    const report = await sync(gh, db, deps.uploadsDir, started, now)
    write(db, KEYS.error, '')
    return report
  } catch (err) {
    write(db, KEYS.error, JSON.stringify({ at: now(), message: err instanceof Error ? err.message : String(err) }))
    throw err
  }
}

async function sync(gh: GitHubClient, db: DatabaseSync, uploadsDir: string, started: number, now: () => number): Promise<SyncReport> {
  const device = getDeviceId(db)
  const branch = (await gh.repo()).defaultBranch
  const tree = await gh.tree(branch)

  // ---- 拉取 ----
  let known: Record<string, string> = {}
  const stored = read(db, KEYS.tree)
  if (stored) known = JSON.parse(stored) as Record<string, string>
  const next: Record<string, string> = { ...known }

  let pulled = 0
  let files = 0
  const uploads = { pulled: 0, pushed: 0 }
  // 这次从远端并进来的记录：它们已经在别的设备的文件里，不该再从这里推回去
  const fromRemote = new Set<string>()
  for (const [path, sha] of tree) {
    if (!path.startsWith('records/')) continue
    if (known[path] === sha) continue
    const text = await gh.getText(path)
    // 列出来了却读不到（刚被删掉）：留着下次再试
    if (text === null) continue
    const applied = applyLines(db, parseLines(text))
    for (const line of applied.applied) fromRemote.add(`${line.t}\u0000${line.id}\u0000${line.u}`)
    pulled += applied.added + applied.updated
    files++
    next[path] = sha
  }

  // ---- 笔记图片：拉取 ----
  for (const [path, sha] of tree) {
    if (!path.startsWith('uploads/') || known[path] === sha) continue
    const bytes = await gh.getBinary(path)
    // 列出来了却读不到（刚被删掉）：留着下次再试
    if (bytes === null) continue
    // 怪名字不落盘；但指纹照样记下来，免得每次同步都重新下载一遍垃圾
    if (saveUpload(uploadsDir, path.slice('uploads/'.length), bytes)) uploads.pulled++
    next[path] = sha
  }

  // ---- 推送 ----
  // 以这一刻为界：之后写入的记录留到下次推送。先取时刻再读记录，宁可多推一遍，不能漏
  const mark = now()
  const pending = pendingLines(db, getPushedAt(db)).filter((line) => !fromRemote.has(`${line.t}\u0000${line.id}\u0000${line.u}`))
  const byFile = new Map<string, RecordLine[]>()
  for (const line of pending) {
    const file = `records/${device}/${monthOf(line)}.jsonl`
    const list = byFile.get(file)
    if (list) list.push(line)
    else byFile.set(file, [line])
  }

  let pushed = 0
  const commitMessage = `sync ${device} ${new Date().toISOString()}`
  for (const [path, lines] of byFile) {
    // 文件被别处改过（上次推送后状态没存下来）会 409：重新列一次文件清单再试一遍
    for (let attempt = 0; ; attempt++) {
      const sha = tree.get(path) ?? null
      const content = mergeFile((await gh.getText(path)) ?? '', lines)
      try {
        next[path] = (await gh.putFile(path, content, sha, commitMessage)).sha
        pushed += lines.length
        // 写回去的内容里如果带着别处加的记录（重试时读进来的），它们还没进本地库，在这里补上
        pulled += applyLines(db, parseLines(content)).added
        break
      } catch (err) {
        if (err instanceof GitHubError && err.status === 409 && attempt === 0) {
          for (const [p, s] of await gh.tree(branch)) {
            tree.set(p, s)
            next[p] = s
          }
          continue
        }
        throw err
      }
    }
  }

  // ---- 笔记图片：推送 ----
  // 按指纹对账：远端已有同名同内容的跳过；指纹不一样（几乎只可能是中断写入留下的半个文件）以本地为准覆盖
  for (const { name, bytes } of listLocalUploads(uploadsDir)) {
    const p = `uploads/${name}`
    const local = blobSha(bytes)
    if (tree.get(p) === local) continue
    for (let attempt = 0; ; attempt++) {
      try {
        next[p] = (await gh.putFile(p, bytes, tree.get(p) ?? null, commitMessage)).sha
        uploads.pushed++
        break
      } catch (err) {
        if (err instanceof GitHubError && err.status === 409 && attempt === 0) {
          for (const [pp, ss] of await gh.tree(branch)) {
            tree.set(pp, ss)
            next[pp] = ss
          }
          continue
        }
        throw err
      }
    }
  }
  // 水位线推到本次同步的时刻：在这之前改动过的本地记录都已推送，拉下来的记录也不必再推
  write(db, KEYS.pushedAt, String(mark))

  write(db, KEYS.tree, JSON.stringify(next))
  write(db, KEYS.syncedAt, String(now()))
  return { pulled, pushed, files, uploads, ms: now() - started }
}
