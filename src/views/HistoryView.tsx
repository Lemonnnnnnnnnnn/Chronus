import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, Trash2 } from 'lucide-react'
import type { AttemptPage, AttemptStat, BankInfo, SessionPage } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import QuestionRow from '../components/QuestionRow'
import QuestionGroups from '../components/QuestionGroups'
import SideFilters, { type QuestionFilter } from '../components/SideFilters'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { describeScope } from '../lib/config'
import { useFilter } from '../lib/filters'
import { formatAgo, formatCount, formatDuration, formatPercent } from '../lib/format'
import { setNavNeighbors } from '../lib/listNav'
import { groupByModule } from '../lib/group'
import { parseLibraryRoute, useHashPath } from '../lib/router'
import { useStems } from '../lib/stems'
import listStyles from '../components/QuestionList.module.css'

/** 一页多少条 */
const PAGE_SIZE = 50

/** 题组视图一页多少条 */
const GROUP_PAGE_SIZE = 20

/**
 * 每个查询的作答列表在内存里留一份：从题目详情返回时先用它立即画出页面，再静默刷新。
 * 组件一卸载 state 就没了，没有这份缓存，返回时会先看到一屏「正在加载」。
 */
const pageCache = new Map<string, AttemptPage>()

function attemptsQuery(f: QuestionFilter, limit: number, offset: number): string {
  const qs = new URLSearchParams()
  const add = (key: string, values: string[]): void => values.forEach((v) => qs.append(key, v))
  add('modules', f.modules)
  add('categories', f.categories)
  add('qtypes', f.qtypes)
  add('durations', f.durations)
  add('results', f.results)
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

/** 按模块把大类的统计行归成节 */
function statGroups(byModule: AttemptStat[]): { module: string; total: AttemptStat; cats: AttemptStat[] }[] {
  const map = new Map<string, { total: AttemptStat; cats: AttemptStat[] }>()
  for (const s of byModule) {
    const e = map.get(s.module)
    if (e) {
      e.total.answered += s.answered
      e.total.correct += s.correct
      e.cats.push(s)
    } else {
      map.set(s.module, { total: { ...s, category: '' }, cats: [s] })
    }
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'zh'))
    .map(([module, e]) => ({ module, total: e.total, cats: e.cats.sort((a, b) => b.answered - a.answered || a.category.localeCompare(b.category, 'zh')) }))
}

/** 作答记录，两层导航：先看按模块和大类汇总的统计，点一块进该块的作答列表 */
export default function HistoryView() {
  const [, navigate] = useHashPath()
  const route = parseLibraryRoute(useHashPath()[0], 'history')
  const drill = route.list ? { module: route.modules[0], category: route.categories[0] } : null
  const [bank, setBank] = useState<BankInfo | null>(null)
  const [page, setPage] = useState<AttemptPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 批量删除：删除模式开关、勾选的记录 id 和「确认删除」的两步状态
  const [deleteMode, setDeleteMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  // 侧栏筛选存在内存里：进题目详情再回来还是上次的样子，重启应用回到「不限」
  const [filter, setFilter] = useFilter('history')
  // 列表的两种视图：按题（每次作答）/ 按题组（一次练习）。深链 ?tab=groups 直达题组
  const [tab, setTab] = useState<'questions' | 'groups'>(route.tab === 'groups' ? 'groups' : 'questions')
  const [groupPage, setGroupPage] = useState<SessionPage | null>(null)
  const [groupLoading, setGroupLoading] = useState(false)
  // 只认最后一次发出的请求的结果
  const groupSeq = useRef(0)
  // 只认最后一次发出的请求的结果
  const seq = useRef(0)
  // 删除后强制重新拉取（缓存里还有旧数据）
  const [tick, setTick] = useState(0)

  // 路由进了某一块的列表：模块、大类跟着路由走，其余筛选项用记着的
  const routeKey = `${route.modules.join('\n')}|${route.categories.join('\n')}`
  useEffect(() => {
    const [modules, categories] = routeKey.split('|')
    setFilter((cur) => ({
      ...cur,
      modules: modules ? modules.split('\n') : [],
      categories: categories ? categories.split('\n') : [],
    }))
  }, [routeKey, setFilter])

  // 依赖查询串而不是 filter 对象：路由同步改写模块、大类但值没变时，不会把还没发出的请求清掉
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

  /** 切视图时退出删除模式，免得浮着的删除条盖在题组列表上 */
  const switchTab = (next: 'questions' | 'groups'): void => {
    setTab(next)
    setDeleteMode(false)
    setSelected(new Set())
    setConfirming(false)
    setError(null)
  }

  // 题组列表只在第一次进这个视图时拉，切回来直接用已有的数据
  useEffect(() => {
    if (tab !== 'groups' || groupPage !== null) return
    const my = ++groupSeq.current
    setGroupLoading(true)
    api.get<SessionPage>(`/api/sessions/done?limit=${GROUP_PAGE_SIZE}`).then(
      (r) => {
        if (my !== groupSeq.current) return
        setGroupPage(r)
        setGroupLoading(false)
      },
      (err: unknown) => {
        if (my !== groupSeq.current) return
        setError(describeError(err))
        setGroupLoading(false)
      },
    )
    // groupPage 有意不进依赖：已有数据就不重拉
  }, [tab])

  const moreGroups = async (): Promise<void> => {
    if (!groupPage || groupLoading) return
    const my = ++groupSeq.current
    setGroupLoading(true)
    try {
      const r = await api.get<SessionPage>(`/api/sessions/done?limit=${GROUP_PAGE_SIZE}&offset=${groupPage.groups.length}`)
      if (my !== groupSeq.current) return
      setGroupPage({ groups: [...groupPage.groups, ...r.groups], total: r.total })
    } catch (err) {
      if (my === groupSeq.current) setError(describeError(err))
    } finally {
      if (my === groupSeq.current) setGroupLoading(false)
    }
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

  const drillTo = (d: { module?: string; category?: string } | null): void => {
    if (!d) {
      navigate('/history')
      return
    }
    const qs = new URLSearchParams()
    if (d.module) qs.set('modules', d.module)
    if (d.category) qs.set('categories', d.category)
    const query = qs.toString()
    navigate(`/history/list${query ? `?${query}` : ''}`)
  }

  const attempts = page?.attempts ?? []
  const sessionGroups = groupPage?.groups ?? []
  const groupLeft = groupPage ? groupPage.total - groupPage.groups.length : 0
  // 题组视图只在没钻进某块的列表上提供：题组不按模块筛选，钻进去的上下文对它没意义
  const canGroup = drill !== null && !route.modules.length && !route.categories.length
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
  const stats = statGroups(page?.byModule ?? [])
  // 行的回看地址带上筛选：练习页里「下一题」沿这个列表走
  const rowCtx = (() => {
    const qs = new URLSearchParams()
    const add = (key: string, values: string[]): void => values.forEach((v) => qs.append(key, v))
    add('modules', filter.modules)
    add('categories', filter.categories)
    add('qtypes', filter.qtypes)
    add('durations', filter.durations)
    add('results', filter.results)
    qs.set('from', 'history')
    return qs.toString()
  })()
  const grand = stats.reduce(
    (s, x) => {
      s.answered += x.total.answered
      s.correct += x.total.correct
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
            <SideFilters bank={bank} value={filter} onChange={setFilter} results />
          </aside>
        )}

        <main className={listStyles.content}>
          {drill === null ? (
            <>
              <div className={listStyles.head}>
                <h1 className={listStyles.title}>作答记录</h1>
                <span className={`${listStyles.sub} num`}>{page ? `共 ${formatCount(page.total)} 次` : '正在加载…'}</span>
              </div>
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
                          <span className={listStyles.lvCardGo}>{x.total.answered} 次列表 →</span>
                        </div>
                        <Nums>
                          <span className="num">{x.total.answered}</span> 次 · 答对 <span className="num">{x.total.correct}</span> · 正确率{' '}
                          <span className="num">{formatPercent(x.total.correct, x.total.answered)}</span> · 平均用时 {avgText(x.total.avgMs)}
                        </Nums>
                        {x.cats.length > 1 && (
                          <div className={listStyles.lvCats}>
                            {x.cats.map((c) => (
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
                {canGroup && (
                  <div className={listStyles.seg} role="tablist" aria-label="历史视图">
                    <button
                      type="button"
                      className={tab === 'questions' ? listStyles.segOn : undefined}
                      aria-pressed={tab === 'questions'}
                      onClick={() => switchTab('questions')}
                    >
                      按题
                    </button>
                    <button
                      type="button"
                      className={tab === 'groups' ? listStyles.segOn : undefined}
                      aria-pressed={tab === 'groups'}
                      onClick={() => switchTab('groups')}
                    >
                      按题组
                    </button>
                  </div>
                )}
                <span className={listStyles.spacer} />
                {tab === 'questions' && (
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
                )}
              </div>

              {error && (
                <p className={listStyles.error} role="alert">
                  {error}
                </p>
              )}

              {tab === 'groups' ? (
                sessionGroups.length === 0 ? (
                  <p className={listStyles.empty} role="status">
                    {groupLoading ? '正在加载…' : '还没有做过的题组。'}
                  </p>
                ) : (
                  <>
                    <ul className={listStyles.plainList}>
                      {sessionGroups.map((g) => (
                        <li key={g.session.id}>
                          <button
                            type="button"
                            className={listStyles.groupRow}
                            title="回到这一组的第 1 题回看"
                            onClick={() => navigate(`/practice/${g.session.id}/1`)}
                          >
                            <span>
                              <span className={listStyles.groupRowTitle}>{describeScope(g.session)}</span>
                              <span className={listStyles.groupRowMeta}>
                                {g.modules.length ? g.modules.join(' · ') : '混合练习'} · {g.session.total} 题 · 答对{' '}
                                <span className="num">{g.session.correct}</span> · {formatAgo(g.session.endedAt ?? g.session.startedAt)}
                              </span>
                            </span>
                            <span className={listStyles.groupRowGo}>回看 →</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {groupLeft > 0 && (
                      <div className={listStyles.more}>
                        <button type="button" className="btn" disabled={groupLoading} onClick={() => void moreGroups()}>
                          {groupLoading ? '正在加载…' : `加载更多（还有 ${formatCount(groupLeft)} 组）`}
                        </button>
                      </div>
                    )}
                  </>
                )
              ) : attempts.length === 0 ? (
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

        {tab === 'questions' && deleteMode && selected.size > 0 && (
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
