import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Download, Globe, KeyRound, Link2Off, RefreshCw, RotateCcw } from 'lucide-react'
import type { BankJob, BankState, SyncStatus } from '../../shared/types'
import { ApiError, api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatAgo, formatCount } from '../lib/format'
import styles from './SyncPanel.module.css'

/**
 * 设置页的「同步」：保存令牌、看同步状态、手动同步、管理题库版本。
 * 它只做展示和触发；令牌存在系统钥匙串里，接口只回「存没存、末四位」。
 */

const TOKEN_HELP_URL = 'https://github.com/settings/personal-access-tokens/new'
const SUBJECT_NAME = { xingce: '行测', shenlun: '申论' } as const
const ACTIVE_JOB: ReadonlySet<BankJob['state']> = new Set(['connecting', 'downloading', 'verifying', 'installing'])

const mb = (bytes: number): string => `${Math.round(bytes / 1048576)} MB`

type Message = { kind: 'ok' | 'bad'; text: string } | null

/** 接口出错时带上它自己写的原因（同步和令牌的接口都会给一句话） */
const reason = (err: unknown, fallback: string): string => {
  const body = err instanceof ApiError ? ((err.body as { message?: unknown } | null) ?? null) : null
  return typeof body?.message === 'string' ? body.message : describeError(err) || fallback
}

export default function SyncPanel({ onBankChange }: { onBankChange?: () => void }) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [token, setToken] = useState('')
  const [editing, setEditing] = useState(false)
  const [proxyEditing, setProxyEditing] = useState(false)
  const [proxyInput, setProxyInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>(null)

  // 同步中、下载中刷得快一点；平时几秒看一眼，在别的页面触发的同步也能反映出来
  useEffect(() => {
    let alive = true
    let timer = 0
    const load = async (): Promise<void> => {
      let active = false
      try {
        const s = await api.get<SyncStatus>('/api/sync/status')
        if (!alive) return
        setStatus(s)
        active = s.busy || (!!s.job && ACTIVE_JOB.has(s.job.state))
      } catch {
        // 本地服务没起来时页面上别的地方已经报错了，这里不重复
      }
      if (alive) timer = window.setTimeout(() => void load(), active ? 600 : 4000)
    }
    void load()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [])

  // 题库装好或者更新之后，页面上别处显示的题库信息也要跟着变
  const installedKey = status?.bank.map((b) => b.installed?.version ?? '').join('|')
  useEffect(() => {
    if (installedKey !== undefined) onBankChange?.()
  }, [installedKey])

  // 成功的提示看一眼就够了，过几秒收起；出错的留着
  useEffect(() => {
    if (message?.kind !== 'ok') return
    const timer = window.setTimeout(() => setMessage(null), 8000)
    return () => window.clearTimeout(timer)
  }, [message])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!token.trim() || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const s = await api.put<SyncStatus>('/api/sync/token', { token })
      setStatus(s)
      setToken('')
      setEditing(false)
      // 保存时会顺带同步一次；没成的话原因在状态里
      setMessage(s.lastError ? { kind: 'bad', text: `令牌已保存，但第一次同步没有成功：${s.lastError}` } : { kind: 'ok', text: '令牌已保存，已经同步过一次。' })
    } catch (err) {
      setMessage({ kind: 'bad', text: reason(err, '没有保存成功') })
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    setMessage(null)
    try {
      setStatus(await api.del<SyncStatus>('/api/sync/token'))
      setMessage({ kind: 'ok', text: '已断开。同步过的做题记录和已装的题库都还在这台设备上。' })
    } catch (err) {
      setMessage({ kind: 'bad', text: reason(err, '没有断开成功') })
    } finally {
      setBusy(false)
    }
  }

  const runNow = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const r = await api.post<{ report: { pulled: number; pushed: number; uploads?: { pulled: number; pushed: number } }; sync: SyncStatus }>('/api/sync/run')
      setStatus(r.sync)
      const { pulled, pushed, uploads } = r.report
      const moved = [
        pulled || pushed ? `推送了 ${pushed} 条，取回了 ${pulled} 条` : '',
        uploads?.pushed || uploads?.pulled ? `图片传了 ${uploads.pushed} 张、收了 ${uploads.pulled} 张` : '',
      ].filter(Boolean)
      setMessage({ kind: 'ok', text: moved.length ? `同步完成：${moved.join('；')}。` : '同步完成，各台设备的记录已经一致。' })
    } catch (err) {
      setMessage({ kind: 'bad', text: reason(err, '同步没有成功') })
    } finally {
      setBusy(false)
    }
  }

  const install = async (subject: BankState['subject']) => {
    setMessage(null)
    try {
      const r = await api.post<{ sync: SyncStatus }>('/api/sync/bank/install', { subject })
      setStatus(r.sync)
    } catch (err) {
      setMessage({ kind: 'bad', text: reason(err, '没有开始下载') })
    }
  }

  const saveProxy = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setMessage(null)
    try {
      const s = await api.put<SyncStatus>('/api/sync/proxy', { url: proxyInput })
      setStatus(s)
      setProxyEditing(false)
      setMessage({ kind: 'ok', text: s.proxy ? '代理已保存，之后同步和下载题库都走它。' : '已改回直连。' })
    } catch (err) {
      setMessage({ kind: 'bad', text: reason(err, '没有保存成功') })
    } finally {
      setBusy(false)
    }
  }

  if (!status) return <p className={styles.status}>…</p>

  const job = status.job
  const jobActive = !!job && ACTIVE_JOB.has(job.state)

  return (
    <div className={styles.panel}>
      {!status.configured && <p className={styles.desc}>还没有启用。做题记录通过 GitHub 私有仓库在设备之间同步，题库也从这里下载。</p>}

      {!status.configured || editing ? (
        <>
          <form className={styles.form} onSubmit={(e) => void save(e)}>
            <input
              className={styles.input}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="GitHub 访问令牌"
              placeholder={status.configured ? '粘贴新的访问令牌' : '粘贴访问令牌'}
              value={token}
              onChange={(e) => {
                setToken(e.target.value)
                setMessage(null)
              }}
            />
            <button type="submit" className="btn btn--primary" disabled={!token.trim() || busy}>
              {status.configured ? '换用这枚令牌' : '保存并连接'}
            </button>
            {status.configured && (
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  setEditing(false)
                  setToken('')
                }}
              >
                取消
              </button>
            )}
          </form>
          <p className={styles.help}>
            {status.configured ? (
              <>新令牌同样要对这个仓库有 Contents 读写权限。换好之后会马上用新令牌同步一次。</>
            ) : (
              <>
                需要一枚细粒度访问令牌（Personal access token）：Repository access 只选 <b className="num">{status.repo}</b>，Permissions 里把 Contents 设为
                Read and write。还没有的话到 GitHub{' '}
                <a href={TOKEN_HELP_URL} target="_blank" rel="noreferrer">
                  新建一枚 →
                </a>
                。令牌只存在这台设备的钥匙串里，不随做题记录同步，换一台设备要重新填。
              </>
            )}
          </p>
        </>
      ) : (
        <div className={styles.connected}>
          <div className={styles.info}>
            <div className={styles.facts}>
              <span className={styles.dot} data-bad={!!status.lastError} aria-hidden />
              <span className={styles.lead}>已连接</span>
              <span className={styles.fact}>
                令牌 <span className="num">{status.hint}</span>
              </span>
              <span className={styles.fact}>
                本机代号 <span className="num">{status.device}</span>
              </span>
            </div>
            <p className={styles.status} role="status">
              {status.lastError ? (
                <span className={styles.bad}>上次同步没有成功：{status.lastError}</span>
              ) : status.busy ? (
                '正在同步…'
              ) : status.lastSyncAt ? (
                <>
                  上次同步 {formatAgo(status.lastSyncAt)}
                  {status.pending > 0 && (
                    <>
                      {' '}
                      · 还有 <b className="num">{status.pending}</b> 条改动没推送
                    </>
                  )}
                </>
              ) : (
                '还没有同步过'
              )}
            </p>
          </div>
          <div className={styles.actions}>
            <button type="button" className="btn btn--sm" disabled={status.busy} onClick={() => void runNow()}>
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
              {status.busy ? '正在同步…' : '立即同步'}
            </button>
            <span className={styles.actionsRow}>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setEditing(true)
                  setMessage(null)
                }}
              >
                <KeyRound size={13} strokeWidth={1.75} aria-hidden />
                更换令牌
              </button>
              <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void disconnect()}>
                <Link2Off size={13} strokeWidth={1.75} aria-hidden />
                断开
              </button>
            </span>
          </div>
        </div>
      )}

      {message && (
        <p className={`${styles.status} ${message.kind === 'bad' ? styles.bad : styles.ok}`} role={message.kind === 'bad' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {proxyEditing ? (
        <form className={styles.proxyForm} onSubmit={(e) => void saveProxy(e)}>
          <input
            className={styles.input}
            autoComplete="off"
            spellCheck={false}
            aria-label="代理地址"
            placeholder="http://127.0.0.1:7890"
            value={proxyInput}
            onChange={(e) => setProxyInput(e.target.value)}
          />
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
            保存
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setProxyEditing(false)}>
            取消
          </button>
          <p className={`${styles.help} ${styles.proxyHelp}`}>
            同步和题库下载都从这个 HTTP 代理过；留空保存就是改回直连。地址随做题记录一起同步，别的设备也用得上。
          </p>
        </form>
      ) : (
        <div className={styles.proxy}>
          <div className={styles.proxyRow}>
            <span className={styles.bankName}>代理</span>
            <span className={styles.bankInfo}>
              <span className={styles.bankMain}>
                {status.proxy ? <span className="num">{status.proxy}</span> : '直连 GitHub'}
              </span>
              <span className={styles.bankSub}>
                {status.proxy ? '同步和题库下载都从这个地址过' : '访问 GitHub 慢的话，填一个本地代理地址'}
              </span>
            </span>
            <span className={styles.bankAction}>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setProxyInput(status.proxy ?? '')
                  setProxyEditing(true)
                  setMessage(null)
                }}
              >
                <Globe size={13} strokeWidth={1.75} aria-hidden />
                {status.proxy ? '改代理' : '设置代理'}
              </button>
            </span>
          </div>
        </div>
      )}

      {status.configured && status.bank.length > 0 && (
        <div className={styles.banks}>
          {status.bank.map((bank) => (
            <BankRow key={bank.subject} bank={bank} job={job?.subject === bank.subject ? job : null} onInstall={() => void install(bank.subject)} />
          ))}
        </div>
      )}
    </div>
  )
}

function BankRow({ bank, job, onInstall }: { bank: BankState; job: BankJob | null; onInstall: () => void }) {
  const active = !!job && ACTIVE_JOB.has(job.state)
  const failed = job?.state === 'error'
  const fresh = job?.state === 'done'

  let main: ReactNode
  let sub: ReactNode = null
  if (active) {
    const pct = job.total ? Math.round((job.received / job.total) * 100) : 0
    const text =
      job.state === 'connecting'
        ? '正在连接…'
        : job.state === 'installing'
          ? '正在安装…'
          : job.state === 'verifying'
            ? '正在核对文件…'
            : `正在下载 ${pct}% · ${mb(job.received)} / ${mb(job.total)}`
    main = <span className={styles.progress}>{text}</span>
    sub = (
      <span className={styles.bar} aria-hidden>
        <span className={styles.barFill} style={{ width: `${pct}%` }} />
      </span>
    )
  } else if (failed) {
    main = <span className={styles.bad}>{job.message}</span>
    if (bank.installed) sub = `现在用的还是 ${bank.installed.version}`
  } else if (bank.installed) {
    main = (
      <>
        <span className="num">{bank.installed.version}</span> · {formatCount(bank.installed.questions)} 题
      </>
    )
    if (fresh) sub = <span className={styles.ok}>刚刚更新</span>
    else if (bank.update) {
      sub = (
        <>
          有新版本 <b className="num">{bank.update.version}</b> · {mb(bank.update.bytes)}
        </>
      )
    } else if (bank.unpublished) sub = <>本地改动还没发布，远端还是 <b className="num">{bank.unpublished.version}</b></>
    else sub = '已是最新'
  } else {
    main = <span className={styles.lead}>还没有安装</span>
    if (bank.update) sub = `可安装 ${bank.update.version} · ${formatCount(bank.update.questions)} 题 · ${mb(bank.update.bytes)}`
  }

  const canInstall = !active && !!bank.update
  return (
    <div className={styles.bank}>
      <span className={styles.bankName}>{SUBJECT_NAME[bank.subject]}题库</span>
      <span className={styles.bankInfo}>
        <span className={styles.bankMain}>{main}</span>
        {sub && <span className={styles.bankSub}>{sub}</span>}
      </span>
      <span className={styles.bankAction}>
        {canInstall && (
          <button type="button" className="btn btn--sm" onClick={onInstall}>
            {failed ? <RotateCcw size={13} strokeWidth={1.75} aria-hidden /> : <Download size={13} strokeWidth={1.75} aria-hidden />}
            {bank.installed ? '更新' : failed ? '重试' : '安装题库'}
          </button>
        )}
      </span>
    </div>
  )
}
