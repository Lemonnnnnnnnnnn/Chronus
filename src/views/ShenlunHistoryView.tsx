import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { SHENLUN_MODULES, type ShenlunAttempt, type ShenlunStats } from '../../shared/types'
import Sheet from '../components/Sheet'
import ShenlunNav from '../components/ShenlunNav'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatDateTime, formatDuration } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './ShenlunHistoryView.module.css'

/**
 * 申论记录与基础统计页：
 * - 总览指标卡 + 按五大题型汇总表（作答量、独立题数、平均用时、平均字数、估算得分率）
 * - 历史作答列表（点击直接回看当时作答、参考答案与 AI 批改）
 */
export default function ShenlunHistoryView() {
  const [, navigate] = useHashPath()
  const [stats, setStats] = useState<ShenlunStats | null>(null)
  const [attempts, setAttempts] = useState<ShenlunAttempt[]>([])
  const [total, setTotal] = useState(0)
  const [moduleFilter, setModuleFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const reload = async (mod = moduleFilter) => {
    setLoading(true)
    setError('')
    try {
      const qs = new URLSearchParams({ limit: '100', offset: '0' })
      if (mod) qs.append('modules', mod)
      const [sRes, aRes] = await Promise.all([
        api.get<ShenlunStats>('/api/shenlun/stats'),
        api.get<{ attempts: ShenlunAttempt[]; total: number }>(`/api/shenlun/attempts?${qs}`),
      ])
      setStats(sRes)
      setAttempts(aRes.attempts)
      setTotal(aRes.total)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload(moduleFilter)
  }, [moduleFilter])

  const removeAttempt = async (a: ShenlunAttempt) => {
    if (!window.confirm('删除这条申论作答记录？（同步后会从其他设备一并移除）')) return
    try {
      await api.del(`/api/shenlun/attempts/${encodeURIComponent(a.id)}`)
      await reload(moduleFilter)
    } catch (err) {
      setError(describeError(err))
    }
  }

  const fmtRate = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`)

  return (
    <Sheet>
      <TopBar active="shenlun" />
      <ShenlunNav
        active="history"
        meta={stats ? `累计作答 ${stats.totalAttempts} 次 · ${stats.uniqueQuestions} 题` : undefined}
      />
      <main className={styles.page}>
        <div className={styles.header}>
          <h1 className={styles.title}>记录与统计</h1>
          <span className={styles.sub}>点击历史作答行可直接回看当时原文、参考答案与 AI 批改</span>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {/* 总览指标 */}
        <section className={styles.kpiGrid} aria-label="申论总览统计">
          <div className={styles.kpiCell}>
            <span className="label">累计作答</span>
            <span className={`${styles.kpiValue} num`}>{stats?.totalAttempts ?? 0} 次</span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">练习题目</span>
            <span className={`${styles.kpiValue} num`}>{stats?.uniqueQuestions ?? 0} 题</span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">平均用时</span>
            <span className={`${styles.kpiValue} num`}>
              {stats?.avgMs ? formatDuration(stats.avgMs) : '—'}
            </span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">平均字数</span>
            <span className={`${styles.kpiValue} num`}>
              {stats?.avgWords ? `${stats.avgWords} 字` : '—'}
            </span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">AI 已批改 / 估算得分率</span>
            <span className={`${styles.kpiValue} ${styles.kpiAccent} num`}>
              {stats?.gradedCount ?? 0} 次 · {fmtRate(stats?.avgScoreRate ?? null)}
            </span>
          </div>
        </section>

        {/* 按五大题型汇总 */}
        <section className={styles.card} aria-label="五大题型汇总">
          <div className={styles.cardHead}>
            <span className="label">按五大题型汇总</span>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>题型</th>
                  <th>作答次数</th>
                  <th>练习题数</th>
                  <th>平均用时</th>
                  <th>平均字数</th>
                  <th>已批改</th>
                  <th>平均估算得分率</th>
                </tr>
              </thead>
              <tbody>
                {(stats?.byModule ?? []).map((m) => (
                  <tr key={m.module}>
                    <td>
                      <span className={`${styles.badge} ${styles.badgeAccent}`}>{m.module}</span>
                    </td>
                    <td className="num">{m.attempts}</td>
                    <td className="num">{m.uniqueQuestions}</td>
                    <td className="num">{m.avgMs ? formatDuration(m.avgMs) : '—'}</td>
                    <td className="num">{m.avgWords ? `${m.avgWords} 字` : '—'}</td>
                    <td className="num">{m.gradedCount}</td>
                    <td className="num">{fmtRate(m.avgScoreRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 历史作答记录列表 */}
        <section className={styles.card} aria-label="历史作答列表">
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
            </div>
          </div>

          {loading ? (
            <p className={styles.empty}>正在加载作答记录…</p>
          ) : attempts.length === 0 ? (
            <div className={styles.empty}>
              <p>还没有申论作答记录。</p>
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
                    <th>AI 批改概览</th>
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
