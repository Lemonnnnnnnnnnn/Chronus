import { useEffect, useMemo, useState } from 'react'
import { BarChart3, ChevronDown, ChevronRight, Play, Search, Star } from 'lucide-react'
import {
  SHENLUN_MODULES,
  type ShenlunBankInfo,
  type ShenlunPaperDetail,
  type ShenlunPaperSummary,
  type ShenlunQuestionSummary,
  type TagInfo,
} from '../../shared/types'
import Cells from '../components/Cells'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount, formatDate } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './ShenlunPracticeView.module.css'

type Mode = 'papers' | 'special'
const PAGE_SIZE = 30

/**
 * 申论练习页：支持「套卷」与「题型专项」双维度切换。
 * - 套卷：按年份、地区、卷型与关键词筛选，展开套卷查看全部题目及作答进度；
 * - 题型专项：按五大题型、细分考点、年份、地区、收藏、个人标签与作答状态筛单题。
 */
export default function ShenlunPracticeView() {
  const [, navigate] = useHashPath()
  const [mode, setMode] = useState<Mode>('papers')
  const [bank, setBank] = useState<ShenlunBankInfo | null>(null)
  const [bankReady, setBankReady] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 套卷维度状态
  const [paperYear, setPaperYear] = useState('')
  const [paperRegion, setPaperRegion] = useState('')
  const [paperType, setPaperType] = useState('')
  const [paperQuery, setPaperQuery] = useState('')
  const [paperPage, setPaperPage] = useState(0)
  const [papers, setPapers] = useState<ShenlunPaperSummary[]>([])
  const [paperTotal, setPaperTotal] = useState(0)
  const [paperLoading, setPaperLoading] = useState(false)
  const [expandedPaperId, setExpandedPaperId] = useState<string | null>(null)
  const [paperDetails, setPaperDetails] = useState<Record<string, ShenlunPaperDetail>>({})
  const [detailLoading, setDetailLoading] = useState<string | null>(null)

  // 题型专项状态
  const [selectedModule, setSelectedModule] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [qYear, setQYear] = useState('')
  const [qRegion, setQRegion] = useState('')
  const [qStatus, setQStatus] = useState<'all' | 'unanswered' | 'answered'>('all')
  const [starredOnly, setStarredOnly] = useState(false)
  const [selectedTag, setSelectedTag] = useState('')
  const [qQuery, setQQuery] = useState('')
  const [qPage, setQPage] = useState(0)
  const [questions, setQuestions] = useState<ShenlunQuestionSummary[]>([])
  const [qTotal, setQTotal] = useState(0)
  const [qLoading, setQLoading] = useState(false)
  const [shenlunTags, setShenlunTags] = useState<TagInfo[]>([])

  // 初始拉取申论题库元信息与申论标签
  useEffect(() => {
    let cancelled = false
    api.get<{ ready: boolean; bank: ShenlunBankInfo | null }>('/api/shenlun/bank').then(
      (r) => {
        if (cancelled) return
        setBankReady(r.ready)
        setBank(r.bank)
      },
      (err: unknown) => {
        if (!cancelled) {
          setBankReady(false)
          setError(describeError(err))
        }
      },
    )
    api.get<{ tags: TagInfo[] }>('/api/tags?subject=shenlun').then(
      (r) => {
        if (!cancelled) setShenlunTags(r.tags)
      },
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [])

  // 拉取套卷列表
  useEffect(() => {
    if (!bankReady || mode !== 'papers') return
    let cancelled = false
    setPaperLoading(true)
    const params = new URLSearchParams()
    if (paperYear) params.append('years', paperYear)
    if (paperRegion) params.append('regions', paperRegion)
    if (paperType) params.append('paperTypes', paperType)
    if (paperQuery.trim()) params.set('q', paperQuery.trim())
    params.set('limit', String(PAGE_SIZE))
    params.set('offset', String(paperPage * PAGE_SIZE))

    api.get<{ papers: ShenlunPaperSummary[]; total: number }>(`/api/shenlun/papers?${params}`).then(
      (r) => {
        if (cancelled) return
        setPapers(r.papers)
        setPaperTotal(r.total)
        setPaperLoading(false)
      },
      (err: unknown) => {
        if (cancelled) return
        setError(describeError(err))
        setPaperLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [bankReady, mode, paperYear, paperRegion, paperType, paperQuery, paperPage])

  // 拉取专项单题列表
  useEffect(() => {
    if (!bankReady || mode !== 'special') return
    let cancelled = false
    setQLoading(true)
    const params = new URLSearchParams()
    if (selectedModule) params.append('modules', selectedModule)
    if (selectedCategory) params.append('categories', selectedCategory)
    if (qYear) params.append('years', qYear)
    if (qRegion) params.append('regions', qRegion)
    if (qStatus !== 'all') params.set('status', qStatus)
    if (starredOnly) params.set('starredOnly', '1')
    if (selectedTag) params.append('tags', selectedTag)
    if (qQuery.trim()) params.set('q', qQuery.trim())
    params.set('limit', String(PAGE_SIZE))
    params.set('offset', String(qPage * PAGE_SIZE))

    api.get<{ questions: ShenlunQuestionSummary[]; total: number }>(`/api/shenlun/questions?${params}`).then(
      (r) => {
        if (cancelled) return
        setQuestions(r.questions)
        setQTotal(r.total)
        setQLoading(false)
      },
      (err: unknown) => {
        if (cancelled) return
        setError(describeError(err))
        setQLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [bankReady, mode, selectedModule, selectedCategory, qYear, qRegion, qStatus, starredOnly, selectedTag, qQuery, qPage])

  const togglePaper = async (paperId: string) => {
    if (expandedPaperId === paperId) {
      setExpandedPaperId(null)
      return
    }
    setExpandedPaperId(paperId)
    if (paperDetails[paperId]) return
    setDetailLoading(paperId)
    try {
      const detail = await api.get<ShenlunPaperDetail>(`/api/shenlun/papers/${encodeURIComponent(paperId)}`)
      setPaperDetails((prev) => ({ ...prev, [paperId]: detail }))
    } catch (err) {
      setError(describeError(err))
    } finally {
      setDetailLoading((cur) => (cur === paperId ? null : cur))
    }
  }

  const startPaperFirst = async (paperId: string) => {
    const cached = paperDetails[paperId]
    if (cached?.questions[0]) {
      navigate(`/shenlun/work/${encodeURIComponent(cached.questions[0].qid)}`)
      return
    }
    try {
      const detail = await api.get<ShenlunPaperDetail>(`/api/shenlun/papers/${encodeURIComponent(paperId)}`)
      setPaperDetails((prev) => ({ ...prev, [paperId]: detail }))
      if (detail.questions[0]) {
        navigate(`/shenlun/work/${encodeURIComponent(detail.questions[0].qid)}`)
      }
    } catch (err) {
      setError(describeError(err))
    }
  }

  const moduleOptions = useMemo(() => {
    const byName = new Map(bank?.modules.map((m) => [m.module, m.count]) ?? [])
    return [
      { value: '', label: '全部题型', hint: bank ? formatCount(bank.questions) : '' },
      ...SHENLUN_MODULES.map((m) => ({
        value: m,
        label: m,
        hint: formatCount(byName.get(m) ?? 0),
      })),
    ]
  }, [bank])

  const categoryOptions = useMemo(() => {
    if (!bank) return []
    if (!selectedModule) {
      return bank.modules.flatMap((m) => m.categories).sort((a, b) => b.count - a.count).slice(0, 18)
    }
    return bank.modules.find((m) => m.module === selectedModule)?.categories ?? []
  }, [bank, selectedModule])

  const uniqueTags = useMemo(() => {
    const map = new Map<string, number>()
    for (const t of shenlunTags) map.set(t.tag, (map.get(t.tag) ?? 0) + t.count)
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
  }, [shenlunTags])

  return (
    <Sheet>
      <TopBar active="practice" subject="shenlun" />
      <main className={styles.page}>
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <h1 className={styles.title}>申论练习</h1>
            <span className={`${styles.sub} num`}>
              {bank
                ? `${formatCount(bank.papers)} 套卷 · ${formatCount(bank.questions)} 题`
                : bankReady === false
                  ? '未加载申论题库'
                  : '正在加载…'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <a className="btn btn--sm" href="#/shenlun/stats">
              <BarChart3 size={13} strokeWidth={1.75} aria-hidden />
              <span>申论统计</span>
            </a>
            <div className={styles.modeWrap}>
              <Cells
                center
                min={112}
                label="练习维度"
                value={[mode]}
                onChange={([v]) => setMode((v as Mode) || 'papers')}
                options={[
                  { value: 'papers', label: '按套卷' },
                  { value: 'special', label: '题型专项' },
                ]}
              />
            </div>
          </div>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {bankReady === false ? (
          <div className={styles.empty}>
            <p>尚未检测到申论题库（data/bank/shenlun/shenlun.db）。</p>
            <p style={{ marginTop: 8, color: 'var(--ink-3)', fontSize: 13 }}>
              请先在本地运行 <code>npm run bank:import:shenlun</code> 导入题库，或在「设置 → 同步」中下载。
            </p>
          </div>
        ) : mode === 'papers' ? (
          <>
            <section className={styles.filterCard} aria-label="套卷筛选">
              <div className={styles.filterRow}>
                <div className={styles.searchBox}>
                  <Search size={14} strokeWidth={1.75} aria-hidden />
                  <input
                    type="text"
                    value={paperQuery}
                    onChange={(e) => {
                      setPaperQuery(e.target.value)
                      setPaperPage(0)
                    }}
                    placeholder="按卷名、地区或卷型搜索，如：国考、副省级、江苏"
                    aria-label="搜索申论套卷"
                  />
                </div>
                <select
                  className={styles.select}
                  aria-label="按年份筛选"
                  value={paperYear}
                  onChange={(e) => {
                    setPaperYear(e.target.value)
                    setPaperPage(0)
                  }}
                >
                  <option value="">全部年份</option>
                  {bank?.years.map((y) => (
                    <option key={y.value} value={String(y.value)}>
                      {y.value} 年（{y.count}）
                    </option>
                  ))}
                </select>
                <select
                  className={styles.select}
                  aria-label="按地区筛选"
                  value={paperRegion}
                  onChange={(e) => {
                    setPaperRegion(e.target.value)
                    setPaperPage(0)
                  }}
                >
                  <option value="">全部地区</option>
                  {bank?.regions.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.value}（{r.count}）
                    </option>
                  ))}
                </select>
                <select
                  className={styles.select}
                  aria-label="按卷型筛选"
                  value={paperType}
                  onChange={(e) => {
                    setPaperType(e.target.value)
                    setPaperPage(0)
                  }}
                >
                  <option value="">全部卷型</option>
                  {bank?.paperTypes.map((pt) => (
                    <option key={pt.value} value={pt.value}>
                      {pt.value}（{pt.count}）
                    </option>
                  ))}
                </select>
                {(paperYear || paperRegion || paperType || paperQuery) && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => {
                      setPaperYear('')
                      setPaperRegion('')
                      setPaperType('')
                      setPaperQuery('')
                      setPaperPage(0)
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
            </section>

            <section className={styles.listCard}>
              <div className={styles.listHead}>
                <span>申论套卷清单（点击展开各题）</span>
                <span className="num">共 {formatCount(paperTotal)} 套</span>
              </div>

              {paperLoading ? (
                <p className={styles.empty}>正在加载套卷…</p>
              ) : papers.length === 0 ? (
                <p className={styles.empty}>没有符合筛选条件的申论套卷。</p>
              ) : (
                papers.map((p) => {
                  const open = expandedPaperId === p.id
                  const detail = paperDetails[p.id]
                  const done = p.questionCount > 0 && p.answeredCount >= p.questionCount
                  return (
                    <div key={p.id} className={styles.paperItem}>
                      <div
                        className={`${styles.paperRow}${open ? ` ${styles.paperRowOpen}` : ''}`}
                        onClick={() => void togglePaper(p.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void togglePaper(p.id)
                          }
                        }}
                      >
                        <span className={styles.chevron} aria-hidden>
                          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        </span>
                        <div className={styles.paperMain}>
                          <span className={styles.paperTitle} title={p.paper}>
                            {p.paper}
                          </span>
                          <span className={styles.paperMeta}>
                            <span className="num">{p.year} 年</span>
                            <span>{p.region}</span>
                            <span>{p.paperType}</span>
                            <span className="num">{p.questionCount} 题</span>
                          </span>
                        </div>
                        <span className={`${styles.progress} num${done ? ` ${styles.progressDone}` : ''}`}>
                          已答 {p.answeredCount}/{p.questionCount}
                        </span>
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={(e) => {
                            e.stopPropagation()
                            void startPaperFirst(p.id)
                          }}
                        >
                          <Play size={12} strokeWidth={1.75} aria-hidden />
                          <span>进入作答</span>
                        </button>
                      </div>

                      {open && (
                        <div className={styles.paperDrawer}>
                          {detailLoading === p.id || !detail ? (
                            <p className={styles.drawerBar}>正在加载卷内题目…</p>
                          ) : (
                            <>
                              <div className={styles.drawerBar}>
                                <span>
                                  给定材料 {detail.materials.length} 则 · 共 {detail.questions.length} 题
                                </span>
                                <span>点击任意题进入工作台，工作台顶部可直接切换同卷下一题</span>
                              </div>
                              <div className={styles.subQuestionList}>
                                {detail.questions.map((q) => (
                                  <a
                                    key={q.qid}
                                    href={`#/shenlun/work/${encodeURIComponent(q.qid)}`}
                                    className={styles.subQuestionRow}
                                  >
                                    <span className={`${styles.qSeq} num`}>第 {q.seq} 题</span>
                                    <div className={styles.qBody}>
                                      <div className={styles.qStem}>{q.stemPreview || '（无题干摘要）'}</div>
                                      <div className={styles.qTags}>
                                        <span className={`${styles.badge} ${styles.badgeAccent}`}>{q.module}</span>
                                        {q.category && <span className={styles.badge}>{q.category}</span>}
                                        {q.score !== null && <span className={`${styles.badge} num`}>{q.score} 分</span>}
                                        {q.wordLimit !== null && (
                                          <span className={`${styles.badge} num`}>{q.wordLimitText ?? `${q.wordLimit} 字`}</span>
                                        )}
                                        {q.materialRefs.length > 0 && (
                                          <span className={styles.badge}>
                                            材料 {q.materialRefs.join('、')}
                                          </span>
                                        )}
                                        {q.starred && (
                                          <span className={`${styles.badge} ${styles.badgeStar}`}>
                                            <Star size={10} fill="currentColor" aria-hidden /> 已收藏
                                          </span>
                                        )}
                                        {q.tags.map((t) => (
                                          <span key={t} className={`${styles.badge} ${styles.badgeTag}`}>
                                            #{t}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                    <div className={styles.qRight}>
                                      {q.attemptCount > 0 ? (
                                        <>
                                          <span className={`${styles.badge} ${styles.badgeOk}`}>
                                            已作答 {q.attemptCount} 次
                                          </span>
                                          {q.lastScoreRange && <span className="num">{q.lastScoreRange}</span>}
                                        </>
                                      ) : (
                                        <span>未作答</span>
                                      )}
                                    </div>
                                  </a>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })
              )}

              {paperTotal > PAGE_SIZE && (
                <div className={styles.pager}>
                  <span className="num">
                    第 {paperPage + 1} / {Math.ceil(paperTotal / PAGE_SIZE)} 页
                  </span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={paperPage === 0}
                    onClick={() => setPaperPage((p) => Math.max(0, p - 1))}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={(paperPage + 1) * PAGE_SIZE >= paperTotal}
                    onClick={() => setPaperPage((p) => p + 1)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            <section className={styles.filterCard} aria-label="题型专项筛选">
              <Cells
                grid
                min={120}
                label="五大题型"
                value={[selectedModule]}
                onChange={([v]) => {
                  setSelectedModule(v ?? '')
                  setSelectedCategory('')
                  setQPage(0)
                }}
                options={moduleOptions}
              />

              {categoryOptions.length > 0 && (
                <div className={styles.chipBar}>
                  <span className={styles.chipLabel}>细分考点：</span>
                  <button
                    type="button"
                    className={`${styles.chip}${selectedCategory === '' ? ` ${styles.chipOn}` : ''}`}
                    onClick={() => {
                      setSelectedCategory('')
                      setQPage(0)
                    }}
                  >
                    全部
                  </button>
                  {categoryOptions.map((c) => (
                    <button
                      key={c.category}
                      type="button"
                      className={`${styles.chip}${selectedCategory === c.category ? ` ${styles.chipOn}` : ''}`}
                      onClick={() => {
                        setSelectedCategory((cur) => (cur === c.category ? '' : c.category))
                        setQPage(0)
                      }}
                    >
                      <span>{c.category}</span>
                      <span className="num">{c.count}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className={styles.filterRow}>
                <div className={styles.searchBox}>
                  <Search size={14} strokeWidth={1.75} aria-hidden />
                  <input
                    type="text"
                    value={qQuery}
                    onChange={(e) => {
                      setQQuery(e.target.value)
                      setQPage(0)
                    }}
                    placeholder="按题干关键词、作答要求或卷名搜索"
                    aria-label="搜索申论单题"
                  />
                </div>
                <select
                  className={styles.select}
                  aria-label="按年份筛选"
                  value={qYear}
                  onChange={(e) => {
                    setQYear(e.target.value)
                    setQPage(0)
                  }}
                >
                  <option value="">全部年份</option>
                  {bank?.years.map((y) => (
                    <option key={y.value} value={String(y.value)}>
                      {y.value} 年
                    </option>
                  ))}
                </select>
                <select
                  className={styles.select}
                  aria-label="按地区筛选"
                  value={qRegion}
                  onChange={(e) => {
                    setQRegion(e.target.value)
                    setQPage(0)
                  }}
                >
                  <option value="">全部地区</option>
                  {bank?.regions.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.value}
                    </option>
                  ))}
                </select>
                <select
                  className={styles.select}
                  aria-label="按作答状态筛选"
                  value={qStatus}
                  onChange={(e) => {
                    setQStatus(e.target.value as 'all' | 'unanswered' | 'answered')
                    setQPage(0)
                  }}
                >
                  <option value="all">全部状态</option>
                  <option value="unanswered">仅未作答</option>
                  <option value="answered">仅已作答</option>
                </select>
                <button
                  type="button"
                  className={`${styles.chip}${starredOnly ? ` ${styles.chipOn}` : ''}`}
                  aria-pressed={starredOnly}
                  onClick={() => {
                    setStarredOnly((v) => !v)
                    setQPage(0)
                  }}
                >
                  <Star size={12} fill={starredOnly ? 'currentColor' : 'none'} aria-hidden />
                  <span>仅看收藏</span>
                </button>
                {uniqueTags.length > 0 && (
                  <select
                    className={styles.select}
                    aria-label="按个人标签筛选"
                    value={selectedTag}
                    onChange={(e) => {
                      setSelectedTag(e.target.value)
                      setQPage(0)
                    }}
                  >
                    <option value="">全部标签</option>
                    {uniqueTags.map(([tag, cnt]) => (
                      <option key={tag} value={tag}>
                        #{tag}（{cnt}）
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </section>

            <section className={styles.listCard}>
              <div className={styles.listHead}>
                <span>专项单题清单</span>
                <span className="num">共 {formatCount(qTotal)} 题</span>
              </div>

              {qLoading ? (
                <p className={styles.empty}>正在加载题目…</p>
              ) : questions.length === 0 ? (
                <p className={styles.empty}>没有符合条件的申论单题，放宽筛选条件试试。</p>
              ) : (
                questions.map((q) => (
                  <a
                    key={q.qid}
                    href={`#/shenlun/work/${encodeURIComponent(q.qid)}`}
                    className={styles.questionRow}
                  >
                    <div className={styles.qBody}>
                      <div className={styles.sourceLine}>
                        <span className="num">{q.year} 年</span>
                        <span>{q.region}</span>
                        <span>{q.paperType}</span>
                        <span>·</span>
                        <span>第 {q.seq} 题</span>
                        <span>·</span>
                        <span>{q.paper}</span>
                      </div>
                      <div className={styles.qStem}>{q.stemPreview || '（无题干摘要）'}</div>
                      <div className={styles.qTags}>
                        <span className={`${styles.badge} ${styles.badgeAccent}`}>{q.module}</span>
                        {q.category && <span className={styles.badge}>{q.category}</span>}
                        {q.score !== null && <span className={`${styles.badge} num`}>{q.score} 分</span>}
                        {q.wordLimit !== null && (
                          <span className={`${styles.badge} num`}>{q.wordLimitText ?? `${q.wordLimit} 字`}</span>
                        )}
                        {q.materialRefs.length > 0 && (
                          <span className={styles.badge}>材料 {q.materialRefs.join('、')}</span>
                        )}
                        {q.starred && (
                          <span className={`${styles.badge} ${styles.badgeStar}`}>
                            <Star size={10} fill="currentColor" aria-hidden /> 已收藏
                          </span>
                        )}
                        {q.tags.map((t) => (
                          <span key={t} className={`${styles.badge} ${styles.badgeTag}`}>
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className={styles.qRight}>
                      {q.attemptCount > 0 ? (
                        <>
                          <span className={`${styles.badge} ${styles.badgeOk}`}>已作答 {q.attemptCount} 次</span>
                          {q.lastScoreRange && <span className="num">{q.lastScoreRange}</span>}
                          {q.lastAnsweredAt && <span className="num">{formatDate(q.lastAnsweredAt)}</span>}
                        </>
                      ) : (
                        <span>未作答</span>
                      )}
                    </div>
                  </a>
                ))
              )}

              {qTotal > PAGE_SIZE && (
                <div className={styles.pager}>
                  <span className="num">
                    第 {qPage + 1} / {Math.ceil(qTotal / PAGE_SIZE)} 页
                  </span>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={qPage === 0}
                    onClick={() => setQPage((p) => Math.max(0, p - 1))}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={(qPage + 1) * PAGE_SIZE >= qTotal}
                    onClick={() => setQPage((p) => p + 1)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </Sheet>
  )
}
