import { useEffect, useRef, useState } from 'react'
import type { AttemptRecord, BankInfo, SessionDetail, SessionGroup, SessionPage } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import QuestionRow from '../components/QuestionRow'
import Cells from '../components/Cells'
import { api } from '../lib/api'
import { describeScope } from '../lib/config'
import { describeError } from '../lib/errors'
import { ALL } from '../lib/filters'
import { formatAgo, formatCount, formatDuration, formatPercent } from '../lib/format'
import { useStems } from '../lib/stems'
import { parseRoute, useHashPath } from '../lib/router'
import listStyles from './GroupsView.module.css'

/** 一页多少组 */
const PAGE_SIZE = 20

/**
 * 题组记录：左栏是已结束练习的卡片（新的在前，有底色），右栏是选中那一组的作答明细。
 * 两栏铺满纸面：左边点选、右边看题，不用来回跳页。
 * 选中的组走地址（#/groups/<会话 id>）：刷新、后退、分享链接都记得。
 */
export default function GroupsView() {
  const [path, navigate] = useHashPath()
  const route = parseRoute(path)
  const routePicked = route.name === 'groups' ? route.picked ?? null : null
  const [page, setPage] = useState<SessionPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 左栏的筛选：模块、大类各单选一个收窄题组列表。空数组 = 不限；只在内存里，重启回到不限
  const [mods, setMods] = useState<string[]>([])
  const [cats, setCats] = useState<string[]>([])
  const [bank, setBank] = useState<BankInfo | null>(null)
  // 只认最后一次发出的请求的结果
  const seq = useRef(0)
  // 选中的题组优先用地址里的 id；地址没有时（刚进页面）自动选最新一组，明细栏不用空着。
  // 地址里的 id 不在列表里（被筛掉、在后面几页）也照常拉明细，右栏有内容，卡片没高亮而已
  const [autoPicked, setAutoPicked] = useState<string | null>(null)
  const picked = routePicked ?? autoPicked
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const detailSeq = useRef(0)

  useEffect(() => {
    api.get<{ banks: Record<string, BankInfo> }>('/api/bank').then((r) => setBank(r.banks.xingce ?? null), () => {})
  }, [])

  /** 题组列表的查询串：筛选参数加分页 */
  const listQuery = (limit: number, offset: number): string => {
    const qs = new URLSearchParams()
    mods.forEach((m) => qs.append('modules', m))
    cats.forEach((c) => qs.append('categories', c))
    qs.set('limit', String(limit))
    qs.set('offset', String(offset))
    return qs.toString()
  }

  // 依赖筛选的串而不是数组：换模块重设大类时数组引用变了但筛选没变，不该多发请求
  const scopeKey = `${mods.join('\n')}|${cats.join('\n')}`
  useEffect(() => {
    const my = ++seq.current
    setLoading(true)
    api.get<SessionPage>(`/api/sessions/done?${listQuery(PAGE_SIZE, 0)}`).then(
      (r) => {
        if (my !== seq.current) return
        setPage(r)
        setLoading(false)
        // 地址里没有 id 时落位到最新一组；自动选中的组被筛掉了也改选第一组，明细栏继续有内容
        setAutoPicked((cur) => (cur && r.groups.some((g) => g.session.id === cur) ? cur : r.groups[0]?.session.id ?? null))
      },
      (err: unknown) => {
        if (my !== seq.current) return
        setError(describeError(err))
        setLoading(false)
      },
    )
    // listQuery 每次渲染重建，靠 scopeKey 挡住多余请求
  }, [scopeKey])

  /** 模块单选：「不限」清空两个筛选；换模块时大类若不属于新模块也一并清掉 */
  const pickModule = (v: string): void => {
    if (v === ALL) {
      setMods([])
      setCats([])
      return
    }
    setMods([v])
    const allowed = new Set(bank?.modules.find((m) => m.module === v)?.categories.map((c) => c.category) ?? [])
    setCats((cur) => (cur.length && allowed.has(cur[0]) ? cur : []))
  }
  const categories = bank?.modules.find((m) => mods.includes(m.module))?.categories ?? []

  // 选中哪组就拉哪组的明细
  useEffect(() => {
    if (!picked) {
      setDetail(null)
      return
    }
    const my = ++detailSeq.current
    api.get<SessionDetail>(`/api/sessions/${encodeURIComponent(picked)}`).then(
      (r) => {
        if (my === detailSeq.current) setDetail(r)
      },
      (err: unknown) => {
        if (my === detailSeq.current) setDetailError(describeError(err))
      },
    )
  }, [picked])

  const more = async (): Promise<void> => {
    if (!page || loading) return
    const my = ++seq.current
    setLoading(true)
    try {
      const r = await api.get<SessionPage>(`/api/sessions/done?${listQuery(PAGE_SIZE, page.groups.length)}`)
      if (my !== seq.current) return
      setPage({ groups: [...page.groups, ...r.groups], total: r.total })
    } catch (err) {
      if (my === seq.current) setError(describeError(err))
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }

  const groups = page?.groups ?? []
  const left = page ? page.total - groups.length : 0

  // 明细栏的行要 AttemptRecord 形状：会话详情里的题按卷面顺序排，作答记录按题 id 索引
  const rows: AttemptRecord[] = (detail?.questions ?? []).map((q, i) => {
    const a = detail?.attempts[q.qid]
    return {
      id: a ? `${picked}:${q.qid}` : '',
      qid: q.qid,
      sessionId: picked ?? '',
      position: i + 1,
      seq: q.seq,
      module: q.module,
      category: q.category,
      qtype: q.qtype,
      result: a?.result ?? ('subjective' as AttemptRecord['result']),
      timeMs: a?.timeMs ?? 0,
      timedOut: a?.timedOut ?? false,
      answeredAt: a?.answeredAt ?? 0,
    }
  })
  const stems = useStems(rows.map((r) => r.qid))

  return (
    <Sheet>
      <TopBar active="history" />
      <div className={listStyles.layout}>
        <section className={listStyles.pane} aria-label="题组列表">
          <div className={listStyles.head}>
            <h1 className={listStyles.title}>题组记录</h1>
            <span className={`${listStyles.sub} num`}>{page ? `共 ${formatCount(page.total)} 组` : '正在加载…'}</span>
          </div>
          {error && (
            <p className={listStyles.error} role="alert">
              {error}
            </p>
          )}
          <div className={listStyles.filters}>
            <div>
              <span className={listStyles.filtersLabel}>模块</span>
              {bank && (
                <Cells
                  grid
                  min={104}
                  label="模块"
                  value={mods.length ? mods : [ALL]}
                  onChange={(next) => pickModule(next[0] ?? ALL)}
                  options={[{ value: ALL, label: '不限' }, ...bank.modules.map((m) => ({ value: m.module, label: m.module, hint: formatCount(m.count) }))]}
                />
              )}
            </div>
            <div>
              <span className={listStyles.filtersLabel}>大类</span>
              <Cells
                grid
                min={104}
                label="大类"
                value={cats.length ? cats : [ALL]}
                onChange={(next) => setCats(next[0] && next[0] !== ALL ? [next[0]] : [])}
                options={[{ value: ALL, label: '不限' }, ...categories.map((c) => ({ value: c.category, label: c.category }))]}
              />
            </div>
          </div>
          {groups.length === 0 ? (
            <p className={listStyles.empty} role="status">
              {loading ? '正在加载…' : mods.length || cats.length ? '这个范围里没有题组。' : '还没有做过的题组。'}
            </p>
          ) : (
            <ul className={listStyles.cards}>
              {groups.map((g) => (
                <GroupCard
                  key={g.session.id}
                  group={g}
                  active={g.session.id === picked}
                  onPick={() => navigate(`/groups/${g.session.id}`)}
                />
              ))}
            </ul>
          )}
          {left > 0 && (
            <div className={listStyles.more}>
              <button type="button" className="btn" disabled={loading} onClick={() => void more()}>
                {loading ? '正在加载…' : `加载更多（还有 ${formatCount(left)} 组）`}
              </button>
            </div>
          )}
        </section>

        <section className={listStyles.pane} aria-label="这一组的作答">
          {!detail || !picked ? (
            <p className={listStyles.empty} role="status">
              {picked ? '正在加载…' : '左边选一组，这里看它的作答。'}
            </p>
          ) : (
            <>
              <div className={listStyles.detailHead}>
                <span className={listStyles.detailTitle}>{describeScope(detail.session) || '混合练习'}</span>
                <span className={listStyles.detailMeta}>
                  {formatAgo(detail.session.endedAt ?? detail.session.startedAt)} · 答对{' '}
                  <span className="num">{detail.session.correct}</span> / {detail.session.answered} · 正确率{' '}
                  <span className="num">{formatPercent(detail.session.correct, detail.session.answered)}</span>
                </span>
                <a className={listStyles.detailGo} href={`#/practice/${picked}/1`}>
                  进入回看 →
                </a>
              </div>
              {detailError && (
                <p className={listStyles.error} role="alert">
                  {detailError}
                </p>
              )}
              {rows.length === 0 ? (
                <p className={listStyles.empty} role="status">
                  这一组没有可回看的题。
                </p>
              ) : (
                <ul className={listStyles.rows}>
                  {rows.map((r) => {
                    const a = detail.attempts[r.qid]
                    return (
                      <QuestionRow
                        key={r.qid}
                        qid={r.qid}
                        attempt={a ? { ...r, result: a.result } : null}
                        stem={stems.get(r.qid)}
                        showResult
                        badge={a ? undefined : '未答'}
                      />
                    )
                  })}
                </ul>
              )}
            </>
          )}
        </section>
      </div>
    </Sheet>
  )
}

function GroupCard({ group, active, onPick }: { group: SessionGroup; active: boolean; onPick: () => void }) {
  const s = group.session
  const rate = formatPercent(s.correct, s.answered)
  return (
    <li>
      <button type="button" className={active ? `${listStyles.card} ${listStyles.cardOn}` : listStyles.card} aria-pressed={active} onClick={onPick}>
        <span className={listStyles.cardTitle}>{describeScope(s) || group.modules.slice(0, 3).join(' · ') || '混合练习'}</span>
        <span className={listStyles.cardMeta}>
          {s.total} 题 · 答对 <span className="num">{s.correct}</span>
          {s.answered > 0 && (
            <>
              {' '}
              · 平均 {formatDuration(Math.round(group.spentMs / s.answered))}
              {' '}
              · <span className="num">{rate}</span>
            </>
          )}
        </span>
        <span className={listStyles.cardTime}>{formatAgo(s.endedAt ?? s.startedAt)}</span>
      </button>
    </li>
  )
}
