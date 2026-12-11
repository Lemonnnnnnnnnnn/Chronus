import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { Group, Panel, Separator, type Layout } from 'react-resizable-panels'
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Edit3,
  FolderKanban,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react'
import type {
  ShenlunAttempt,
  ShenlunMaterial,
  ShenlunQuestionDetail,
  ShenlunRefAnswer,
  ShenlunRubric,
} from '../../shared/types'
import QuestionNote, { type NoteApi } from '../components/QuestionNote'
import RichText, { type AnnotationDraft } from '../components/RichText'
import Sheet from '../components/Sheet'
import ShenlunGradePanel from '../components/ShenlunGradePanel'
import ShenlunMaterialDrawer from '../components/ShenlunMaterialDrawer'
import TagEditor from '../components/TagEditor'
import ThemeButton from '../components/ThemeButton'
import { useAnnotations } from '../lib/annotations'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatClock, formatDateTime, formatDuration } from '../lib/format'
import { useHashPath } from '../lib/router'
import { useBookMark } from '../components/BookMark'
import styles from './ShenlunWorkView.module.css'

/** 申论字数统计：去掉所有空白（空格/换行），贴合答题卡标点占格规则 */
function countWords(text: string): number {
  return text.replace(/\s+/g, '').length
}

function draftKey(qid: string): string {
  return `chronus.shenlun.draft.${qid}`
}

function loadLayout(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem('chronus.panels.shenlun-work') ?? 'null') as unknown
    if (saved && typeof saved === 'object') {
      const m = saved as Record<string, unknown>
      if (typeof m.materials === 'number' && typeof m.work === 'number' && Math.abs(m.materials + m.work - 100) < 1) {
        return { materials: m.materials, work: m.work }
      }
    }
  } catch {
    /* 忽略无效本地布局 */
  }
  return { materials: 48, work: 52 }
}

/** 单则给定材料卡片：按 material.id 锚定划词高亮与批注，同套卷切题时痕迹自动保留 */
function MaterialBlock({
  material,
  isReferenced,
  onError,
}: {
  material: ShenlunMaterial
  isReferenced: boolean
  onError: (msg: string) => void
}) {
  const annotations = useAnnotations(material.id, onError)
  const list = annotations.list?.filter((a) => a.field === 'material')

  return (
    <article className={`${styles.materialCard}${isReferenced ? ` ${styles.materialCardRef}` : ''}`}>
      <div className={styles.materialCardHead}>
        <span className={styles.materialTitle}>{material.title}</span>
        {isReferenced && <span className={styles.refBadge}>本题关联材料</span>}
      </div>
      <RichText
        html={material.bodyHtml}
        className={styles.matRich}
        field="material"
        annotations={list}
        onCreate={(draft: AnnotationDraft) => annotations.create({ field: 'material', ...draft })}
        onUpdate={annotations.update}
        onRemove={annotations.remove}
      />
    </article>
  )
}

/**
 * 申论作答与复盘工作台：
 * - 左卡：给定材料区（全部 / 关联 / 逐则切换、本题关联材料朱砂高亮、划词高亮批注跨题保留）
 * - 右卡：审题区 + 打字作答区（字数 / 25 字行折算 / 超字提示 / 本地防抖草稿）+ 参考答案 & 补充答案 + AI 批改追问 + 个人笔记
 * - 右侧可折叠素材抽屉
 */
export default function ShenlunWorkView({ qid, attemptId }: { qid: string; attemptId?: string }) {
  const [, navigate] = useHashPath()
  const [detail, setDetail] = useState<ShenlunQuestionDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 左卡材料标签：'all' | 'refs' | 材料序号字符串
  const [matTab, setMatTab] = useState<string>('all')
  const [drawerOpen, setDrawerOpen] = useState(false)

  // 作答与历史版本
  const [attempts, setAttempts] = useState<ShenlunAttempt[]>([])
  const [viewingAttemptId, setViewingAttemptId] = useState<string | null>(attemptId ?? null)
  const [composing, setComposing] = useState(true)
  const [draft, setDraft] = useState('')
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // 逐题计时器（毫秒）
  const [elapsedMs, setElapsedMs] = useState(0)
  const [timerRunning, setTimerRunning] = useState(true)
  const lastTickRef = useRef<number>(Date.now())

  // 参考答案与用户补充参考答案
  const [refOpen, setRefOpen] = useState(false)
  const [userRefs, setUserRefs] = useState<ShenlunRefAnswer[]>([])
  const [addingRef, setAddingRef] = useState(false)
  const [editingRefId, setEditingRefId] = useState<string | null>(null)
  const [refSource, setRefSource] = useState('')
  const [refContent, setRefContent] = useState('')
  const [refSaving, setRefSaving] = useState(false)
  const refSectionRef = useRef<HTMLElement>(null)

  // 当前命中的启用评分准则数（展示在 AI 批改卡片顶部）
  const [rubrics, setRubrics] = useState<ShenlunRubric[]>([])

  // 个人笔记追加入口（供 AI 追问一键记入笔记）
  const noteApi = useRef<NoteApi | null>(null)

  // 收藏与题干划词批注
  const book = useBookMark(qid, (m) => setError(m))
  const stemAnnotations = useAnnotations(qid, (m) => setError(m))

  // 宽窄屏检测
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 960px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 960px)')
    const onChange = () => setWide(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // 加载题目详情、历史作答、用户补充答案与评分准则
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setAddingRef(false)
    setEditingRefId(null)

    Promise.all([
      api.get<ShenlunQuestionDetail>(`/api/shenlun/questions/${encodeURIComponent(qid)}`),
      api.get<{ attempts: ShenlunAttempt[] }>(`/api/shenlun/attempts?qid=${encodeURIComponent(qid)}&limit=30`),
      api.get<{ refs: ShenlunRefAnswer[] }>(`/api/shenlun/questions/${encodeURIComponent(qid)}/refs`),
      api.get<{ rubrics: ShenlunRubric[] }>('/api/shenlun/rubrics'),
    ]).then(
      ([qData, attData, refData, rubData]) => {
        if (cancelled) return
        setDetail(qData)
        setAttempts(attData.attempts)
        setUserRefs(refData.refs)
        setRubrics(rubData.rubrics)

        // 若有关联材料且非全卷大作文，默认切到「关联材料」聚焦，也可随时一键切「全部」
        if (qData.materialRefs.length > 0 && qData.materialRefs.length < qData.materials.length) {
          setMatTab('refs')
        } else {
          setMatTab('all')
        }

        // 恢复草稿
        let localDraft = ''
        try {
          localDraft = localStorage.getItem(draftKey(qid)) ?? ''
        } catch {
          /* 忽略存储受限 */
        }
        setDraft(localDraft)
        setDraftSavedAt(null)

        // 如果地址指定了回看某次作答，或者已有历史提交且本地无未交草稿，默认切到该次作答复盘；否则进入作答态
        const target = attemptId
          ? attData.attempts.find((a) => a.id === attemptId) ?? attData.attempts[0] ?? null
          : !localDraft.trim() && attData.attempts[0]
            ? attData.attempts[0]
            : null

        if (target) {
          setViewingAttemptId(target.id)
          setComposing(false)
          setRefOpen(true)
          setTimerRunning(false)
        } else {
          setViewingAttemptId(null)
          setComposing(true)
          setRefOpen(false)
          setElapsedMs(0)
          lastTickRef.current = Date.now()
          setTimerRunning(true)
        }
        setLoading(false)
      },
      (err: unknown) => {
        if (cancelled) return
        setError(describeError(err))
        setLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [qid, attemptId])

  // 逐题计时器（仅在作答态且未暂停时走表）
  useEffect(() => {
    if (!composing || !timerRunning) return
    lastTickRef.current = Date.now()
    const timer = window.setInterval(() => {
      const now = Date.now()
      const delta = now - lastTickRef.current
      lastTickRef.current = now
      if (delta > 0 && delta < 10_000) {
        setElapsedMs((prev) => prev + delta)
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [composing, timerRunning])

  // 本地防抖草稿自动保存（500ms）
  useEffect(() => {
    if (!composing) return
    const timer = window.setTimeout(() => {
      try {
        if (draft) {
          localStorage.setItem(draftKey(qid), draft)
          setDraftSavedAt(Date.now())
        } else {
          localStorage.removeItem(draftKey(qid))
        }
      } catch {
        /* 忽略配额错误 */
      }
    }, 500)
    return () => window.clearTimeout(timer)
  }, [qid, draft, composing])

  const currentAttempt = useMemo(
    () => (viewingAttemptId ? attempts.find((a) => a.id === viewingAttemptId) ?? null : null),
    [attempts, viewingAttemptId],
  )

  const activeRubricCount = useMemo(() => {
    if (!detail) return 0
    return rubrics.filter((r) => r.enabled && (r.scope === 'global' || r.scope === detail.module)).length
  }, [rubrics, detail])

  const visibleMaterials = useMemo(() => {
    if (!detail) return []
    if (matTab === 'all') return detail.materials
    if (matTab === 'refs') {
      const refs = detail.materials.filter((m) => detail.materialRefs.includes(m.seq))
      return refs.length ? refs : detail.materials
    }
    const seq = Number(matTab)
    return detail.materials.filter((m) => m.seq === seq)
  }, [detail, matTab])

  const wordCount = countWords(draft)
  const estLines = Math.ceil(wordCount / 25)
  const wordLimit = detail?.wordLimit ?? null
  const overWords = wordLimit !== null && wordCount > wordLimit ? wordCount - wordLimit : 0

  const handleSubmit = async (e: SyntheticEvent) => {
    e.preventDefault()
    if (!detail || !draft.trim() || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await api.post<{ attempt: ShenlunAttempt }>('/api/shenlun/attempts', {
        qid: detail.qid,
        answerText: draft.trim(),
        timeMs: elapsedMs,
      })
      try {
        localStorage.removeItem(draftKey(detail.qid))
      } catch {
        /* 忽略 */
      }
      setAttempts((prev) => [res.attempt, ...prev])
      setViewingAttemptId(res.attempt.id)
      setComposing(false)
      setRefOpen(true)
      setTimerRunning(false)
      // 更新同卷导航上的已答标记
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              paperQuestions: prev.paperQuestions.map((pq) => (pq.qid === prev.qid ? { ...pq, answered: true } : pq)),
            }
          : prev,
      )
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const startRewrite = (seedText = '') => {
    setDraft(seedText)
    setComposing(true)
    setViewingAttemptId(null)
    setElapsedMs(0)
    lastTickRef.current = Date.now()
    setTimerRunning(true)
  }

  const handleGraded = (updated: ShenlunAttempt) => {
    setAttempts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
  }

  const saveUserRef = async (e: SyntheticEvent) => {
    e.preventDefault()
    if (!detail || !refContent.trim() || refSaving) return
    setRefSaving(true)
    setError(null)
    try {
      if (editingRefId) {
        const res = await api.put<{ ref: ShenlunRefAnswer }>(`/api/shenlun/refs/${encodeURIComponent(editingRefId)}`, {
          source: refSource.trim(),
          content: refContent.trim(),
        })
        setUserRefs((prev) => prev.map((r) => (r.id === editingRefId ? res.ref : r)))
      } else {
        const res = await api.post<{ ref: ShenlunRefAnswer }>(
          `/api/shenlun/questions/${encodeURIComponent(detail.qid)}/refs`,
          { source: refSource.trim(), content: refContent.trim() },
        )
        setUserRefs((prev) => [...prev, res.ref])
      }
      setAddingRef(false)
      setEditingRefId(null)
      setRefSource('')
      setRefContent('')
    } catch (err) {
      setError(describeError(err))
    } finally {
      setRefSaving(false)
    }
  }

  const removeUserRef = async (id: string) => {
    try {
      await api.del(`/api/shenlun/refs/${encodeURIComponent(id)}`)
      setUserRefs((prev) => prev.filter((r) => r.id !== id))
    } catch (err) {
      setError(describeError(err))
    }
  }

  const openAddRefForm = () => {
    setRefOpen(true)
    setAddingRef(true)
    setEditingRefId(null)
    setRefSource('')
    setRefContent('')
    requestAnimationFrame(() => refSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const hasBankRef = Boolean(detail?.refAnswerHtml.trim())

  const materialsPane = detail && (
    <div className={styles.pane}>
      <div className={styles.matHeader}>
        <div className={styles.matHeaderTop}>
          <span className="label">给定材料（{detail.materials.length} 则）</span>
          <span className={styles.matHint}>划词可高亮批注，同套卷切题时批注自动保留</span>
        </div>
        <div className={styles.matTabs} role="tablist" aria-label="给定材料切换">
          <button
            type="button"
            role="tab"
            aria-selected={matTab === 'all'}
            className={`${styles.matTab}${matTab === 'all' ? ` ${styles.matTabActive}` : ''}`}
            onClick={() => setMatTab('all')}
          >
            全部
          </button>
          {detail.materialRefs.length > 0 && detail.materialRefs.length < detail.materials.length && (
            <button
              type="button"
              role="tab"
              aria-selected={matTab === 'refs'}
              className={`${styles.matTab} ${styles.matTabRef}${matTab === 'refs' ? ` ${styles.matTabActive}` : ''}`}
              onClick={() => setMatTab('refs')}
            >
              本题关联（{detail.materialRefs.join('、')}）
            </button>
          )}
          {detail.materials.map((m) => {
            const isRef = detail.materialRefs.includes(m.seq)
            const active = matTab === String(m.seq)
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`${styles.matTab}${isRef ? ` ${styles.matTabRef}` : ''}${active ? ` ${styles.matTabActive}` : ''}`}
                onClick={() => setMatTab(String(m.seq))}
              >
                {m.title}
              </button>
            )
          })}
        </div>
      </div>
      <div className={styles.matScroll}>
        {visibleMaterials.map((m) => (
          <MaterialBlock
            key={m.id}
            material={m}
            isReferenced={detail.materialRefs.includes(m.seq)}
            onError={(msg) => setError(msg)}
          />
        ))}
      </div>
    </div>
  )

  const workPane = detail && (
    <div className={styles.pane}>
      <div className={styles.workScroll}>
        {/* 审题卡 */}
        <section className={styles.stemCard} aria-label="审题区">
          <div className={styles.stemMetaRow}>
            <div className={styles.badges}>
              <span className={`${styles.badge} num`}>第 {detail.seq} 题</span>
              <span className={`${styles.badge} ${styles.badgeAccent}`}>{detail.module}</span>
              {detail.category && <span className={styles.badge}>{detail.category}</span>}
              {detail.score !== null && <span className={`${styles.badge} num`}>{detail.score} 分</span>}
              {detail.wordLimit !== null && (
                <span className={`${styles.badge} num`}>{detail.wordLimitText ?? `上限 ${detail.wordLimit} 字`}</span>
              )}
              {detail.materialRefs.length > 0 && (
                <span className={styles.badge}>关联材料：{detail.materialRefs.join('、')}</span>
              )}
            </div>
            <div className={styles.markTools}>
              <button
                type="button"
                className={`${styles.starBtn}${book.mark?.starred ? ` ${styles.starBtnOn}` : ''}`}
                aria-pressed={book.mark?.starred ?? false}
                disabled={!book.mark}
                onClick={book.toggle}
              >
                <Star size={12} fill={book.mark?.starred ? 'currentColor' : 'none'} aria-hidden />
                <span>{book.mark?.starred ? '已收藏' : '收藏'}</span>
              </button>
              <TagEditor
                qid={detail.qid}
                module={detail.module}
                subject="shenlun"
                onError={(msg) => setError(msg)}
              />
            </div>
          </div>

          <RichText
            html={detail.stemHtml}
            className={styles.stemText}
            field="stem"
            annotations={stemAnnotations.list?.filter((a) => a.field === 'stem')}
            onCreate={(d: AnnotationDraft) => stemAnnotations.create({ field: 'stem', ...d })}
            onUpdate={stemAnnotations.update}
            onRemove={stemAnnotations.remove}
          />

          {detail.requirements && (
            <div className={styles.reqBox}>
              <strong style={{ color: 'var(--ink)' }}>作答要求：</strong>
              {detail.requirements}
            </div>
          )}
        </section>

        {/* 作答 / 历史作答查看卡 */}
        <section className={styles.editorCard} aria-label="作答区">
          <div className={styles.editorHead}>
            <span className="label">{composing ? '打字作答' : '已提交作答'}</span>
            <div className={styles.versionTabs}>
              {attempts.map((a, idx) => (
                <button
                  key={a.id}
                  type="button"
                  className={`${styles.versionTab}${!composing && currentAttempt?.id === a.id ? ` ${styles.versionTabOn}` : ''}`}
                  onClick={() => {
                    setViewingAttemptId(a.id)
                    setComposing(false)
                    setRefOpen(true)
                    setTimerRunning(false)
                  }}
                >
                  第 {attempts.length - idx} 版{a.grade ? ` · ${a.grade.grade.tier}` : ''}
                </button>
              ))}
              {!composing && (
                <button type="button" className="btn btn--sm" onClick={() => startRewrite('')}>
                  重新作答
                </button>
              )}
              {composing && attempts.length > 0 && (
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => {
                    setViewingAttemptId(attempts[0]!.id)
                    setComposing(false)
                    setRefOpen(true)
                  }}
                >
                  查看最近提交
                </button>
              )}
            </div>
          </div>

          {composing ? (
            <form onSubmit={handleSubmit}>
              <textarea
                className={`${styles.textarea}${overWords > 0 ? ` ${styles.textareaOver}` : ''}`}
                value={draft}
                placeholder="在此打字作答（自动按 25 字/行折算，本地防抖保存草稿，不用担心刷新丢失）"
                aria-label="申论作答输入框"
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className={styles.statusRow}>
                <div className={styles.wordStats}>
                  <span className={`num${overWords > 0 ? ` ${styles.wordOver}` : ''}`}>
                    {wordCount} 字 · 约 {estLines} 行（25字/行）
                  </span>
                  {wordLimit !== null &&
                    (overWords > 0 ? (
                      <span className={`${styles.wordOver} num`}>超出上限 {overWords} 字</span>
                    ) : (
                      <span className={`${styles.wordOk} num`}>距上限还剩 {wordLimit - wordCount} 字</span>
                    ))}
                  {draftSavedAt && <span className={styles.draftHint}>草稿已自动保存</span>}
                </div>
                <div className={styles.editorActions}>
                  {draft && (
                    <button
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={() => {
                        setDraft('')
                        try {
                          localStorage.removeItem(draftKey(detail.qid))
                        } catch {
                          /* 忽略 */
                        }
                      }}
                    >
                      清空草稿
                    </button>
                  )}
                  <button type="submit" className="btn btn--primary btn--sm" disabled={!draft.trim() || submitting}>
                    {submitting ? '提交中…' : '提交作答'}
                  </button>
                </div>
              </div>
            </form>
          ) : currentAttempt ? (
            <>
              <div className={styles.submittedText}>{currentAttempt.answerText}</div>
              <div className={styles.statusRow}>
                <div className={styles.wordStats}>
                  <span className="num">
                    {currentAttempt.wordCount} 字 · 约 {Math.ceil(currentAttempt.wordCount / 25)} 行
                  </span>
                  <span className="num">用时 {formatDuration(currentAttempt.timeMs)}</span>
                  <span className="num">提交于 {formatDateTime(currentAttempt.answeredAt)}</span>
                </div>
                <div className={styles.editorActions}>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => startRewrite(currentAttempt.answerText)}
                  >
                    基于此稿修改重答
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </section>

        {/* 参考答案与单题补充参考答案区 */}
        <section ref={refSectionRef} className={styles.refCard} aria-label="参考答案区">
          <div className={styles.refHead}>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              style={{ paddingLeft: 0 }}
              onClick={() => setRefOpen((v) => !v)}
              aria-expanded={refOpen}
            >
              {refOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              <span className="label">
                参考答案与解析（{hasBankRef ? '题库' : '题库无答案'}
                {userRefs.length > 0 ? ` + 用户补充 ${userRefs.length} 份` : ''}）
              </span>
            </button>
            <button type="button" className="btn btn--sm" onClick={openAddRefForm}>
              <Plus size={12} aria-hidden />
              <span>补充参考答案</span>
            </button>
          </div>

          {refOpen && (
            <>
              {hasBankRef ? (
                <RichText html={detail.refAnswerHtml} className={styles.refRich} />
              ) : (
                <p style={{ color: 'var(--ink-3)', fontSize: 13 }}>
                  本题题库未收录参考答案，可点击右上角「补充参考答案」粘贴自整理的或其它机构版本。
                </p>
              )}

              {detail.analysisHtml.trim() && (
                <div className={styles.analysisBox}>
                  <div className="label" style={{ marginBottom: 8 }}>
                    答题思路与逻辑图（点击图片可放大）
                  </div>
                  <RichText html={detail.analysisHtml} className={styles.refRich} />
                </div>
              )}

              {userRefs.length > 0 && (
                <div className={styles.userRefList}>
                  <span className="label">我补充的参考答案（仅存本机并跨设备同步，不改题库）</span>
                  {userRefs.map((r) => (
                    <div key={r.id} className={styles.userRefItem}>
                      <div className={styles.userRefHead}>
                        <span className={styles.userRefSource}>{r.source}</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn--sm btn--ghost"
                            onClick={() => {
                              setEditingRefId(r.id)
                              setAddingRef(true)
                              setRefSource(r.source)
                              setRefContent(r.content)
                            }}
                          >
                            <Edit3 size={12} /> 编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn--sm btn--ghost"
                            onClick={() => void removeUserRef(r.id)}
                          >
                            <Trash2 size={12} /> 删除
                          </button>
                        </div>
                      </div>
                      <div className={styles.userRefBody}>{r.content}</div>
                    </div>
                  ))}
                </div>
              )}

              {addingRef && (
                <form className={styles.refForm} onSubmit={saveUserRef}>
                  <span className="label">{editingRefId ? '编辑补充参考答案' : '新增补充参考答案'}</span>
                  <input
                    type="text"
                    className={styles.input}
                    value={refSource}
                    maxLength={80}
                    placeholder="来源备注（如：华图 / 中公 / 自整理，可选）"
                    onChange={(e) => setRefSource(e.target.value)}
                  />
                  <textarea
                    className={styles.smallTextarea}
                    value={refContent}
                    placeholder="粘贴或输入补充参考答案正文…"
                    onChange={(e) => setRefContent(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => {
                        setAddingRef(false)
                        setEditingRefId(null)
                      }}
                    >
                      取消
                    </button>
                    <button type="submit" className="btn btn--sm btn--primary" disabled={!refContent.trim() || refSaving}>
                      {refSaving ? '保存中…' : '保存'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </section>

        {/* 提交后呈现 AI 批改与追问 */}
        {!composing && currentAttempt && (
          <ShenlunGradePanel
            attempt={currentAttempt}
            hasBankRef={hasBankRef}
            userRefCount={userRefs.length}
            activeRubricCount={activeRubricCount}
            onGraded={handleGraded}
            onNeedRefAnswer={openAddRefForm}
            noteApi={noteApi}
          />
        )}

        {/* 个人笔记区（复用 QuestionNote，支持 Markdown + LaTeX + 粘贴配图同步） */}
        <QuestionNote key={detail.qid} qid={detail.qid} apiRef={noteApi} />
      </div>
    </div>
  )

  return (
    <Sheet>
      <header className={styles.bar}>
        <a className={styles.backBtn} href="#/shenlun">
          <ArrowLeft size={13} strokeWidth={1.75} aria-hidden />
          <span>返回申论</span>
        </a>
        <div className={styles.paperMeta}>
          <span className={styles.paperName} title={detail?.paper ?? ''}>
            {detail ? `${detail.paper} · 第 ${detail.seq} 题` : '正在加载申论题目…'}
          </span>
        </div>

        {detail && detail.paperQuestions.length > 1 && (
          <nav className={styles.qNav} aria-label="同套卷题目切换">
            {detail.paperQuestions.map((pq) => {
              const active = pq.qid === detail.qid
              return (
                <a
                  key={pq.qid}
                  href={`#/shenlun/work/${encodeURIComponent(pq.qid)}`}
                  className={`${styles.qNavItem} num${active ? ` ${styles.qNavActive}` : ''}`}
                  title={`第 ${pq.seq} 题 · ${pq.module}${pq.score ? `（${pq.score}分）` : ''}`}
                >
                  <span>{pq.seq}</span>
                  {pq.answered && <span className={styles.doneDot} aria-label="已作答" />}
                </a>
              )
            })}
          </nav>
        )}

        <div className={styles.tools}>
          {composing && (
            <div className={`${styles.timerBox} num`} aria-label="逐题计时器">
              <span>{formatClock(elapsedMs)}</span>
              <button
                type="button"
                className={styles.timerBtn}
                title={timerRunning ? '暂停计时' : '继续计时'}
                onClick={() => setTimerRunning((v) => !v)}
              >
                {timerRunning ? <Pause size={12} /> : <Play size={12} />}
              </button>
              <button
                type="button"
                className={styles.timerBtn}
                title="重置计时"
                onClick={() => {
                  setElapsedMs(0)
                  lastTickRef.current = Date.now()
                }}
              >
                <RotateCcw size={12} />
              </button>
            </div>
          )}
          <button
            type="button"
            className={`btn btn--sm${drawerOpen ? ` ${styles.drawerBtnActive}` : ''}`}
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <FolderKanban size={13} strokeWidth={1.75} aria-hidden />
            <span>素材抽屉</span>
          </button>
          <ThemeButton />
        </div>
      </header>

      {error && (
        <div className={styles.errorBar} role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className={styles.center}>正在加载给定材料与题目…</div>
      ) : !detail ? (
        <div className={styles.center}>
          <p>找不到这道申论题。</p>
          <button type="button" className="btn" onClick={() => navigate('/shenlun')}>
            返回申论列表
          </button>
        </div>
      ) : wide ? (
        <div className={styles.shell}>
          <Group
            orientation="horizontal"
            className={styles.panels}
            defaultLayout={loadLayout()}
            onLayoutChanged={(layout) => {
              try {
                localStorage.setItem('chronus.panels.shenlun-work', JSON.stringify(layout))
              } catch {
                /* 忽略 */
              }
            }}
          >
            <Panel id="materials" minSize="26%" defaultSize="48%">
              {materialsPane}
            </Panel>
            <Separator className={styles.handle} />
            <Panel id="work" minSize="30%" defaultSize="52%">
              {workPane}
            </Panel>
          </Group>
        </div>
      ) : (
        <div className={styles.stackWrap}>
          <div className={styles.stackCard}>{materialsPane}</div>
          <div className={styles.stackCard}>{workPane}</div>
        </div>
      )}

      <ShenlunMaterialDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </Sheet>
  )
}
