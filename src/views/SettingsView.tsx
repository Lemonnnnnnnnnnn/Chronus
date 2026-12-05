import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AiSettings, BankInfo, Health, SettingsInfo } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import SyncPanel from '../components/SyncPanel'
import UpdatePanel from '../components/UpdatePanel'
import { ApiError, api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount } from '../lib/format'
import { usePrefs } from '../lib/prefs'
import styles from './SettingsView.module.css'

const ANSWER_MODES = [
  { value: 'confirm', label: '选择后确认', desc: '选好选项后按回车或点「确认答案」才提交，可以反复改选。' },
  { value: 'instant', label: '点击即提交', desc: '点到哪个选项就按哪个判对错，没有反悔的机会，更接近考场。' },
] as const

const THEMES = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
] as const

export default function SettingsView() {
  const [prefs, setPrefs] = usePrefs()
  const [settings, setSettings] = useState<SettingsInfo | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [bank, setBank] = useState<BankInfo | null>(null)
  const [key, setKey] = useState('')
  const [keyState, setKeyState] = useState<{ error: string | null; saved: boolean }>({ error: null, saved: false })
  const [test, setTest] = useState<{ status: 'idle' | 'running' | 'ok' | 'error'; text: string }>({ status: 'idle', text: '' })
  const [busy, setBusy] = useState(false)

  /** 题库和版本信息：题库下载、更新之后要重新取 */
  const loadFacts = useCallback(() => {
    api.get<Health>('/api/health').then(setHealth, () => {})
    api
      .get<{ banks: Record<string, BankInfo> }>('/api/bank')
      .then((r) => setBank(r.banks.xingce ?? null), () => {})
  }, [])
  useEffect(() => {
    api.get<SettingsInfo>('/api/settings').then(setSettings, () => {})
    loadFacts()
  }, [loadFacts])

  const mode = ANSWER_MODES.find((m) => m.value === prefs.answerMode) ?? ANSWER_MODES[0]

  /** 真调一次模型，确认这把 Key 能用（顺便能发现填成了 Coding Plan 的 Key） */
  const runTest = async () => {
    setTest({ status: 'running', text: '正在连接智谱…' })
    try {
      const r = await api.post<{ ok: true; model: string; ms: number }>('/api/ai/test')
      setTest({ status: 'ok', text: `连接正常：${r.model} 响应用了 ${(r.ms / 1000).toFixed(1)} 秒` })
    } catch (err) {
      const body = err instanceof ApiError ? ((err.body as { message?: unknown } | null) ?? null) : null
      setTest({ status: 'error', text: typeof body?.message === 'string' ? body.message : describeError(err) })
    }
  }

  const saveKey = async (e: FormEvent) => {
    e.preventDefault()
    if (!key.trim() || busy) return
    setBusy(true)
    setKeyState({ error: null, saved: false })
    setTest({ status: 'idle', text: '' })
    try {
      const r = await api.put<{ ai: AiSettings }>('/api/settings/ai-key', { key })
      setSettings((s) => (s ? { ...s, ai: r.ai } : s))
      setKey('')
      setKeyState({ error: null, saved: true })
      await runTest()
    } catch (err) {
      const message = err instanceof ApiError ? ((err.body as { message?: unknown }).message as string | undefined) : undefined
      setKeyState({ error: message ?? describeError(err), saved: false })
    } finally {
      setBusy(false)
    }
  }

  const clearKey = async () => {
    setBusy(true)
    try {
      const r = await api.del<{ ai: AiSettings }>('/api/settings/ai-key')
      setSettings((s) => (s ? { ...s, ai: r.ai } : s))
      setKeyState({ error: null, saved: false })
      setTest({ status: 'idle', text: '' })
    } catch (err) {
      setKeyState({ error: describeError(err), saved: false })
    } finally {
      setBusy(false)
    }
  }

  const ai = settings?.ai

  return (
    <Sheet>
      <TopBar active="settings" />
      <main className={styles.body}>
        <h1 className="label">设置</h1>

        <div className={styles.rows}>
          <Row title="作答" desc={mode.desc}>
            <Cells
              min={130}
              label="作答方式"
              value={[prefs.answerMode]}
              onChange={([m]) => setPrefs({ answerMode: m ?? 'confirm' })}
              options={ANSWER_MODES.map(({ value, label }) => ({ value, label }))}
            />
          </Row>

          <Row title="外观">
            <Cells min={110} label="主题" value={[prefs.theme]} onChange={([t]) => setPrefs({ theme: t ?? 'system' })} options={THEMES.map(({ value, label }) => ({ value, label }))} />
          </Row>

          <Row
            title="AI 解析"
            desc="需要智谱开放平台的标准 API Key。密钥存在这台设备的系统钥匙串里，不随做题记录同步，换一台设备要重新填。生成解析时，这道题的内容（题干、选项、图片和你的作答）会发给智谱。"
          >
            <form className={styles.keyForm} onSubmit={(e) => void saveKey(e)}>
              <input
                className={styles.input}
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label="智谱 API Key"
                placeholder={ai?.configured ? `已保存 ${ai.hint}，要换一把就粘贴到这里` : '粘贴 API Key'}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value)
                  setKeyState((s) => ({ ...s, saved: false }))
                }}
              />
              <button type="submit" className="btn btn--primary" disabled={!key.trim() || busy}>
                保存
              </button>
              {ai?.configured && (
                <>
                  <button type="button" className="btn btn--ghost" disabled={busy || test.status === 'running'} onClick={() => void runTest()}>
                    测试连接
                  </button>
                  <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void clearKey()}>
                    清除
                  </button>
                </>
              )}
            </form>
            <p className={`${styles.status} ${keyState.error ? styles.statusBad : ''}`} role={keyState.error ? 'alert' : 'status'}>
              {keyState.error ?? (keyState.saved ? '已保存。' : ai ? (ai.configured ? `已配置 ${ai.hint}。` : '还没有配置。填入 Key 之后，答题页可以生成 AI 解析。') : '')}
            </p>
            {test.status !== 'idle' && (
              <p
                className={`${styles.status} ${test.status === 'error' ? styles.statusBad : test.status === 'ok' ? styles.statusOk : ''}`}
                role={test.status === 'error' ? 'alert' : 'status'}
              >
                {test.text}
              </p>
            )}
          </Row>

          <Row title="同步">
            <SyncPanel onBankChange={loadFacts} />
          </Row>

          <Row title="数据">
            <dl className={styles.facts}>
              <div>
                <dt>应用版本</dt>
                <dd className="num">{health ? `v${health.version}` : '…'}</dd>
              </div>
              <div>
                <dt>行测题库</dt>
                <dd className="num">{bank ? `${bank.version} · ${formatCount(bank.questions)} 题` : '未安装'}</dd>
              </div>
              <div>
                <dt>数据目录</dt>
                <dd className={styles.path}>{health?.dataDir ?? '…'}</dd>
              </div>
            </dl>
            <UpdatePanel />
          </Row>
        </div>
      </main>
    </Sheet>
  )
}

function Row({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <section className={styles.row}>
      <h2 className={styles.rowTitle}>{title}</h2>
      <div className={styles.rowBody}>
        {desc && <p className={styles.rowDesc}>{desc}</p>}
        {children}
      </div>
    </section>
  )
}
