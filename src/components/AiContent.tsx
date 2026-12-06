import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, isTextUIPart } from 'ai'
import { Streamdown } from 'streamdown'
import { math } from '@streamdown/math'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { SendHorizontal } from 'lucide-react'
import type { AiConversation, AttemptView, ExplainResponse, XingceExplanation } from '../../shared/types'
import { ApiError, api, apiFetch } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './AiExplain.module.css'


type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: XingceExplanation; model: string }
  | { status: 'error'; message: string; notConfigured: boolean }


function pitch(attempt: AttemptView): string {
  if (attempt.result === 'timeout') return '讲讲这道题从哪里入手'
  if (attempt.result === 'correct') return '答对了，讲讲怎样做得更快'
  return `讲讲你选的 ${attempt.chosen ?? '—'} 为什么不对`
}

export default function AiContent({ sessionId, attempt }: { sessionId: string; attempt: AttemptView }) {
  const [state, setState] = useState<State>({ status: 'idle' })
  const [configured, setConfigured] = useState(true)
  const [askText, setAskText] = useState('')

  const qid = attempt.qid
  const [historyReady, setHistoryReady] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const transport = useMemo(() => new DefaultChatTransport({
    api: '/api/ai/chat',
    prepareSendMessagesRequest: ({ messages }) => ({ body: { sessionId, qid, messages: messages.slice(-1) } }),
    fetch: apiFetch,
  }), [sessionId, qid])
  const { messages, setMessages, sendMessage, status, error, stop } = useChat({ transport })
  const asking = status === 'submitted' || status === 'streaming'
  useEffect(() => {
    let cancelled = false
    api.get<AiConversation>(`/api/ai/conversation?sessionId=${encodeURIComponent(sessionId)}&qid=${encodeURIComponent(qid)}`).then(
      (history) => {
        if (cancelled) return
        setMessages(history.messages.map((message) => ({
          id: message.id, role: message.role, parts: [{ type: 'text', text: message.content }],
        })))
        setHistoryReady(true)
      },
      (err: unknown) => { if (!cancelled) setHistoryError(describeError(err)) },
    )
    return () => { cancelled = true }
  }, [sessionId, qid, setMessages])
  useEffect(() => () => { void stop() }, [stop])
  useEffect(() => {
    let cancelled = false
    api.get<ExplainResponse>(`/api/ai/explain?sessionId=${encodeURIComponent(sessionId)}&qid=${encodeURIComponent(qid)}`).then(
      (r) => {
        if (!cancelled) setState({ status: 'ready', data: r.explanation, model: r.model })
      },
      () => {
        /* 404 表示还没生成过；其它错误也按「没生成过」处理，点的时候再说 */
      },
    )
    api.get<{ ai: { configured: boolean } }>('/api/settings').then(
      (r) => {
        if (!cancelled) setConfigured(r.ai.configured)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [sessionId, qid])

  const generate = async (force = false) => {
    setState({ status: 'loading' })
    try {
      const r = await api.post<ExplainResponse>('/api/ai/explain', { sessionId, qid, force })
      setState({ status: 'ready', data: r.explanation, model: r.model })
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { message?: unknown; error?: unknown } | null) : null
      const notConfigured = body?.error === 'ai_not_configured'
      const message = typeof body?.message === 'string' ? body.message : notConfigured ? '还没有配置 AI 接口' : '没有生成出来，请重试'
      setState({ status: 'error', message, notConfigured })
    }
  }

  const submitAsk = async (e: FormEvent) => {
    e.preventDefault()
    const q = askText.trim()
    if (!q || !historyReady || asking) return
    setAskText('')
    await sendMessage({ text: q })
  }

  const head = (
    <div className={styles.head}>
      <Mark />
      <span className={styles.title}>AI 解析</span>
    </div>
  )

  /** 提问框 + 问答记录：配置了接口就有，不依赖讲解是否生成过 */
  const askBox = configured ? (
    <div className={styles.ask}>
      <form className={styles.askForm} onSubmit={(e) => void submitAsk(e)}>
        <input
          className={styles.askInput}
          type="text"
          value={askText}
          maxLength={500}
          spellCheck={false}
          aria-label="就这道题提问"
          placeholder="就这道题随便问点什么，回车发送"
          onChange={(e) => setAskText(e.target.value)}
        />
        <button type="submit" className="btn btn--sm" disabled={!historyReady || !askText.trim() || asking}>
          <SendHorizontal size={13} strokeWidth={1.75} aria-hidden />
          提问
        </button>
      </form>

      {(historyError || error) && <p role="alert">{historyError || error?.message}</p>}
      {messages.map((message) => (
        <div key={message.id} className={styles.askEntry}>
          <strong>{message.role === 'user' ? '你' : 'AI'}</strong>
          {message.role === 'assistant'
            ? <div className={styles.markdown}>
                <Streamdown plugins={{ math }} isAnimating={asking && message.id === messages.at(-1)?.id}>
                  {message.parts.filter(isTextUIPart).map((part) => part.text).join('')}
                </Streamdown>
              </div>
            : <p>{message.parts.filter(isTextUIPart).map((part) => part.text).join('')}</p>}
        </div>
      ))}
      {asking && <button type="button" className="btn btn--sm" onClick={() => void stop()}>停止生成</button>}
    </div>
  ) : null

  if (state.status === 'ready') {
    const { data, model } = state
    return (
      <section className={styles.ai} aria-label="AI 解析">
        <div className={styles.head}>
          <Mark />
          <span className={styles.title}>AI 解析</span>
          <span className={`${styles.meta} num`}>{model}</span>
          <button type="button" className={styles.redo} onClick={() => void generate(true)}>
            重新生成
          </button>
        </div>
        <dl className={styles.body}>
          <Entry k="考什么" lead>
            <p>{data.approach}</p>
          </Entry>
          <Entry k="推导">
            <ol className={styles.steps}>
              {data.steps.map((s, i) => (
                <li key={i}>
                  <span className={`${styles.stepNo} num`}>{String(i + 1).padStart(2, '0')}</span>
                  <span>{s}</span>
                </li>
              ))}
            </ol>
          </Entry>
          {data.shortcut && (
            <Entry k="更快做法">
              <p>{data.shortcut}</p>
            </Entry>
          )}
          <Entry k={attempt.result === 'correct' ? '易错点' : attempt.result === 'timeout' ? '突破口' : '错在哪'}>
            <p>{data.pitfall}</p>
          </Entry>
          <Entry k="举一反三">
            <p>{data.takeaway}</p>
          </Entry>
        </dl>
        {askBox}
      </section>
    )
  }

  return (
    <section className={styles.ai} aria-label="AI 解析">
      {state.status === 'loading' ? (
        <div className={styles.head} role="status">
          <Mark />
          <span className={styles.title}>AI 解析</span>
          <span className={styles.status}>
            <i className={styles.cursor} aria-hidden />
            正在针对你的作答生成
          </span>
        </div>
      ) : state.status === 'error' ? (
        <>
          {head}
          <div className={styles.errorBox} role="alert">
            <p>{state.message}</p>
            <div className={styles.errorActions}>
              {state.notConfigured ? (
                <a href="#/settings">去设置里配置 AI →</a>
              ) : (
                <button type="button" onClick={() => void generate()}>
                  重试
                </button>
              )}
            </div>
          </div>
        </>
      ) : configured ? (
        <button type="button" className={styles.trigger} onClick={() => void generate()}>
          <Mark />
          <span className={styles.title}>AI 解析</span>
          <span className={styles.hint}>{pitch(attempt)}</span>
          <span className={styles.go}>生成 →</span>
        </button>
      ) : (
        <a href="#/settings">去设置里配置 AI →</a>
      )}
      {configured && state.status !== 'loading' && askBox}
    </section>
  )
}

/** 一枚小方标：AI 生成的内容在整页里用制图蓝标记 */
function Mark() {
  return (
    <span className={styles.mark} aria-hidden>
      AI
    </span>
  )
}

function Entry({ k, lead, children }: { k: string; lead?: boolean; children: ReactNode }) {
  return (
    <div className={styles.entry}>
      <dt>{k}</dt>
      <dd className={lead ? styles.lead : undefined}>{children}</dd>
    </div>
  )
}
