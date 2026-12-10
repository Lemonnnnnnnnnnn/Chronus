import { Fragment, useEffect, useMemo, useState } from 'react'
import type { AttemptFacets, QuestionPublic, Stats, StatsDay } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { ALL, facet, shown } from '../lib/filters'
import { formatCount, formatDate, formatDuration, formatPercent } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './StatsView.module.css'

const PERIODS = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: '90', label: '近 90 天' },
  { value: '0', label: '全部' },
]

// 趋势图的画布：宽度就是正文栏的宽度，窄窗口下整体等比缩窄
const W = 648
const H = 132
const BASE = 116

/** 回看题干只要一行文字：去掉标签、合并空白 */
function stripHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const stemCache = new Map<string, string>()

export default function StatsView() {
  const [, navigate] = useHashPath()
  const [days, setDays] = useState('30')
  // 年份、地区筛选（题目出处）；空数组 = 不限。选项从全部作答算，不跟着筛选变
  const [scope, setScope] = useState<{ years: number[]; regions: string[] }>({ years: [], regions: [] })
  const [facets, setFacets] = useState<AttemptFacets | null>(null)
  const [stats, setStats] = useState<Stats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [stems, setStems] = useState(() => new Map(stemCache))
  // 切换范围时回到页面的旧数据先顶着，等新数据到了再换
  const cache = useMemo(() => new Map<string, Stats>(), [])

  useEffect(() => {
    api
      .get<AttemptFacets>('/api/attempts/facets?subject=xingce')
      .then((r) => setFacets(r), () => {})
  }, [])

  const query = useMemo(() => {
    const qs = new URLSearchParams({ days })
    for (const y of scope.years) qs.append('years', String(y))
    for (const r of scope.regions) qs.append('regions', r)
    return qs.toString()
  }, [days, scope])

  useEffect(() => {
    let cancelled = false
    setError(null)
    api.get<Stats>(`/api/stats?${query}`).then(
      (s) => {
        if (cancelled) return
        cache.set(query, s)
        setStats(s)
        setHover(null)
      },
      (err: unknown) => {
        if (!cancelled) setError(describeError(err))
      },
    )
    return () => {
      cancelled = true
    }
  }, [query, cache])

  // 「最耗时的题」每条取一行题干，方便认出是哪道题
  useEffect(() => {
    const missing = (stats?.slow ?? []).filter((a) => !stemCache.has(a.qid))
    if (!missing.length) return
    let cancelled = false
    Promise.all(
      missing.map((a) =>
        api
          .get<QuestionPublic>(`/api/questions/${a.qid}`)
          .then((q) => stemCache.set(a.qid, stripHtml(q.stem)), () => stemCache.set(a.qid, '')),
      ),
    ).then(() => {
      if (!cancelled) setStems(new Map(stemCache))
    })
    return () => {
      cancelled = true
    }
  }, [stats])

  const s = stats
  // 平均用时的条，以表里最慢的一行为满格
  const slowestAvg = Math.max(1, ...(s?.modules.flatMap((m) => [m.avgMs ?? 0, ...m.categories.map((c) => c.avgMs ?? 0)]) ?? [1]))
  const hovered = s && hover != null ? s.series[hover] : null
  const peak = s ? Math.max(...s.series.map((d) => d.answered)) : 0

  return (
    <Sheet>
          <TopBar active="home" />
      <main className={styles.body}>
        <div className={styles.head}>
          <h1 className="label">统计</h1>
          <Cells min={84} label="统计范围" value={[days]} onChange={([d]) => setDays(d ?? '30')} options={PERIODS} />
        </div>

        {facets && (facets.years.length > 0 || facets.regions.length > 0) && (
          <section className={styles.filters} aria-label="按年份和地区筛选">
            <div>
              <span className={styles.filterLabel}>年份</span>
              <Cells
                multi
                grid
                min={104}
                label="年份"
                value={shown(scope.years.map(String))}
                onChange={(next) => setScope((s) => ({ ...s, years: facet(s.years.map(String))(next).map(Number) }))}
                options={[
                  { value: ALL, label: '不限' },
                  ...facets.years.map((y) => ({
                    value: String(y.value),
                    label: <span className="num">{y.value}</span>,
                    hint: formatCount(y.count),
                  })),
                ]}
              />
            </div>
            <div>
              <span className={styles.filterLabel}>地区</span>
              <Cells
                multi
                grid
                min={124}
                label="地区"
                value={shown(scope.regions)}
                onChange={(next) => setScope((s) => ({ ...s, regions: facet(s.regions)(next) }))}
                options={[
                  { value: ALL, label: '不限' },
                  ...facets.regions.map((r) => ({ value: r.value, label: r.value, hint: formatCount(r.count) })),
                ]}
              />
            </div>
          </section>
        )}

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {!s ? (
          <p className={styles.loading}>正在统计…</p>
        ) : s.answered === 0 ? (
          <div className={styles.empty}>
            <p>{days === '0' ? '还没有作答记录。' : '这个范围内还没有作答记录。'}</p>
            <button type="button" className="btn btn--primary" onClick={() => navigate('/')}>
              去做一组题
            </button>
          </div>
        ) : (
          <>
            <section className={styles.kpis} aria-label="总览">
              <Kpi value={formatCount(s.answered)} label="已答题" />
              <Kpi value={formatPercent(s.correct, s.answered)} label="正确率" sub={`答对 ${formatCount(s.correct)}`} />
              <Kpi value={avgText(s.avgMs)} label="平均每题" sub="不含超时" />
              <Kpi value={s.streak ? `${s.streak} 天` : '—'} label="连续做题" sub="按全部记录算" />
            </section>

            <section className={styles.block} aria-label="每日题数">
              <div className={styles.blockHead}>
                <h2 className="label">每日题数</h2>
                <span className={`${styles.readout} num`}>
                  {hovered
                    ? `${formatDate(dayTs(hovered.date))} · ${hovered.answered} 题 · 答对 ${hovered.correct}`
                    : peak
                      ? `单日最多 ${peak} 题`
                      : ''}
                </span>
              </div>
              <TrendChart days={s.series} active={hover} onHover={setHover} peak={peak} />
              <Axis days={s.series} />
            </section>

            <section className={styles.block} aria-label="各模块和大类">
              <h2 className="label">模块和大类 · 正确率与用时</h2>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>模块</th>
                    <th>已答</th>
                    <th>正确率</th>
                    <th>平均用时</th>
                    <th>已刷</th>
                  </tr>
                </thead>
                <tbody>
                  {s.modules.map((m) => (
                    <Fragment key={m.module}>
                      <tr className={styles.moduleRow}>
                        <td>{m.module}</td>
                        <td className="num">{m.answered}</td>
                        <td>
                          <Bar ratio={m.answered ? m.correct / m.answered : null} text={formatPercent(m.correct, m.answered)} />
                        </td>
                        <td>
                          <Bar blue ratio={m.avgMs != null ? m.avgMs / slowestAvg : null} text={avgText(m.avgMs)} />
                        </td>
                        <td className={`num ${styles.dim}`}>
                          {seenText(m.seen, m.total)}
                        </td>
                      </tr>
                      {m.categories.map((c) => (
                        <tr key={c.category} className={styles.categoryRow}>
                          <td>{c.category}</td>
                          <td className="num">{c.answered}</td>
                          <td>
                            <Bar ratio={c.answered ? c.correct / c.answered : null} text={formatPercent(c.correct, c.answered)} />
                          </td>
                          <td>
                            <Bar blue ratio={c.avgMs != null ? c.avgMs / slowestAvg : null} text={avgText(c.avgMs)} />
                          </td>
                          <td />
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </section>

            {s.slow.length > 0 && (
              <section className={styles.block} aria-label="最耗时的题">
                <h2 className="label">最耗时的题</h2>
                <ol className={styles.slow}>
                  {s.slow.map((a, i) => (
                    <li key={`${a.sessionId}/${a.qid}`}>
                      <button
                        type="button"
                        className={styles.slowRow}
                        onClick={() => navigate(`/practice/${a.sessionId}/${a.seq + 1}`)}
                      >
                        <span className={`${styles.slowNo} num`}>{String(i + 1).padStart(2, '0')}</span>
                        <span className={styles.slowMain}>
                          <span className={styles.slowTitle}>
                            {a.module} · {a.category}
                          </span>
                          <span className={styles.slowStem}>{stems.get(a.qid) ?? ''}</span>
                        </span>
                        <span className={`${styles.slowResult} ${a.result === 'correct' ? styles.ok : styles.bad}`}>
                          {a.result === 'correct' ? '答对' : '答错'}
                        </span>
                        <span className={`${styles.slowTime} num`}>{formatDuration(a.timeMs)}</span>
                        <span className={`${styles.slowDate} num`}>{formatDate(a.answeredAt)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </>
        )}
      </main>
    </Sheet>
  )
}

/** 平均用时的说法：没有记录是 —，不到一秒写 <1 秒 */
function avgText(ms: number | null): string {
  if (ms == null) return '—'
  return ms > 0 && ms < 1000 ? '<1 秒' : formatDuration(ms)
}

/** 题库里刷过的比例；做过但不足 1% 时写 <1% */
function seenText(seen: number, total: number): string {
  if (!total) return ''
  if (!seen) return '—'
  const pct = (seen / total) * 100
  return pct < 1 ? '<1%' : `${Math.min(100, Math.round(pct))}%`
}

/** 'YYYY-MM-DD' 是本地日期，按本地时间解析 */
function dayTs(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).getTime()
}

function Kpi({ value, label, sub }: { value: string; label: string; sub?: string }) {
  return (
    <div className={styles.kpi}>
      <p className={`${styles.kpiValue} num`}>{value}</p>
      <p className={styles.kpiLabel}>{label}</p>
      {sub && <p className={styles.kpiSub}>{sub}</p>}
    </div>
  )
}

/** 正确率（墨色）或用时（制图蓝）的细条，旁边是数值 */
function Bar({ ratio, text, blue }: { ratio: number | null; text: string; blue?: boolean }) {
  const width = ratio == null ? 0 : Math.round(Math.max(0, Math.min(1, ratio)) * 100)
  return (
    <span className={styles.bar}>
      <span className={styles.track}>
        <span className={`${styles.fill}${blue ? ` ${styles.fillBlue}` : ''}`} style={{ width: `${width}%` }} />
      </span>
      <span className="num">{text}</span>
    </span>
  )
}

/** 每天一根柱：下段是答对的（墨色），上段是答错和超时的。指针或焦点落在哪一天，那一列衬底色 */
function TrendChart({
  days,
  active,
  onHover,
  peak,
}: {
  days: StatsDay[]
  active: number | null
  onHover: (index: number | null) => void
  peak: number
}) {
  const slot = W / days.length
  const barW = Math.max(1, Math.min(slot * 0.6, 26))
  const scale = (BASE - 12) / Math.max(1, peak)

  return (
    <svg
      className={styles.chart}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="group"
      aria-label="每日题数趋势"
      onPointerLeave={() => onHover(null)}
    >
      {[0.5, 1].map((f) => (
        <rect key={f} className={styles.gridline} x={0} y={Math.round(BASE - (BASE - 12) * f)} width={W} height={1} />
      ))}
      {days.map((d, i) => {
        const wrong = (d.answered - d.correct) * scale
        const ok = d.correct * scale
        const x = i * slot + (slot - barW) / 2
        return (
          <g
            key={d.date}
            tabIndex={0}
            role="button"
            aria-label={`${d.date}，${d.answered} 题，答对 ${d.correct}`}
            className={styles.col}
            onPointerEnter={() => onHover(i)}
            onFocus={() => onHover(i)}
            onBlur={() => onHover(null)}
          >
            <rect className={active === i ? styles.colOn : styles.colOff} x={i * slot} y={0} width={slot} height={H} />
            {wrong > 0 && <rect className={styles.barBad} x={x} y={BASE - wrong} width={barW} height={wrong} />}
            {ok > 0 && <rect className={styles.barOk} x={x} y={BASE - wrong - ok} width={barW} height={ok} />}
          </g>
        )
      })}
      <rect className={styles.baseline} x={0} y={BASE} width={W} height={1} />
    </svg>
  )
}

/** 日期轴：几天以内逐个标，再长就隔几天标一个，头尾一定有 */
function Axis({ days }: { days: StatsDay[] }) {
  const n = days.length
  const step = n <= 10 ? 1 : Math.ceil(n / 5)
  const indexes: number[] = []
  for (let i = 0; i < n - 1; i += step) indexes.push(i)
  if (indexes.length && n - 1 - indexes[indexes.length - 1]! < step / 2) indexes.pop()
  indexes.push(n - 1)

  return (
    <div className={`${styles.axis} num`} aria-hidden="true">
      {indexes.map((i) => (
        <span
          key={i}
          className={`${styles.tick}${i === 0 ? ` ${styles.tickFirst}` : i === n - 1 ? ` ${styles.tickLast}` : ''}`}
          style={{ left: `${n > 1 ? (i / (n - 1)) * 100 : 0}%` }}
        >
          {formatDate(dayTs(days[i]!.date))}
        </span>
      ))}
    </div>
  )
}
