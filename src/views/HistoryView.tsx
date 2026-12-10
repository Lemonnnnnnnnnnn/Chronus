import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, Trash2, X } from 'lucide-react'
import type { AttemptFacets, AttemptPage, BankInfo, SessionGroup, SessionPage, TagInfo } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import QuestionRow from '../components/QuestionRow'
import QuestionGroups from '../components/QuestionGroups'
import SideFilters, { QTYPES, RESULTS, type QuestionFilter } from '../components/SideFilters'
import GroupRow from '../components/GroupRow'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { filterFromQuery, filterToQuery } from '../lib/filters'
import { DURATIONS } from '../../shared/duration'
import { formatCount, formatDuration, formatPercent } from '../lib/format'
import { setNavNeighbors } from '../lib/listNav'
import { groupByModule } from '../lib/group'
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
  // 筛选只有一个来源：地址栏。模块、大类（下钻维度，列表层才有）和其余范围维度在同一段查询串里，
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
      统计层只写范围维度；列表层连模块、大类一起写（它们也在查询串里） */
  const writeFilter = (next: QuestionFilter): void => {
    const base = drill ? '/history/list' : '/history'
    const q = filterToQuery(drill ? next : { ...next, modules: [], categories: [] })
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
  const groups = groupByModule(attempts, (m) => (rank(m) < 0 ? 99 : rank(m)))
  // 把可见顺序里的前后邻居登记给详情页：列表是分组的，相邻两行不是时间上相邻的两次作答，
  // 「下一题」要跟用户看到的列表一致，不能按纯时间排序跳到别的模块里去
  const flat = groups.flatMap((g) => g.categories.flatMap((c) => c.items))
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
  // 当前 URL 上的范围筛选拆成 chip。模块、大类是下钻维度，不进范围条：统计层地址上永远没有它们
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
  /** 清除全部范围筛选（模块、大类是下钻维度，不归它管） */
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

  const level2Title = drill?.category ? `${drill.module} · ${drill.category}` : drill?.module || '作答记录'

  return (
    <Sheet>
      <TopBar active="history" />
      <div className={listStyles.layout}>
        {drill && (
          <aside className={listStyles.sidebar}>
            <SideFilters bank={bank} value={filter} onChange={writeFilter} results scope={facets} tags={tagList} />
          </aside>
        )}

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
                  <p className={listStyles.note}>点一个模块或大类，看这一块的每次作答。</p>
                  <div className={listStyles.lvCards}>
                    <Card className={`${listStyles.lvCard} ${listStyles.lvAll}`} onOpen={() => drillTo({})}>
                      <span className={listStyles.lvCardName}>全部</span>
                      <Nums>
                        <span className="num">{grand.answered}</span> 次 · 答对 <span className="num">{grand.correct}</span> · 正确率{' '}
                        <span className="num">{formatPercent(grand.correct, grand.answered)}</span>
                      </Nums>
                      <span className={listStyles.lvCardGo}>{grand.answered} 次列表 →</span>
                    </Card>
                    {stats.map((x) => (
                      <Card key={x.module} className={listStyles.lvCard} onOpen={() => drillTo({ module: x.module })}>
                        <div className={listStyles.lvCardHead}>
                          <span className={listStyles.lvCardName}>{x.module}</span>
                          <span className={listStyles.lvCardGo}>{x.answered} 次列表 →</span>
                        </div>
                        <Nums>
                          <span className="num">{x.answered}</span> 次 · 答对 <span className="num">{x.correct}</span> · 正确率{' '}
                          <span className="num">{formatPercent(x.correct, x.answered)}</span> · 平均用时 {avgText(x.avgMs)}
                        </Nums>
                        {x.categories.length > 1 && (
                          <div className={listStyles.lvCats}>
                            {x.categories.map((c) => (
                              <button
                                key={c.category}
                                type="button"
                                className={listStyles.lvCatChip}
                                title={`进入 ${x.module} · ${c.category} 的列表`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  drillTo({ module: x.module, category: c.category })
                                }}
                              >
                                {c.category} · {c.answered}
                              </button>
                            ))}
                          </div>
                        )}
                      </Card>
                    ))}
                  </div>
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
                  <QuestionGroups
                    groups={groups}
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
