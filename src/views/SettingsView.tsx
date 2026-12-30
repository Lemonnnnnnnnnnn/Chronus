import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Cloud, Database, Sparkles } from 'lucide-react'
import type { AiSettings, BankInfo, Health, ModelEfforts, SettingsInfo } from '../../shared/types'
import { EFFORT_LABELS, GENERIC_EFFORTS, nearestEffort } from '../../shared/effort'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import SyncPanel from '../components/SyncPanel'
import UpdatePanel from '../components/UpdatePanel'
import { ApiError, api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount } from '../lib/format'
import styles from './SettingsView.module.css'

/** 常用服务的快捷配置：点一下填上基地址；模型自己选，不替你定 */
const AI_PRESETS = [
  { name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { name: '智谱 Coding Plan', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4' },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
]

export default function SettingsView() {
  const [settings, setSettings] = useState<SettingsInfo | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [bank, setBank] = useState<BankInfo | null>(null)
  const [aiForm, setAiForm] = useState({
    baseUrl: '',
    model: '',
    effort: 'low' as AiSettings['effort'],
    shenlunModel: '',
    shenlunEffort: 'low' as AiSettings['effort'],
  })
  const [key, setKey] = useState('')
  const [modelList, setModelList] = useState<string[] | null>(null)
  // 表单里选的模型认哪几档思考深度；null 是还没查到
  const [efforts, setEfforts] = useState<ModelEfforts | null>(null)
  const [shenlunEfforts, setShenlunEfforts] = useState<ModelEfforts | null>(null)
  const [keyState, setKeyState] = useState<{ error: string | null; saved: boolean }>({ error: null, saved: false })
  const [test, setTest] = useState<{ status: 'idle' | 'running' | 'ok' | 'error'; text: string }>({ status: 'idle', text: '' })
  const [busy, setBusy] = useState(false)
  const saves = useRef(Promise.resolve())
  const aiFormRef = useRef(aiForm)
  aiFormRef.current = aiForm

  /** 题库和版本信息：题库下载、更新之后要重新取 */
  const loadFacts = useCallback(() => {
    api.get<Health>('/api/health').then(setHealth, () => {})
    api
      .get<{ banks: Record<string, BankInfo> }>('/api/bank')
      .then((r) => setBank(r.banks.xingce ?? null), () => {})
  }, [])
  useEffect(() => {
    api.get<SettingsInfo>('/api/settings').then(
      (r) => {
        setSettings(r)
        setAiForm({
          baseUrl: r.ai.baseUrl,
          model: r.ai.model ?? '',
          effort: r.ai.effort,
          shenlunModel: r.ai.shenlunModel ?? '',
          shenlunEffort: r.ai.shenlunEffort ?? 'low',
        })
      },
      () => {},
    )
    loadFacts()
  }, [loadFacts])

  // 换了模型（或者换了服务商）就问一次它认哪几档思考深度，服务端按「服务商 + 模型」缓存着。
  // 表单里选的档位它不认时，换成最接近的一档，下一次失焦保存时一起存
  const model = aiForm.model.trim()
  const savedBaseUrl = settings?.ai.baseUrl
  useEffect(() => {
    let cancelled = false
    if (!model) {
      setEfforts(null)
      return
    }
    const m = model
    api.get<ModelEfforts>(`/api/ai/efforts?model=${encodeURIComponent(m)}`).then(
      (r) => {
        if (cancelled) return
        setEfforts(r)
        const current = aiFormRef.current
        const next = nearestEffort(current.effort, r.efforts)
        if (next && next !== current.effort) setAiForm((f) => (f.model.trim() === m ? { ...f, effort: next } : f))
      },
      () => {
        if (!cancelled) setEfforts({ model: m, efforts: [...GENERIC_EFFORTS], source: 'unknown' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [model, savedBaseUrl])

  const shenlunModel = aiForm.shenlunModel.trim()
  useEffect(() => {
    let cancelled = false
    if (!shenlunModel) {
      setShenlunEfforts(null)
      return
    }
    const m = shenlunModel
    api.get<ModelEfforts>(`/api/ai/efforts?model=${encodeURIComponent(m)}`).then(
      (r) => {
        if (cancelled) return
        setShenlunEfforts(r)
        const current = aiFormRef.current
        const next = nearestEffort(current.shenlunEffort, r.efforts)
        if (next && next !== current.shenlunEffort) {
          setAiForm((f) => (f.shenlunModel.trim() === m ? { ...f, shenlunEffort: next } : f))
        }
      },
      () => {
        if (!cancelled) setShenlunEfforts({ model: m, efforts: [...GENERIC_EFFORTS], source: 'unknown' })
      },
    )
    return () => {
      cancelled = true
    }
  }, [shenlunModel, savedBaseUrl])

  /** 真调一次模型，确认这把 Key 和地址能用 */
  const runTest = async () => {
    setTest({ status: 'running', text: '正在连接接口…' })
    try {
      const r = await api.post<{ ok: true; model: string; ms: number }>('/api/ai/test')
      setTest({ status: 'ok', text: `连接正常：${r.model} 响应用了 ${(r.ms / 1000).toFixed(1)} 秒` })
    } catch (err) {
      const body = err instanceof ApiError ? ((err.body as { message?: unknown } | null) ?? null) : null
      setTest({ status: 'error', text: typeof body?.message === 'string' ? body.message : describeError(err) })
    }
  }

  const aiSaved = settings?.ai
  const aiDirty =
    !!key.trim() ||
    aiForm.baseUrl !== (aiSaved?.baseUrl ?? '') ||
    aiForm.model !== (aiSaved?.model ?? '') ||
    aiForm.effort !== (aiSaved?.effort ?? 'low') ||
    aiForm.shenlunModel !== (aiSaved?.shenlunModel ?? '') ||
    aiForm.shenlunEffort !== (aiSaved?.shenlunEffort ?? 'low')

  const doSave = async (form = aiForm): Promise<boolean> => {
    if (!settings || (!aiDirty && form === aiForm)) return false
    const pending = saves.current.then(async () => {
      setBusy(true)
      setKeyState({ error: null, saved: false })
      setTest({ status: 'idle', text: '' })
      try {
        const r = await api.put<{ ai: AiSettings }>('/api/settings/ai', {
          key: key.trim() || undefined,
          baseUrl: form.baseUrl,
          model: form.model,
          effort: form.effort,
          shenlunModel: form.shenlunModel,
          shenlunEffort: form.shenlunEffort,
        })
        setSettings((s) => (s ? { ...s, ai: r.ai } : s))
        setAiForm((current) =>
          current === form
            ? {
                baseUrl: r.ai.baseUrl,
                model: r.ai.model ?? '',
                effort: r.ai.effort,
                shenlunModel: r.ai.shenlunModel ?? '',
                shenlunEffort: r.ai.shenlunEffort ?? 'low',
              }
            : current,
        )
        setKey((current) => current === key ? '' : current)
        setKeyState({ error: null, saved: true })
        return true
      } catch (err) {
        const message = err instanceof ApiError ? ((err.body as { message?: unknown }).message as string | undefined) : undefined
        setKeyState({ error: message ?? describeError(err), saved: false })
        return false
      } finally {
        setBusy(false)
      }
    })
    saves.current = pending.then(() => {})
    return pending
  }

  const saveAi = async (e: FormEvent) => {
    e.preventDefault()
    await doSave()
  }

  /** 从服务商拉模型列表。有未保存的改动先静默保存——拉取用的就是存好的配置 */
  const fetchModels = useCallback(
    async (): Promise<boolean> => {
      await saves.current
      setTest({ status: 'idle', text: '' })
      try {
        const r = await api.get<{ models: string[] }>('/api/ai/models')
        setModelList(r.models)
        return true
      } catch (err) {
        const body = err instanceof ApiError ? ((err.body as { message?: unknown } | null) ?? null) : null
        setTest({ status: 'error', text: typeof body?.message === 'string' ? body.message : describeError(err) })
        return false
      }
    },
    // 依赖跟着可改的配置走；保存中到完成的切换也要重建
    [],
  )

  // 配置就绪（或地址变了）就自动拉模型列表，不用点按钮；失败时留在手动输入
  useEffect(() => {
    if (settings?.ai?.configured) void fetchModels()
    // fetchModels 在依赖变化时会重建，这里只认「配置好了」这个事实
  }, [settings?.ai?.configured, settings?.ai?.baseUrl])

  const clearKey = async () => {
    await saves.current
    setBusy(true)
    try {
      const r = await api.del<{ ai: AiSettings }>('/api/settings/ai-key')
      setSettings((s) => (s ? { ...s, ai: r.ai } : s))
      setKey('')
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
        <div className={styles.rows}>
          <Row
            title="AI 解析"
            icon={<Sparkles size={14} strokeWidth={1.75} aria-hidden />}
            desc="任何 OpenAI 兼容的服务都可以：填接口地址（以 /v4、/v1 结尾的基地址，不带 /chat/completions）、API Key，并选择模型。生成解析时，这道题的内容（题干、选项、图片和你的作答）会发给所配的服务。密钥存在这台设备的系统钥匙串里，不随做题记录同步，换一台设备要重新填。"
          >
            <form className={styles.aiForm} onSubmit={(e) => void saveAi(e)}>
              <label className={styles.field} onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void doSave()
              }}>
                <span>接口地址</span>
                <input
                  className={styles.input}
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="接口地址"
                  placeholder="https://open.bigmodel.cn/api/paas/v4"
                  value={aiForm.baseUrl}
                  onChange={(e) => {
                    setAiForm((f) => ({ ...f, baseUrl: e.target.value }))
                    setKeyState((s) => ({ ...s, saved: false }))
                  }}
                />
                <span className={styles.presets}>
                  {AI_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => {
                        const form = { ...aiForm, baseUrl: p.baseUrl }
                        setAiForm(form)
                        void doSave(form)
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </span>
              </label>
              <label className={styles.field} onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void doSave()
              }}>
                <span>通用模型（行测及未单独配置的模块使用）</span>
                {modelList && (
                  <div className={styles.keyActions}>
                    <select
                      className={styles.select}
                      aria-label="模型"
                      value={aiForm.model}
                      onChange={(e) => {
                        setAiForm((f) => ({ ...f, model: e.target.value }))
                        setKeyState((s) => ({ ...s, saved: false }))
                      }}
                    >
                      <option value="">（选择模型…）</option>
                      {aiForm.model && !modelList.includes(aiForm.model) && (
                        <option value={aiForm.model}>{aiForm.model}（手动填的）</option>
                      )}
                      {modelList.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => setModelList(null)}>
                      手动输入
                    </button>
                  </div>
                )}

                {!modelList && <input className={styles.input} aria-label="模型" value={aiForm.model}
                  onChange={(e) => {
                    setAiForm((f) => ({ ...f, model: e.target.value }))
                    setKeyState((s) => ({ ...s, saved: false }))
                  }} />}
              </label>
              <div className={styles.field}>
                <span>思考深度</span>
                {efforts === null ? (
                  <p className={styles.status} role="status">{model ? '正在确认这个模型支持哪几档…' : '先选一个模型'}</p>
                ) : efforts.efforts.length === 0 ? (
                  <p className={styles.status}>这个模型不能调思考深度{efforts.source === 'unknown' ? '' : '，想不想、想多久由模型自己决定'}</p>
                ) : (
                  <>
                    <Cells
                      min={84}
                      label="思考深度"
                      value={[aiForm.effort]}
                      onChange={([e]) => {
                        if (!e) return
                        const form = { ...aiForm, effort: e }
                        setAiForm(form)
                        setKeyState((s) => ({ ...s, saved: false }))
                        void doSave(form)
                      }}
                      options={efforts.efforts.map((value) => ({ value, label: EFFORT_LABELS[value] }))}
                    />
                    {efforts.source === 'unknown' && (
                      <p className={styles.status}>没能确认这个模型认哪几档，先按通用的三档给；服务不认的话，生成时会报错</p>
                    )}
                  </>
                )}
              </div>
              <label
                className={styles.field}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void doSave()
                }}
              >
                <span>申论专用模型（留空则跟随上方通用模型）</span>
                {modelList && (
                  <div className={styles.keyActions}>
                    <select
                      className={styles.select}
                      aria-label="申论专用模型"
                      value={aiForm.shenlunModel}
                      onChange={(e) => {
                        const form = { ...aiForm, shenlunModel: e.target.value }
                        setAiForm(form)
                        setKeyState((s) => ({ ...s, saved: false }))
                        void doSave(form)
                      }}
                    >
                      <option value="">（跟随通用模型）</option>
                      {aiForm.shenlunModel && !modelList.includes(aiForm.shenlunModel) && (
                        <option value={aiForm.shenlunModel}>{aiForm.shenlunModel}（手动填的）</option>
                      )}
                      {modelList.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {!modelList && (
                  <input
                    className={styles.input}
                    aria-label="申论专用模型"
                    placeholder="留空跟随通用模型，例如 glm-5.4"
                    value={aiForm.shenlunModel}
                    onChange={(e) => {
                      setAiForm((f) => ({ ...f, shenlunModel: e.target.value }))
                      setKeyState((s) => ({ ...s, saved: false }))
                    }}
                  />
                )}
              </label>
              {shenlunModel && (
                <div className={styles.field}>
                  <span>申论思考深度</span>
                  {shenlunEfforts === null ? (
                    <p className={styles.status} role="status">正在确认这个模型支持哪几档…</p>
                  ) : shenlunEfforts.efforts.length === 0 ? (
                    <p className={styles.status}>
                      这个模型不能调思考深度{shenlunEfforts.source === 'unknown' ? '' : '，想不想、想多久由模型自己决定'}
                    </p>
                  ) : (
                    <>
                      <Cells
                        min={84}
                        label="申论思考深度"
                        value={[aiForm.shenlunEffort]}
                        onChange={([e]) => {
                          if (!e) return
                          const form = { ...aiForm, shenlunEffort: e }
                          setAiForm(form)
                          setKeyState((s) => ({ ...s, saved: false }))
                          void doSave(form)
                        }}
                        options={shenlunEfforts.efforts.map((value) => ({ value, label: EFFORT_LABELS[value] }))}
                      />
                      {shenlunEfforts.source === 'unknown' && (
                        <p className={styles.status}>没能确认这个模型认哪几档，先按通用的三档给；服务不认的话，生成时会报错</p>
                      )}
                    </>
                  )}
                </div>
              )}
              <label className={styles.field} onBlur={(e) => {
                if (e.target instanceof HTMLInputElement) void doSave()
              }}>
                <span>API Key</span>
                <div className={styles.keyActions}>
                  <input
                    className={styles.input}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="API Key"
                    placeholder={ai?.configured ? '已保存，不动它就留空' : '粘贴 API Key'}
                    value={key}
                    onChange={(e) => {
                      setKey(e.target.value)
                      setKeyState((s) => ({ ...s, saved: false }))
                    }}
                  />
                  {ai?.configured && (
                    <>
                      <button type="button" className="btn btn--ghost" disabled={busy || test.status === 'running'} onClick={() => void saves.current.then(runTest)}>
                        测试连接
                      </button>
                      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void clearKey()}>
                        清除密钥
                      </button>
                    </>
                  )}
                </div>
              </label>
            </form>
            <p className={`${styles.status} ${keyState.error ? styles.statusBad : ''}`} role={keyState.error ? 'alert' : 'status'}>
              {keyState.error ?? (keyState.saved ? '已保存。' : ai ? (ai.configured ? `已配置 ${ai.hint}。` : '还没有配置。填好之后，答题页可以生成 AI 解析。') : '')}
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

          <Row title="同步" icon={<Cloud size={14} strokeWidth={1.75} aria-hidden />}>
            <SyncPanel onBankChange={loadFacts} />
          </Row>

          <Row title="数据" icon={<Database size={14} strokeWidth={1.75} aria-hidden />}>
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

function Row({ title, icon, desc, children }: { title: string; icon?: ReactNode; desc?: string; children: ReactNode }) {
  return (
    <section className={styles.row}>
      <h2 className={styles.rowTitle}>
        {icon}
        {title}
      </h2>
      <div className={styles.rowBody}>
        {desc && <p className={styles.rowDesc}>{desc}</p>}
        {children}
      </div>
    </section>
  )
}
