import { useEffect, useMemo, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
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
  activeRubricCount: number
  onGraded: (updated: ShenlunAttempt) => void
  onNeedRefAnswer: () => void
  noteApi?: RefObject<NoteApi | null>
}

/**
 * 申论 AI 批改与多轮追问面板：
 * - 明示本次批改用到的依据（参考答案来源、低置信度试评标记、启用的评分准则数、模型名）；
 * - 若题库和用户都无参考答案，先明确提示，可选择去补充答案或主动触发「仅基于材料试评」；
 * - 批改后可在下方持续多轮流式追问，并支持一键把问答记入个人笔记。
 */
export default function ShenlunGradePanel({
  attempt,
  hasBankRef,
  userRefCount,
  activeRubricCount,
  onGraded,
  onNeedRefAnswer,
  noteApi,
}: ShenlunGradePanelProps) {
  const [questionNote, setQuestionNote] = useState(attempt.grade?.questionNote ?? '')
  const [grading, setGrading] = useState(false)
  const [error, setError] = useState('')
  const [needRefPrompt, setNeedRefPrompt] = useState(false)
  const [cachedHint, setCachedHint] = useState(false)
  const [askText, setAskText] = useState('')
  const [historyReady, setHistoryReady] = useState(false)
  const [copiedId, setCopiedId] = useState('')
  const [noted, setNoted] = useState<{ id: string; text: string } | null>(null)
  const logRef = useRef<HTMLDivElement>(null)

  const record: ShenlunGradeRecord | null = attempt.grade
  const hasAnyRef = hasBankRef || userRefCount > 0

  // 切换作答版本时重置说明和错误态
  useEffect(() => {
    setQuestionNote(attempt.grade?.questionNote ?? '')
    setError('')
    setNeedRefPrompt(false)
    setCachedHint(false)
  }, [attempt.id, attempt.grade?.questionNote])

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
        questionNote: questionNote.trim() || undefined,
        allowWithoutRef: opts.allowWithoutRef,
        force: opts.force,
      })
      setCachedHint(res.cached)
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

  return (
    <section className={styles.panel} aria-label="AI 批改与追问">
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <Sparkles size={15} strokeWidth={1.75} aria-hidden />
          <span className={styles.title}>AI 申论批改</span>
        </div>
        <div className={styles.basisPreview}>
          {hasBankRef && <span className={`${styles.pill} ${styles.pillOk}`}>题库参考答案</span>}
          {userRefCount > 0 && <span className={`${styles.pill} ${styles.pillOk}`}>补充答案 {userRefCount} 份</span>}
          {!hasAnyRef && <span className={`${styles.pill} ${styles.pillWarn}`}>无参考答案</span>}
          <span className={styles.pill}>
            评分准则 {activeRubricCount > 0 ? `已启用 ${activeRubricCount} 条` : '未设置（可选）'}
          </span>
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

      <div className={styles.noteInputRow}>
        <input
          type="text"
          className={styles.noteInput}
          value={questionNote}
          maxLength={300}
          placeholder="本题专属评分补充说明（可选，如：重点检查公文格式、是否点出核心对策）"
          aria-label="本题专属评分补充说明"
          onChange={(e) => setQuestionNote(e.target.value)}
        />
        {hasAnyRef && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={grading}
            onClick={() => void runGrade({ force: false })}
          >
            {grading ? '批改中…' : record ? '按当前依据重新评估' : '开始 AI 批改'}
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
          <div className={styles.basisPreview}>
            <span className={styles.pill}>本次依据</span>
            {record.basis.refMode === 'material_only' ? (
              <span className={`${styles.pill} ${styles.pillWarn}`}>低置信度 · 仅基于材料试评</span>
            ) : (
              <span className={`${styles.pill} ${styles.pillOk}`}>
                参考答案：
                {[
                  record.basis.hasBankRef ? '题库' : '',
                  record.basis.userRefCount > 0 ? `用户补充 ${record.basis.userRefCount} 份` : '',
                ]
                  .filter(Boolean)
                  .join(' + ')}
              </span>
            )}
            <span className={styles.pill}>
              材料范围：{record.basis.materialScope === 'all' ? '全卷材料' : '本题关联材料'}
            </span>
            <span className={styles.pill}>
              评分准则：{record.basis.rubricCount > 0 ? `应用 ${record.basis.rubricCount} 条` : '未启用'}
              {record.basis.hasQuestionNote ? ' + 本题补充说明' : ''}
            </span>
            {record.model && <span className={`${styles.pill} num`}>{record.model}</span>}
            {cachedHint && <span className={styles.pill}>命中缓存</span>}
          </div>

          <div className={styles.scoreBanner}>
            <span className={`${styles.scoreRange} num`}>{record.grade.scoreRange}</span>
            <span className={styles.tier}>{record.grade.tier}</span>
            {attempt.score !== null && <span className="num" style={{ color: 'var(--ink-3)', fontSize: 12 }}>本题满分 {attempt.score} 分</span>}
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

          <div className={styles.section}>
            <span className={styles.sectionTitle}>主要不足</span>
            <ul className={styles.list}>
              {record.grade.weaknesses.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>

          <div className={styles.section}>
            <span className={styles.sectionTitle}>具体修改建议</span>
            <ul className={styles.list}>
              {record.grade.suggestions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>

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
