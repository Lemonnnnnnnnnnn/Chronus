import { useEffect, useState, type ReactNode } from 'react'
import type { AttemptView, ExplainResponse, XingceExplanation } from '../../shared/types'
import { ApiError, api } from '../lib/api'
import styles from './AiExplain.module.css'

/**
 * 行测题的 AI 解析。
 * 以前生成过的（回看时）直接取出来；没有的话显示一行入口，点了才生成。
 * 它只做展示和触发，题目的内容、密钥、缓存都在服务端。
 */

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: XingceExplanation; model: string }
  | { status: 'error'; message: string; notConfigured: boolean }

/** 按这一次作答的结果，说清 AI 解析会讲什么 */
function pitch(attempt: AttemptView): string {
  if (attempt.result === 'timeout') return '讲讲这道题从哪里入手'
  if (attempt.result === 'correct') return '答对了，讲讲怎样做得更快'
  return `讲讲你选的 ${attempt.chosen ?? '—'} 为什么不对`
}

export default function AiExplain({ sessionId, attempt }: { sessionId: string; attempt: AttemptView }) {
  const [state, setState] = useState<State>({ status: 'idle' })
  const [configured, setConfigured] = useState(true)

  const qid = attempt.qid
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
      const body = err instanceof ApiError ? (err.body as { error?: unknown; message?: unknown } | null) : null
      const notConfigured = body?.error === 'ai_not_configured'
      const message = typeof body?.message === 'string' ? body.message : notConfigured ? '还没有配置智谱 API Key' : '没有生成出来，请重试'
      setState({ status: 'error', message, notConfigured })
    }
  }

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
          <div className={styles.head}>
            <Mark />
            <span className={styles.title}>AI 解析</span>
          </div>
          <div className={styles.errorBox} role="alert">
            <p>{state.message}</p>
            <div className={styles.errorActions}>
              {state.notConfigured ? (
                <a href="#/settings">去设置里填智谱 API Key →</a>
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
        <div className={styles.head}>
          <Mark />
          <span className={styles.title}>AI 解析</span>
          <a className={styles.hintLink} href="#/settings">
            填入智谱 API Key 后，可以让 AI 针对你的作答讲这道题 →
          </a>
        </div>
      )}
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
