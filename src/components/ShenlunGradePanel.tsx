import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, isTextUIPart, type UIMessage } from 'ai'
import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { AlertTriangle, Check, Copy, NotebookPen, RefreshCw, SendHorizontal, Sparkles } from 'lucide-react'
import type {
  AiConversation,
  ShenlunAttempt,
  ShenlunGradeRecord,
  ShenlunGradeResponse,
} from '../../shared/types'
import { ApiError, api, apiFetch } from '../lib/api'
import { describeError } from '../lib/errors'
import { cjkPlugin, mathPlugin, normalizeMathDelimiters } from '../lib/markdown'
import type { NoteApi } from './QuestionNote'
import styles from './ShenlunGradePanel.module.css'

interface ShenlunGradePanelProps {
  attempt: ShenlunAttempt
  hasBankRef: boolean
  userRefCount: number
  onGraded: (updated: ShenlunAttempt) => void
  onNeedRefAnswer: () => void
  noteApi?: RefObject<NoteApi | null>
}

/**
 * 申论 AI 批改与多轮追问面板：
 * - 答题页聚焦评分与修改建议本身，不展示评分准则、本次依据、模型名等配置元信息（这些统一在独立页面管理）；
 * - 区分「主要失分项（硬伤）」与「可选微调（不确定是否设采分点 / 视字数取舍）」；
 * - 若题库和用户都无参考答案，提示去补充答案或主动触发「仅基于材料试评（低置信度）」。
 */
export default function ShenlunGradePanel({
  attempt,
  hasBankRef,
  userRefCount,
  onGraded,
  onNeedRefAnswer,
  noteApi,
}: ShenlunGradePanelProps) {
  const [grading, setGrading] = useState(false)
  const [error, setError] = useState('')
  const [needRefPrompt, setNeedRefPrompt] = useState(false)
  const [askText, setAskText] = useState('')
  const [historyReady, setHistoryReady] = useState(false)
  const [copiedId, setCopiedId] = useState('')
  const [noted, setNoted] = useState<{ id: string; text: string } | null>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const askInputRef = useRef<HTMLTextAreaElement>(null)

  // 追问输入框自适应内容高：固定单行的话多行内容挤在 36px 里只能滚动，没法总览编辑。
  // 每次内容变化把高度涨到 scrollHeight，超过 CSS max-height 后转内部滚动；发送清空后缩回单行。
  // border-box 下 scrollHeight 不含上下边框，补上否则会闪滚动条（同 NoteEditor 源码框）
  useLayoutEffect(() => {
    const ta = askInputRef.current
    if (!ta) return
    ta.style.height = 'auto'
    const cs = getComputedStyle(ta)
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
    ta.style.height = `${ta.scrollHeight + border}px`
  }, [askText])

  const record: ShenlunGradeRecord | null = attempt.grade
  const hasAnyRef = hasBankRef || userRefCount > 0

  // 切换作答版本时重置错误态
  useEffect(() => {
    setError('')
    setNeedRefPrompt(false)
  }, [attempt.id])

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/shenlun/ai/chat',
        prepareSendMessagesRequest: ({ messages }) => ({
          body: { attemptId: attempt.id, messages: messages.slice(-1) },
        }),
        fetch: apiFetch,
      }),
    [attempt.id],
  )

  const { messages, setMessages, sendMessage, regenerate, clearError, status, error: chatError, stop } = useChat({
    transport,
  })
  const asking = status === 'submitted' || status === 'streaming'

  useEffect(() => {
    let cancelled = false
    setHistoryReady(false)
    api.get<AiConversation>(`/api/shenlun/ai/conversation?attemptId=${encodeURIComponent(attempt.id)}`).then(
      (conv) => {
        if (cancelled) return
        setMessages(
          conv.messages.map((m) => ({
            id: m.id,
            role: m.role,
            parts: [{ type: 'text', text: m.content }],
          })),
        )
        setHistoryReady(true)
      },
      () => {
        if (!cancelled) setHistoryReady(true)
      },
    )
    return () => {
      cancelled = true
      void stop()
    }
  }, [attempt.id, setMessages, stop])

  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  const runGrade = async (opts: { force?: boolean; allowWithoutRef?: boolean } = {}) => {
    if (grading) return
    setGrading(true)
    setError('')
    setNeedRefPrompt(false)
    try {
      const res = await api.post<ShenlunGradeResponse>('/api/shenlun/ai/grade', {
        attemptId: attempt.id,
        allowWithoutRef: opts.allowWithoutRef,
        force: opts.force,
      })
      onGraded(res.attempt)
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string; message?: string } | null
        if (body?.error === 'no_reference_answer') {
          setNeedRefPrompt(true)
          setGrading(false)
          return
        }
      }
      setError(describeError(err))
    } finally {
      setGrading(false)
    }
  }

  const submitAsk = async (e: SyntheticEvent) => {
    e.preventDefault()
    const q = askText.trim()
    if (!q || !historyReady || asking) return
    setAskText('')
    if (chatError) clearError()
    await sendMessage({ text: q })
  }

  const textOf = (m: UIMessage) => m.parts.filter(isTextUIPart).map((p) => p.text).join('')

  const copyMessage = async (m: UIMessage) => {
    try {
      await navigator.clipboard.writeText(textOf(m))
      setCopiedId(m.id)
      setTimeout(() => setCopiedId((cur) => (cur === m.id ? '' : cur)), 1500)
    } catch {
      /* 忽略剪贴板权限错误 */
    }
  }

  const noteMessage = async (m: UIMessage) => {
    if (!noteApi?.current) return
    const idx = messages.findIndex((item) => item.id === m.id)
    const userMsg = [...messages.slice(0, idx)].reverse().find((item) => item.role === 'user')
    const q = userMsg ? textOf(userMsg) : '申论追问'
    const res = await noteApi.current.append(`\n\n---\n\n**问**：${q}\n\n${textOf(m)}\n`)
    setNoted({ id: m.id, text: res.ok ? '已记入笔记' : res.reason })
    setTimeout(() => setNoted((cur) => (cur?.id === m.id ? null : cur)), 2000)
  }

  const optionalTips = record?.grade.optionalTips ?? []

  return (
    <section className={styles.panel} aria-label="AI 批改与追问">
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <Sparkles size={15} strokeWidth={1.75} aria-hidden />
          <span className={styles.title}>AI 申论批改</span>
        </div>
        <div className={styles.headActions}>
          {hasAnyRef && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={grading}
              onClick={() => void runGrade({ force: false })}
            >
              {grading ? '批改中…' : record ? '重新评估' : '开始 AI 批改'}
            </button>
          )}
          {record && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={grading}
              title="跳过缓存，重新调用模型生成一版批改"
              onClick={() => void runGrade({ force: true, allowWithoutRef: !hasAnyRef })}
            >
              <RefreshCw size={12} aria-hidden />
              <span>强制重评</span>
            </button>
          )}
        </div>
      </div>

      {!hasAnyRef && (
        <div className={styles.warnBox}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 600 }}>
            <AlertTriangle size={14} aria-hidden />
            <span>本题当前没有参考答案</span>
          </div>
          <p>
            有参考答案时批改更准确。你可以先补充一份参考答案，或者明确选择「仅基于给定材料试评」（结果会标注低置信度）。
          </p>
          <div className={styles.warnActions}>
            <button type="button" className="btn btn--sm" onClick={onNeedRefAnswer}>
              去补充参考答案
            </button>
            <button
              type="button"
              className="btn btn--sm btn--primary"
              disabled={grading}
              onClick={() => void runGrade({ allowWithoutRef: true, force: Boolean(record) })}
            >
              {grading ? '正在试评…' : '仅基于材料试评（低置信度）'}
            </button>
          </div>
        </div>
      )}

      {needRefPrompt && hasAnyRef === false && (
        <p className={styles.error} role="alert">
          请先补充参考答案，或点击上方「仅基于材料试评（低置信度）」。
        </p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      {record && (
        <div className={styles.resultBox}>
          <div className={styles.scoreBanner}>
            <span className={`${styles.scoreRange} num`}>{record.grade.scoreRange}</span>
            <span className={styles.tier}>{record.grade.tier}</span>
            {attempt.score !== null && (
              <span className={`${styles.maxScore} num`}>本题满分 {attempt.score} 分</span>
            )}
            {record.basis.refMode === 'material_only' && (
              <span className={styles.lowConfTag}>仅基于材料试评（低置信度）</span>
            )}
          </div>

          <div className={styles.section}>
            <span className={styles.sectionTitle}>总体评价</span>
            <p className={styles.overall}>{record.grade.overall}</p>
          </div>

          {record.grade.strengths.length > 0 && (
            <div className={styles.section}>
              <span className={styles.sectionTitle}>优点</span>
              <ul className={styles.list}>
                {record.grade.strengths.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {record.grade.weaknesses.length > 0 && (
            <div className={`${styles.section} ${styles.lossSection}`}>
              <div className={styles.sectionHead}>
                <span className={`${styles.sectionTitle} ${styles.lossTitle}`}>主要失分项</span>
                <span className={styles.sectionHint}>影响分档的核心短板</span>
              </div>
              <ul className={styles.list}>
                {record.grade.weaknesses.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {optionalTips.length > 0 && (
            <div className={`${styles.section} ${styles.optionalSection}`}>
              <div className={styles.sectionHead}>
                <span className={styles.sectionTitle}>可选微调</span>
                <span className={styles.sectionHint}>不确定是否设采分点 · 视字数取舍</span>
              </div>
              <ul className={`${styles.list} ${styles.optionalList}`}>
                {optionalTips.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {record.grade.suggestions.length > 0 && (
            <div className={styles.section}>
              <div className={styles.sectionHead}>
                <span className={styles.sectionTitle}>具体修改建议</span>
                {attempt.wordLimit !== null && (
                  <span className={`${styles.sectionHint} num`}>严守 {attempt.wordLimit} 字上限</span>
                )}
              </div>
              <ul className={styles.list}>
                {record.grade.suggestions.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          <div className={styles.section}>
            <span className={styles.sectionTitle}>
              {record.basis.refMode === 'material_only' ? '基于给定材料的要点比对' : '结合参考答案的对比点评'}
            </span>
            <p className={styles.para}>{record.grade.referenceComparison}</p>
          </div>

          {record.grade.rubricNotes.length > 0 && (
            <div className={styles.section}>
              <span className={styles.sectionTitle}>评分准则对照</span>
              <ul className={styles.list}>
                {record.grade.rubricNotes.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* 多轮追问对话 */}
      <div className={styles.chatWrap}>
        <span className={styles.sectionTitle}>继续追问（结合材料、作答与参考答案）</span>
        {messages.length > 0 && (
          <div ref={logRef} className={styles.chatLog}>
            {messages.map((m, idx) => {
              const content = textOf(m)
              if (m.role === 'user') {
                return (
                  <div key={m.id} className={styles.msgUser}>
                    {content}
                  </div>
                )
              }
              const isLast = idx === messages.length - 1
              return (
                <div key={m.id} className={styles.msgAssistant}>
                  <Streamdown plugins={{ math: mathPlugin, cjk: cjkPlugin }} isAnimating={asking && isLast}>
                    {normalizeMathDelimiters(content)}
                  </Streamdown>
                  {!(asking && isLast) && content && (
                    <div className={styles.msgActions}>
                      <button type="button" className={styles.iconBtn} onClick={() => void copyMessage(m)}>
                        {copiedId === m.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedId === m.id ? '已复制' : '复制'}</span>
                      </button>
                      {noteApi && (
                        <button type="button" className={styles.iconBtn} onClick={() => void noteMessage(m)}>
                          <NotebookPen size={12} />
                          <span>{noted?.id === m.id ? noted.text : '记入笔记'}</span>
                        </button>
                      )}
                      {isLast && (
                        <button type="button" className={styles.iconBtn} onClick={() => void regenerate()}>
                          <RefreshCw size={12} />
                          <span>重新回答</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {chatError && (
          <p className={styles.error} role="alert">
            {chatError.message || '追问失败，请检查 AI 设置后重试'}
          </p>
        )}

        <form className={styles.chatForm} onSubmit={submitAsk}>
          <textarea
            ref={askInputRef}
            className={styles.chatInput}
            rows={1}
            value={askText}
            placeholder="针对本题追问，例如：帮我把第二条改写得更精炼 / 材料 2 还有遗漏要点吗？"
            aria-label="向 AI 追问"
            onChange={(e) => setAskText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submitAsk(e)
              }
            }}
          />
          <button type="submit" className="btn btn--sm btn--primary" disabled={!askText.trim() || asking || !historyReady}>
            <SendHorizontal size={13} aria-hidden />
            <span>{asking ? '回复中' : '发送'}</span>
          </button>
        </form>
      </div>
    </section>
  )
}
