import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, Trash2, X } from 'lucide-react'
import type {
  AttemptBucket,
  AttemptCompare,
  AttemptCompareMode,
  AttemptFacets,
  AttemptPage,
  BankInfo,
  SessionGroup,
  SessionPage,
  TagInfo,
} from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import QuestionRow from '../components/QuestionRow'
import QuestionGroups, { CategorySections } from '../components/QuestionGroups'
import SideFilters, { QTYPES, RESULTS, type QuestionFilter } from '../components/SideFilters'
import GroupRow from '../components/GroupRow'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { filterFromQuery, filterToQuery } from '../lib/filters'
import { DURATIONS } from '../../shared/duration'
import { formatCount, formatDuration, formatPercent } from '../lib/format'
import { setNavNeighbors } from '../lib/listNav'
import { groupByCategory } from '../lib/group'
import { parseLibraryRoute, useHashPath } from '../lib/router'
import { useStems } from '../lib/stems'
import listStyles from '../components/QuestionList.module.css'

/** 一页多少条 */
const PAGE_SIZE = 50

/**
 * 每个查询的作答列表在内存里留一份：从题目详情返回时先用它立即画出页面，再静默刷新。
 * 组件一卸载 state 就没了，没有这份缓存，返回时会先看到一屏「正在加载」。
 */
const pageCache = new Map<string, AttemptPage>()

/** 请求串 = URL 筛选 + 分页；分页参数不进地址栏 */
function attemptsQuery(f: QuestionFilter, limit: number, offset: number): string {
  const qs = new URLSearchParams(filterToQuery(f))
  qs.set('limit', String(limit))
  qs.set('offset', String(offset))
  return qs.toString()
}

const avgText = (ms: number | null): string => {
  if (ms == null) return '—'
  return ms > 0 && ms < 1000 ? '<1 秒' : formatDuration(ms)
}

/** 可点击的卡片：回车和空格也能进 */
function Card({ onOpen, className, children }: { onOpen: () => void; className?: string; children: ReactNode }) {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div role="button" tabIndex={0} className={className} onClick={onOpen} onKeyDown={onKey}>
      {children}
    </div>
  )
}

const pctOf = (b: AttemptBucket): string => (b.answered ? formatPercent(b.correct, b.answered) : '—')

const DAY = 86400000

/** 本地时区的 yyyy-mm-dd（date 输入框的值） */
const isoOf = (ts: number): string => {
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

const isoDaysAgo = (days: number): string => {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return isoOf(d.getTime())
}

/** date 输入值 → 当天零点；空串或非法返回 null */
const epochOf = (iso: string): number | null => {
  if (!iso) return null
  const t = new Date(`${iso}T00:00`).getTime()
  return Number.isNaN(t) ? null : t
}

/** 止日含当天 → 排他上界推到次日零点 */
const dayEndExclusive = (iso: string): number | null => {
  const t = epochOf(iso)
  return t == null ? null : t + DAY
}

/** 对比卡的两段日期草稿（旧段 a、新段 b；'' = 不限） */
interface RangeDraft {
  aStart: string
  aEnd: string
  bStart: string
  bEnd: string
}

/** 时间便签：点一下把两段日期填成预设口径（以今天为基准现算） */
const timeChips = (): { label: string; draft: RangeDraft }[] => {
  const t0 = new Date()
  t0.setHours(0, 0, 0, 0)
  const today = t0.getTime()
  const week0 = today - ((t0.getDay() + 6) % 7) * DAY
  const month0 = new Date(t0)
  month0.setDate(1)
  const prevMonth = new Date(month0)
  prevMonth.setMonth(prevMonth.getMonth() - 1)
  return [
    {
      label: '本周 vs 上周',
      draft: { bStart: isoOf(week0), bEnd: '', aStart: isoOf(week0 - 7 * DAY), aEnd: isoOf(week0) },
    },
    {
      label: '本月 vs 上月',
      draft: { bStart: isoOf(month0.getTime()), bEnd: '', aStart: isoOf(prevMonth.getTime()), aEnd: isoOf(month0.getTime()) },
    },
    {
      label: '近 7 天',
      draft: { bStart: isoOf(today - 6 * DAY), bEnd: '', aStart: isoOf(today - 13 * DAY), aEnd: isoOf(today - 6 * DAY) },
    },
    {
      label: '近 30 天',
      draft: { bStart: isoOf(today - 29 * DAY), bEnd: '', aStart: isoOf(today - 59 * DAY), aEnd: isoOf(today - 29 * DAY) },
    },
  ]
}

/** 右口径相对左口径的差值说明：多/少、高/低（整数百分点）、快/慢（两边都有有效用时才比） */
function deltaTexts(a: AttemptBucket, b: AttemptBucket) {
  const n = b.answered - a.answered
  const pa = a.answered ? (a.correct / a.answered) * 100 : null
  const pb = b.answered ? (b.correct / b.answered) * 100 : null
  const pp = pa != null && pb != null ? Math.round(pb - pa) : null
  const ms = a.avgMs != null && b.avgMs != null ? b.avgMs - a.avgMs : null
  return {
    answered: n === 0 ? null : n > 0 ? `多 ${formatCount(n)}` : `少 ${formatCount(-n)}`,
    pct: pp == null || pp === 0 ? null : pp > 0 ? `高 ${pp} 点` : `低 ${-pp} 点`,
    ms: ms == null || Math.abs(ms) < 1000 ? null : ms < 0 ? `快 ${formatDuration(-ms)}` : `慢 ${formatDuration(ms)}`,
  }
}

/** 对比小表：首列指标名，两个口径各一列；右值带差值说明，不用红绿——好坏让数字自己说 */
function CompareTable({
  cols,
  rows,
}: {
  cols: [string, string]
  rows: { label: string; values: string[]; deltas?: (string | null)[] }[]
}) {
  return (
    <div className={listStyles.compareTable}>
      <div className={listStyles.compareRow}>
        <span className={listStyles.compareLabel} />
        <span className={listStyles.compareLabel}>{cols[0]}</span>
        <span className={listStyles.compareLabel}>{cols[1]}</span>
      </div>
      {rows.map((r) => (
        <div key={r.label} className={listStyles.compareRow}>
          <span className={listStyles.compareLabel}>{r.label}</span>
          <span className={`${listStyles.compareVal} num`}>{r.values[0]}</span>
          <span className={`${listStyles.compareVal} num`}>
            {r.values[1]}
            {r.deltas?.[1] && <span className={listStyles.compareDelta}> {r.deltas[1]}</span>}
          </span>
        </div>
      ))}
    </div>
  )
}

/** 统计卡片里的一行数字 */
function Nums({ children }: { children: ReactNode }) {
  return <div className={listStyles.lvCardNums}>{children}</div>
}

/** 范围条上的一枚 chip：label 展示维度和值，✕ 单独移除这一个值 */
interface ScopeChip {
  key: string
  label: string
  remove: () => void
}

/** 统计卡片上方的范围条：URL 上有激活筛选时才出现；✕ 单独移除一个值，「清除全部」清掉整个范围 */
function ScopeBar({ chips, onClear }: { chips: ScopeChip[]; onClear: () => void }) {
  return (
    <div className={listStyles.scopeBar} role="group" aria-label="当前筛选范围">
      {chips.map((c) => (
        <span key={c.key} className={listStyles.scopeChip}>
          {c.label}
          <button
            type="button"
            className={listStyles.scopeChipX}
            title={`移除${c.label}`}
            aria-label={`移除${c.label}`}
            onClick={c.remove}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </button>
        </span>
      ))}
      <button type="button" className={listStyles.scopeClear} onClick={onClear}>
        清除全部
      </button>
    </div>
  )
}

// chip 的说法和侧栏格子保持一致；题型 chip 用「仅 X」的口吻
const qtypeName = (v: string): string => QTYPES.find((t) => t.value === v)?.label ?? v
const durationName = (v: string): string => DURATIONS.find((d) => d.id === v)?.label ?? v
const resultName = (v: string): string => RESULTS.find((r) => r.value === v)?.label ?? v

/** 作答记录，两层导航：先看按模块和大类汇总的统计，点一块进该块的作答列表 */
export default function HistoryView() {
  const [path, navigate] = useHashPath()
  // 两层地址：#/history 是统计卡片层，#/history/list 是下钻后的明细列表。模块、大类也从查询串里拿（见下）
  const { list } = parseLibraryRoute(path, 'history')
  // 筛选只有一个来源：地址栏。模块、大类和其余范围维度在同一段查询串里，
  // 不再有内存镜像（原 useFilter('history') + 路由同步 effect），URL 变了筛选就变，浏览器前进后退自然还原
  const [, query = ''] = path.split('?')
  const filter = useMemo(() => filterFromQuery(new URLSearchParams(query)), [query])
  const drill = list ? { module: filter.modules[0], category: filter.categories[0] } : null
  const [bank, setBank] = useState<BankInfo | null>(null)
  // 所有在用的标签：侧栏筛选项。空时不渲染那一组
  const [tagList, setTagList] = useState<TagInfo[] | null>(null)
  const [page, setPage] = useState<AttemptPage | null>(null)
  // 作答过的年份、地区（题目出处）：侧栏筛选的选项。从全部作答算，不跟着筛选变
  const [facets, setFacets] = useState<AttemptFacets | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 批量删除：删除模式开关、勾选的记录 id 和「确认删除」的两步状态
  const [deleteMode, setDeleteMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  // 页面下方「最近题组」预览的几条，完整列表在 #/groups
  const [recentGroups, setRecentGroups] = useState<SessionGroup[] | null>(null)
  // 统计层右侧的纵向对比（周环比、会话前后半）：跟着范围筛选走，只在统计层拉
  const [compare, setCompare] = useState<AttemptCompare | null>(null)
  const compareSeq = useRef(0)
  // 对比维度：按时间（两段日期，默认近 30 天 vs 之前）或按体量（最近 N 题）。视图偏好，不进地址栏
  const [compareTab, setCompareTab] = useState<'time' | 'volume'>('time')
  const [range, setRange] = useState<RangeDraft>(() => timeChips()[3].draft)
  const [volCount, setVolCount] = useState(100)
  // 只认最后一次发出的请求的结果
  const seq = useRef(0)
  // 删除后强制重新拉取（缓存里还有旧数据）
  const [tick, setTick] = useState(0)

  // 请求串由 URL 派生，URL 不变时 filter 的引用稳定，这个串不会无谓地变
  const key = attemptsQuery(filter, PAGE_SIZE, 0)

  // 换筛选或强制刷新时清掉勾选
  useEffect(() => {
    setSelected(new Set())
    setConfirming(false)
  }, [key])

  useEffect(() => {
    api
      .get<{ banks: Record<string, BankInfo> }>('/api/bank')
      .then((r) => setBank(r.banks.xingce ?? null), () => {})
    api
      .get<{ tags: TagInfo[] }>('/api/tags')
      .then((r) => setTagList(r.tags), () => {})
    api
      .get<AttemptFacets>('/api/attempts/facets?subject=xingce')
      .then((r) => setFacets(r), () => {})
  }, [])
  // 统计卡下面的最近题组预览：和首页一样只列几条，完整列表在 #/groups
  useEffect(() => {
    api.get<SessionPage>('/api/sessions/done?limit=5').then(
      (r) => setRecentGroups(r.groups),
      () => {},
    )
  }, [])
  // 对比卡和统计卡同口径、同筛选；删除后靠 tick 强制重拉。列表层不拉（那边没有这张卡）
  const scopeKey = filterToQuery(filter)
  const drilled = !!drill
  // 两段日期 → 服务端区间（起含当天零点，止含当天 → 排他上界推到次日零点）；'' = 不限
  const rangeMs = {
    aStart: epochOf(range.aStart),
    aEnd: range.aEnd ? dayEndExclusive(range.aEnd) : null,
    bStart: epochOf(range.bStart),
    bEnd: range.bEnd ? dayEndExclusive(range.bEnd) : null,
  }
  const rangeActive = !!(range.aStart || range.aEnd || range.bStart || range.bEnd)
  useEffect(() => {
    // 时间 tab 下四格全空没东西可比；列表层不拉（那边没有这张卡）
    if (drilled || (compareTab === 'time' && !rangeActive)) {
      setCompare(null)
      return
    }
    const my = ++compareSeq.current
    const qs = new URLSearchParams(scopeKey)
    if (compareTab === 'volume') {
      qs.set('compare', 'volume')
      qs.set('count', String(volCount))
    } else {
      qs.set('compare', 'range')
      if (rangeMs.aStart != null) qs.set('aStart', String(rangeMs.aStart))
      if (rangeMs.aEnd != null) qs.set('aEnd', String(rangeMs.aEnd))
      if (rangeMs.bStart != null) qs.set('bStart', String(rangeMs.bStart))
      if (rangeMs.bEnd != null) qs.set('bEnd', String(rangeMs.bEnd))
    }
    api.get<AttemptCompare>(`/api/attempts/compare?${qs}`).then(
      (r) => {
        if (my !== compareSeq.current) return
        setCompare(r)
      },
      () => {
        if (my !== compareSeq.current) return
        setCompare(null)
      },
    )
  }, [scopeKey, drilled, tick, compareTab, rangeMs.aStart, rangeMs.aEnd, rangeMs.bStart, rangeMs.bEnd, rangeActive, volCount])
  useEffect(() => {
    const my = ++seq.current
    const cached = pageCache.get(key)
    if (cached) setPage(cached)
    else setLoading(true)
    const t = window.setTimeout(
      () => {
        api.get<AttemptPage>(`/api/attempts?${key}`).then(
          (r) => {
            if (my !== seq.current) return
            pageCache.set(key, r)
            setPage(r)
            setError(null)
            setLoading(false)
          },
          (err: unknown) => {
            if (my !== seq.current) return
            setError(describeError(err))
            setLoading(false)
          },
        )
      },
      cached ? 0 : 150,
    )
    return () => window.clearTimeout(t)
  }, [key, tick])

  /** 软删一批作答记录，然后强制重拉（缓存里的旧数据要作废） */
  const removeIds = async (ids: string[]): Promise<void> => {
    setError(null)
    try {
      await api.post('/api/attempts/delete', { ids })
      pageCache.clear()
      setTick((t) => t + 1)
      setSelected(new Set())
      setConfirming(false)
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const toggleDeleteMode = (): void => {
    setDeleteMode((v) => !v)
    setSelected(new Set())
    setConfirming(false)
  }

  /** 两步确认的浮钮：第一下变红，再一下才删 */
  const confirmDelete = (): void => {
    if (confirming) void removeIds([...selected])
    else setConfirming(true)
  }

  const more = async () => {
    if (!page || loading) return
    const my = seq.current
    setLoading(true)
    const baseKey = attemptsQuery(filter, PAGE_SIZE, 0)
    try {
      const r = await api.get<AttemptPage>(`/api/attempts?${attemptsQuery(filter, PAGE_SIZE, page.attempts.length)}`)
      if (my !== seq.current) return
      const merged: AttemptPage = { attempts: [...page.attempts, ...r.attempts], total: r.total, byModule: r.byModule }
      pageCache.set(baseKey, merged)
      setPage(merged)
      setError(null)
    } catch (err) {
      if (my === seq.current) setError(describeError(err))
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }

  /** 筛选微调（点侧栏格子、点 chip）：replace 写地址栏，不把每一步都压进浏览器历史。
      统计层和列表层共用同一套查询串（含模块、大类）：统计卡片和对比卡跟着侧栏筛选走 */
  const writeFilter = (next: QuestionFilter): void => {
    const base = drill ? '/history/list' : '/history'
    const q = filterToQuery(next)
    navigate(q ? `${base}?${q}` : base, { replace: true })
  }

  /** 下钻和返回是真实导航（push）：浏览器前进、后退能还原。
      去列表层：地址 = 模块/大类 + 当前范围；回统计层：去掉模块/大类，范围保留 */
  const drillTo = (d: { module?: string; category?: string } | null): void => {
    if (!d) {
      const q = filterToQuery({ ...filter, modules: [], categories: [] })
      navigate(q ? `/history?${q}` : '/history')
      return
    }
    const next: QuestionFilter = {
      ...filter,
      modules: d.module ? [d.module] : [],
      categories: d.category ? [d.category] : [],
    }
    const q = filterToQuery(next)
    navigate(q ? `/history/list?${q}` : '/history/list')
  }

  const attempts = page?.attempts ?? []
  const stems = useStems(attempts.map((a) => a.qid))
  const left = page ? page.total - page.attempts.length : 0
  const rank = (module: string): number => bank?.modules.findIndex((m) => m.module === module) ?? -1
  const sections = groupByCategory(attempts, (m) => (rank(m) < 0 ? 99 : rank(m)))
  // 把可见顺序里的前后邻居登记给详情页：列表是分组的，相邻两行不是时间上相邻的两次作答，
  // 「下一题」要跟用户看到的列表一致，不能按纯时间排序跳到别的大类里去
  const flat = sections.flatMap((s) => s.items)
  for (let i = 0; i < flat.length; i++) {
    setNavNeighbors(`${flat[i].sessionId}:${flat[i].position}`, {
      prev: flat[i - 1] ?? null,
      next: flat[i + 1] ?? null,
      index: i,
      total: flat.length,
    })
  }
  const stats = page?.byModule ?? []
  // 行的回看地址带上筛选（与 /api/attempts 同一套参数）：练习页里「下一题」沿这个列表走
  const rowCtx = (() => {
    const qs = new URLSearchParams(filterToQuery(filter))
    qs.set('from', 'history')
    return qs.toString()
  })()
  // 当前 URL 上的范围筛选拆成 chip。模块、大类不走范围条（侧栏里能改），其余维度点 ✕ 单独移除
  const scopeChips: ScopeChip[] = []
  for (const v of filter.qtypes) {
    scopeChips.push({
      key: `qtypes:${v}`,
      label: `仅${qtypeName(v)}`,
      remove: () => writeFilter({ ...filter, qtypes: filter.qtypes.filter((x) => x !== v) }),
    })
  }
  for (const v of filter.durations) {
    scopeChips.push({
      key: `durations:${v}`,
      label: `时长 ${durationName(v)}`,
      remove: () => writeFilter({ ...filter, durations: filter.durations.filter((x) => x !== v) }),
    })
  }
  for (const v of filter.results) {
    scopeChips.push({
      key: `results:${v}`,
      label: `结果 ${resultName(v)}`,
      remove: () => writeFilter({ ...filter, results: filter.results.filter((x) => x !== v) }),
    })
  }
  for (const v of filter.tags) {
    scopeChips.push({
      key: `tags:${v}`,
      label: `标签 ${v}`,
      remove: () => writeFilter({ ...filter, tags: filter.tags.filter((x) => x !== v) }),
    })
  }
  for (const y of filter.years) {
    scopeChips.push({
      key: `years:${y}`,
      label: `年份 ${y}`,
      remove: () => writeFilter({ ...filter, years: filter.years.filter((x) => x !== y) }),
    })
  }
  for (const v of filter.regions) {
    scopeChips.push({
      key: `regions:${v}`,
      label: `地区 ${v}`,
      remove: () => writeFilter({ ...filter, regions: filter.regions.filter((x) => x !== v) }),
    })
  }
  /** 清除全部范围筛选（模块、大类归侧栏管，不归它管） */
  const clearScope = (): void =>
    writeFilter({ ...filter, tags: [], qtypes: [], durations: [], results: [], years: [], regions: [] })

  const grand = stats.reduce(
    (s, x) => {
      s.answered += x.answered
      s.correct += x.correct
      return s
    },
    { answered: 0, correct: 0 },
  )
  // 对比卡：任何一组有作答才出；列头和差值在渲染前先算好，避免 JSX 里做可能为空的收敛
  const ZERO_BUCKET: AttemptBucket = { answered: 0, correct: 0, avgMs: null }
  const compareOn = compare && compare.periods.some((b) => b.answered > 0) ? compare : null
  const dw = deltaTexts(compare?.periods[0] ?? ZERO_BUCKET, compare?.periods[1] ?? ZERO_BUCKET)
  const periodCols: [string, string] =
    compareTab === 'volume' ? [`之前 ${volCount} 题`, `最近 ${volCount} 题`] : ['旧段', '新段']

  const level2Title = drill?.category ? `${drill.module} · ${drill.category}` : drill?.module || '作答记录'

  return (
    <Sheet>
      <TopBar active="history" />
      <div className={listStyles.layout}>
        <aside className={listStyles.sidebar}>
          <SideFilters bank={bank} value={filter} onChange={writeFilter} results scope={facets} tags={tagList} />
        </aside>

        <main className={listStyles.content}>
          {drill === null ? (
            <>
              <div className={listStyles.head}>
                <h1 className={listStyles.title}>作答记录</h1>
                <span className={`${listStyles.sub} num`}>{page ? `共 ${formatCount(page.total)} 次` : '正在加载…'}</span>
              </div>
              {scopeChips.length > 0 && <ScopeBar chips={scopeChips} onClear={clearScope} />}
              {error && (
                <p className={listStyles.error} role="alert">
                  {error}
                </p>
              )}
              {!page ? (
                <p className={listStyles.empty} role="status">
                  正在加载…
                </p>
              ) : stats.length === 0 ? (
                <div className={listStyles.empty} role="status">
                  <p>还没有作答记录。</p>
                  <button type="button" className="btn btn--primary" onClick={() => navigate('/')}>
                    去做一组题
                  </button>
                </div>
              ) : (
                <>
                  <p className={listStyles.note}>点一个大类，看这一块的每次作答；要整块列表就点节头上的「全部」或模块名。</p>
                  <div className={listStyles.statsCols}>
                    <div className={`${listStyles.statsMain} card`}>
                      {/* 全部行：和模块节同款节头，不再单独占一张通栏卡 */}
                      <div className={listStyles.lvModule}>
                        <div className={listStyles.lvModuleHead}>
                          <button
                            type="button"
                            className={listStyles.lvModuleName}
                            title="进入全部作答的列表"
                            onClick={() => drillTo({})}
                          >
                            全部
                          </button>
                          <span className={listStyles.lvCardNums}>
                            <span className="num">{grand.answered}</span> 次 · 答对 <span className="num">{grand.correct}</span> · 正确率{' '}
                            <span className="num">{formatPercent(grand.correct, grand.answered)}</span>
                          </span>
                        </div>
                      </div>
                      {/* 模块分节：节头是可点的模块名 + 模块合计（右侧「整模块」入口），节内卡片以大类为单位 */}
                      {stats.map((m) => (
                        <section key={m.module} className={listStyles.lvModule} aria-label={m.module}>
                          <div className={listStyles.lvModuleHead}>
                            <button
                              type="button"
                              className={listStyles.lvModuleName}
                              title={`进入 ${m.module} 的列表`}
                              onClick={() => drillTo({ module: m.module })}
                            >
                              {m.module}
                            </button>
                            <span className={listStyles.lvCardNums}>
                              <span className="num">{m.answered}</span> 次 · 正确率{' '}
                              <span className="num">{formatPercent(m.correct, m.answered)}</span> · 平均用时 {avgText(m.avgMs)}
                            </span>
                          </div>
                          <div className={listStyles.lvCardsFix}>
                            {m.categories.map((c) => (
                              <Card
                                key={c.category}
                                className={listStyles.lvCard}
                                onOpen={() => drillTo({ module: m.module, category: c.category || undefined })}
                              >
                                <div className={listStyles.lvCardHead}>
                                  <span className={listStyles.lvCardName}>{c.category || '未分类'}</span>
                                  <span className={listStyles.lvCardGo}>{c.answered} 次</span>
                                </div>
                                <Nums>
                                  正确率 <span className="num">{formatPercent(c.correct, c.answered)}</span> · 平均用时{' '}
                                  {avgText(c.avgMs)}
                                </Nums>
                              </Card>
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                    {(compareOn || (recentGroups && recentGroups.length > 0)) && (
                      <aside className={`${listStyles.statsSide} card`}>
                        {compareOn && (
                          <section className={listStyles.compareSection} aria-label="趋势对比">
                            <div className={listStyles.compareTabs} role="tablist" aria-label="对比维度">
                              <button
                                type="button"
                                role="tab"
                                aria-selected={compareTab === 'time'}
                                className={
                                  compareTab === 'time'
                                    ? `${listStyles.compareTab} ${listStyles.compareTabOn}`
                                    : listStyles.compareTab
                                }
                                onClick={() => setCompareTab('time')}
                              >
                                按时间
                              </button>
                              <button
                                type="button"
                                role="tab"
                                aria-selected={compareTab === 'volume'}
                                className={
                                  compareTab === 'volume'
                                    ? `${listStyles.compareTab} ${listStyles.compareTabOn}`
                                    : listStyles.compareTab
                                }
                                onClick={() => setCompareTab('volume')}
                              >
                                按体量
                              </button>
                            </div>
                            {compareTab === 'time' ? (
                              <div className={listStyles.compareCustom}>
                                <label className={listStyles.compareField}>
                                  <span className={listStyles.compareFieldLabel}>旧段</span>
                                  <input
                                    type="date"
                                    className={listStyles.compareInput}
                                    aria-label="旧段起"
                                    value={range.aStart}
                                    onChange={(e) => setRange({ ...range, aStart: e.target.value })}
                                  />
                                  <span className={listStyles.compareFieldLabel}>止</span>
                                  <input
                                    type="date"
                                    className={listStyles.compareInput}
                                    aria-label="旧段止"
                                    value={range.aEnd}
                                    onChange={(e) => setRange({ ...range, aEnd: e.target.value })}
                                  />
                                </label>
                                <label className={listStyles.compareField}>
                                  <span className={listStyles.compareFieldLabel}>新段</span>
                                  <input
                                    type="date"
                                    className={listStyles.compareInput}
                                    aria-label="新段起"
                                    value={range.bStart}
                                    onChange={(e) => setRange({ ...range, bStart: e.target.value })}
                                  />
                                  <span className={listStyles.compareFieldLabel}>止</span>
                                  <input
                                    type="date"
                                    className={listStyles.compareInput}
                                    aria-label="新段止"
                                    value={range.bEnd}
                                    onChange={(e) => setRange({ ...range, bEnd: e.target.value })}
                                  />
                                </label>
                                <div className={listStyles.compareChips} role="group" aria-label="快捷口径">
                                  {timeChips().map((c) => {
                                    const on =
                                      c.draft.aStart === range.aStart &&
                                      c.draft.aEnd === range.aEnd &&
                                      c.draft.bStart === range.bStart &&
                                      c.draft.bEnd === range.bEnd
                                    return (
                                      <button
                                        key={c.label}
                                        type="button"
                                        className={
                                          on ? `${listStyles.compareChip} ${listStyles.compareChipOn}` : listStyles.compareChip
                                        }
                                        onClick={() => setRange(c.draft)}
                                      >
                                        {c.label}
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            ) : (
                              <div className={listStyles.compareCustom}>
                                <label className={listStyles.compareField}>
                                  <span className={listStyles.compareFieldLabel}>最近</span>
                                  <input
                                    type="number"
                                    className={listStyles.compareInput}
                                    min={10}
                                    max={1000}
                                    aria-label="题量"
                                    value={volCount}
                                    onChange={(e) => {
                                      const n = Number(e.target.value)
                                      if (Number.isInteger(n) && n >= 10 && n <= 1000) setVolCount(n)
                                    }}
                                  />
                                  <span className={listStyles.compareFieldLabel}>题 vs 之前同量</span>
                                </label>
                                <div className={listStyles.compareChips} role="group" aria-label="快捷题量">
                                  {[50, 100, 200].map((n) => (
                                    <button
                                      key={n}
                                      type="button"
                                      className={
                                        volCount === n
                                          ? `${listStyles.compareChip} ${listStyles.compareChipOn}`
                                          : listStyles.compareChip
                                      }
                                      onClick={() => setVolCount(n)}
                                    >
                                      {n} 题
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                            {compareOn && compareOn.periods.some((b) => b.answered > 0) && (
                              <CompareTable
                                cols={periodCols}
                                rows={[
                                  {
                                    label: '作答',
                                    values: [formatCount(compareOn.periods[0].answered), formatCount(compareOn.periods[1].answered)],
                                    deltas: [null, dw.answered],
                                  },
                                  {
                                    label: '正确率',
                                    values: [pctOf(compareOn.periods[0]), pctOf(compareOn.periods[1])],
                                    deltas: [null, dw.pct],
                                  },
                                  {
                                    label: '平均用时',
                                    values: [avgText(compareOn.periods[0].avgMs), avgText(compareOn.periods[1].avgMs)],
                                    deltas: [null, dw.ms],
                                  },
                                ]}
                              />
                            )}
                          </section>
                        )}
                        {recentGroups && recentGroups.length > 0 && (
                          <section className={listStyles.groupSection} aria-label="最近题组">
                            <div className={listStyles.sectionHead}>
                              <h2 className="label">最近题组</h2>
                              <a className={listStyles.moreLink} href="#/groups">
                                全部题组 →
                              </a>
                            </div>
                            <ul className={listStyles.groupGrid}>
                              {recentGroups.map((g) => (
                                <li key={g.session.id}>
                                  <GroupRow group={g} from="history" />
                                </li>
                              ))}
                            </ul>
                          </section>
                        )}
                      </aside>
                    )}
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div className={listStyles.head}>
                <button type="button" className={listStyles.back} onClick={() => drillTo(null)}>
                  <ChevronLeft size={13} strokeWidth={1.75} aria-hidden />
                  统计
                </button>
                <h1 className={listStyles.title}>{level2Title}</h1>
                <span className={`${listStyles.sub} num`}>{page ? `共 ${formatCount(page.total)} 次` : '正在加载…'}</span>
                <span className={listStyles.spacer} />
                <button
                  type="button"
                  className={`${listStyles.deleteToggle}${deleteMode ? ` ${listStyles.deleteOn}` : ''}`}
                  aria-pressed={deleteMode}
                  title={deleteMode ? '退出删除模式' : '删除作答记录：点卡片选中，可多选'}
                  onClick={toggleDeleteMode}
                >
                  <Trash2 size={14} strokeWidth={1.75} aria-hidden />
                  {deleteMode ? '退出删除' : '删除'}
                </button>
              </div>

              {error && (
                <p className={listStyles.error} role="alert">
                  {error}
                </p>
              )}

              {attempts.length === 0 ? (
                <p className={listStyles.empty} role="status">
                  {loading ? '正在加载…' : '这个范围里没有作答记录。'}
                </p>
              ) : (
                <>
                  <CategorySections
                    sections={sections}
                    unit="次"
                    render={(a) => (
                      <QuestionRow
                        key={a.id}
                        qid={a.qid}
                        attempt={a}
                        stem={stems.get(a.qid)}
                        showResult
                        query={rowCtx}
                        selectMode={deleteMode}
                        selected={selected.has(a.id)}
                        onToggleSelect={() =>
                          setSelected((cur) => {
                            const next = new Set(cur)
                            if (next.has(a.id)) next.delete(a.id)
                            else next.add(a.id)
                            return next
                          })
                        }
                      />
                    )}
                  />
                  {left > 0 && (
                    <div className={listStyles.more}>
                      <button type="button" className="btn" disabled={loading} onClick={() => void more()}>
                        {loading ? '正在加载…' : `加载更多（还有 ${formatCount(left)} 条）`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </main>

        {deleteMode && selected.size > 0 && (
          <div className={listStyles.floatDelete}>
            <button type="button" className={confirming ? `${listStyles.floatBtn} ${listStyles.floatBtnArm}` : listStyles.floatBtn} onClick={confirmDelete}>
              {confirming ? `再点一下：删除所选 ${formatCount(selected.size)} 条` : `删除所选 ${formatCount(selected.size)} 条`}
            </button>
            <button
              type="button"
              className={listStyles.floatCancel}
              title="取消选择"
              onClick={() => {
                setSelected(new Set())
                setConfirming(false)
              }}
            >
              ✕
            </button>
          </div>
        )}
      </div>
    </Sheet>
  )
}
