import { useEffect, useRef, useState } from 'react'
import type {
  AttemptOutcome,
  CreateSessionBody,
  QuestionPublic,
  QuestionResult,
  SessionDetail,
} from '../../shared/types'
import Sheet from '../components/Sheet'
import OptionList, { type AnswerPhase } from '../components/OptionList'
import RichText from '../components/RichText'
import Ruler, { type TickState } from '../components/Ruler'
import Notes from '../components/Notes'
import AiExplain from '../components/AiExplain'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatClock, formatDuration, paceText } from '../lib/format'
import { useNow } from '../hooks/useNow'
import { usePrefs } from '../lib/prefs'
import { useHashPath } from '../lib/router'
import styles from './PracticeView.module.css'

// 题目和解析在页面生存期内缓存：同一组里来回翻看不重复请求
const questionCache = new Map<string, QuestionPublic>()
const resultCache = new Map<string, QuestionResult>()

async function cached<T>(cache: Map<string, T>, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) return hit
  const value = await load()
  cache.set(key, value)
  return value
}

type Phase = AnswerPhase | 'loading' | 'ended'

/**
 * 答题页。一道题的生命周期：
 *   loading（取题目）→ answering（选择，可限时）→ submitting → revealed（看解析）→ 下一题
 * 已经答过的题直接进入 revealed，可以来回翻看。
 * seq 是地址里带的题号（#/practice/<id>/<题号>）：从这一题开始回看，翻页也走地址。
 */
export default function PracticeView({ id, seq }: { id: string; seq?: number }) {
  const [, navigate] = useHashPath()
  const [prefs] = usePrefs()
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [question, setQuestion] = useState<QuestionPublic | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [selection, setSelection] = useState<string[]>([])
  const [reveal, setReveal] = useState<QuestionResult | null>(null)
  const [moduleAvgMs, setModuleAvgMs] = useState<number | null>(null)
  const [frozenMs, setFrozenMs] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [confirmExit, setConfirmExit] = useState(false)
  const [summary, setSummary] = useState(false)
  const [materialOpen, setMaterialOpen] = useState(true)

  // 计时：shownAt 是当前题开始计时的时刻，暂停时为 0；accrued 是暂停前累计的用时
  const shownAt = useRef(0)
  const accrued = useRef(0)
  const phaseRef = useRef<Phase>('loading')
  phaseRef.current = phase
  const detailRef = useRef<SessionDetail | null>(null)
  detailRef.current = detail

  const meta = detail?.questions[index]
  const qid = meta?.qid
  const limit = detail?.session.limit
  const limitMs = limit?.seconds ? limit.seconds * 1000 : null
  // 已经结束的会话（做完或中途放弃）：不能再作答，只能翻看
  const closed = detail ? detail.session.status !== 'active' : false
  // 整组限时用的累计用时 = 其它题的作答时间（spentOthers）+ 当前题的计时（elapsedMs）
  const spentOthers = detail
    ? Object.values(detail.attempts).reduce((s, a) => s + (a.qid === qid ? 0 : a.timeMs), 0)
    : 0

  // ---------- 载入会话 ----------
  useEffect(() => {
    let cancelled = false
    api
      .get<SessionDetail>(`/api/sessions/${id}`)
      .then((d) => {
        if (cancelled) return
        const firstUnanswered = d.questions.findIndex((q) => !d.attempts[q.qid])
        const start = seq ? seq - 1 : firstUnanswered === -1 ? d.questions.length - 1 : firstUnanswered
        setIndex(Math.min(Math.max(start, 0), Math.max(d.questions.length - 1, 0)))
        setDetail(d)
        // 已经结束的会话直接看小结；带题号进来的是回看某一道题
        if (d.session.status !== 'active' && !seq) setSummary(true)
      })
      .catch((err: unknown) => {
        if (!cancelled) setFatal(describeError(err))
      })
    return () => {
      cancelled = true
    }
  }, [id])

  // ---------- 载入当前题（只跟题目 id 走，提交后 detail 变化不会把它重置） ----------
  useEffect(() => {
    if (!qid) return
    const current = detailRef.current
    if (!current) return
    let cancelled = false
    const attempt = current.attempts[qid]
    setPhase('loading')
    setSelection([])
    setReveal(null)
    setError(null)
    setConfirmExit(false)

    Promise.all([
      cached(questionCache, qid, () => api.get<QuestionPublic>(`/api/questions/${qid}`)),
      attempt ? cached(resultCache, qid, () => api.get<QuestionResult>(`/api/questions/${qid}/result`)) : null,
    ]).then(
      ([q, r]) => {
        if (cancelled) return
        accrued.current = 0
        setQuestion(q)
        if (attempt && r) {
          setReveal({ ...r, answer: attempt.answer })
          setModuleAvgMs(null)
          setFrozenMs(attempt.timeMs)
          shownAt.current = 0
          setPhase('revealed')
        } else if (current.session.status !== 'active') {
          // 结束的会话里没答的题：只看题面。答案不给——这道题以后还会再出到
          shownAt.current = 0
          setPhase('ended')
        } else {
          shownAt.current = Date.now()
          setPhase('answering')
        }
        window.scrollTo(0, 0)
      },
      (err: unknown) => {
        if (cancelled) return
        setError(describeError(err))
        shownAt.current = Date.now()
        setPhase('answering')
      },
    )

    // 预取下一题
    const nextMeta = current.questions[index + 1]
    if (nextMeta && !questionCache.has(nextMeta.qid)) {
      api.get<QuestionPublic>(`/api/questions/${nextMeta.qid}`).then(
        (q) => questionCache.set(nextMeta.qid, q),
        () => {},
      )
    }
    return () => {
      cancelled = true
    }
  }, [qid, index])

  // ---------- 计时 ----------
  const now = useNow(phase === 'answering')
  const elapsedMs =
    phase === 'answering' ? accrued.current + (shownAt.current ? now - shownAt.current : 0) : phase === 'loading' ? 0 : frozenMs

  // 切到别的窗口时暂停计时
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        if (shownAt.current) {
          accrued.current += Date.now() - shownAt.current
          shownAt.current = 0
        }
      } else if (phaseRef.current === 'answering' && !shownAt.current) {
        shownAt.current = Date.now()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // ---------- 提交 ----------
  const submit = async (opts: { timedOut?: boolean; selection?: string[] } = {}) => {
    if (!detail || !question || phase !== 'answering') return
    const timedOut = !!opts.timedOut
    const chosen = [...(opts.selection ?? selection)].sort().join('')
    if (!timedOut && !chosen) return
    const timeMs = Math.max(0, Math.round(elapsedMs))
    accrued.current = timeMs
    shownAt.current = 0
    setFrozenMs(timeMs)
    setPhase('submitting')
    setError(null)
    try {
      const outcome = await api.post<AttemptOutcome>('/api/attempts', {
        sessionId: id,
        qid: question.qid,
        chosen: timedOut ? null : chosen,
        timeMs,
        timedOut,
      })
      resultCache.set(question.qid, outcome)
      setReveal(outcome)
      setModuleAvgMs(outcome.moduleAvgMs)
      setPhase('revealed')
      setDetail((d) => (d ? { ...d, session: outcome.session, attempts: { ...d.attempts, [question.qid]: outcome.attempt } } : d))
    } catch (err) {
      // 没提交成功就回到作答状态，已经用掉的时间保留
      setError(describeError(err))
      accrued.current = timeMs
      shownAt.current = Date.now()
      setPhase('answering')
    }
  }
  const submitRef = useRef(submit)
  submitRef.current = submit

  // 限时到了：按超时提交
  useEffect(() => {
    if (phase !== 'answering' || !detail) return
    if (limit?.kind === 'per_question' && limitMs && elapsedMs >= limitMs) void submitRef.current({ timedOut: true })
    if (limit?.kind === 'session' && limitMs && spentOthers + elapsedMs >= limitMs) void submitRef.current({ timedOut: true })
  }, [phase, elapsedMs, limit, limitMs, spentOthers, detail])

  // ---------- 选择、翻页、结束 ----------
  const select = (key: string) => {
    if (phase !== 'answering' || !question) return
    if (question.qtype === 'multi') {
      setSelection((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]))
      return
    }
    setSelection([key])
    if (prefs.answerMode === 'instant') void submit({ selection: [key] })
  }

  const goTo = (i: number) => {
    setConfirmExit(false)
    if (seq !== undefined) navigate(`/practice/${id}/${i + 1}`)
    else setIndex(i)
  }

  const next = () => {
    if (!detail) return
    if (index + 1 < detail.questions.length) {
      goTo(index + 1)
      return
    }
    if (detail.session.status === 'active') void api.post(`/api/sessions/${id}/finish`).catch(() => {})
    setSummary(true)
  }

  // 左上角的出口：作答中是「结束」（要点两下确认），回看时是直接返回
  const exit = async () => {
    if (seq !== undefined) {
      navigate(`/practice/${id}`)
      return
    }
    if (!confirmExit) {
      setConfirmExit(true)
      return
    }
    await api.post(`/api/sessions/${id}/finish`).catch(() => {})
    navigate('/')
  }

  // 「确认结束」三秒后自动取消
  useEffect(() => {
    if (!confirmExit) return
    const t = window.setTimeout(() => setConfirmExit(false), 3000)
    return () => window.clearTimeout(t)
  }, [confirmExit])

  // ---------- 键盘 ----------
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  onKeyRef.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const target = e.target instanceof HTMLElement ? e.target : null
    if (target?.closest('input, textarea, select, [contenteditable]')) return
    // 图片放大层开着时不响应答题快捷键（Esc 由放大层自己处理）
    if (document.querySelector('[data-lightbox]')) return
    if (summary || !detail || !question) return
    if (e.key === 'Escape') {
      if (seq !== undefined) navigate(`/practice/${id}`)
      else setConfirmExit(false)
      return
    }
    if (phase === 'answering') {
      const key = e.key.toUpperCase()
      if (key.length === 1 && question.options.some((o) => o.key === key)) {
        e.preventDefault()
        select(key)
      } else if (e.key === 'Enter' && selection.length) {
        e.preventDefault()
        void submit()
      }
      return
    }
    const hasNext = index + 1 < detail.questions.length
    if (phase === 'ended') {
      // 没作答的题：只能翻页。回看时翻到头就回小结
      if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault()
        goTo(index - 1)
      } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (hasNext) goTo(index + 1)
        else setSummary(true)
      }
      return
    }
    if (phase === 'revealed') {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        next()
      } else if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault()
        goTo(index - 1)
      } else if (e.key === 'ArrowRight') {
        // 作答中只能回到答过的题；已经结束的会话里哪一题都能看
        const after = detail.questions[index + 1]
        if (after && (closed || detail.attempts[after.qid])) {
          e.preventDefault()
          goTo(index + 1)
        }
      }
    }
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKeyRef.current(e)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // ---------- 渲染 ----------
  if (fatal) {
    return (
      <Sheet>
        <div className={styles.center}>
          <p className="label">无法开始</p>
          <p>{fatal}</p>
          <button type="button" className={styles.btnPrimary} onClick={() => navigate('/')}>
            回到首页
          </button>
        </div>
      </Sheet>
    )
  }
  if (!detail) {
    return (
      <Sheet>
        <div className={styles.center}>
          <p className="label">正在准备题目</p>
        </div>
      </Sheet>
    )
  }
  if (summary) {
    return (
      <SessionSummary
        detail={detail}
        onHome={() => navigate('/')}
        onReview={(i) => navigate(`/practice/${detail.session.id}/${i + 1}`)}
        onAgain={async (body) => {
          const d = await api.post<SessionDetail>('/api/sessions', body)
          navigate(`/practice/${d.session.id}`)
        }}
      />
    )
  }

  const ticks: TickState[] = detail.questions.map((q) => {
    const a = detail.attempts[q.qid]
    return a ? (a.result === 'correct' ? 'correct' : a.result === 'timeout' ? 'timeout' : 'wrong') : 'unanswered'
  })
  const hasMaterial = !!question?.material
  const split = hasMaterial && materialOpen
  const reviewing = seq !== undefined

  // 计时器：不限时和单题限时显示本题用时；整组限时显示整组剩余。没作答的题没有用时可显示
  let clockMs = elapsedMs
  let late = false
  if (limit?.kind === 'per_question' && limitMs) late = elapsedMs >= limitMs * 0.8
  if (limit?.kind === 'session' && limitMs) {
    clockMs = Math.max(0, limitMs - (spentOthers + elapsedMs))
    late = clockMs <= limitMs * 0.2
  }

  const keys = question?.options.map((o) => o.key) ?? []
  const multi = question?.qtype === 'multi'
  const instant = prefs.answerMode === 'instant'
  const needConfirm = phase === 'answering' && (multi || !instant)
  const attempt = question ? detail.attempts[question.qid] : undefined
  const verdict =
    attempt?.result === 'correct' ? '答对了' : attempt?.result === 'timeout' ? '超时未作答' : attempt ? '答错了' : ''
  const doubt = reveal?.doubt?.replace(/^\[!warning\]\s*/i, '').trim()
  const typeTag = multi ? '不定项选择 · ' : question?.qtype === 'judge' ? '判断题 · ' : ''
  const last = index + 1 >= detail.questions.length
  const forwardLabel = !last ? '下一题' : closed ? '返回小结' : '查看小结'

  return (
    <Sheet width={split ? 1200 : undefined}>
      <header className={styles.bar}>
        <button type="button" className={styles.exit} onClick={() => void exit()}>
          {reviewing ? (closed ? '返回小结' : '返回作答') : confirmExit ? '再点一次确认结束' : '结束'}
        </button>
        <span className={styles.sep} />
        <span className={styles.crumb}>
          <b>{question?.module ?? meta?.module}</b> · {question?.category ?? meta?.category}
        </span>
        <div className={styles.right}>
          {limit?.kind === 'session' && phase !== 'ended' && <span className={styles.limitTag}>整组剩余</span>}
          {phase !== 'ended' && (
            <span className={`${styles.timer} num ${late ? styles.late : ''}`}>{formatClock(clockMs)}</span>
          )}
          <span className={`${styles.count} num`}>
            <b>{String(index + 1).padStart(2, '0')}</b> / {detail.questions.length}
          </span>
        </div>
      </header>
      <div className={styles.rulerWrap}>
        <Ruler
          states={ticks}
          current={index}
          onSelect={(i) => {
            const target = detail.questions[i]
            if (i === index || (target && (closed || detail.attempts[target.qid]))) goTo(i)
          }}
        />
      </div>

      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}

      <main className={split ? styles.split : styles.content}>
        {split && (
          <aside className={styles.material}>
            <div className={styles.materialHead}>
              <span className="label">材料</span>
            </div>
            <div className={styles.materialBody}>
              <RichText html={question!.material!} className={styles.materialText} />
            </div>
          </aside>
        )}

        <section className={styles.question}>
          {question && phase !== 'loading' ? (
            <>
              <div className={styles.meta}>
                <span>
                  {typeTag}
                  {[question.region, question.year].filter(Boolean).join(' · ')}
                </span>
                <span className={`${styles.no} num`}>NO. {String(index + 1).padStart(3, '0')}</span>
              </div>

              <RichText html={question.stem} className={styles.stem} />

              <OptionList
                options={question.options}
                qtype={question.qtype}
                phase={phase === 'answering' || phase === 'submitting' ? phase : 'revealed'}
                selection={selection}
                answer={reveal?.answer ?? null}
                chosen={attempt?.chosen ?? null}
                onSelect={select}
              />
              {multi && phase === 'answering' && <p className={styles.hint}>不定项选择：可以选多个，选好后按回车提交</p>}

              {phase === 'ended' && (
                <div className={styles.result}>
                  <span className={`${styles.verdict} ${styles.verdictTimeout}`}>本题未作答</span>
                  <span className={styles.detail}>这组题结束时还没做到它。答案不显示，以后还会再出到这道题</span>
                </div>
              )}

              {phase === 'revealed' && reveal && (
                <>
                  <div className={styles.result}>
                    <span
                      className={`${styles.verdict} ${attempt?.result === 'correct' ? styles.verdictOk : attempt?.result === 'timeout' ? styles.verdictTimeout : ''}`}
                    >
                      {verdict}
                    </span>
                    <span className={styles.detail}>{paceText(attempt?.timeMs ?? 0, moduleAvgMs)}</span>
                  </div>

                  <section className={styles.exp}>
                    <div className={styles.expHead}>
                      <span className="label">解析</span>
                      {reveal.verified && <span className={styles.badge}>答案已核验</span>}
                    </div>
                    {doubt && <p className={styles.doubt}>{doubt}</p>}
                    <RichText html={reveal.analysis} className={styles.analysis} />
                  </section>

                  {attempt && <AiExplain key={question.qid} sessionId={id} attempt={attempt} />}

                  {reveal.deep && <Notes data={reveal.deep} />}
                </>
              )}
            </>
          ) : (
            <div className={styles.loading}>
              <p className="label">正在载入题目</p>
            </div>
          )}
        </section>
      </main>

      <footer className={styles.actions}>
        <div className={styles.hints}>
          {phase === 'answering' && !multi && instant ? (
            <span>点击选项即提交</span>
          ) : phase === 'answering' ? (
            <>
              <span>
                <kbd>{keys[0]}</kbd>–<kbd>{keys[keys.length - 1]}</kbd> {selection.length ? '改选' : '选择'}
              </span>
              {needConfirm && (
                <span>
                  <kbd>⏎</kbd> 确认
                </span>
              )}
            </>
          ) : phase === 'ended' ? (
            <span>
              <kbd>←</kbd>
              <kbd>→</kbd> 翻看
            </span>
          ) : phase === 'revealed' ? (
            <>
              <span>
                <kbd>空格</kbd> {forwardLabel}
              </span>
              <span>
                <kbd>←</kbd>
                <kbd>→</kbd> 回看
              </span>
            </>
          ) : null}
        </div>
        <div className={styles.actionsRight}>
          {hasMaterial && (
            <button type="button" className={styles.btn} onClick={() => setMaterialOpen((o) => !o)}>
              {materialOpen ? '收起材料' : '展开材料'}
            </button>
          )}
          {phase === 'answering' && needConfirm && (
            <button type="button" className={styles.btnPrimary} disabled={!selection.length} onClick={() => void submit()}>
              确认答案 <kbd>⏎</kbd>
            </button>
          )}
          {(phase === 'revealed' || phase === 'ended') && (
            <button type="button" className={styles.btnPrimary} onClick={next}>
              {forwardLabel} <kbd>空格</kbd>
            </button>
          )}
        </div>
      </footer>
    </Sheet>
  )
}

/** 一组题做完（或中途结束）后的小结 */
function SessionSummary({
  detail,
  onHome,
  onAgain,
  onReview,
}: {
  detail: SessionDetail
  onHome: () => void
  onAgain: (body: CreateSessionBody) => Promise<void>
  /** 回到某一题（从 0 数） */
  onReview: (index: number) => void
}) {
  const [againError, setAgainError] = useState<string | null>(null)
  const attempts = Object.values(detail.attempts)
  const total = attempts.length
  const correct = attempts.filter((a) => a.result === 'correct').length
  const timeMs = attempts.reduce((s, a) => s + a.timeMs, 0)

  const byModule = new Map<string, { n: number; correct: number; ms: number }>()
  for (const a of attempts) {
    const m = byModule.get(a.module) ?? { n: 0, correct: 0, ms: 0 }
    if (a.result === 'correct') m.correct++
    m.n++
    m.ms += a.timeMs
    byModule.set(a.module, m)
  }

  return (
    <Sheet>
      <main className={styles.summary}>
        <p className="label">{detail.session.status === 'done' ? '本组完成' : '本组提前结束'}</p>
        <h1 className={styles.summaryTitle}>
          答对{' '}
          <span className="num">
            {correct} / {total}
          </span>
        </h1>
        <p className={styles.summarySub}>
          正确率 {total ? Math.round((correct / total) * 100) : 0}% · 共 {detail.questions.length} 题 · 用时 {formatDuration(timeMs)}
          {total ? ` · 平均每题 ${formatDuration(timeMs / total)}` : ''}
        </p>

        {againError && (
          <p className={styles.againError} role="alert">
            {againError}
          </p>
        )}
        <div className={styles.summaryActions}>
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() =>
              onAgain({
                subject: detail.session.subject,
                mode: detail.session.mode,
                scope: detail.session.scope,
                count: detail.session.total,
                limit: detail.session.limit,
              }).catch((err: unknown) => setAgainError(describeError(err)))
            }
          >
            再来一组
          </button>
          <button type="button" className={styles.btn} onClick={onHome}>
            回到首页
          </button>
        </div>

        {byModule.size > 0 && (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>模块</th>
                <th>题数</th>
                <th>正确</th>
                <th>正确率</th>
                <th>平均用时</th>
              </tr>
            </thead>
            <tbody>
              {[...byModule.entries()].map(([module, m]) => (
                <tr key={module}>
                  <td>{module}</td>
                  <td className="num">{m.n}</td>
                  <td className="num">{m.correct}</td>
                  <td className="num">{Math.round((m.correct / m.n) * 100)}%</td>
                  <td className="num">{formatDuration(m.ms / m.n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <section className={styles.review}>
          <h2 className="label">逐题回看</h2>
          <ol className={styles.reviewList}>
            {detail.questions.map((q, i) => {
              const a = detail.attempts[q.qid]
              const state = !a || a.result === 'timeout' ? styles.reviewNone : a.result === 'correct' ? styles.reviewOk : styles.reviewBad
              return (
                <li key={q.qid}>
                  <button type="button" className={styles.reviewRow} onClick={() => onReview(i)}>
                    <span className={`${styles.reviewNo} num`}>{String(i + 1).padStart(3, '0')}</span>
                    <span className={styles.reviewName}>
                      {q.module} · {q.category}
                    </span>
                    <span className={`${styles.reviewResult} ${state}`}>
                      {!a ? '未作答' : a.result === 'correct' ? '答对' : a.result === 'timeout' ? '超时' : '答错'}
                    </span>
                    <span className={`${styles.reviewTime} num`}>{a ? formatDuration(a.timeMs) : '—'}</span>
                  </button>
                </li>
              )
            })}
          </ol>
        </section>
      </main>
    </Sheet>
  )
}
