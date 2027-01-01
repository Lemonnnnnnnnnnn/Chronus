import path from 'node:path'
import { backfillAttemptScope } from '../backfill'
import type { Bank } from '../bank'
import type { ImageStore } from '../images'
import type { SecretStore } from '../secrets'
import type { BankJob, BankJobState, BankState, BankUpdate, Subject, SyncReport, SyncStatus } from '../../shared/types'
import { getDeviceId, getSyncedAt, getSyncError, pendingCount, runSync, SyncNotConfiguredError, type SyncEngineDeps } from './engine'
import { createGitHub, GITHUB_TOKEN_NAME, GitHubError, type GitHubClient, type GitHubOptions } from './github'
import { fetchForGitHub, getGitHubProxy } from './proxy'
import { compareBank, installBank, pendingDownloadBytes, readBankPackage, type BankPackage, type InstallEvent } from './bank'

/**
 * 同步服务：管触发时机和状态，真正的同步在 engine.ts 里。
 *
 *   启动一会儿之后同步一次，之后每 15 分钟一次
 *   本地记录有改动（答了一道题、生成了一条解析），停下手 8 秒后同步
 *   退出应用前把还没推出去的记录推完
 *   每次同步顺手看一眼题库清单：远端有别的版本就在状态里标出来，本地还没装题库的直接开始下载
 */

export interface SyncServiceOptions extends SyncEngineDeps {
  dataDir: string
  banks: Record<Subject, Bank>
  images: Record<Subject, ImageStore>
  /** 自动同步的时机。默认开启；只在配置了令牌之后才真的会跑 */
  auto?: boolean
}

const subjects: Subject[] = ['xingce', 'shenlun']

const STARTUP_DELAY_MS = 10_000
const INTERVAL_MS = 15 * 60_000
const DEBOUNCE_MS = 8_000

const finished = (job: BankJob): boolean => job.state === 'done' || job.state === 'error'

export class SyncService {
  private running: Promise<SyncReport> | null = null
  private startup: NodeJS.Timeout | null = null
  private interval: NodeJS.Timeout | null = null
  private debounce: NodeJS.Timeout | null = null
  private stopped = false
  private token: string | null = null
  private packages: Partial<Record<Subject, BankPackage | null>> = {}
  private job: BankJob | null = null

  constructor(private readonly opts: SyncServiceOptions) {}

  async init(): Promise<void> {
    this.token = await this.opts.secrets.get(GITHUB_TOKEN_NAME)
    if (this.opts.auto === false) return
    this.startup = setTimeout(() => void this.autoRun(), STARTUP_DELAY_MS)
    this.interval = setInterval(() => void this.autoRun(), INTERVAL_MS)
    // 定时器不撑着进程：开发用的独立服务靠监听端口活着
    this.startup.unref()
    this.interval.unref()
  }

  /** 本地记录变了：停下手之后同步一次 */
  notify(): void {
    if (!this.token || this.stopped) return
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = null
      void this.autoRun()
    }, DEBOUNCE_MS)
    this.debounce.unref()
  }

  /** 现在同步一次。已经在同步中就直接跟着那次 */
  run(): Promise<SyncReport> {
    if (!this.running) {
      this.running = this.execute().finally(() => {
        this.running = null
      })
    }
    return this.running
  }

  get busy(): boolean {
    return this.running !== null
  }

  status(): SyncStatus {
    const { db } = this.opts
    return {
      configured: !!this.token,
      hint: this.token ? `····${this.token.slice(-4)}` : null,
      proxy: getGitHubProxy(db),
      device: getDeviceId(db),
      repo: this.client('').name,
      busy: this.busy,
      pending: pendingCount(db),
      lastSyncAt: getSyncedAt(db),
      lastError: getSyncError(db)?.message ?? null,
      // 本地装了、或者远端有题库包的科目才列出来（比如申论的题库还没有的时候就不提它）
      bank: subjects
        .map((subject) => {
          const installed = this.opts.banks[subject].info
          const pkg = this.packages[subject]
          const dir = path.join(this.opts.dataDir, 'bank', subject)
          // 没装的直接给安装；装了的按版本和时间比（compareBank）。本地比远端新是在这台机器上改过题库还没发布，
          // 不提示更新——一点下载就把本地改动覆盖回去了
          const order = pkg && installed ? compareBank(installed, pkg) : 'remote'
          return {
            subject,
            installed,
            update: pkg && order === 'remote'
              ? { version: pkg.version, questions: pkg.questions, bytes: pendingDownloadBytes(pkg, dir, subject) }
              : null,
            unpublished: pkg && order === 'local' ? { version: pkg.version } : null,
          }
        })
        .filter((b) => b.installed !== null || b.update !== null),
      job: this.job,
    }
  }

  /** 保存令牌：先确认它确实能访问数据仓库、仓库是私有的，再存进钥匙串，然后马上同步一次 */
  async saveToken(token: string): Promise<SyncStatus> {
    const gh = this.client(token)
    const repo = await gh.repo()
    if (!repo.isPrivate) {
      throw new GitHubError(0, `${gh.name} 是公开仓库。题库只能放在私有仓库里，请先把它改成私有`)
    }
    await this.opts.secrets.set(GITHUB_TOKEN_NAME, token)
    this.token = token
    this.stopped = false
    try {
      await this.run()
    } catch {
      // 第一次同步没成（比如断网）不影响保存令牌，原因会显示在状态里
    }
    return this.status()
  }

  async clearToken(): Promise<SyncStatus> {
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
    await this.opts.secrets.delete(GITHUB_TOKEN_NAME)
    this.token = null
    this.packages = {}
    return this.status()
  }

  /** 开始下载安装题库。已有任务在跑，或者清单里没有这个科目时返回 false */
  startBankInstall(subject: Subject): boolean {
    const pkg = this.packages[subject]
    if (!pkg || !this.token || (this.job && !finished(this.job))) return false
    const now = this.opts.now ?? Date.now
    const dir = path.join(this.opts.dataDir, 'bank', subject)
    const job: BankJob = {
      subject,
      state: 'connecting',
      received: 0,
      total: pendingDownloadBytes(pkg, dir, subject),
      message: '',
      startedAt: now(),
      finishedAt: null,
    }
    this.job = job
    const onEvent = (e: InstallEvent): void => {
      if (e.step === 'connecting' || e.step === 'installing') job.state = e.step
      else if (e.step === 'downloading') {
        job.state = 'downloading'
        job.received = e.received
        job.total = e.total
      } else if (e.step === 'verifying') job.state = 'verifying'
      else job.state = 'done'
    }
    const bank = this.opts.banks[subject]
    void installBank({
      subject,
      dir,
      gh: this.client(this.token),
      pkg,
      on: onEvent,
      release: () => {
        bank.close()
        this.opts.images[subject].release()
      },
      reload: () => {
        bank.load()
        // 新装的题库可能有启动回填时查不到的题：再补一遍
        backfillAttemptScope(this.opts.db, this.opts.banks)
      },
    }).then(
      () => {
        job.finishedAt = now()
        // 还有别的科目没装（比如之后加了申论）：接着装
        this.installMissing()
      },
      (err: unknown) => {
        job.state = 'error'
        job.message = err instanceof Error ? err.message : String(err)
        job.finishedAt = now()
      },
    )
    return true
  }

  /** 退出前调用：停掉定时器，把还没推出去的记录尽量推完 */
  async flush(timeoutMs = 6000): Promise<void> {
    this.stop()
    if (this.running) {
      await settle(this.running, timeoutMs)
      return
    }
    if (!this.token || pendingCount(this.opts.db) === 0) return
    await settle(runSync(this.opts), timeoutMs)
  }

  stop(): void {
    this.stopped = true
    for (const t of [this.startup, this.interval, this.debounce]) if (t) clearTimeout(t)
    this.startup = this.interval = this.debounce = null
  }

  private client(token: string): GitHubClient {
    return createGitHub({
      token,
      fetchImpl: fetchForGitHub(this.opts.db, this.opts.fetchImpl),
      endpoint: this.opts.endpoint,
      repo: this.opts.repo,
    })
  }

  private async autoRun(): Promise<void> {
    if (!this.token) return
    try {
      await this.run()
    } catch {
      // 自动同步失败不打扰用户，原因留在状态里
    }
  }

  private async execute(): Promise<SyncReport> {
    const report = await runSync(this.opts)
    await this.refreshPackages()
    this.installMissing()
    return report
  }

  /** 读题库清单。读不到不影响记录同步 */
  private async refreshPackages(): Promise<void> {
    if (!this.token) return
    const gh = this.client(this.token)
    for (const subject of subjects) this.packages[subject] = await readBankPackage(gh, subject)
  }

  /** 本地还没装题库、远端又有题库包：直接开始下载。同一时间只装一个 */
  private installMissing(): void {
    for (const subject of subjects) {
      if (!this.opts.banks[subject].ready && this.packages[subject] && this.startBankInstall(subject)) return
    }
  }
}

const settle = (p: Promise<unknown>, timeoutMs: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    p.catch(() => {}).finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })

export { SyncNotConfiguredError }
