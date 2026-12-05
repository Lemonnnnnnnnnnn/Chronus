import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { SyncReport } from '../../shared/types'
import type { SecretStore } from '../secrets'
import { createGitHub, GITHUB_TOKEN_NAME, GitHubError, type GitHubClient, type GitHubOptions } from './github'
import { applyLines, countPending, mergeFile, monthOf, parseLines, pendingLines, type RecordLine } from './records'

/**
 * 一次同步：先拉后推。
 *
 * 拉取——列出仓库里 records/ 下的文件，只下载和上次不一样的，把里面的记录并进本地库。
 * 推送——本地更新时间晚于上次推送的记录，按月份并进本机自己的文件，整份写回去。
 * 每台设备只写自己的文件，所以推送不会互相覆盖；唯一的例外是两台设备用了同一个数据目录，那本来就是一回事。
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

export async function runSync(deps: SyncEngineDeps): Promise<SyncReport> {
  const now = deps.now ?? Date.now
  const started = now()
  const token = await deps.secrets.get(GITHUB_TOKEN_NAME)
  if (!token) throw new SyncNotConfiguredError()
  const { db } = deps
  const gh = createGitHub({ token, fetchImpl: deps.fetchImpl, endpoint: deps.endpoint, repo: deps.repo })
  try {
    const report = await sync(gh, db, started, now)
    write(db, KEYS.error, '')
    return report
  } catch (err) {
    write(db, KEYS.error, JSON.stringify({ at: now(), message: err instanceof Error ? err.message : String(err) }))
    throw err
  }
}

async function sync(gh: GitHubClient, db: DatabaseSync, started: number, now: () => number): Promise<SyncReport> {
  const device = getDeviceId(db)
  const branch = (await gh.repo()).defaultBranch
  const tree = await gh.recordTree(branch)

  // ---- 拉取 ----
  let known: Record<string, string> = {}
  const stored = read(db, KEYS.tree)
  if (stored) known = JSON.parse(stored) as Record<string, string>
  const next: Record<string, string> = { ...known }

  let pulled = 0
  let files = 0
  // 这次从远端并进来的记录：它们已经在别的设备的文件里，不该再从这里推回去
  const fromRemote = new Set<string>()
  for (const [path, sha] of tree) {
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
        next[path] = (await gh.putText(path, content, sha, commitMessage)).sha
        pushed += lines.length
        // 写回去的内容里如果带着别处加的记录（重试时读进来的），它们还没进本地库，在这里补上
        pulled += applyLines(db, parseLines(content)).added
        break
      } catch (err) {
        if (err instanceof GitHubError && err.status === 409 && attempt === 0) {
          for (const [p, s] of await gh.recordTree(branch)) tree.set(p, s)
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
  return { pulled, pushed, files, ms: now() - started }
}
