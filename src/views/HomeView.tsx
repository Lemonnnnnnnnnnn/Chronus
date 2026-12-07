import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dices, Play, SlidersHorizontal } from 'lucide-react'
import type { LimitKind, QType } from '../../shared/types'
import type { AttemptRecord, BankInfo, Overview, Session, SessionDetail, SessionPage } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import Cells from '../components/Cells'
import QuestionRow from '../components/QuestionRow'
import { api } from '../lib/api'
import {
  COUNTS,
  LIMIT_RANGE,
  PER_QUESTION_SECONDS,
  SESSION_SECONDS,
  configBody,
  describeConfig,
  describeScope,
  loadConfig,
  matchQuery,
  pruneConfig,
  saveConfig,
  yearsText,
  type SessionConfig,
} from '../lib/config'
import { describeError } from '../lib/errors'
import { ALL, facet, shown } from '../lib/filters'
import { formatAgo, formatCount, formatPercent, limitText } from '../lib/format'
import { useHashPath } from '../lib/router'
import { useStems } from '../lib/stems'
import listStyles from '../components/QuestionList.module.css'
import styles from './HomeView.module.css'

/** 首页列几条最近作答的题 */
const RECENT = 8

/** 题型在界面上的说法 */
const QTYPE_LABEL: Record<QType, string> = { single: '单选', multi: '多选', judge: '判断' }

/** 接口报的数：范围内一共几题，其中练习池里没做过的几题、习题本里做过的几题 */
interface MatchInfo {
  count: number
  pool: { fresh: number; review: number }
}

// 首页数据的内存缓存：回到首页先把上次的数摆出来，后台刷新再覆盖，整页不从占位状态重新加载
let cachedBank: BankInfo | null = null
let cachedOverview: Overview | null = null
let cachedRecent: AttemptRecord[] | null = null
let cachedActive: Session[] | null = null
let cachedGroups: SessionPage | null = null
// 范围→可出题数的缓存，按查询串存；换题库才清
const matchCache = new Map<string, MatchInfo>()

export default function HomeView() {
  const [, navigate] = useHashPath()
  const [bank, setBank] = useState<BankInfo | null>(cachedBank)
  const [bankMissing, setBankMissing] = useState(false)
  const [overview, setOverview] = useState<Overview | null>(cachedOverview)
  const [recent, setRecent] = useState<AttemptRecord[] | null>(cachedRecent)
  const [recentError, setRecentError] = useState<string | null>(null)
  const [groups, setGroups] = useState<SessionPage | null>(cachedGroups)
  const [active, setActive] = useState<Session[]>(cachedActive ?? [])
  const [config, setConfig] = useState<SessionConfig>(() => loadConfig())
  // 上次问过的范围直接用旧数起：首帧就是数好的，不闪「正在数范围内的题」
  const [match, setMatch] = useState<MatchInfo | null>(() => matchCache.get(matchQuery(config)) ?? null)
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
        // 换了题库，所有范围的计数都过期了
        if (cachedBank && b && cachedBank.version !== b.version) matchCache.clear()
        cachedBank = b
        setBank(b)
        setBankMissing(!b)
        setConfig((c) => pruneConfig(c, b))
      },
      (err: unknown) => setError(describeError(err)),
    )
    api.get<{ attempts: AttemptRecord[] }>(`/api/attempts?limit=${RECENT}`).then(
      (r) => {
        cachedRecent = r.attempts
        setRecent(r.attempts)
      },
      (err: unknown) => setRecentError(describeError(err)),
    )
    api.get<SessionPage>('/api/sessions/done?limit=5').then(
      (r) => {
        cachedGroups = r
        setGroups(r)
      },
      () => {},
    )
    api.get<Overview>('/api/overview').then(
      (o) => {
        cachedOverview = o
        setOverview(o)
      },
      () => {},
    )
    api.get<{ sessions: Session[] }>('/api/sessions/active').then(
      (r) => {
        cachedActive = r.sessions
        setActive(r.sessions)
      },
      () => {},
    )
  }, [])

  // 范围内有多少题、其中练习池里还有几题能出。问过的范围直接用旧数，不等网络；
  // 稍等一下再发请求，免得连续点选时每个中间状态都发；只认最后一次的结果
  const matchSeq = useRef(0)
  useEffect(() => {
    if (!bank) return
    const seq = ++matchSeq.current
    const qs = matchQuery(config)
    const hit = matchCache.get(qs)
    if (hit) setMatch(hit)
    const t = window.setTimeout(() => {
      api.get<MatchInfo>(`/api/bank/match?${qs}`).then(
        (r) => {
          matchCache.set(qs, r)
          if (seq === matchSeq.current) setMatch(r)
        },
        () => {
          if (seq === matchSeq.current) setMatch(matchCache.get(qs) ?? null)
        },
      )
    }, 150)
    return () => window.clearTimeout(t)
  }, [config, bank])

  const update = (patch: Partial<SessionConfig>) =>
    setConfig((c) => saveConfig(pruneConfig({ ...c, ...patch }, bankRef.current)))

  /** 开一组题。count 传 1 就是随机一题：范围跟当前筛选走 */
  const start = async (count?: number) => {
    const b = bankRef.current
    const c = configRef.current
    if (busyRef.current || !b) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const d = await api.post<SessionDetail>('/api/sessions', configBody({ ...pruneConfig(c, b), count: count ?? c.count }))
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

  const moduleInfo = bank?.modules.filter((m) => config.modules.includes(m.module)) ?? []
  const categories = moduleInfo.flatMap((m) => m.categories)
  // 筛选摘要：三项各报各的状态，没选的就写「不限」，不用兜底文案
  const filterText = [
    config.qtypes.length ? config.qtypes.map((t) => QTYPE_LABEL[t]).join('、') : '题型不限',
    config.years.length ? yearsText(config.years) : '年份不限',
    config.regions.length ? config.regions.join('、') : '地区不限',
  ].join('、')
  // 练习池 = 没做过的题 + 收藏和错题本里做过的题。这个范围里一道都不剩时开不了新的练习
  const pool = match ? match.pool.fresh + match.pool.review : null
  const stems = useStems(recent?.map((a) => a.qid) ?? [])

  let readout: ReactNode
  if (bankMissing) readout = '题库还没装好'
  else if (pool === null) readout = '正在数范围内的题…'
  else if (pool === 0)
    readout = <span className={styles.readoutBad}>这个范围里的题都出完了：做过的题只有留在收藏、错题本里的才会再出</span>
  else
    readout = (
      <>
        <b className="num">{formatCount(match?.count ?? 0)}</b> 题在范围内
        {pool < (match?.count ?? 0) && (
          <>
            <span className={styles.readoutDot}>·</span>
            <span className={pool < config.count ? styles.readoutWarn : undefined}>
              还能出 <b className="num">{formatCount(pool)}</b> 题
            </span>
          </>
        )}
        <span className={styles.readoutDot}>·</span>
        {describeConfig(config)}
      </>
    )

  const today = overview?.today
  const total = overview?.total

  return (
    <Sheet className={styles.homeSheet}>
      <TopBar active="home" />

      <main className={styles.body}>
        <div className={styles.side}>
        <section className={styles.today + ' card'} aria-label="做题概况">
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

        {active.length > 0 && (
          <section className={styles.section + ' card'} aria-label="未完成的练习">
            <h2 className="label">未完成 · {active.length}</h2>
            <ul className={styles.resumeList}>
              {active.map((x) => (
                <li key={x.id}>
                  <button type="button" className={styles.resume} onClick={() => navigate(`/practice/${x.id}`)}>
                    <span>
                      <span className={styles.resumeTitle}>
                        {describeScope(x)}
                        <span className={styles.resumeMeta}>
                          {x.total} 题 · {limitText(x.limit)}
                        </span>
                      </span>
                      <span className={styles.resumeSub}>
                        {formatAgo(x.startedAt)}开始 · 已答 {x.answered} / {x.total}
                      </span>
                    </span>
                    <span className={styles.resumeGo}>继续 →</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className={styles.section + ' card'} aria-label="最近题组">
          <h2 className="label">最近题组</h2>
          {groups?.groups.length ? (
            <ul className={styles.resumeList}>
              {groups.groups.map((g) => (
                <li key={g.session.id}>
                  <button
                    type="button"
                    className={styles.resume}
                    title="回到这一组的第 1 题回看"
                    onClick={() => navigate(`/practice/${g.session.id}/1`)}
                  >
                    <span>
                      <span className={styles.resumeTitle}>{describeScope(g.session)}</span>
                      <span className={styles.resumeSub}>
                        {g.modules.length ? g.modules.join(' · ') : '混合练习'} · {g.session.total} 题 · 答对{' '}
                        <span className="num">{g.session.correct}</span>
                      </span>
                      <span className={styles.resumeSub}>{formatAgo(g.session.endedAt ?? g.session.startedAt)}</span>
                    </span>
                    <span className={styles.resumeGo}>回看 →</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.resumeSub}>{groups ? '还没有做过的题组' : '正在加载…'}</p>
          )}
          {groups?.groups.length ? (
            <a className={styles.recentAll} href="#/history/list?tab=groups">
              全部题组 →
            </a>
          ) : null}
        </section>
        <section className={styles.section + ' card'} aria-label="最近答题">
          <h2 className="label">最近答题</h2>
          {recentError ? <p role="alert">{recentError}</p> : recent?.length ? (
            <ul className={`${styles.recentList} ${listStyles.plainList}`}>
              {recent.map((a) => (
                <QuestionRow key={a.id} qid={a.qid} attempt={a} stem={stems.get(a.qid)} />
              ))}
            </ul>
          ) : <p className={styles.resumeSub}>{recent ? '还没有答题记录' : '正在加载…'}</p>}
          {recent?.length ? (
            <a className={styles.recentAll} href="#/history">
              全部作答记录 →
            </a>
          ) : null}
        </section>
        </div>

        <section className={`${styles.section} ${styles.main} card`} aria-label="出一组题">
          <h2 className="label">出一组题</h2>
          {bankMissing && (
            <p className={styles.notice} role="status">
              <span>这台设备上还没有题库。到「设置 → 同步」里填入访问令牌，题库会自动下载。</span>
              <a className={styles.noticeLink} href="#/settings">
                去设置 →
              </a>
            </p>
          )}

          <div className={styles.rows}>
            {bank && (
              <Row label="模块">
                <Cells
                  grid
                  min={170}
                  label="模块"
                  value={config.modules}
                  onChange={(next) => update({ modules: next })}
                  options={bank.modules.map((m) => ({ value: m.module, label: m.module, hint: formatCount(m.count) }))}
                />
              </Row>
            )}

            {bank && (
              <Row label="大类">
                {moduleInfo.length ? (
                  <Cells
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

            <div className={styles.pair}>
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

            <Row label="限时" horz>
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
            </div>

            {bank && (
              <Row label="筛选">
                <button
                  type="button"
                  className={styles.filterToggle}
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((o) => !o)}
                >
                  <span className={styles.filterMain}>
                    <SlidersHorizontal size={13} strokeWidth={1.75} aria-hidden />
                    <b>{filterText}</b>
                  </span>
                  <span className={styles.filterChevron}>{filtersOpen ? '收起' : '展开'}</span>
                </button>
                {filtersOpen && (
                  <div className={styles.filters}>
                    <div>
                      <span className={styles.filterLabel}>题型</span>
                      <Cells
                        multi
                        grid
                        min={84}
                        label="题型"
                        value={shown(config.qtypes)}
                        onChange={(next) => update({ qtypes: facet(config.qtypes)(next) as QType[] })}
                        options={[
                          { value: ALL, label: '不限' },
                          { value: 'single', label: '单选' },
                          { value: 'multi', label: '多选' },
                          { value: 'judge', label: '判断' },
                        ]}
                      />
                    </div>
                    <div>
                      <span className={styles.filterLabel}>年份</span>
                      <Cells
                        multi
                        grid
                        min={124}
                        label="年份"
                        value={shown(config.years.map(String))}
                        onChange={(next) => update({ years: facet(config.years.map(String))(next).map(Number) })}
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
                        value={shown(config.regions)}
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
            <p className={styles.rowNote}>
              想整套刷真题？去
              <a href="#/papers"> 整套练习 →</a>
            </p>
          </div>
        </section>
      </main>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <footer className={styles.actions}>
        <div className={styles.readout}>{readout}</div>
        <div className={styles.starts}>
          <button
            type="button"
            className="btn btn--lg"
            disabled={bankMissing || pool === 0 || busy}
            onClick={() => void start(1)}
          >
            <Dices size={15} strokeWidth={1.75} aria-hidden />
            随机一题
          </button>
          <button
            type="button"
            className="btn btn--primary btn--lg"
            disabled={bankMissing || pool === 0 || busy}
            onClick={() => void start()}
          >
            <Play size={15} strokeWidth={1.75} aria-hidden />
            开始练习
            <span className={styles.btnCount}>{config.count} 题</span>
            <kbd>⏎</kbd>
          </button>
        </div>
      </footer>
    </Sheet>
  )
}

function Row({ label, horz, children }: { label: string; horz?: boolean; children: ReactNode }) {
  return (
    <div className={horz ? styles.row + ' ' + styles.rowHorz : styles.row}>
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
