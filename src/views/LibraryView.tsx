import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Ban, ChevronDown, ChevronLeft, ChevronRight, RotateCcw, Star, X } from 'lucide-react'
import { durationOf } from '../../shared/duration'
import type { BankInfo, BookMark, BookQuestion, SessionDetail, TagInfo } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import QuestionRow from '../components/QuestionRow'
import QuestionGroups from '../components/QuestionGroups'
import SideFilters, { type QuestionFilter } from '../components/SideFilters'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { useFilter } from '../lib/filters'
import { formatCount, formatDuration, formatPercent } from '../lib/format'
import { setNavNeighbors } from '../lib/listNav'
import { groupByModule } from '../lib/group'
import { parseLibraryRoute, useHashPath } from '../lib/router'
import { useStems } from '../lib/stems'
import listStyles from '../components/QuestionList.module.css'

const TABS = [
  { id: 'active', label: '未停练' },
  { id: 'retired', label: '已停练' },
] as const

type Tab = (typeof TABS)[number]['id']

/** 一次最多出这么多题（组卷接口的上限） */
const MAX_COUNT = 200

/**
 * 习题本的数据在内存里留一份：从题目详情返回时先用它立即画出页面，再静默刷新。
 * 错题本和收藏共用这一份（都是 /api/book 的结果，页面按标记各取所需）。
 */
let cachedBook: BookQuestion[] | null = null

interface Bucket {
  questions: number
  answered: number
  correct: number
  /** 有效用时（不含超时）的合计和条数 */
  ms: number
  timed: number
}

const empty = (): Bucket => ({ questions: 0, answered: 0, correct: 0, ms: 0, timed: 0 })

function add(b: Bucket, q: BookQuestion): void {
  b.questions++
  b.answered += q.attempts
  b.correct += q.correct
  b.ms += q.timeMs
  b.timed += q.timed
}

const avgText = (b: Bucket): string => {
  if (!b.timed) return '—'
  const ms = b.ms / b.timed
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

/**
 * 错题本和收藏共用的页面，两层导航：
 *   先看按模块和大类汇总的统计，点一块进该块的题目列表（侧栏筛选、错题本行上可移出/收藏/停练）。
 */
export default function LibraryView({
  active,
  title,
  source,
  pick,
  badge,
  emptyActive,
  emptyRetired,
  dismissable = false,
}: {
  active: 'wrong' | 'starred'
  title: string
  source: 'wrong' | 'starred'
  pick: (q: BookQuestion) => Tab | null
  badge: (q: BookQuestion) => ReactNode
  emptyActive: string
  emptyRetired: string
  /** 错题本的行上多一个「移出错题本」 */
  dismissable?: boolean
}) {
  const [, navigate] = useHashPath()
  const route = parseLibraryRoute(useHashPath()[0], active)
  const drill = route.list ? { module: route.modules[0], category: route.categories[0] } : null
  const [bank, setBank] = useState<BankInfo | null>(null)
  // 所有在用的标签：侧栏筛选项。空时不渲染那一组
  const [tagList, setTagList] = useState<TagInfo[] | null>(null)
  const [questions, setQuestions] = useState<BookQuestion[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [redoing, setRedoing] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('active')
  // 侧栏筛选存在内存里：进题目详情再回来还是上次的样子，重启应用回到「不限」
  const [filter, setFilter] = useFilter(active)
  // 标记的修改排队发：连点两下时后发的后到，列表最后停在哪一步和服务器一致
  const queue = useRef<Promise<unknown>>(Promise.resolve())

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

  /** 问卷缓存和页面 state 一起改，两处永远一致 */
  const applyQuestions = (updater: (list: BookQuestion[]) => BookQuestion[]): void => {
    cachedBook = updater(cachedBook ?? [])
    setQuestions(cachedBook)
  }

  const load = () =>
    api.get<{ questions: BookQuestion[] }>('/api/book').then(
      (r) => {
        cachedBook = r.questions
        setQuestions(r.questions)
      },
      (err: unknown) => setError(describeError(err)),
    )

  useEffect(() => {
    api
      .get<{ banks: Record<string, BankInfo> }>('/api/bank')
      .then((r) => setBank(r.banks.xingce ?? null), () => {})
    api
      .get<{ tags: TagInfo[] }>('/api/tags')
      .then((r) => setTagList(r.tags), () => {})
    // 有缓存先画出来，再向服务器要最新的（收藏、停练的标记可能刚在别的视图改过）
    if (cachedBook) setQuestions(cachedBook)
    void load()
  }, [])

  const change = (q: BookQuestion, patch: { starred?: boolean; inWrongBook?: boolean; retired?: boolean }) => {
    // 先按点到的样子显示
    applyQuestions((list) => list.map((x) => (x.qid === q.qid ? { ...x, ...patch } : x)))
    const running = queue.current.then(async () => {
      try {
        const r = await api.put<{ mark: BookMark }>(`/api/book/${encodeURIComponent(q.qid)}`, patch)
        // 既不在错题本里、也不收藏、也没停练：这道题从列表里消失
        applyQuestions((list) =>
          list
            .map((x) => (x.qid === q.qid ? { ...x, ...r.mark, last: x.last } : x))
            .filter((x) => x.starred || x.inWrongBook || x.retired),
        )
      } catch (err) {
        setError(describeError(err))
        void load()
      }
    })
    queue.current = running.catch(() => {})
  }

  /** 把这一块的题整块重做：只出这一页的集合里、这些模块 / 大类 / 标签范围内的题 */
  const redo = async (
    key: string,
    scope: { modules: string[]; categories?: string[]; qtypes?: string[]; tags?: string[] },
    count: number,
  ) => {
    if (count <= 0 || redoing !== null) return
    setRedoing(key)
    setError(null)
    try {
      const d = await api.post<SessionDetail>('/api/sessions', {
        subject: 'xingce',
        mode: 'targeted',
        scope: { ...scope, source },
        count: Math.min(count, MAX_COUNT),
      })
      navigate(`/practice/${d.session.id}`)
    } catch (err) {
      setError(describeError(err))
      setRedoing(null)
    }
  }

  const inScope = (q: { module: string; category: string }) =>
    (!filter.modules.length || filter.modules.includes(q.module)) && (!filter.categories.length || filter.categories.includes(q.category))

  const mine = questions?.filter((q) => pick(q) !== null) ?? []
  const activeCount = mine.filter((q) => pick(q) === 'active').length
  const retiredCount = mine.length - activeCount
  const rows = mine
    .filter((q) => pick(q) === tab)
    .filter(inScope)
    .filter((q) => !filter.qtypes.length || filter.qtypes.includes(q.qtype))
    .filter((q) => !filter.durations.length || (q.last !== null && filter.durations.includes(durationOf(q.last.timeMs))))
    // 标签任一命中就算（多选「或」，和模块同款）；空 = 不限
    .filter((q) => !filter.tags.length || q.tags.some((t) => filter.tags.includes(t)))
  const stems = useStems(rows.map((q) => q.qid))
  // 行的回看地址带上筛选：练习页里「下一题」沿这个列表走
  const rowCtx = (() => {
    const qs = new URLSearchParams()
    const add = (key: string, values: string[]): void => values.forEach((v) => qs.append(key, v))
    add('modules', filter.modules)
    add('categories', filter.categories)
    add('tags', filter.tags)
    add('qtypes', filter.qtypes)
    add('durations', filter.durations)
    qs.set('from', source)
    return qs.toString()
  })()

  // 模块按题库里的固定顺序排
  const rank = new Map(bank?.modules.map((m, i) => [m.module, i]) ?? [])
  const rankOf = (module: string): number => rank.get(module) ?? 99
  const groups = groupByModule(rows, rankOf)
  // 可见顺序里的前后邻居登记给详情页：列表是分组的，「下一题」要跟列表一致。
  // 没答过的收藏题没有回看记录，不进导航链
  const flat = groups
    .flatMap((g) => g.categories.flatMap((c) => c.items))
    .map((q) => q.last)
    .filter((a): a is NonNullable<typeof a> => a !== null)
  for (let i = 0; i < flat.length; i++) {
    setNavNeighbors(`${flat[i].sessionId}:${flat[i].position}`, {
      prev: flat[i - 1] ?? null,
      next: flat[i + 1] ?? null,
      index: i,
      total: flat.length,
    })
  }

  // ---------- 统计层：这一页的题按模块和大类汇总 ----------
  const byModule = new Map<string, { m: Bucket; c: Map<string, Bucket> }>()
  for (const q of mine.filter((x) => pick(x) === 'active')) {
    const moduleName = q.module || '未分类'
    const entry = byModule.get(moduleName) ?? { m: empty(), c: new Map<string, Bucket>() }
    add(entry.m, q)
    const categoryName = q.category || '未分类'
    const cat = entry.c.get(categoryName) ?? empty()
    add(cat, q)
    entry.c.set(categoryName, cat)
    byModule.set(moduleName, entry)
  }
  const modules = [...byModule.entries()]
    .sort(([a], [b]) => rankOf(a) - rankOf(b) || a.localeCompare(b, 'zh'))
    .map(([module, e]) => ({
      module,
      m: e.m,
      cats: [...e.c.entries()].sort(([a, x], [b, y]) => y.questions - x.questions || a.localeCompare(b, 'zh')).map(([category, b]) => ({ category, b })),
    }))
  const total = modules.reduce(
    (s, x) => {
      s.questions += x.m.questions
      s.answered += x.m.answered
      s.correct += x.m.correct
      s.ms += x.m.ms
      s.timed += x.m.timed
      return s
    },
    empty(),
  )

  const drillTo = (d: { module?: string; category?: string } | null): void => {
    if (!d) {
      navigate(`/${active}`)
      return
    }
    const qs = new URLSearchParams()
    if (d.module) qs.set('modules', d.module)
    if (d.category) qs.set('categories', d.category)
    const query = qs.toString()
    navigate(`/${active}/list${query ? `?${query}` : ''}`)
  }

  const redoButton = (key: string, label: string, scope: { modules: string[]; categories?: string[]; qtypes?: string[]; tags?: string[] }, n: number) => (
    <button type="button" className={listStyles.redoBtn} disabled={redoing !== null || n <= 0} onClick={() => void redo(key, scope, n)}>
      <RotateCcw size={12} strokeWidth={1.75} aria-hidden />
      {redoing === key ? '正在组卷…' : label}
    </button>
  )

  const iconActions = (q: BookQuestion) => (
    <>
      <button
        type="button"
        className={`${listStyles.iconBtn}${q.starred ? ` ${listStyles.iconOn}` : ''}`}
        aria-label={q.starred ? '取消收藏' : '收藏'}
        title={q.starred ? '取消收藏' : '收藏这道题'}
        onClick={() => change(q, { starred: !q.starred })}
      >
        <Star size={14} strokeWidth={1.75} fill={q.starred ? 'currentColor' : 'none'} aria-hidden />
      </button>
      {dismissable && (
        <button
          type="button"
          className={listStyles.iconBtn}
          aria-label="移出错题本"
          title="移出错题本；以后做错了还会自动收进来"
          onClick={() => change(q, { inWrongBook: false })}
        >
          <X size={14} strokeWidth={1.75} aria-hidden />
        </button>
      )}
      <button
        type="button"
        className={`${listStyles.iconBtn}${q.retired ? ` ${listStyles.iconOn}` : ''}`}
        aria-label={q.retired ? '恢复练习' : '不再练习'}
        title={q.retired ? '已停练，点击恢复' : '以后不再出这道题'}
        onClick={() => change(q, { retired: !q.retired })}
      >
        <Ban size={14} strokeWidth={1.75} aria-hidden />
      </button>
    </>
  )

  const level2Title = drill?.category ? `${drill.module} · ${drill.category}` : drill?.module || title

  return (
    <Sheet>
      <TopBar active={active} />
      <div className={listStyles.layout}>
        {drill && (
          <aside className={listStyles.sidebar}>
            <SideFilters bank={bank} value={filter} onChange={setFilter} tags={tagList} />
          </aside>
        )}

        <main className={listStyles.content}>
          {drill === null ? (
            <>
              <div className={listStyles.head}>
                <h1 className={listStyles.title}>{title}</h1>
                <span className={`${listStyles.sub} num`}>{questions ? `共 ${formatCount(activeCount)} 题` : '正在加载…'}</span>
                <span className={listStyles.spacer} />
                {redoButton('all', `重做全部 ${Math.min(activeCount, MAX_COUNT)} 题`, { modules: [], categories: [] }, activeCount)}
              </div>
              {error && (
                <p className={listStyles.error} role="alert">
                  {error}
                </p>
              )}
              {!questions ? (
                <p className={listStyles.empty} role="status">
                  正在加载…
                </p>
              ) : modules.length === 0 ? (
                <p className={listStyles.empty} role="status">
                  {emptyActive}
                </p>
              ) : (
                <>
                  <p className={listStyles.note}>点一个模块或大类，进入它的题目列表。</p>
                  <div className={listStyles.lvCards}>
                    <Card className={`${listStyles.lvCard} ${listStyles.lvAll}`} onOpen={() => drillTo({})}>
                      <span className={listStyles.lvCardName}>全部</span>
                      <Nums>
                        <span className="num">{total.questions}</span> 题 · 作答 <span className="num">{total.answered}</span> · 正确率{' '}
                        <span className="num">{formatPercent(total.correct, total.answered)}</span> · 平均用时 {avgText(total)}
                      </Nums>
                      <span className={listStyles.lvCardGo}>{total.questions} 题列表 →</span>
                    </Card>
                    {modules.map((x) => (
                      <Card key={x.module} className={listStyles.lvCard} onOpen={() => drillTo({ module: x.module })}>
                        <div className={listStyles.lvCardHead}>
                          <span className={listStyles.lvCardName}>{x.module}</span>
                          <span className={listStyles.lvCardGo}>{x.m.questions} 题列表 →</span>
                        </div>
                        <Nums>
                          <span className="num">{x.m.questions}</span> 题 · 作答 <span className="num">{x.m.answered}</span> · 正确率{' '}
                          <span className="num">{formatPercent(x.m.correct, x.m.answered)}</span> · 平均用时 {avgText(x.m)}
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
                                {c.category} · {c.b.questions}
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
                <span className={`${listStyles.sub} num`}>共 {formatCount(rows.length)} 题</span>
                <span className={listStyles.spacer} />
                {redoButton(`page:${tab}`, `重做这 ${Math.min(rows.length, MAX_COUNT)} 题`, { modules: filter.modules, categories: filter.categories, qtypes: filter.qtypes, tags: filter.tags }, rows.length)}
              </div>

              {retiredCount > 0 && (
                <Cells
                  min={110}
                  label="停练状态"
                  value={[tab]}
                  onChange={([id]) => setTab((id ?? 'active') as Tab)}
                  options={TABS.map((t) => ({ value: t.id, label: t.label, hint: formatCount(t.id === 'active' ? activeCount : retiredCount) }))}
                />
              )}

              {error && (
                <p className={listStyles.error} role="alert">
                  {error}
                </p>
              )}

              {rows.length === 0 ? (
                <p className={listStyles.empty} role="status">
                  {tab === 'retired' ? emptyRetired : emptyActive}
                </p>
              ) : (
                <QuestionGroups
                  groups={groups}
                  render={(q) => (
                    <QuestionRow key={q.qid} qid={q.qid} attempt={q.last} stem={stems.get(q.qid)} badge={badge(q)} actions={iconActions(q)} query={rowCtx} />
                  )}
                  redo={(module, n) => redoButton(`module:${module}`, '重做', { modules: [module], tags: filter.tags }, n)}
                />
              )}
            </>
          )}
        </main>
      </div>
    </Sheet>
  )
}
