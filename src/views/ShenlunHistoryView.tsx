import { useEffect, useMemo, useState } from 'react'
import { BarChart3, Trash2 } from 'lucide-react'
import { SHENLUN_MODULES, type AttemptFacets, type ShenlunAttempt } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatDateTime, formatDuration } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './ShenlunHistoryView.module.css'

/**
 * 申论作答记录页（公共「作答记录」的申论视图，数据按 subject='shenlun' 严格隔离）：
 * - 按题型、年份、地区筛选历史作答列表，点击任意行进入当时作答回看（原文、参考答案与 AI 批改）
 * - 右上角提供申论专属「申论统计」入口（#/shenlun/stats）
 */
export default function ShenlunHistoryView() {
  const [path, navigate] = useHashPath()
  const [attempts, setAttempts] = useState<ShenlunAttempt[]>([])
  const [total, setTotal] = useState(0)
  const [facets, setFacets] = useState<AttemptFacets | null>(null)
  const [moduleFilter, setModuleFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [regionFilter, setRegionFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // 标签筛选住在地址栏（标签管理页点题数深链进来带 ?tags=…）；其余筛选仍是页内状态
  const tagFilter = useMemo(() => {
    const query = path.split('?')[1] ?? ''
    return new URLSearchParams(query).getAll('tags').filter((t) => t !== '')
  }, [path])

  /** 移除某个标签筛选：改地址栏（replace，不压历史） */
  const removeTagFilter = (tag: string): void => {
    const rest = tagFilter.filter((t) => t !== tag)
    navigate(
      rest.length ? `/shenlun/history?${rest.map((t) => `tags=${encodeURIComponent(t)}`).join('&')}` : '/shenlun/history',
      { replace: true },
    )
  }

  useEffect(() => {
    api.get<AttemptFacets>('/api/attempts/facets?subject=shenlun').then(setFacets, () => {})
  }, [])

  const reload = async () => {
    setLoading(true)
    setError('')
    try {
      const qs = new URLSearchParams({ limit: '100', offset: '0' })
      if (moduleFilter) qs.append('modules', moduleFilter)
      if (yearFilter) qs.append('years', yearFilter)
      if (regionFilter) qs.append('regions', regionFilter)
      for (const t of tagFilter) qs.append('tags', t)
      const aRes = await api.get<{ attempts: ShenlunAttempt[]; total: number }>(`/api/shenlun/attempts?${qs}`)
      setAttempts(aRes.attempts)
      setTotal(aRes.total)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload()
  }, [moduleFilter, yearFilter, regionFilter, tagFilter])

  const removeAttempt = async (a: ShenlunAttempt) => {
    if (!window.confirm('删除这条申论作答记录？（同步后会从其他设备一并移除）')) return
    try {
      await api.del(`/api/shenlun/attempts/${encodeURIComponent(a.id)}`)
      await reload()
    } catch (err) {
      setError(describeError(err))
    }
  }

  return (
    <Sheet>
      <TopBar active="history" subject="shenlun" />
      <main className={styles.page}>
        <div className={styles.header}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'baseline' }}>
            <h1 className={styles.title}>作答记录</h1>
            <span className={styles.sub}>点击历史作答行可直接回看当时原文、参考答案与 AI 批改</span>
          </div>
          <a className="btn btn--sm" href="#/shenlun/stats">
            <BarChart3 size={13} strokeWidth={1.75} aria-hidden />
            <span>申论统计</span>
          </a>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        <section className={styles.card} aria-label="申论历史作答列表">
          <div className={styles.cardHead}>
            <span className="label">历史作答（共 {total} 条）</span>
            <div className={styles.filterChips}>
              <button
                type="button"
                className={`${styles.chip}${moduleFilter === '' ? ` ${styles.chipOn}` : ''}`}
                onClick={() => setModuleFilter('')}
              >
                全部
              </button>
              {SHENLUN_MODULES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`${styles.chip}${moduleFilter === m ? ` ${styles.chipOn}` : ''}`}
                  onClick={() => setModuleFilter((cur) => (cur === m ? '' : m))}
                >
                  {m}
                </button>
              ))}
              {facets && facets.years.length > 0 && (
                <select
                  aria-label="按年份筛选"
                  className={styles.chip}
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                >
                  <option value="">全部年份</option>
                  {facets.years.map((y) => (
                    <option key={y.value} value={String(y.value)}>
                      {y.value} 年（{y.count}）
                    </option>
                  ))}
                </select>
              )}
              {facets && facets.regions.length > 0 && (
                <select
                  aria-label="按地区筛选"
                  className={styles.chip}
                  value={regionFilter}
                  onChange={(e) => setRegionFilter(e.target.value)}
                >
                  <option value="">全部地区</option>
                  {facets.regions.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.value}（{r.count}）
                    </option>
                  ))}
                </select>
              )}
              {tagFilter.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`${styles.chip} ${styles.chipOn}`}
                  title="点击移除该标签筛选"
                  onClick={() => removeTagFilter(t)}
                >
                  标签：{t} ×
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p className={styles.empty}>正在加载作答记录…</p>
          ) : attempts.length === 0 ? (
            <div className={styles.empty}>
              <p>还没有匹配的申论作答记录。</p>
              <p style={{ marginTop: 10 }}>
                <a className="btn btn--sm btn--primary" href="#/shenlun">
                  去练一道申论题
                </a>
              </p>
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>题目</th>
                    <th>题型</th>
                    <th>字数</th>
                    <th>用时</th>
                    <th>得分档 / 建议分</th>
                    <th aria-label="操作" />
                  </tr>
                </thead>
                <tbody>
                  {attempts.map((a) => (
                    <tr
                      key={a.id}
                      className={styles.clickableRow}
                      onClick={() =>
                        navigate(`/shenlun/work/${encodeURIComponent(a.qid)}?attempt=${encodeURIComponent(a.id)}`)
                      }
                    >
                      <td className="num" style={{ whiteSpace: 'nowrap', color: 'var(--ink-2)' }}>
                        {formatDateTime(a.answeredAt)}
                      </td>
                      <td className={styles.stemCell}>
                        <div className={styles.paperLine}>
                          {a.paper || `${a.year ?? ''} ${a.region ?? ''}`} · 第 {a.seq} 题
                        </div>
                        <div className={styles.stemPreview}>{a.stemPreview || a.qid}</div>
                      </td>
                      <td>
                        <span className={`${styles.badge} ${styles.badgeAccent}`}>{a.module}</span>
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {a.wordCount} 字
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {a.timeMs > 0 ? formatDuration(a.timeMs) : '—'}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {a.grade ? (
                          <span className={`${styles.badge} ${styles.badgeOk}`}>
                            {a.grade.grade.tier} · {a.grade.grade.scoreRange}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--ink-3)', fontSize: 12 }}>未批改</span>
                        )}
                      </td>
                      <td
                        onClick={(e) => {
                          e.stopPropagation()
                        }}
                      >
                        <button
                          type="button"
                          className={styles.delBtn}
                          title="删除本次作答"
                          aria-label="删除本次作答"
                          onClick={() => void removeAttempt(a)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </Sheet>
  )
}
