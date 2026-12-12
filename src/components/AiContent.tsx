import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, isTextUIPart, type UIMessage } from 'ai'
import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { Check, Copy, NotebookPen, RefreshCw, SendHorizontal } from 'lucide-react'
import type { AiConversation, AttemptView, ExplainResponse, XingceExplanation } from '../../shared/types'
import { ApiError, api, apiFetch } from '../lib/api'
import { describeError } from '../lib/errors'
import { cjkPlugin, mathPlugin, normalizeMathDelimiters } from '../lib/markdown'
import type { NoteApi } from './QuestionNote'
import styles from './AiExplain.module.css'


type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: XingceExplanation; model: string }
  | { status: 'error'; message: string; notConfigured: boolean }


export default function AiContent({ sessionId, attempt, noteApi }: { sessionId: string; attempt: AttemptView; noteApi?: RefObject<NoteApi | null> }) {
  const [state, setState] = useState<State>({ status: 'idle' })
  const [configured, setConfigured] = useState(true)
  const [askText, setAskText] = useState('')
  const [copiedId, setCopiedId] = useState('')
  // 记入笔记的反馈：哪个消息、成功还是失败原因
  const [noted, setNoted] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const [notingId, setNotingId] = useState('')

  const qid = attempt.qid
  const [historyReady, setHistoryReady] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const transport = useMemo(() => new DefaultChatTransport({
    api: '/api/ai/chat',
    prepareSendMessagesRequest: ({ messages }) => ({ body: { sessionId, qid, messages: messages.slice(-1) } }),
    fetch: apiFetch,
  }), [sessionId, qid])
  const { messages, setMessages, sendMessage, regenerate, clearError, status, error, stop } = useChat({ transport })
  const asking = status === 'submitted' || status === 'streaming'

  const areaRef = useRef<HTMLTextAreaElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  // 只有本来就贴着对话底部，新输出到达时才自动跟随滚动
  const pinned = useRef(true)

  // 输入框随内容长高，到上限后内部滚动
  useEffect(() => {
    const el = areaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`
  }, [askText])

  // 新消息（含流式增量）到达时贴底跟随，往上翻历史时不打扰
  useEffect(() => {
    const el = logRef.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [messages, error])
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

  const submitAsk = async (e: SyntheticEvent) => {
    e.preventDefault()
    const q = askText.trim()
    if (!q || !historyReady || asking) return
    setAskText('')
    pinned.current = true
    if (error) clearError()
    await sendMessage({ text: q })
  }

  const textOf = (message: UIMessage) => message.parts.filter(isTextUIPart).map((part) => part.text).join('')

  const copyMessage = async (message: UIMessage) => {
    try {
      await navigator.clipboard.writeText(textOf(message))
      setCopiedId(message.id)
      setTimeout(() => setCopiedId((cur) => (cur === message.id ? '' : cur)), 1600)
    } catch {
      /* 剪贴板不可用就作罢 */
    }
  }

  /** 把「这条回答 + 它前面的提问」转成 markdown 追加进这道题的笔记 */
  const noteMessage = async (message: UIMessage) => {
    if (!noteApi?.current || notingId) return
    const idx = messages.findIndex((m) => m.id === message.id)
    const question = [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')
    const q = question ? textOf(question) : ''
    const markdown = `\n\n---\n\n**问**：${q || '（追问）'}\n\n${textOf(message)}\n`
    setNotingId(message.id)
    const result = await noteApi.current.append(markdown)
    setNotingId('')
    setNoted({ id: message.id, ok: result.ok, text: result.ok ? '已记入笔记' : result.reason })
    setTimeout(() => setNoted((cur) => (cur?.id === message.id ? null : cur)), result.ok ? 1600 : 4000)
  }

  /** 重新生成 / 失败重试都走 regenerate：客户端截掉末尾回答重发原提问，服务端按同 id 重发作废旧回答 */
  const redo = () => {
    clearError()
    pinned.current = true
    void regenerate()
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
      {historyError && <p role="alert">{historyError}</p>}
      <div className={styles.askLog} ref={logRef} onScroll={() => {
        const el = logRef.current
        if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
      }}>
        {messages.map((message) => {
          const last = message.id === messages.at(-1)?.id
          return (
            <div key={message.id} className={styles.askEntry}>
              <div className={message.role === 'user' ? styles.askQ : styles.askA}>
                <span className={`${styles.askTag} ${message.role === 'user' ? styles.tagQ : styles.tagA}`}>
                  {message.role === 'user' ? '你' : 'AI'}
                </span>
                {message.role === 'assistant'
                  ? <div className={styles.markdown}>
                      {/*
                        controls / tableMaxHeight 关掉：理由同 AnnotationPreview——工具条和限高
                        配套的 Tailwind 类本项目没有，会按钮堆叠、高表格溢出限高容器叠住后续正文。
                        对话区自己会滚动，表格完整排开即可；复制有每条消息自己的按钮。
                      */}
                      <Streamdown plugins={{ math: mathPlugin, cjk: cjkPlugin }} isAnimating={asking && last} controls={false} tableMaxHeight={0}>
                        {normalizeMathDelimiters(textOf(message))}
                      </Streamdown>
                    </div>
                  : <p>{textOf(message)}</p>}
              </div>
              {message.role === 'assistant' && !asking && (
                <div className={styles.askActions}>
                  <button
                    type="button"
                    className={styles.askIconBtn}
                    title={copiedId === message.id ? '已复制' : '复制'}
                    aria-label="复制这条回答"
                    onClick={() => void copyMessage(message)}
                  >
                    {copiedId === message.id ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                  </button>
                  {last && (
                    <button type="button" className={styles.askIconBtn} title="重新生成这条回答" aria-label="重新生成" onClick={redo}>
                      <RefreshCw size={14} aria-hidden />
                    </button>
                  )}
                  {noteApi && (
                    <button
                      type="button"
                      className={[
                        styles.askIconBtn,
                        noted?.id === message.id ? (noted.ok ? styles.askNoted : styles.askNotedBad) : undefined,
                      ].filter(Boolean).join(' ')}
                      title={noted?.id === message.id ? (noted.ok ? '已记入笔记' : noted.text) : '把这条回答连同你的提问记入笔记'}
                      aria-label="记入笔记"
                      disabled={notingId === message.id}
                      onClick={() => void noteMessage(message)}
                    >
                      {noted?.id === message.id && noted.ok ? <Check size={14} aria-hidden /> : <NotebookPen size={14} aria-hidden />}
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {asking && (
          <div className={styles.askLoading} role="status">
            <i className={styles.cursor} aria-hidden />
            AI 正在回答
            <button type="button" onClick={() => void stop()}>停止</button>
          </div>
        )}
        {error && (
          <div className={styles.askErr} role="alert">
            <span className={`${styles.askTag} ${styles.tagErr}`}>!</span>
            <p>{error.message}</p>
            <button type="button" onClick={redo}>重试</button>
          </div>
        )}
      </div>
      <form className={styles.askForm} onSubmit={(e) => void submitAsk(e)}>
        <textarea
          ref={areaRef}
          className={styles.askInput}
          rows={1}
          value={askText}
          maxLength={500}
          spellCheck={false}
          aria-label="就这道题提问"
          placeholder="就这道题随便问点什么，Enter 发送，Shift+Enter 换行"
          onChange={(e) => setAskText(e.target.value)}
          onKeyDown={(e) => {
            // 中文输入法选词的 Enter 不算发送
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submitAsk(e)
            }
          }}
        />
        <button type="submit" className="btn btn--sm" disabled={!historyReady || !askText.trim() || asking}>
          <SendHorizontal size={13} strokeWidth={1.75} aria-hidden />
          提问
        </button>
      </form>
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
      ) : !configured ? (
        <a href="#/settings">去设置里配置 AI →</a>
      ) : null}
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
