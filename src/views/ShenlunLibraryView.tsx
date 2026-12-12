import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, Star } from 'lucide-react'
import { SHENLUN_MODULES, type ShenlunQuestionSummary, type ShenlunStarredPage } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount, formatDate } from '../lib/format'
import { parseShenlunStarredRoute, useHashPath } from '../lib/router'
import styles from './ShenlunLibraryView.module.css'

function ClickCard({ onOpen, className, children }: { onOpen: () => void; className?: string; children: ReactNode }) {
  const onKey = (e: KeyboardEvent) => {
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

/**
 * 申论收藏页（双层结构，与行测收藏体验同构、数据严格隔离）：
 * - 第一层 #/shenlun/starred：按五大题型汇总的统计卡（题数、累计作答次数、最近作答时间、细分考点）
 * - 第二层 #/shenlun/starred/list?...：侧栏按题型 / 标签 / 年份 / 地区筛选，点题直达申论工作台
 */
export default function ShenlunLibraryView() {
  const [path, navigate] = useHashPath()
  const route = parseShenlunStarredRoute(path)
  const [data, setData] = useState<ShenlunStarredPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const queryString = (() => {
    const qs = new URLSearchParams()
    route.modules.forEach((m) => qs.append('modules', m))
    route.categories.forEach((c) => qs.append('categories', c))
    route.tags.forEach((t) => qs.append('tags', t))
    route.years.forEach((y) => qs.append('years', String(y)))
    route.regions.forEach((r) => qs.append('regions', r))
    return qs.toString()
  })()

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    const url = route.list && queryString ? `/api/shenlun/starred?${queryString}` : '/api/shenlun/starred'
    api.get<ShenlunStarredPage>(url).then(
      (res) => {
        setData(res)
        setLoading(false)
      },
      (err: unknown) => {
        setError(describeError(err))
        setLoading(false)
      },
    )
  }, [route.list, queryString])

  useEffect(() => {
    load()
  }, [load])

  const updateListParams = (patch: Partial<{ modules: string[]; categories: string[]; tags: string[]; years: number[]; regions: string[] }>) => {
    const next = {
      modules: patch.modules ?? route.modules,
      categories: patch.categories ?? route.categories,
      tags: patch.tags ?? route.tags,
      years: patch.years ?? route.years,
      regions: patch.regions ?? route.regions,
    }
    const qs = new URLSearchParams()
    next.modules.forEach((m) => qs.append('modules', m))
    next.categories.forEach((c) => qs.append('categories', c))
    next.tags.forEach((t) => qs.append('tags', t))
    next.years.forEach((y) => qs.append('years', String(y)))
    next.regions.forEach((r) => qs.append('regions', r))
    const q = qs.toString()
    navigate(`/shenlun/starred/list${q ? `?${q}` : ''}`, { replace: true })
  }

  const toggleStr = (list: string[], val: string) => (list.includes(val) ? list.filter((x) => x !== val) : [...list, val])
  const toggleNum = (list: number[], val: number) => (list.includes(val) ? list.filter((x) => x !== val) : [...list, val])

  const drillTo = (d: { module?: string; category?: string } | null) => {
    if (!d) {
      navigate('/shenlun/starred')
      return
    }
    const qs = new URLSearchParams()
    if (d.module) qs.set('modules', d.module)
    if (d.category) qs.set('categories', d.category)
    const q = qs.toString()
    navigate(`/shenlun/starred/list${q ? `?${q}` : ''}`)
  }

  const unstar = async (q: ShenlunQuestionSummary) => {
    setError(null)
    try {
      await api.put(`/api/book/${encodeURIComponent(q.qid)}`, { starred: false })
      load()
    } catch (err) {
      setError(describeError(err))
    }
  }

  const totalAttempts = (data?.byModule ?? []).reduce((sum, m) => sum + m.attempts, 0)
  const latestAnsweredAt = (data?.byModule ?? []).reduce<number | null>(
    (best, m) => (m.lastAnsweredAt && (!best || m.lastAnsweredAt > best) ? m.lastAnsweredAt : best),
    null,
  )

  const listTitle = (() => {
    if (route.categories.length === 1 && route.modules.length === 1) return `${route.modules[0]} · ${route.categories[0]}`
    if (route.modules.length === 1) return route.modules[0]!
    return '申论收藏列表'
  })()

  const hasFilter =
    route.modules.length > 0 ||
    route.categories.length > 0 ||
    route.tags.length > 0 ||
    route.years.length > 0 ||
    route.regions.length > 0

  return (
    <Sheet>
      <TopBar active="starred" subject="shenlun" />
      <main className={styles.page}>
        {!route.list ? (
          <>
            <div className={styles.head}>
              <h1 className={styles.title}>收藏</h1>
              <span className={`${styles.sub} num`}>
                {data ? `共 ${formatCount(data.totalAll)} 题` : '正在加载…'}
              </span>
            </div>

            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}

            {loading && !data ? (
              <p className={styles.empty}>正在加载申论收藏…</p>
            ) : !data || data.totalAll === 0 ? (
              <div className={styles.empty}>
                <p>还没有收藏的申论题。在申论答题工作台审题区点「收藏」即可收进来。</p>
                <p style={{ marginTop: 12 }}>
                  <a className="btn btn--sm btn--primary" href="#/shenlun">
                    去申论练习看看
                  </a>
                </p>
              </div>
            ) : (
              <>
                <p className={styles.note}>点一个题型或细分考点，进入对应的申论收藏列表。</p>
                <div className={styles.cards}>
                  <ClickCard className={`${styles.card} ${styles.cardAll}`} onOpen={() => drillTo({})}>
                    <span className={styles.cardName}>全部收藏</span>
                    <span className={styles.cardNums}>
                      <span className="num">{data.totalAll}</span> 题 · 累计作答{' '}
                      <span className="num">{totalAttempts}</span> 次 · 最近作答{' '}
                      <span className="num">{latestAnsweredAt ? formatDate(latestAnsweredAt) : '—'}</span>
                    </span>
                    <span className={styles.cardGo}>{data.totalAll} 题列表 →</span>
                  </ClickCard>

                  {data.byModule.map((m) => (
                    <ClickCard key={m.module} className={styles.card} onOpen={() => drillTo({ module: m.module })}>
                      <div className={styles.cardHead}>
                        <span className={styles.cardName}>{m.module}</span>
                        <span className={styles.cardGo}>{m.count} 题列表 →</span>
                      </div>
                      <div className={styles.cardNums}>
                        <span className="num">{m.count}</span> 题 · 作答 <span className="num">{m.attempts}</span> 次 ·
                        最近作答 <span className="num">{m.lastAnsweredAt ? formatDate(m.lastAnsweredAt) : '—'}</span>
                      </div>
                      {m.categories.length > 0 && (
                        <div className={styles.catChips}>
                          {m.categories.map((c) => (
                            <button
                              key={c.category}
                              type="button"
                              className={styles.catChip}
                              onClick={(e) => {
                                e.stopPropagation()
                                drillTo({ module: m.module, category: c.category })
                              }}
                            >
                              {c.category} · {c.count}
                            </button>
                          ))}
                        </div>
                      )}
                    </ClickCard>
                  ))}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <div className={styles.head}>
              <button type="button" className={styles.backBtn} onClick={() => drillTo(null)}>
                <ChevronLeft size={13} strokeWidth={1.75} aria-hidden />
                <span>统计</span>
              </button>
              <h1 className={styles.title}>{listTitle}</h1>
              <span className={`${styles.sub} num`}>
                {data ? `命中 ${formatCount(data.total)} / ${formatCount(data.totalAll)} 题` : '正在加载…'}
              </span>
            </div>

            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}

            <div className={styles.layout}>
              <aside className={styles.sidebar} aria-label="申论收藏筛选">
                <div className={styles.sideSection}>
                  <span className="label">五大题型</span>
                  <div className={styles.chipList}>
                    {SHENLUN_MODULES.map((m) => {
                      const on = route.modules.includes(m)
                      const cnt = data?.byModule.find((x) => x.module === m)?.count ?? 0
                      return (
                        <button
                          key={m}
                          type="button"
                          className={`${styles.chip}${on ? ` ${styles.chipOn}` : ''}`}
                          onClick={() => updateListParams({ modules: toggleStr(route.modules, m), categories: [] })}
                        >
                          <span>{m}</span>
                          {cnt > 0 && <span className="num">{cnt}</span>}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {data && data.facets.tags.length > 0 && (
                  <div className={styles.sideSection}>
                    <span className="label">个人标签</span>
                    <div className={styles.chipList}>
                      {data.facets.tags.map((t) => {
                        const on = route.tags.includes(t.value)
                        return (
                          <button
                            key={t.value}
                            type="button"
                            className={`${styles.chip}${on ? ` ${styles.chipOn}` : ''}`}
                            onClick={() => updateListParams({ tags: toggleStr(route.tags, t.value) })}
                          >
                            <span>#{t.value}</span>
                            <span className="num">{t.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {data && data.facets.years.length > 0 && (
                  <div className={styles.sideSection}>
                    <span className="label">年份</span>
                    <div className={styles.chipList}>
                      {data.facets.years.map((y) => {
                        const on = route.years.includes(y.value)
                        return (
                          <button
                            key={y.value}
                            type="button"
                            className={`${styles.chip}${on ? ` ${styles.chipOn}` : ''}`}
                            onClick={() => updateListParams({ years: toggleNum(route.years, y.value) })}
                          >
                            <span className="num">{y.value}</span>
                            <span className="num">{y.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {data && data.facets.regions.length > 0 && (
                  <div className={styles.sideSection}>
                    <span className="label">地区</span>
                    <div className={styles.chipList}>
                      {data.facets.regions.map((r) => {
                        const on = route.regions.includes(r.value)
                        return (
                          <button
                            key={r.value}
                            type="button"
                            className={`${styles.chip}${on ? ` ${styles.chipOn}` : ''}`}
                            onClick={() => updateListParams({ regions: toggleStr(route.regions, r.value) })}
                          >
                            <span>{r.value}</span>
                            <span className="num">{r.count}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {hasFilter && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => updateListParams({ modules: [], categories: [], tags: [], years: [], regions: [] })}
                  >
                    清空筛选
                  </button>
                )}
              </aside>

              <section className={styles.listCard} aria-label="申论收藏题目清单">
                <div className={styles.listHead}>
                  <span>点击题目进入申论工作台</span>
                  <span className="num">共 {formatCount(data?.total ?? 0)} 题</span>
                </div>

                {loading && !data ? (
                  <p className={styles.empty}>正在加载…</p>
                ) : !data || data.questions.length === 0 ? (
                  <p className={styles.empty}>当前筛选条件下没有收藏题。</p>
                ) : (
                  data.questions.map((q) => (
                    <div key={q.qid} className={styles.row}>
                      <a href={`#/shenlun/work/${encodeURIComponent(q.qid)}`} className={styles.rowMain}>
                        <div className={styles.sourceLine}>
                          <span className="num">{q.year} 年</span>
                          <span>{q.region}</span>
                          <span>{q.paperType}</span>
                          <span>·</span>
                          <span>第 {q.seq} 题</span>
                          <span>·</span>
                          <span>{q.paper}</span>
                        </div>
                        <div className={styles.stem}>{q.stemPreview || q.qid}</div>
                        <div className={styles.badges}>
                          <span className={`${styles.badge} ${styles.badgeModule}`}>{q.module}</span>
                          {q.category && <span className={styles.badge}>{q.category}</span>}
                          {q.score !== null && <span className={`${styles.badge} num`}>{q.score} 分</span>}
                          {q.wordLimit !== null && (
                            <span className={`${styles.badge} num`}>{q.wordLimitText ?? `${q.wordLimit} 字`}</span>
                          )}
                          {q.tags.map((t) => (
                            <span key={t} className={`${styles.badge} ${styles.badgeTag}`}>
                              #{t}
                            </span>
                          ))}
                        </div>
                      </a>
                      <div className={styles.rowRight}>
                        {q.attemptCount > 0 ? (
                          <>
                            <span className={`${styles.badge} ${styles.badgeOk}`}>已作答 {q.attemptCount} 次</span>
                            {q.lastScoreRange && <span className="num">{q.lastScoreRange}</span>}
                            {q.lastAnsweredAt && <span className="num">{formatDate(q.lastAnsweredAt)}</span>}
                          </>
                        ) : (
                          <span>未作答</span>
                        )}
                        <button
                          type="button"
                          className={styles.starBtn}
                          title="取消收藏"
                          aria-label="取消收藏"
                          onClick={() => void unstar(q)}
                        >
                          <Star size={13} strokeWidth={1.75} fill="currentColor" aria-hidden />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </section>
            </div>
          </>
        )}
      </main>
    </Sheet>
  )
}
