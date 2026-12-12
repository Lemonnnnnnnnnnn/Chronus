import { useEffect, useState } from 'react'
import { ArrowLeft, History } from 'lucide-react'
import type { ShenlunStats } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatDuration } from '../lib/format'
import styles from './ShenlunHistoryView.module.css'

/**
 * 申论统计页（申论专属统计视图）：
 * - 总览指标卡（累计作答、独立题数、平均用时、平均字数、AI 批改数与平均估算得分率）
 * - 按五大题型汇总表
 */
export default function ShenlunStatsView() {
  const [stats, setStats] = useState<ShenlunStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    api.get<ShenlunStats>('/api/shenlun/stats').then(
      (res) => {
        if (cancelled) return
        setStats(res)
        setLoading(false)
      },
      (err: unknown) => {
        if (cancelled) return
        setError(describeError(err))
        setLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  const fmtRate = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`)

  return (
    <Sheet>
      <TopBar active="stats" subject="shenlun" />
      <main className={styles.page}>
        <div className={styles.header}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <a className="btn btn--sm" href="#/shenlun">
              <ArrowLeft size={13} strokeWidth={1.75} aria-hidden />
              <span>返回练习</span>
            </a>
            <h1 className={styles.title}>申论统计</h1>
            {stats && (
              <span className={`${styles.sub} num`}>
                累计作答 {stats.totalAttempts} 次 · {stats.uniqueQuestions} 题
              </span>
            )}
          </div>
          <a className="btn btn--sm" href="#/shenlun/history">
            <History size={13} strokeWidth={1.75} aria-hidden />
            <span>查看作答记录</span>
          </a>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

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
            <span className={`${styles.kpiValue} num`}>{stats?.avgMs ? formatDuration(stats.avgMs) : '—'}</span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">平均字数</span>
            <span className={`${styles.kpiValue} num`}>{stats?.avgWords ? `${stats.avgWords} 字` : '—'}</span>
          </div>
          <div className={styles.kpiCell}>
            <span className="label">AI 已批改 / 估算得分率</span>
            <span className={`${styles.kpiValue} ${styles.kpiAccent} num`}>
              {stats?.gradedCount ?? 0} 次 · {fmtRate(stats?.avgScoreRate ?? null)}
            </span>
          </div>
        </section>

        <section className={styles.card} aria-label="五大题型汇总">
          <div className={styles.cardHead}>
            <span className="label">按五大题型汇总</span>
          </div>
          {loading ? (
            <p className={styles.empty}>正在加载统计…</p>
          ) : (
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
          )}
        </section>
      </main>
    </Sheet>
  )
}
