import { useEffect, useMemo, useState } from 'react'
import { Play, Search } from 'lucide-react'
import type { PaperInfo, SessionDetail } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './PapersView.module.css'

/** 整组限时的快捷档：模拟考试按考试时长来 */
const LIMITS = [
  { label: '不限时', kind: 'none' as const, seconds: null },
  { label: '120 分钟', kind: 'session' as const, seconds: 120 * 60 },
  { label: '150 分钟', kind: 'session' as const, seconds: 150 * 60 },
] as const

/** 整组限时的快捷档：模拟考试按考试时长来 */
const LIMIT_PRESETS = LIMITS.map((l, i) => ({ value: String(i), label: l.label }))

/** 整套练习：选一套真题，整卷按卷面顺序练 */
export default function PapersView() {
  const [, navigate] = useHashPath()
  const [papers, setPapers] = useState<PaperInfo[] | null>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(0)
  const [starting, setStarting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.get<{ papers: PaperInfo[] }>('/api/papers').then(
      (r) => setPapers(r.papers),
      (err: unknown) => setError(describeError(err)),
    )
  }, [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return papers ?? []
    return (papers ?? []).filter((p) => p.paper.toLowerCase().includes(q) || p.region.toLowerCase().includes(q))
  }, [papers, query])

  const years = useMemo(() => [...new Set(filtered.map((p) => p.year))], [filtered])

  const start = async (p: PaperInfo) => {
    if (starting !== null) return
    setStarting(p.paper)
    setError(null)
    const preset = LIMITS[limit]
    try {
      const d = await api.post<SessionDetail>('/api/sessions', {
        subject: 'xingce',
        mode: 'targeted',
        scope: { paper: p.paper },
        count: p.questions,
        limit: { kind: preset.kind, seconds: preset.seconds },
      })
      navigate(`/practice/${d.session.id}`)
    } catch (err) {
      setError(describeError(err))
      setStarting(null)
    }
  }

  return (
    <Sheet>
      <TopBar active="papers" />
      <main className={styles.page}>
        <div className={styles.head}>
          <div className={styles.headLeft}>
            <h1 className={styles.title}>整套练习</h1>
            <span className={`${styles.sub} num`}>{papers ? `共 ${formatCount(papers.length)} 套真题` : '正在加载…'}</span>
          </div>
          <Cells
            center
            min={84}
            label="限时"
            value={[String(limit)]}
            onChange={([v]) => setLimit(Number(v ?? 0))}
            options={LIMIT_PRESETS}
          />
        </div>

        <div className={styles.search}>
          <Search size={14} strokeWidth={1.75} aria-hidden />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="按卷名或地区搜索，如：国考、江苏、2024"
            aria-label="搜索真题"
            spellCheck={false}
          />
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {!papers ? (
          <p className={styles.empty} role="status">
            正在加载…
          </p>
        ) : filtered.length === 0 ? (
          <p className={styles.empty} role="status">
            {papers.length ? '没有匹配的卷子，换个关键词试试。' : '题库里还没有整套真题。'}
          </p>
        ) : (
          years.map((year) => {
            const group = filtered.filter((p) => p.year === year)
            return (
              <section key={year} className={styles.yearSection}>
                <h2 className={styles.yearHead}>
                  {year} 年<span className={styles.yearCount}> · {group.length} 套</span>
                </h2>
                <ul className={styles.paperList}>
                  {group.map((p) => (
                    <li key={p.paper} className={styles.paperRow}>
                      <span className={styles.paperName} title={p.paper}>
                        {p.paper}
                      </span>
                      <span className={styles.paperMeta}>
                        {p.region && <span>{p.region}</span>}
                        <span className="num">{p.questions} 题</span>
                      </span>
                      <button
                        type="button"
                        className={styles.startBtn}
                        disabled={starting !== null}
                        onClick={() => void start(p)}
                      >
                        <Play size={12} strokeWidth={1.75} aria-hidden />
                        {starting === p.paper ? '正在组卷…' : '开始'}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })
        )}
      </main>
    </Sheet>
  )
}
