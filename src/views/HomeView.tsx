import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LimitKind } from '../../shared/types'
import type { BankInfo, Overview, Session, SessionDetail } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import { api } from '../lib/api'
import {
  COUNTS,
  LIMIT_RANGE,
  PER_QUESTION_SECONDS,
  SESSION_SECONDS,
  configBody,
  describeConfig,
  describeFilters,
  describeScope,
  loadConfig,
  matchQuery,
  pruneConfig,
  saveConfig,
  type SessionConfig,
} from '../lib/config'
import { describeError } from '../lib/errors'
import { formatAgo, formatCount, formatPercent, limitText } from '../lib/format'
import { useHashPath } from '../lib/router'
import styles from './HomeView.module.css'

/** 年份、地区格子里的「不限」 */
const ALL = 'all'

const MODES = [
  { value: 'mixed', label: '混合练习', desc: '各模块的题混在一起，比例和题库一致' },
  { value: 'targeted', label: '定向练习', desc: '只练选定的模块，可以再收窄到大类' },
] as const

/**
 * 格子里的「不限」是选中状态的另一种写法（实际值是空数组）：
 *   没选任何一项时显示「不限」亮着；这时点具体的一项，就把「不限」换成它；
 *   已经选了东西时点「不限」，等于清空。
 */
function facet(current: string[]): (next: string[]) => string[] {
  return (next) => (current.length ? (next.includes(ALL) ? [] : next) : next.filter((x) => x !== ALL))
}

export default function HomeView() {
  const [, navigate] = useHashPath()
  const [bank, setBank] = useState<BankInfo | null>(null)
  const [bankMissing, setBankMissing] = useState(false)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [active, setActive] = useState<Session[]>([])
  const [config, setConfig] = useState<SessionConfig>(() => loadConfig())
  const [match, setMatch] = useState<number | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const bankRef = useRef<BankInfo | null>(null)
  bankRef.current = bank
  const configRef = useRef(config)
  configRef.current = config

  useEffect(() => {
    api.get<{ banks: Record<string, BankInfo> }>('/api/bank').then(
      (r) => {
        const b = r.banks.xingce ?? null
        setBank(b)
        setBankMissing(!b)
        setConfig((c) => pruneConfig(c, b))
      },
      (err: unknown) => setError(describeError(err)),
    )
    api.get<Overview>('/api/overview').then(setOverview, () => {})
    api.get<{ sessions: Session[] }>('/api/sessions/active').then((r) => setActive(r.sessions), () => {})
  }, [])

  // 范围内有多少题可出。稍等一下再问，免得连续点选时每个中间状态都发请求；只认最后一次的结果
  const matchSeq = useRef(0)
  useEffect(() => {
    if (!bank) return
    const seq = ++matchSeq.current
    const t = window.setTimeout(() => {
      api.get<{ count: number }>(`/api/bank/match?${matchQuery(config)}`).then(
        (r) => {
          if (seq === matchSeq.current) setMatch(r.count)
        },
        () => {
          if (seq === matchSeq.current) setMatch(null)
        },
      )
    }, 150)
    return () => window.clearTimeout(t)
  }, [config, bank])

  const update = (patch: Partial<SessionConfig>) =>
    setConfig((c) => saveConfig(pruneConfig({ ...c, ...patch }, bankRef.current)))

  const start = async () => {
    const b = bankRef.current
    const c = configRef.current
    if (busyRef.current || !b || (c.mode === 'targeted' && !c.modules.length)) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const d = await api.post<SessionDetail>('/api/sessions', configBody(pruneConfig(c, b)))
      navigate(`/practice/${d.session.id}`)
    } catch (err) {
      setError(describeError(err))
      busyRef.current = false
      setBusy(false)
    }
  }
  const startRef = useRef(start)
  startRef.current = start

  // 回车开始。焦点在输入框、链接上时不抢：回车是给它们的
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (e.target instanceof HTMLElement && e.target.closest('a, input, textarea, select')) return
      e.preventDefault()
      void startRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const targeted = config.mode === 'targeted'
  const moduleInfo = bank?.modules.filter((m) => config.modules.includes(m.module)) ?? []
  const categories = moduleInfo.flatMap((m) => m.categories)
  const yearsShown = config.years.map(String)
  const filterText = describeFilters(config.years, config.regions)
  const needModule = targeted && !config.modules.length

  let readout: ReactNode
  if (bankMissing) readout = '题库还没装好'
  else if (needModule) readout = '先选至少一个模块'
  else if (match === 0) readout = <span className={styles.readoutBad}>这个范围里没有可出的题</span>
  else
    readout = (
      <>
        <b className="num">{match == null ? '…' : formatCount(match)}</b> 题在范围内
        <span className={styles.readoutDot}>·</span>
        {describeConfig(config)}
      </>
    )

  const today = overview?.today
  const total = overview?.total

  return (
    <Sheet>
      <TopBar active="home" />

      <main className={styles.body}>
        <section className={styles.today} aria-label="做题概况">
          <div>
            <p className="label">今天</p>
            <p className={styles.todayLine}>
              <span className={`${styles.todayNum} num`}>{today?.answered ?? 0}</span>
              <span className={styles.todayText}>
                题已答
                {today && today.answered > 0 && (
                  <>
                    {' '}
                    · 答对 <b className="num">{today.correct}</b>（
                    <span className="num">{formatPercent(today.correct, today.answered)}</span>）
                  </>
                )}
              </span>
            </p>
          </div>
          <dl className={styles.todaySide}>
            <div>
              <dt>累计</dt>
              <dd className="num">
                {total ? `${formatCount(total.answered)} 题 · ${formatPercent(total.correct, total.answered)}` : '…'}
              </dd>
            </div>
            <div>
              <dt>连续</dt>
              <dd className="num">{overview ? (overview.streak ? `${overview.streak} 天` : '—') : '…'}</dd>
            </div>
          </dl>
        </section>

        <section className={styles.section} aria-label="出一组题">
          <h2 className="label">出一组题</h2>
          {bankMissing && (
            <p className={styles.notice} role="status">
              <span>这台设备上还没有题库。到「设置 → 同步」里填入访问令牌，题库会自动下载。</span>
              <a className={styles.noticeLink} href="#/settings">
                去设置 →
              </a>
            </p>
          )}
          <div className={styles.modes} role="radiogroup" aria-label="练习方式">
            {MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={config.mode === m.value}
                className={`${styles.mode} ${config.mode === m.value ? styles.modeOn : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => update({ mode: m.value })}
              >
                <span className={styles.modeName}>{m.label}</span>
                <span className={styles.modeDesc}>{m.desc}</span>
              </button>
            ))}
          </div>

          <div className={styles.rows}>
            {targeted && bank && (
              <Row label="模块">
                <Cells
                  multi
                  grid
                  min={170}
                  label="模块"
                  value={config.modules}
                  onChange={(next) => update({ modules: next })}
                  options={bank.modules.map((m) => ({ value: m.module, label: m.module, hint: formatCount(m.count) }))}
                />
              </Row>
            )}

            {targeted && bank && (
              <Row label="大类">
                {moduleInfo.length ? (
                  <Cells
                    multi
                    grid
                    min={124}
                    label="大类"
                    value={config.categories}
                    onChange={(next) => update({ categories: next })}
                    options={categories.map((c) => ({ value: c.category, label: c.category, hint: formatCount(c.count) }))}
                  />
                ) : (
                  <p className={styles.rowNote}>先在上面选模块，再按大类收窄；不选就是该模块的全部</p>
                )}
              </Row>
            )}

            <Row label="题量">
              <Cells
                center
                min={72}
                label="题量"
                value={[String(config.count)]}
                onChange={([n]) => update({ count: Number(n) })}
                options={COUNTS.map((n) => ({ value: String(n), label: `${n} 题` }))}
              />
            </Row>

            <Row label="限时">
              <Cells
                min={96}
                label="限时方式"
                value={[config.limitKind]}
                onChange={([kind]) => update({ limitKind: kind ?? 'none' })}
                options={[
                  { value: 'none', label: '不限时' },
                  { value: 'per_question', label: '每题限时' },
                  { value: 'session', label: '整组限时' },
                ]}
              />
              {config.limitKind !== 'none' && (
                <DurationCells
                  kind={config.limitKind}
                  seconds={config.limitSeconds}
                  onChange={(seconds) => update({ limitSeconds: seconds })}
                />
              )}
            </Row>

            <Row label="出题">
              <Cells
                min={150}
                label="出题顺序"
                value={[config.preferUnseen ? 'new' : 'random']}
                onChange={([v]) => update({ preferUnseen: v !== 'random' })}
                options={[
                  { value: 'new', label: '优先没做过的题' },
                  { value: 'random', label: '完全随机' },
                ]}
              />
            </Row>
            {bank && (
              <Row label="筛选">
                <button
                  type="button"
                  className={styles.filterToggle}
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((o) => !o)}
                >
                  <span>{filterText ? <b>{filterText}</b> : '年份、地区不限'}</span>
                  <span className={styles.filterChevron}>{filtersOpen ? '收起' : '展开'}</span>
                </button>
                {filtersOpen && (
                  <div className={styles.filters}>
                    <div>
                      <span className={styles.filterLabel}>年份</span>
                      <Cells
                        multi
                        grid
                        min={124}
                        label="年份"
                        value={yearsShown.length ? yearsShown : [ALL]}
                        onChange={(next) => update({ years: facet(yearsShown)(next).map(Number) })}
                        options={[
                          { value: ALL, label: '不限' },
                          ...bank.years.map((y) => ({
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
                        value={config.regions.length ? config.regions : [ALL]}
                        onChange={(next) => update({ regions: facet(config.regions)(next) })}
                        options={[
                          { value: ALL, label: '不限' },
                          ...bank.regions.map((r) => ({ value: r.value, label: r.value, hint: formatCount(r.count) })),
                        ]}
                      />
                    </div>
                  </div>
                )}
              </Row>
            )}
          </div>
        </section>

        {active.length > 0 && (
          <section className={styles.section} aria-label="未完成的练习">
            <h2 className="label">未完成 · {active.length}</h2>
            <ul className={styles.resumeList}>
              {active.map((s) => (
                <li key={s.id}>
                  <button type="button" className={styles.resume} onClick={() => navigate(`/practice/${s.id}`)}>
                    <span>
                      <span className={styles.resumeTitle}>
                        {describeScope(s)}
                        <span className={styles.resumeMeta}>
                          {s.total} 题 · {limitText(s.limit)}
                        </span>
                      </span>
                      <span className={styles.resumeSub}>
                        {formatAgo(s.startedAt)}开始 · 已答 {s.answered} / {s.total}
                      </span>
                    </span>
                    <span className={styles.resumeGo}>继续 →</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <footer className={styles.actions}>
        <div className={styles.readout}>{readout}</div>
        <button
          type="button"
          className="btn btn--primary btn--lg"
          disabled={bankMissing || needModule || match === 0 || busy}
          onClick={() => void start()}
        >
          开始练习
          <span className={styles.btnCount}>{config.count} 题</span>
          <kbd>⏎</kbd>
        </button>
      </footer>
    </Sheet>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <div className={styles.rowBody}>{children}</div>
    </div>
  )
}

/** 限时时长：几个常用的时长格子，最后一个格子里可以自己填 */
function DurationCells({
  kind,
  seconds,
  onChange,
}: {
  kind: LimitKind
  seconds: number
  onChange: (seconds: number) => void
}) {
  const perQuestion = kind === 'per_question'
  const presets = perQuestion ? PER_QUESTION_SECONDS : SESSION_SECONDS
  const unit = perQuestion ? '秒' : '分钟'
  const [min, max] = LIMIT_RANGE[kind]
  const [text, setText] = useState('')
  // 换了一种限时方式，自定义框里填的数单位就变了，清掉
  useEffect(() => setText(''), [kind])

  const toUnit = (s: number) => (perQuestion ? s : s / 60)
  const custom = !presets.includes(seconds)
  const valid = (raw: string) => {
    const n = Number(raw)
    return raw !== '' && Number.isInteger(n) && n >= toUnit(min) && n <= toUnit(max)
  }

  return (
    <div className={`cells ${styles.durations}`} role="radiogroup" aria-label="限时时长">
      {presets.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={seconds === s}
          className={`cell${seconds === s ? ' cellOn' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange(s)}
        >
          {toUnit(s)} <span className={styles.unit}>{unit}</span>
        </button>
      ))}
      <label className={`cell ${styles.cellInput}${custom ? ' cellOn' : ''}`}>
        <input
          className={`${styles.input} num`}
          type="number"
          inputMode="numeric"
          placeholder="自定义"
          aria-label={`自定义时长（${unit}）`}
          value={text || (custom ? String(toUnit(seconds)) : '')}
          onChange={(e) => {
            setText(e.target.value)
            if (valid(e.target.value)) onChange(perQuestion ? Number(e.target.value) : Number(e.target.value) * 60)
          }}
          onBlur={() => {
            // 填了一半或者填得不对，就不算
            if (!valid(text)) setText('')
          }}
        />
        <span className={styles.unit}>{unit}</span>
      </label>
    </div>
  )
}
