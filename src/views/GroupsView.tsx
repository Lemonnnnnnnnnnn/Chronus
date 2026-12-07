import { useEffect, useRef, useState } from 'react'
import type { AttemptRecord, SessionDetail, SessionGroup, SessionPage } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import QuestionRow from '../components/QuestionRow'
import { api } from '../lib/api'
import { describeScope } from '../lib/config'
import { describeError } from '../lib/errors'
import { formatAgo, formatCount, formatPercent } from '../lib/format'
import { useStems } from '../lib/stems'
import listStyles from './GroupsView.module.css'

/** 一页多少组 */
const PAGE_SIZE = 20

/**
 * 题组记录：左栏是已结束练习的卡片（新的在前，有底色），右栏是选中那一组的作答明细。
 * 两栏铺满纸面：左边点选、右边看题，不用来回跳页。
 */
export default function GroupsView() {
  const [page, setPage] = useState<SessionPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 只认最后一次发出的请求的结果
  const seq = useRef(0)
  // 选中的题组：进来先选最新的一组，明细栏不用空着
  const [picked, setPicked] = useState<string | null>(null)
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const detailSeq = useRef(0)

  useEffect(() => {
    const my = ++seq.current
    setLoading(true)
    api.get<SessionPage>(`/api/sessions/done?limit=${PAGE_SIZE}`).then(
      (r) => {
        if (my !== seq.current) return
        setPage(r)
        setLoading(false)
        setPicked((cur) => cur ?? r.groups[0]?.session.id ?? null)
      },
      (err: unknown) => {
        if (my !== seq.current) return
        setError(describeError(err))
        setLoading(false)
      },
    )
  }, [])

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
      const r = await api.get<SessionPage>(`/api/sessions/done?limit=${PAGE_SIZE}&offset=${page.groups.length}`)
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
          {groups.length === 0 ? (
            <p className={listStyles.empty} role="status">
              {loading ? '正在加载…' : '还没有做过的题组。'}
            </p>
          ) : (
            <ul className={listStyles.cards}>
              {groups.map((g) => (
                <GroupCard key={g.session.id} group={g} active={g.session.id === picked} onPick={() => setPicked(g.session.id)} />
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
          {s.answered > 0 ? (
            <>
              {' '}
              · <span className="num">{rate}</span>
            </>
          ) : null}
        </span>
        <span className={listStyles.cardTime}>{formatAgo(s.endedAt ?? s.startedAt)}</span>
      </button>
    </li>
  )
}
