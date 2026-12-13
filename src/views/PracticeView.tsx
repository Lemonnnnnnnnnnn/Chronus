import { Group, Panel, Separator, type Layout } from 'react-resizable-panels'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import type {
  AttemptNeighbors,
  AttemptOutcome,
  AttemptView,
  CreateSessionBody,
  QuestionPublic,
  QuestionResult,
  Session,
  SessionDetail,
  SimilarQuestion,
} from '../../shared/types'
import Sheet from '../components/Sheet'
import OptionList, { type AnswerPhase } from '../components/OptionList'
import RichText from '../components/RichText'
import Ruler, { type TickState } from '../components/Ruler'
import QuestionNote, { type NoteApi } from '../components/QuestionNote'
import Notes from '../components/Notes'
import AiExplain from '../components/AiExplain'
import BookMarkButtons, { useBookMark } from '../components/BookMark'
import TagEditor from '../components/TagEditor'
import SimilarQuestions from '../components/SimilarQuestions'
import ThemeButton from '../components/ThemeButton'
import { type AnnotationDraft } from '../components/RichText'
import { useAnnotations } from '../lib/annotations'
import type { AnnotationField } from '../../shared/types'
import { api, imgUrl } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatClock, formatDuration, paceText } from '../lib/format'
import { getNavNeighbors } from '../lib/listNav'
import { useNow } from '../hooks/useNow'
import { usePrefs } from '../lib/prefs'
import { useHashPath } from '../lib/router'
import styles from './PracticeView.module.css'

// 题目和解析在页面生存期内缓存：同一组里来回翻看不重复请求
const questionCache = new Map<string, QuestionPublic>()
const resultCache = new Map<string, QuestionResult>()
// 会话详情也缓存一份：回看沿着记录翻页时常跨会话，先显旧详情再后台刷新，页面不用闪「正在准备题目」
const sessionCache = new Map<string, SessionDetail>()

async function cached<T>(cache: Map<string, T>, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) return hit
  const value = await load()
  cache.set(key, value)
  return value
}

// 富文本里的 /img/ 图片提前拉一遍：翻到这道题时图已经在缓存里，内容不会一块一块弹出来
const IMG_SRC = /src=["'](\/img\/[^"']+)["']/g

function warmImages(htmls: Array<string | null | undefined>): void {
  for (const html of htmls) {
    if (!html || !html.includes('/img/')) continue
    for (const m of html.matchAll(IMG_SRC)) {
      try {
        new Image().src = imgUrl(m[1])
      } catch {
        // 只是预热：bootstrap 还没完成（imgUrl 抛错）或地址不对都无所谓，渲染时会正常加载
      }
    }
  }
}

type Phase = AnswerPhase | 'loading' | 'submitted' | 'ended'

function loadPanelLayout(id: string, fallback: Layout): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(`chronus.panels.${id}`) ?? 'null') as unknown
    if (!saved || typeof saved !== 'object') return fallback
    const layout = saved as Record<string, unknown>
    const values = Object.entries(fallback).map(([panelId]) => layout[panelId])
    if (values.some((value) => typeof value !== 'number' || value <= 0)) return fallback
    const total = values.reduce<number>((sum, value) => sum + Number(value), 0)
    return Math.abs(total - 100) < 1 ? layout as Layout : fallback
  } catch {
    return fallback
  }
}

/**
 * 答题页。一道题的生命周期：
 * 作答时提交后自动到下一题；会话进行中回到已答的题直接进修改状态（回看多半是为了改答案），
 * 保存修改后也自动翻到下一题；会话结束后回看已作答题目的解析。
 * seq 是地址里带的题号（#/practice/<id>/<题号>）：从这一题开始回看，翻页也走地址。
 * ctx 是从哪个列表进来的（?from=wrong|starred|history&…）：回看时「下一题」「回看」沿着这个列表走，
 * 走到头回列表，而不是原来那组题的下一题。
 */
export default function PracticeView({ id, seq, ctx }: { id: string; seq?: number; ctx?: string }) {
  const [, navigate] = useHashPath()
  const [prefs] = usePrefs()
  // 会话详情和起始题号直接从缓存起：跨会话回看、从首页继续时组件重挂，首帧就有内容可画
  const [detail, setDetail] = useState<SessionDetail | null>(() => sessionCache.get(id) ?? null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [index, setIndex] = useState(() => (seq !== undefined ? Math.max(seq - 1, 0) : 0))
  const [question, setQuestion] = useState<QuestionPublic | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [selection, setSelection] = useState<string[]>([])
  const [reveal, setReveal] = useState<QuestionResult | null>(null)
  const [frozenMs, setFrozenMs] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [confirmExit, setConfirmExit] = useState(false)
  const [summary, setSummary] = useState(false)
  // 临时重练答完后的简单结果页：单题重练没有可小结的，不进小结页
  const [result, setResult] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [materialOpen, setMaterialOpen] = useState(true)
  // 答题暂停：计时冻结、内容盖住
  const [paused, setPaused] = useState(false)
  // 修改已答题的选择：会话进行中回到已答题时进入，提交或取消后回到已提交状态
  const [editing, setEditing] = useState(false)
  const editingRef = useRef(false)
  editingRef.current = editing
  // AI 弹窗往笔记里追加对话用：QuestionNote 注册实现，AiContent 拿来调用
  const noteApi = useRef<NoteApi | null>(null)
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 900px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(min-width: 900px)')
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const optionsRef = useRef<HTMLDivElement>(null)
  const pausedRef = useRef(false)
  pausedRef.current = paused

  /** 暂停：把已流逝的时间折进累计，停表。恢复时从这一刻重新起表 */
  const pause = (): void => {
    if (phaseRef.current !== 'answering' || pausedRef.current) return
    accrued.current = Math.round(accrued.current + (shownAt.current ? Date.now() - shownAt.current : 0))
    shownAt.current = 0
    setPaused(true)
  }
  const resume = (): void => {
    if (!pausedRef.current) return
    shownAt.current = Date.now()
    setPaused(false)
  }

  // 计时：shownAt 是当前题开始计时的时刻，暂停时为 0；accrued 是暂停前累计的用时
  const shownAt = useRef(0)
  const accrued = useRef(0)
  // 切走再切回来，本题没提交的计时接着走：没定格的用时按 qid 收在这张表里，提交后清掉
  const pendingTime = useRef(new Map<string, number>())
  const phaseRef = useRef<Phase>('loading')
  phaseRef.current = phase
  const detailRef = useRef<SessionDetail | null>(null)
  detailRef.current = detail

  const meta = detail?.questions[index]
  const qid = meta?.qid
  // 收录 / 不再练习。改不动的原因显示在页面上方的错误条里；键盘快捷键用到最新的一份，放进 ref
  const book = useBookMark(qid, setError)
  const bookRef = useRef(book)
  bookRef.current = book
  // 标签输入框的快捷键入口（T）。TagEditor 挂上去才有值
  const tagFocusRef = useRef<(() => void) | null>(null)
  // 划词批注：解析、题干、材料里都能划
  const annotations = useAnnotations(qid, setError)
  const annFor = (field: AnnotationField) => annotations.list?.filter((a) => a.field === field)
  const createAnnotation = (field: AnnotationField) => (draft: AnnotationDraft) => annotations.create({ field, ...draft })
  const limit = detail?.session.limit
  const limitMs = limit?.seconds ? limit.seconds * 1000 : null
  // 已经结束的会话（做完或中途放弃）：不能再作答，只能翻看
  const closed = detail ? detail.session.status !== 'active' : false

  // ---------- 从列表页进来的浏览上下文 ----------
  const { from: libFrom, params: libParams } = useMemo(() => {
    const p = new URLSearchParams(ctx)
    const f = p.get('from')
    const from = f === 'wrong' || f === 'starred' || f === 'history' ? f : null
    if (from) p.delete('from')
    return { from, params: p }
  }, [ctx])
  // 已结束的会话里回看时，下一题/回看沿着来源列表走
  // 从列表页进来就沿列表导航，会话没结束也一样——列表里点进来的意图是浏览记录，不是回去改答案
  const libNav = !!libFrom
  // 临时重练：?back= 带着发起处的地址（来源列表、来源题目的回看或来源小结），答完和退出都回那里；练习本身不进任何记录。
  // ?src=&pos= 记着这道题在来源题组里的位置：结果页的「下一题」沿题组顺序重练下一道（列表进来的回看下一题沿列表走，语义不同，不给这个入口）
  const drillCtx = useMemo(() => {
    const p = new URLSearchParams(ctx ?? '')
    const pos = p.get('pos')
    return { back: p.get('back'), src: p.get('src'), pos: pos !== null && /^\d+$/.test(pos) ? Number(pos) : null }
  }, [ctx])
  const drillBack = drillCtx.back
  // 「下一题」沿来源题组走，要来源题组的详情（下一道的题号、每题限时）：刚从那儿发起的重练多半还在缓存里，没有就拉一次
  const [srcDetail, setSrcDetail] = useState<SessionDetail | null>(() => (drillCtx.src ? (sessionCache.get(drillCtx.src) ?? null) : null))
  useEffect(() => {
    const src = drillCtx.src
    if (!src) return
    const hit = sessionCache.get(src)
    if (hit) {
      setSrcDetail(hit)
      return
    }
    let cancelled = false
    api.get<SessionDetail>(`/api/sessions/${src}`).then(
      (d) => {
        sessionCache.set(src, d)
        if (!cancelled) setSrcDetail(d)
      },
      () => {}, // 拉不到（来源组已删、断网）就没有「下一题」，结果页照常
    )
    return () => {
      cancelled = true
    }
  }, [drillCtx.src])
  // 小结的出口来源：从记录页（?from=…）点题组进来是回看旧题组，不是刚做完一组题，
  // 小结不摆「再来一组 / 回到首页」，出口回那个记录页。记进 state：逐题回看会转到不带 from 的地址，
  // 回小结时还得记得来处；换一组（组件重挂）才重置
  const [summaryExit] = useState<'wrong' | 'starred' | 'history' | null>(() => libFrom as 'wrong' | 'starred' | 'history' | null)
  // 这条记录在可见列表里的邻居和序号（列表页登记的）
  const navEntry = libNav && meta ? getNavNeighbors(`${id}:${meta.seq + 1}`) : undefined
  const [neighbors, setNeighbors] = useState<AttemptNeighbors | null>(null)
  const neighborKey = libNav && qid ? `${libFrom}:${qid}` : null
  useEffect(() => {
    const from = libFrom
    if (!from || !meta) {
      setNeighbors(null)
      return
    }
    let cancelled = false
    const qs = new URLSearchParams(libParams)
    if (from === 'history') {
      qs.set('session', id)
      qs.set('seq', String(meta.seq))
    } else {
      qs.set('qid', qid!)
      qs.set('source', from)
    }
    api.get<AttemptNeighbors>(`/api/${from === 'history' ? 'attempts/neighbors' : 'book/neighbors'}?${qs}`).then(
      (n) => {
        if (!cancelled) setNeighbors(n)
        // 顺手把前一条 / 后一条的会话详情和题面预取好：沿列表翻页时直接就是现成的
        for (const neighbor of [n.prev, n.next]) {
          if (!neighbor) continue
          if (!sessionCache.has(neighbor.sessionId)) {
            api.get<SessionDetail>(`/api/sessions/${neighbor.sessionId}`).then(
              (d) => sessionCache.set(neighbor.sessionId, d),
              () => {},
            )
          }
          if (!questionCache.has(neighbor.qid)) {
            api.get<QuestionPublic>(`/api/questions/${neighbor.qid}`).then(
              (q) => {
                questionCache.set(neighbor.qid, q)
                warmImages([q.stem, q.material, ...q.options.map((o) => o.html)])
              },
              () => {},
            )
          }
        }
      },
      () => {
        if (!cancelled) setNeighbors({ prev: null, next: null })
      },
    )
    return () => {
      cancelled = true
    }
  }, [neighborKey]) // eslint-disable-line react-hooks/exhaustive-deps

  /** 沿来源列表翻到前一道 / 后一道；后一道到头了就回列表 */
  const goNeighbor = (dir: 'prev' | 'next'): void => {
    // 列表页按可见顺序（分组的）登记的邻居优先——登记过的 null（列表到头）也算数；
    // 直链进来没有缓存条目，才退回服务端的时间排序
    const n = navEntry ? navEntry[dir] : neighbors?.[dir]
    if (!n) {
      if (dir === 'next') navigate(`/${libFrom}/list?${libParams.toString()}`)
      return
    }
    navigate(`/practice/${n.sessionId}/${n.position}?${ctx}`)
  }

  // 整组限时用的累计用时 = 其它题的作答时间（spentOthers）+ 当前题的计时（elapsedMs）
  const spentOthers = detail
    ? Object.values(detail.attempts).reduce((s, a) => s + (a.qid === qid ? 0 : a.timeMs), 0)
    : 0
  const attempt = question && detail ? detail.attempts[question.qid] : undefined
  // 修改态的表从首答用时继续走：这一题花掉的总时间 = 首答 + 这次回来翻看/修改的时间
  const editingMs = editing && attempt ? attempt.timeMs : 0

  // ---------- 载入会话 ----------
  // 初始值已经摆了缓存里的详情（如有），这里后台刷新一次拿最新状态；
  // 落位（index、小结）由下面的地址落位效果统一处理
  useEffect(() => {
    let cancelled = false
    setFatal(null)
    api
      .get<SessionDetail>(`/api/sessions/${id}`)
      .then((d) => {
        if (cancelled) return
        sessionCache.set(id, d)
        setDetail(d)
      })
      .catch((err: unknown) => {
        // 缓存里有旧详情顶着就不算失败：保持现状，等下次进来再试
        if (!cancelled && !sessionCache.get(id)) setFatal(describeError(err))
      })
    return () => {
      cancelled = true
    }
  }, [id])

  // ---------- 地址落位 ----------
  // 会话就绪后按地址摆位置：带题号是回看那一题（回看翻页走地址，seq 变了也在这里切）；
  // 不带题号时，进行中的会话跳到第一道没答的题，已结束的直接看小结——和刚进来一次的落位一样。
  // 提交会更新 detail 但地址没变，靠 placedKey 不重复落位，不打断用户正在看的题。
  // 用 layout 效果：重挂进来的首帧就把题目摆到位，不闪加载态
  const placedKey = useRef<string | null>(null)
  useLayoutEffect(() => {
    const d = detail
    if (!d || d.session.id !== id) return
    const key = `${id}:${seq ?? ''}`
    if (placedKey.current === key) return
    placedKey.current = key
    if (seq !== undefined) {
      setSummary(false)
      setResult(false)
      setIndex(Math.min(Math.max(seq - 1, 0), Math.max(d.questions.length - 1, 0)))
    } else if (d.session.status !== 'active') {
      // 重练会话答完后再进来（刷新、看解析后回来）没有小结：直接落回结果页
      if (drillBack) setResult(true)
      else setSummary(true)
    } else {
      const firstUnanswered = d.questions.findIndex((q) => !d.attempts[q.qid])
      setIndex(firstUnanswered === -1 ? d.questions.length - 1 : firstUnanswered)
      setSummary(false)
    }
  }, [seq, detail, id])

  // ---------- 载入当前题，交卷后才加载解析 ----------
  // 同样用 layout 效果：缓存命中时同步落状态，浏览器画帧之前旧题已经换成新题
  useLayoutEffect(() => {
    if (!qid) return
    const current = detailRef.current
    if (!current) return
    let cancelled = false
    const attempt = current.attempts[qid]
    const needsResult = (closed || libFrom) && !!attempt

    /** 题就绪后的四个去向：回看已答（带解析）、进修改态、看没答的题、开始作答 */
    const apply = (q: QuestionPublic, r: QuestionResult | null): void => {
      if (cancelled) return
      accrued.current = pendingTime.current.get(qid) ?? 0
      setQuestion(q)
      setSelection([])
      setReveal(null)
      setError(null)
      setConfirmExit(false)
      setPaused(false)
      setEditing(false)
      if (attempt && r) {
        setReveal({ ...r, answer: attempt.answer })
        setFrozenMs(attempt.timeMs)
        shownAt.current = 0
        setPhase('revealed')
      } else if (!closed && attempt && !libFrom) {
        // 会话进行中回到已答的题：直接进修改状态——回看多半是为了改答案，选项是当时的作答
        // 从列表页进来的不算：那是浏览记录，按回看走
        setSelection(attempt.chosen?.split('') ?? [])
        setFrozenMs(attempt.timeMs)
        shownAt.current = Date.now()
        setEditing(true)
        setPhase('answering')
      } else if (closed) {
        // 结束的会话里没答的题：只看题面。答案不给——这道题以后还会再出到
        shownAt.current = 0
        setPhase('ended')
      } else {
        shownAt.current = Date.now()
        setPhase('answering')
      }
      warmImages([q.stem, q.material, ...q.options.map((o) => o.html)])
      if (r) warmImages([r.analysis])
      window.scrollTo(0, 0)
    }

    // 缓存命中就同步落状态：这一帧里旧题直接换成新题，不再闪「正在载入题目」
    const hitQ = questionCache.get(qid)
    const hitR = needsResult ? (resultCache.get(qid) ?? null) : null
    if (hitQ && (!needsResult || hitR)) {
      apply(hitQ, hitR)
    } else {
      setPhase('loading')
      setSelection([])
      setReveal(null)
      setError(null)
      setConfirmExit(false)
      setPaused(false)
      setEditing(false)
      Promise.all([
        cached(questionCache, qid, () => api.get<QuestionPublic>(`/api/questions/${qid}`)),
        needsResult ? cached(resultCache, qid, () => api.get<QuestionResult>(`/api/questions/${qid}/result`)) : null,
      ]).then(
        ([q, r]) => apply(q, r),
        (err: unknown) => {
          if (cancelled) return
          setError(describeError(err))
          shownAt.current = 0
        },
      )
    }

    // 预取下一题的题面、图片和（已答时的）解析：翻过去的时候内容直接同步就绪，不再闪加载态
    const nextMeta = current.questions[index + 1]
    if (nextMeta) {
      const nextNeedsResult = (closed || libFrom) && !!current.attempts[nextMeta.qid]
      void Promise.all([
        cached(questionCache, nextMeta.qid, () => api.get<QuestionPublic>(`/api/questions/${nextMeta.qid}`)),
        nextNeedsResult
          ? cached(resultCache, nextMeta.qid, () => api.get<QuestionResult>(`/api/questions/${nextMeta.qid}/result`))
          : null,
      ]).then(
        ([q]) => warmImages([q.stem, q.material, ...q.options.map((o) => o.html)]),
        () => {},
      )
    }
    return () => {
      cancelled = true
      // 切走时把这道题没定格的计时收起来，回到本题接着走
      if (phaseRef.current === 'answering' && qid) {
        pendingTime.current.set(qid, accrued.current + (shownAt.current ? Date.now() - shownAt.current : 0))
        shownAt.current = 0
      }
    }
  }, [qid, index, closed, libFrom])

  // ---------- 计时 ----------
  const now = useNow(phase === 'answering')
  const elapsedMs =
    phase === 'answering' ? accrued.current + (shownAt.current ? now - shownAt.current : 0) : phase === 'loading' ? 0 : frozenMs

  // 切到别的窗口时暂停计时；手动暂停期间不受可见性影响
  useEffect(() => {
    const onVisibility = () => {
      if (pausedRef.current) return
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
    if (!detail || !question || closed || finishing || phaseRef.current !== 'answering') return
    if (editingRef.current) {
      // 修改模式里撞上限时：退出修改、保留原来的作答，不把改到一半的选择交出去
      if (opts.timedOut) cancelEdit()
      else await submitModification(opts.selection)
      return
    }
    const timedOut = !!opts.timedOut
    const chosen = [...(opts.selection ?? selection)].sort().join('')
    if (!timedOut && !chosen) return
    const timeMs = Math.max(0, Math.round(elapsedMs))
    accrued.current = timeMs
    shownAt.current = 0
    setFrozenMs(timeMs)
    phaseRef.current = 'submitting'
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
      // 解析列回看时直接可用，图也提前拉好
      warmImages([outcome.analysis])
      pendingTime.current.delete(question.qid)
      setSelection(outcome.attempt.chosen?.split('') ?? [])
      phaseRef.current = 'submitted'
      setPhase('submitted')
      // 详情缓存跟着更新：下次回看这组题时缓存里的作答就是最新的
      setDetail((d) => {
        if (!d) return d
        const next = { ...d, session: outcome.session, attempts: { ...d.attempts, [question.qid]: outcome.attempt } }
        sessionCache.set(id, next)
        return next
      })
      if (outcome.session.status !== 'active') {
        // 重练单题答完没有小结：给简单结果页；普通会话进小结
        if (drillBack) setResult(true)
        else setSummary(true)
      } else if (index + 1 < detail.questions.length) {
        phaseRef.current = 'submitted'
        goTo(index + 1)
      }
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

  // ---------- 修改已答题 ----------
  // 取消修改：恢复成当时的作答，回到已提交状态；这次看到的计时收起来，下次回来接着走
  const cancelEdit = (): void => {
    if (!editingRef.current) return
    const a = detailRef.current?.attempts[question?.qid ?? '']
    if (question?.qid) {
      pendingTime.current.set(question.qid, accrued.current + (shownAt.current ? Date.now() - shownAt.current : 0))
    }
    setSelection(a?.chosen?.split('') ?? [])
    shownAt.current = 0
    setEditing(false)
    setPhase('submitted')
  }

  // 修改模式的提交：更新这条作答记录。对错服务端重算，用时保留第一次的
  const submitModification = async (override?: string[]) => {
    if (!detail || !question || closed || finishing) return
    const chosen = [...(override ?? selection)].sort().join('')
    if (!chosen) return
    setError(null)
    try {
      const outcome = await api.put<AttemptOutcome>('/api/attempts', { sessionId: id, qid: question.qid, chosen })
      // 缓存里的解析还是按旧答案生成的，清掉让回看时重新取
      resultCache.delete(question.qid)
      pendingTime.current.delete(question.qid)
      setSelection(outcome.attempt.chosen?.split('') ?? [])
      setFrozenMs(outcome.attempt.timeMs)
      shownAt.current = 0
      setEditing(false)
      setDetail((d) => {
        if (!d) return d
        const next = { ...d, attempts: { ...d.attempts, [question.qid]: outcome.attempt } }
        sessionCache.set(id, next)
        return next
      })
      setPhase('submitted')
      // 和首答同款：保存修改后自动翻到下一题，不用再多按一下确认键。
      // 最后一题不自动翻（首答也是如此），留给用户按确认交卷
      if (outcome.session.status !== 'active') {
        setSummary(true)
      } else if (index + 1 < detail.questions.length) {
        goTo(index + 1)
      }
    } catch (err) {
      // 没改成功就留在修改状态，选择还挂着，可以直接再提交
      setError(describeError(err))
    }
  }

  // 限时到了：按超时提交
  useEffect(() => {
    if (phase !== 'answering' || !detail) return
    if (limit?.kind === 'per_question' && limitMs && elapsedMs >= limitMs) void submitRef.current({ timedOut: true })
    if (limit?.kind === 'session' && limitMs && spentOthers + editingMs + elapsedMs >= limitMs) void submitRef.current({ timedOut: true })
  }, [phase, elapsedMs, limit, limitMs, spentOthers, editingMs, detail])

  // ---------- 选择、翻页、结束 ----------
  const select = (key: string) => {
    if (finishing || phaseRef.current !== 'answering' || !question) return
    if (question.qtype === 'multi') {
      setSelection((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]))
      return
    }
    setSelection([key])
    // 修改模式里不做即点即交：改答案要过一次明确的确认
    if (!editingRef.current && prefs.answerMode === 'instant') void submit({ selection: [key] })
  }

  const goTo = (i: number) => {
    if (finishing || phaseRef.current === 'submitting') return
    setConfirmExit(false)
    if (seq !== undefined) navigate(`/practice/${id}/${i + 1}`)
    else setIndex(i)
  }

  const next = () => {
    if (!detail) return
    // 从列表页进来回看时：下一题沿来源列表走，到头回列表
    if (libNav && (phaseRef.current === 'revealed' || phaseRef.current === 'ended' || phaseRef.current === 'submitted')) {
      goNeighbor('next')
      return
    }
    if (index + 1 < detail.questions.length) {
      goTo(index + 1)
      return
    }
    void finish()
  }

  const finish = async () => {
    if (finishing || phaseRef.current === 'submitting') return
    if (closed) {
      // 重练的回看里翻到头（空格/回车）：回发起处，不落回已经不存在的重练小结
      if (drillBack) {
        navigate(drillBack)
        return
      }
      setSummary(true)
      return
    }
    setFinishing(true)
    setError(null)
    try {
      const finished = await api.post<SessionDetail>(`/api/sessions/${id}/finish`)
      sessionCache.set(id, finished)
      setDetail(finished)
      setSummary(true)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setFinishing(false)
    }
  }

  // 左上角的出口：作答中是「结束」（要点两下确认），回看时是直接返回。
  // 从列表页进来回看时，出口回到那个列表；临时重练里回发起处（?back= 恒为完整地址）
  const exit = async () => {
    if (drillBack) {
      navigate(drillBack)
      return
    }
    if (libNav) {
      navigate(`/${libFrom}/list?${libParams.toString()}`)
      return
    }
    if (seq !== undefined) {
      navigate(`/practice/${id}`)
      return
    }
    if (!confirmExit) {
      setConfirmExit(true)
      return
    }
    await finish()
  }

  /** 每题限时秒数；不是每题限时的会话，重练就不限时 */
  const drillSeconds = (limit: Session['limit']): number | null =>
    limit.kind === 'per_question' && limit.seconds ? limit.seconds : null

  /** 重练页出口按钮的文字：?back= 指向来源列表、来源小结或来源题目的回看，文字跟着落点变 */
  const drillExitLabel = (back: string): string => {
    if (back.includes('/list')) return '返回列表'
    return /^\/practice\/[^/]+\/\d+$/.test(back) ? '返回原题' : '返回小结'
  }

  /** 跳去别处（临时重练、同类题看解析）后回来的地址：已在跳转链里就沿用原 back；否则列表回看回列表、题目回看回本题 */
  const navBack = (): string =>
    drillBack ??
    (libNav && libFrom
      ? `/${libFrom}/list?${libParams.toString()}`
      : seq !== undefined
        ? `/practice/${id}/${seq}`
        : `/practice/${id}`)

  /** 临时重练：单题重新计时，不进作答记录。答完给简单结果页，返回/退出都回发起处。
   *  chain 带上来源题组和位置：结果页的「下一题」沿着题组顺序重练下一道 */
  const startDrill = async (qid: string, seconds: number | null, chain?: { src: string; pos: number }) => {
    setError(null)
    try {
      const d = await api.post<SessionDetail>('/api/sessions/drill', { qid, seconds })
      const qs = new URLSearchParams({ back: navBack() })
      if (chain) {
        qs.set('src', chain.src)
        qs.set('pos', String(chain.pos))
      }
      navigate(`/practice/${d.session.id}?${qs.toString()}`)
    } catch (err) {
      setError(describeError(err))
    }
  }

  // 「下一题」的链条：来源题组详情在、位置对得上这道题才可用——直接输网址、旧缓存对不上号都不给按
  const drillQid = detail?.questions[0]?.qid
  const drillChainPos =
    drillCtx.src && drillCtx.pos !== null && srcDetail && drillQid != null && srcDetail.questions[drillCtx.pos]?.qid === drillQid
      ? drillCtx.pos
      : null
  const drillNextMeta = drillChainPos !== null && srcDetail ? (srcDetail.questions[drillChainPos + 1] ?? null) : null

  /** 重练来源题组里的下一道：发起处（?back=）不变，链条往前走一格 */
  const drillNext = async (): Promise<void> => {
    if (!drillNextMeta || !srcDetail || drillChainPos === null) return
    await startDrill(drillNextMeta.qid, drillSeconds(srcDetail.session.limit), {
      src: srcDetail.session.id,
      pos: drillChainPos + 1,
    })
  }

  /** 同类题跳解析：去那次作答的回看，地址带 ?back=，看完原路返回 */
  const openSimilarReview = (item: SimilarQuestion): void => {
    if (!item.review) return
    navigate(`/practice/${item.review.sessionId}/${item.review.seq}?back=${encodeURIComponent(navBack())}`)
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
    // 暂停中：忽略答题快捷键，P / Esc / 空格 / 回车恢复
    if (pausedRef.current) {
      if (['p', 'P', 'Escape', ' ', 'Enter'].includes(e.key)) {
        e.preventDefault()
        resume()
      }
      return
    }
    if (target?.closest('input, textarea, select, [contenteditable], [data-separator]')) return
    // 图片放大层开着时不响应答题快捷键（Esc 由放大层自己处理）
    if (document.querySelector('[data-lightbox]:not(dialog), dialog[data-lightbox][open]')) return
    if (summary || result || finishing || phaseRef.current === 'submitting' || !detail || !question) return
    if (e.key === 'Escape') {
      if (editingRef.current) {
        e.preventDefault()
        cancelEdit()
        return
      }
      // 重练的回看里 Esc 和左上角出口同义：回发起处
      if (drillBack && seq !== undefined) navigate(drillBack)
      else if (seq !== undefined) navigate(`/practice/${id}`)
      else setConfirmExit(false)
      return
    }
    // S：收进 / 移出习题本。只在标记可见时可用（出对错之后）；作答中看不见它们，也就不给按
    if ((e.key === 's' || e.key === 'S') && marksVisible) {
      e.preventDefault()
      bookRef.current.toggle()
      return
    }
    // T：给这道题打标签，把 header 里的标签输入框拨出来（TagEditor 自己管输入、回车、Esc）
    if ((e.key === 't' || e.key === 'T') && marksVisible) {
      e.preventDefault()
      tagFocusRef.current?.()
      return
    }
    if (phase === 'answering') {
      // ←/→ 也切题，规则和回看时一样：往前随便走，往后只能去已经答过的题（答题卡同款规则）
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (libNav) goNeighbor('prev')
        else if (index > 0) goTo(index - 1)
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        const after = detail.questions[index + 1]
        if (after && (closed || detail.attempts[after.qid])) goTo(index + 1)
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const options = optionsRef.current?.querySelectorAll<HTMLButtonElement>('button[role]')
        if (!options?.length) return
        e.preventDefault()
        const current = Array.from(options).findIndex((option) => option === target)
        const direction = e.key === 'ArrowDown' ? 1 : -1
        const nextIndex = current < 0 ? (direction === 1 ? 0 : options.length - 1) : (current + direction + options.length) % options.length
        options[nextIndex].focus()
        if (question.qtype !== 'multi') setSelection([question.options[nextIndex].key])
        return
      }
      const key = e.key.toUpperCase()
      if (key.length === 1 && question.options.some((o) => o.key === key)) {
        e.preventDefault()
        select(key)
      } else if (e.key === 'Enter') {
        if (!selection.length) {
          if (optionsRef.current?.contains(target)) e.preventDefault()
          return
        }
        e.preventDefault()
        void submit()
      }
      return
    }
    const hasNext = index + 1 < detail.questions.length
    if (phase === 'ended') {
      // 没作答的题：只能翻页。从列表进来沿列表走，翻到头回列表；否则翻到头回小结
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (libNav) goNeighbor('prev')
        else if (index > 0) goTo(index - 1)
      } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (libNav) goNeighbor('next')
        else if (hasNext) goTo(index + 1)
        else setSummary(true)
      }
      return
    }
    if (phase === 'revealed' || phase === 'submitted') {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        next()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        if (libNav) goNeighbor('prev')
        else if (index > 0) goTo(index - 1)
      } else if (e.key === 'ArrowRight') {
        if (libNav) {
          e.preventDefault()
          goNeighbor('next')
          return
        }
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
  // 临时重练答完：单题会话没有小结，给简单结果页（刷新、看解析后回来也落在这里）
  if (result && drillBack) {
    const drillAttempt = detail.attempts[detail.questions[0].qid]
    if (drillAttempt) {
      return (
        <DrillResult
          attempt={drillAttempt}
          back={drillBack}
          drillId={detail.session.id}
          // 再练一次沿用当前链条：练完这道还能接着下一道
          onAgain={() =>
            startDrill(
              detail.questions[0].qid,
              drillSeconds(detail.session.limit),
              drillChainPos !== null && drillCtx.src ? { src: drillCtx.src, pos: drillChainPos } : undefined,
            )
          }
          onNext={drillNextMeta ? drillNext : undefined}
        />
      )
    }
  }
  if (summary) {
    return (
      <SessionSummary
        detail={detail}
        exitFrom={summaryExit}
        onExit={() => {
          if (summaryExit) navigate(`/${summaryExit}`)
        }}
        onHome={() => navigate('/')}
        onReview={(i) => {
          if (seq === i + 1) setSummary(false)
          else navigate(`/practice/${detail.session.id}/${i + 1}`)
        }}
        onAgain={async (body) => {
          const d = await api.post<SessionDetail>('/api/sessions', body)
          navigate(`/practice/${d.session.id}`)
        }}
        onDrill={(qid, pos) => startDrill(qid, drillSeconds(detail.session.limit), { src: detail.session.id, pos })}
      />
    )
  }

  const ticks: TickState[] = detail.questions.map((q) => {
    const a = detail.attempts[q.qid]
    if (!closed && a) return 'submitted'
    return a ? (a.result === 'correct' ? 'correct' : a.result === 'timeout' ? 'timeout' : 'wrong') : 'unanswered'
  })
  const hasMaterial = !!question?.material
  const split = hasMaterial && materialOpen
  // 回看态：会话已结束，或者从列表页进来浏览某次作答（会话没结束也算）
  const revealed = (closed || libNav) && phase === 'revealed' && !!reveal
  const reviewing = seq !== undefined
  // 标记 / 标签只在出了对错之后亮出来：作答中看见「收藏/蒙对」或标签名（如「图推-一笔画」）等于提示。
  // 回到已答的题改答案（phase 仍是 answering）也一样藏；交卷出对错后才展示
  const marksVisible = phase === 'submitted' || phase === 'revealed'
  const panelLayoutId = split && revealed ? 'material-question-analysis' : split ? 'material-question' : 'question-analysis'
  const defaultPanelLayout: Layout = split && revealed
    ? { material: 25, question: 43, analysis: 32 }
    : split
      ? { material: 36, question: 64 }
      : { question: 62, analysis: 38 }

  // 计时器：不限时和单题限时显示本题用时；整组限时显示整组剩余。没作答的题没有用时可显示
  let clockMs = elapsedMs + editingMs
  let late = false
  if (limit?.kind === 'per_question' && limitMs) late = elapsedMs >= limitMs * 0.8
  if (limit?.kind === 'session' && limitMs) {
    clockMs = Math.max(0, limitMs - (spentOthers + editingMs + elapsedMs))
    late = clockMs <= limitMs * 0.2
  }

  const keys = question?.options.map((o) => o.key) ?? []
  const multi = question?.qtype === 'multi'
  const instant = prefs.answerMode === 'instant'
  const needConfirm = phase === 'answering' && (multi || !instant || selection.length > 0)
  const verdict =
    attempt?.result === 'correct' ? '答对了' : attempt?.result === 'timeout' ? '超时未作答' : attempt ? '答错了' : ''
  const doubt = reveal?.doubt?.replace(/^\[!warning\]\s*/i, '').trim()
  const typeTag = multi ? '不定项选择 · ' : question?.qtype === 'judge' ? '判断题 · ' : ''
  const last = index + 1 >= detail.questions.length
  // 从列表页进来回看时：下一题沿列表走，没有下一道就回列表
  const forwardLabel = libNav
    ? neighbors?.next
      ? '下一题'
      : '返回列表'
    : !last
      ? '下一题'
      : drillBack
        ? drillExitLabel(drillBack)
        : closed
          ? '返回小结'
          : '结束并查看小结'

  // 三个面都放在统一容器里（宽屏 Group / 窄屏堆叠外壳）：自身不再带卡片边框，
  // 与相邻面之间只隔一道发丝线
  const materialCard = split && (
    <aside className={styles.material}>
      <div className={styles.faceHead}>
        <span className="label">材料</span>
      </div>
      <RichText
        html={question!.material!}
        className={styles.materialText}
        field="material"
        annotations={annFor('material')}
        onCreate={createAnnotation('material')}
        onUpdate={annotations.update}
        onRemove={annotations.remove}
      />
    </aside>
  )
  const questionCard = (
  <section className={styles.question}>
    {question && phase !== 'loading' ? (
      <>
        <div className={`${styles.meta} ${styles.faceHead}`}>
          <span>
            {typeTag}
            {[question.region, question.year].filter(Boolean).join(' · ')}
            {/* 自定义标签：纯筛选项。作答中不亮出来——看见标签名等于提示（见 marksVisible） */}
            {/* 大类传给补全：标签按大类隔离，只列同大类的（见 TagEditor） */}
            {marksVisible && (
              <TagEditor
                qid={qid}
                module={question?.module ?? meta?.module ?? ''}
                onError={setError}
                focusRef={tagFocusRef}
              />
            )}
          </span>
          <span className={styles.metaRight}>
            {/* 临时重练：和收藏、停练并排的安静开关，只有回看态有；重练里不嵌套 */}
            {closed && !drillBack && detail && (
              <button
                type="button"
                className={styles.drillMark}
                title="临时重练：重新计时做一遍，不进作答记录"
                onClick={() =>
                  void startDrill(
                    question.qid,
                    drillSeconds(detail.session.limit),
                    // 列表进来的回看，「下一题」沿列表走、没有同组下一题的语义，不带链条
                    libNav ? undefined : { src: detail.session.id, pos: index },
                  )
                }
              >
                <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
                <span>重练</span>
              </button>
            )}
            {marksVisible && (
              <BookMarkButtons
                mark={book.mark}
                onToggle={book.toggle}
                onRetire={book.retire}
                onGuess={book.guess}
                guessable={attempt?.result === 'correct'}
              />
            )}
            <span className={`${styles.no} num`}>NO. {String(index + 1).padStart(3, '0')}</span>
          </span>
        </div>

        <RichText
          html={question.stem}
          className={styles.stem}
          field="stem"
          annotations={annFor('stem')}
          onCreate={createAnnotation('stem')}
          onUpdate={annotations.update}
          onRemove={annotations.remove}
        />

        <div ref={optionsRef}>
          <OptionList
            options={question.options}
            qtype={question.qtype}
            phase={phase === 'ended' ? 'revealed' : phase}
            selection={selection}
            answer={revealed ? reveal?.answer ?? null : null}
            chosen={attempt?.chosen ?? null}
            onSelect={select}
          />
        </div>
        {multi && phase === 'answering' && <p className={styles.hint}>不定项选择：可以选多个，选好后按回车提交</p>}

        {/* 同类题：挂着相同标签的其他题。只在回看态亮出来——作答中看见共享标签的名字等于提示（同 marksVisible 的理由）；
            点击开一道临时重练（?back= 指回本题，做完能回来） */}
        {revealed && detail && (
          <SimilarQuestions
            key={`similar-${question.qid}`}
            qid={question.qid}
            onDrill={(similarQid) => void startDrill(similarQid, drillSeconds(detail.session.limit))}
            onReview={openSimilarReview}
          />
        )}

        {phase === 'ended' && (
          <div className={styles.result}>
            <span className={`${styles.verdict} ${styles.verdictTimeout}`}>本题未作答</span>
            <span className={styles.detail}>这组题结束时还没做到它。答案不显示，以后还会再出到这道题</span>
          </div>
        )}

      </>
    ) : (
      <div className={styles.loading}>
        <p className="label">正在载入题目</p>
      </div>
    )}
  </section>
  )
  const analysisCard = revealed && reveal && question && (
    <aside className={styles.analysisCol} aria-label="答案与解析">
      <div className={`${styles.result} ${styles.faceHead}`}>
        <span
          className={`${styles.verdict} ${attempt?.result === 'correct' ? styles.verdictOk : attempt?.result === 'timeout' ? styles.verdictTimeout : ''}`}
        >
          {verdict}
        </span>
        <span className={styles.detail}>
          {/* 练过不止一次才标出来；次数与错题本/收藏同口径（临时重练不计） */}
          {reveal.attemptCount > 1 && `已练 ${reveal.attemptCount} 次 · `}
          {paceText(attempt?.timeMs ?? 0, null)}
        </span>
      </div>

      <section className={styles.exp}>
        <div className={styles.expHead}>
          <span className="label">解析</span>
          {reveal.verified && <span className={styles.badge}>答案已核验</span>}
          {/* key 带组件前缀：两处都用 qid 会造成兄弟 key 重复，切题时 React 匹配错乱、旧节点残留 */}
          {attempt && <AiExplain key={`ai-${question.qid}`} sessionId={id} attempt={attempt} noteApi={noteApi} />}
        </div>
        {doubt && <p className={styles.doubt}>{doubt}</p>}
        <RichText
          html={reveal.analysis}
          className={styles.analysis}
          field="analysis"
          annotations={annFor('analysis')}
          onCreate={createAnnotation('analysis')}
          onUpdate={annotations.update}
          onRemove={annotations.remove}
        />
      </section>

      <QuestionNote key={`note-${question.qid}`} qid={question.qid} apiRef={noteApi} />
      {reveal.deep && (
        <Notes
          data={reveal.deep}
          annotations={annFor('notes')}
          onCreate={createAnnotation('notes')}
          onUpdate={annotations.update}
          onRemove={annotations.remove}
        />
      )}
    </aside>
  )

  return (
    <Sheet width={split ? 1200 : undefined}>
      <header className={styles.bar}>
        <button type="button" className={styles.exit} disabled={finishing || phase === 'submitting'} onClick={() => void exit()}>
          {libNav
            ? '返回列表'
            : drillBack
              ? drillExitLabel(drillBack)
              : reviewing
                ? closed
                  ? '返回小结'
                  : '返回作答'
                : confirmExit
                  ? '再点一次确认结束'
                  : '结束'}
        </button>
        <span className={styles.sep} />
        <span className={styles.crumb}>
          <b>{question?.module ?? meta?.module}</b> · {question?.category ?? meta?.category}
        </span>
        <div className={styles.right}>
          {libNav ? (
            // 记录浏览态：不显示做题的计时器和会话题号，显示这条记录在列表里的位置
            navEntry && (
              <span className={`${styles.count} num`}>
                第 <b>{navEntry.index + 1}</b> / {navEntry.total} 条
              </span>
            )
          ) : (
            <>
              {phase === 'answering' && (
                <button
                  type="button"
                  className={styles.pauseBtn}
                  onClick={() => (paused ? resume() : pause())}
                  title={paused ? '继续作答（P）' : '暂停：计时停、内容盖住（P）'}
                >
                  {paused ? <Play size={13} strokeWidth={1.75} aria-hidden /> : <Pause size={13} strokeWidth={1.75} aria-hidden />}
                  {paused ? '继续' : '暂停'}
                </button>
              )}
              {limit?.kind === 'session' && phase !== 'ended' && <span className={styles.limitTag}>整组剩余</span>}
              {phase !== 'ended' && (
                <span className={`${styles.timer} num ${late ? styles.late : ''}`}>{formatClock(clockMs)}</span>
              )}
              <span className={`${styles.count} num`}>
                <b>{String(index + 1).padStart(2, '0')}</b> / {detail.questions.length}
              </span>
            </>
          )}
          <ThemeButton />
        </div>
      </header>
      {paused && (
        <div className={styles.pauseOverlay} role="dialog" aria-label="已暂停">
          <div className={styles.pauseCard}>
            <p className="label">已暂停</p>
            <p className={`${styles.pauseTime} num`}>
              {limit?.kind === 'session' && limitMs
                ? `剩余 ${formatClock(Math.max(0, limitMs - (spentOthers + editingMs + elapsedMs)))}`
                : `已用时 ${formatClock(elapsedMs + editingMs)}`}
            </p>
            <button type="button" className="btn btn--primary btn--lg" onClick={resume}>
              继续作答
            </button>
            <p className={styles.pauseHint}>计时已停 · 按 P 或 Esc 继续</p>
          </div>
        </div>
      )}
      {/* 会话答题卡：浏览记录时没有意义，不渲染 */}
      {!libNav && (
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
      )}

      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}

      <main className={split || revealed ? styles.panelShell : styles.content}>
        {wide && (split || revealed) ? (
          <Group
            key={panelLayoutId}
            id={panelLayoutId}
            orientation="horizontal"
            className={styles.panels}
            defaultLayout={loadPanelLayout(panelLayoutId, defaultPanelLayout)}
            onLayoutChanged={(layout, meta) => {
              if (!meta.isUserInteraction) return
              try {
                localStorage.setItem(`chronus.panels.${panelLayoutId}`, JSON.stringify(layout))
              } catch {
                // Keep the current layout for this visit when storage is unavailable.
              }
            }}
          >
            {split && (
              <>
                <Panel id="material" minSize="22%" style={{ overflow: 'visible' }}>
                  {materialCard}
                </Panel>
                <Separator className={styles.resizeHandle} aria-label="调整材料宽度" />
              </>
            )}
              <Panel id="question" defaultSize={defaultPanelLayout.question} minSize="32%" style={{ overflow: 'visible' }}>
              {questionCard}
            </Panel>
            {revealed && (
              <>
                <Separator className={styles.resizeHandle} aria-label="调整解析宽度" />
                <Panel id="analysis" defaultSize={defaultPanelLayout.analysis} minSize="23%" style={{ overflow: 'visible' }}>
                  {analysisCard}
                </Panel>
              </>
            )}
          </Group>
        ) : <div className={styles.stackedPanels}>{materialCard}{questionCard}{analysisCard}</div>}
      </main>

      <footer className={styles.actions}>
        <div className={styles.hints}>
          {phase === 'answering' && !multi && instant && !editing ? (
            <span>点击选项即提交 · ↑↓ 选择，回车确认 · ←→ 切题</span>
          ) : phase === 'answering' ? (
            <>
              <span>
                <kbd>{keys[0]}</kbd>–<kbd>{keys[keys.length - 1]}</kbd> {selection.length ? '改选' : '选择'} · ↑↓ {multi ? '移动，空格勾选' : '选择'}
              </span>
              {needConfirm && (
                <span>
                  <kbd>⏎</kbd> {editing ? '保存修改' : '确认'}
                </span>
              )}
              <span>
                <kbd>←</kbd>
                <kbd>→</kbd> 切题
              </span>
              {editing && (
                <span>
                  <kbd>Esc</kbd> 取消修改
                </span>
              )}
            </>
          ) : phase === 'ended' ? (
            <span>
              <kbd>←</kbd>
              <kbd>→</kbd> 翻看
            </span>
          ) : phase === 'revealed' || phase === 'submitted' ? (
            <>
              <span>
                <kbd>空格</kbd> {forwardLabel}
              </span>
              <span>
                <kbd>←</kbd>
                <kbd>→</kbd> 回看
              </span>
              {phase === 'submitted' && !closed && (
                <span>
                  <kbd>←</kbd>
                  <kbd>→</kbd> 继续切题，回到本题再改
                </span>
              )}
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
            <button type="button" className={styles.btnPrimary} disabled={finishing || !selection.length} onClick={() => void submit()}>
              {editing ? '保存修改' : '确认答案'} <kbd>⏎</kbd>
            </button>
          )}
          {(phase === 'revealed' || phase === 'submitted' || phase === 'ended') && (
            <button type="button" className={styles.btnPrimary} disabled={finishing} onClick={next}>
              {forwardLabel} <kbd>空格</kbd>
            </button>
          )}
        </div>
      </footer>
    </Sheet>
  )
}

/** 记录页的名字：小结出口按钮的文案用 */
const LIBRARY_TITLES: Record<'wrong' | 'starred' | 'history', string> = {
  wrong: '错题本',
  starred: '收藏',
  history: '作答记录',
}

/** 一组题做完（或中途结束）后的小结。临时重练单题答完不进小结：它有专门的简单结果页。
 *  从记录页（?from=…）回看旧题组时不摆「再来一组 / 回到首页」，只给一个回来源页的出口 */
function SessionSummary({
  detail,
  exitFrom,
  onExit,
  onHome,
  onAgain,
  onReview,
  onDrill,
}: {
  detail: SessionDetail
  /** 从哪个记录页进来；不带「再来一组 / 回到首页」，出口回那个记录页 */
  exitFrom?: 'wrong' | 'starred' | 'history' | null
  onExit: () => void
  onHome: () => void
  onAgain: (body: CreateSessionBody) => Promise<void>
  /** 回到某一题（从 0 数） */
  onReview: (index: number) => void
  /** 行尾「重练」：临时重新计时做一遍这道题，不进作答记录；带上行号（从 0 数），重练完能接着练下一道 */
  onDrill: (qid: string, pos: number) => Promise<void>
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
      <main className={styles.summary + ' card'}>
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
          {exitFrom ? (
            <button type="button" className={styles.btnPrimary} onClick={onExit}>
              返回{LIBRARY_TITLES[exitFrom]}
            </button>
          ) : (
            <>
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
            </>
          )}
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
              // 每行都可临时重练：重新计时做一遍，不进作答记录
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
                  <button
                    type="button"
                    className={styles.reviewDrill}
                    title="临时重练：重新计时做一遍，不进作答记录"
                    onClick={() => onDrill(q.qid, i).catch((err: unknown) => setAgainError(describeError(err)))}
                  >
                    重练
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

/** 临时重练答完后的简单结果页：一道题没有可小结的，只给对错、用时和正确答案，返回回发起处 */
function DrillResult({
  attempt,
  back,
  drillId,
  onAgain,
  onNext,
}: {
  /** 这次重练的作答（重练永远单题） */
  attempt: AttemptView
  /** 发起处的地址：返回按钮回这里 */
  back: string
  /** 重练会话 id：看解析跳这个会话的回看 */
  drillId: string
  onAgain: () => Promise<void>
  /** 来源题组里还有下一道时才有：沿题组顺序重练下一道 */
  onNext?: () => Promise<void>
}) {
  const [, navigate] = useHashPath()
  const [actionError, setActionError] = useState<string | null>(null)
  // 键盘：N / 空格 / 回车 下一题；没有下一道就回发起处（和回看里翻到头一个意思）。
  // 焦点在按钮上时交给浏览器默认行为，免得回车既点了按钮又触发这里
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable], button')) return
      if (onNext && (e.key === 'n' || e.key === 'N' || e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault()
        onNext().catch((err: unknown) => setActionError(describeError(err)))
      } else if (!onNext && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault()
        navigate(back)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onNext, back, navigate])
  return (
    <Sheet>
      <main className={styles.summary + ' card'}>
        <p className="label">临时重练完成</p>
        <h1
          className={`${styles.drillVerdict} ${
            attempt.result === 'correct' ? styles.drillOk : attempt.result === 'timeout' ? styles.drillNeutral : styles.drillBad
          }`}
        >
          {attempt.result === 'correct' ? '答对了' : attempt.result === 'timeout' ? '超时了' : '答错了'}
        </h1>
        <p className={styles.summarySub}>用时 {formatDuration(attempt.timeMs)}</p>
        {attempt.result !== 'correct' && (
          <p className={styles.drillAnswer}>
            正确答案 <span className="num">{attempt.answer}</span>
          </p>
        )}
        <p className={styles.drillNote}>临时重练，不计入作答记录</p>
        {actionError && (
          <p className={styles.againError} role="alert">
            {actionError}
          </p>
        )}
        <div className={styles.summaryActions}>
          <button type="button" className={styles.btnPrimary} onClick={() => navigate(back)}>
            返回
          </button>
          <button
            type="button"
            className={styles.btn}
            onClick={() => navigate(`/practice/${drillId}/1?back=${encodeURIComponent(back)}`)}
          >
            看解析
          </button>
          <button
            type="button"
            className={styles.btn}
            onClick={() => onAgain().catch((err: unknown) => setActionError(describeError(err)))}
          >
            再练一次
          </button>
          {onNext && (
            <button
              type="button"
              className={styles.btn}
              onClick={() => onNext().catch((err: unknown) => setActionError(describeError(err)))}
            >
              下一题 <kbd>N</kbd>
            </button>
          )}
        </div>
      </main>
    </Sheet>
  )
}
