import type { DatabaseSync } from 'node:sqlite'
import { row, rows } from './db'
import type { AttemptResult, AttemptView, QType, Session, SessionDetail, SessionGroup, SessionPage, SessionQuestionMeta } from '../shared/types'

/** 会话与作答记录的读写。界面需要的数据形状在这里一次拼好，路由里只做参数校验和状态判断。 */

export interface SessionRow {
  id: string
  subject: string
  mode: string
  scope_json: string
  total: number
  limit_kind: string
  limit_seconds: number | null
  status: string
  started_at: number
  ended_at: number | null
  ephemeral: number
}

export interface QuestionInSession {
  qid: string
  seq: number
  module: string | null
  category: string | null
  qtype: string
  has_image: number
}

interface AttemptRow {
  qid: string
  seq: number
  module: string | null
  category: string | null
  qtype: string
  chosen: string | null
  answer: string
  result: string
  time_ms: number
  timed_out: number
  answered_at: number | null
}

export function toSession(db: DatabaseSync, r: SessionRow): Session {
  const p = row<{ answered: number; correct: number | null }>(
    db,
    `SELECT COUNT(*) AS answered, SUM(CASE WHEN result = 'correct' THEN 1 ELSE 0 END) AS correct
       FROM attempts WHERE session_id = ? AND deleted = 0`,
    r.id,
  )
  return {
    id: r.id,
    subject: r.subject as Session['subject'],
    mode: r.mode as Session['mode'],
    scope: JSON.parse(r.scope_json),
    total: r.total,
    limit: { kind: r.limit_kind as Session['limit']['kind'], seconds: r.limit_seconds },
    status: r.status as Session['status'],
    startedAt: r.started_at,
    endedAt: r.ended_at,
    answered: p?.answered ?? 0,
    correct: p?.correct ?? 0,
    ephemeral: !!r.ephemeral,
  }
}

export function getSession(db: DatabaseSync, id: string): SessionRow | null {
  return row<SessionRow>(db, 'SELECT * FROM sessions WHERE id = ? AND deleted = 0', id)
}

/** 没答完的会话。按科目隔离（默认行测）；题目清单跟着同步，绝大多数会话都能接着练 */
export function listActiveSessions(db: DatabaseSync, subject: 'xingce' | 'shenlun' = 'xingce'): Session[] {
  return rows<SessionRow>(
    db,
    `SELECT s.* FROM sessions s
       WHERE s.status = 'active' AND s.deleted = 0 AND s.ephemeral = 0 AND s.subject = ?
         AND EXISTS (SELECT 1 FROM session_questions q WHERE q.session_id = s.id)
       ORDER BY s.started_at DESC`,
    subject,
  ).map((r) => toSession(db, r))
}

/** 已结束的练习会话（题组），新的在前；按科目隔离（默认行测）；带着每组涉及的模块清单给列表展示，另有总数好翻页。
 *  scope 里的模块、大类用来收窄列表：题面清单或作答记录里有匹配的题就算这一组 */
export function listDoneSessions(
  db: DatabaseSync,
  limit: number,
  offset: number,
  scope?: { modules?: string[]; categories?: string[]; subject?: 'xingce' | 'shenlun' },
): SessionPage {
  const where: string[] = [
    `s.deleted = 0 AND s.status IN ('done', 'abandoned') AND s.ephemeral = 0 AND s.subject = ?
      AND EXISTS (SELECT 1 FROM attempts a WHERE a.session_id = s.id AND a.deleted = 0)`,
  ]
  const args: string[] = [scope?.subject ?? 'xingce']
  // 每组筛选各自内部是「或」，两组之间是「且」，和作答记录页的口径一致。
  // 同步来的会话没有题目清单，所以题面清单、作答记录两边任一命中就算
  for (const [column, values] of [
    ['module', scope?.modules],
    ['category', scope?.categories],
  ] as const) {
    if (!values?.length) continue
    const marks = values.map(() => '?').join(',')
    where.push(
      `(EXISTS (SELECT 1 FROM session_questions q WHERE q.session_id = s.id AND q.${column} IN (${marks}))
        OR EXISTS (SELECT 1 FROM attempts a2 WHERE a2.session_id = s.id AND a2.deleted = 0 AND a2.${column} IN (${marks})))`,
    )
    args.push(...values, ...values)
  }
  const whereSql = `WHERE ${where.join(' AND ')}`
  const total = row<{ n: number }>(db, `SELECT COUNT(*) AS n FROM sessions s ${whereSql}`, ...args)?.n ?? 0
  const sessions = rows<SessionRow>(
    db,
    `SELECT s.* FROM sessions s ${whereSql} ORDER BY COALESCE(s.ended_at, s.started_at) DESC, s.id DESC LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  ).map((s) => toSession(db, s))

  // 每组涉及的模块，按卷面顺序去重。一页一次查询带出来，避免每行再查一次
  const ids = sessions.map((s) => s.id)
  const modulesOf = new Map<string, string[]>()
  const collect = (list: { session_id: string; module: string }[]): void => {
    for (const r of list) {
      const acc = modulesOf.get(r.session_id) ?? []
      if (!acc.includes(r.module)) acc.push(r.module)
      modulesOf.set(r.session_id, acc)
    }
  }
  if (ids.length) {
    collect(rows(db, `SELECT session_id, module FROM session_questions WHERE session_id IN (${ids.map(() => '?').join(',')}) AND module IS NOT NULL ORDER BY seq`, ...ids))
  }
  // 别的设备创建的会话没有题目清单，模块从作答记录里来
  const missing = ids.filter((id) => !modulesOf.has(id))
  if (missing.length) {
    collect(rows(db, `SELECT session_id, module FROM attempts WHERE session_id IN (${missing.map(() => '?').join(',')}) AND module IS NOT NULL AND deleted = 0 ORDER BY seq`, ...missing))
  }
  // 题组耗时 = 组内各题作答用时之和，中途搁置、隔天再练的时间不计入
  const spentOf = new Map<string, number>()
  if (ids.length) {
    for (const r of rows<{ session_id: string; ms: number | null }>(
      db,
      `SELECT session_id, SUM(time_ms) AS ms FROM attempts WHERE session_id IN (${ids.map(() => '?').join(',')}) AND deleted = 0 GROUP BY session_id`,
      ...ids,
    )) {
      spentOf.set(r.session_id, r.ms ?? 0)
    }
  }
  return { groups: sessions.map((s) => ({ session: s, modules: modulesOf.get(s.id) ?? [], spentMs: spentOf.get(s.id) ?? 0 })), total }
}

export function questionsInSession(db: DatabaseSync, id: string): QuestionInSession[] {
  return rows<QuestionInSession>(
    db,
    `SELECT qid, seq, module, category, qtype, has_image FROM session_questions WHERE session_id = ? ORDER BY seq`,
    id,
  )
}

function toAttempt(a: AttemptRow): AttemptView {
  return {
    qid: a.qid,
    seq: a.seq,
    module: a.module ?? '',
    category: a.category ?? '',
    qtype: (a.qtype as QType) ?? 'single',
    chosen: a.chosen,
    answer: a.answer,
    result: a.result as AttemptResult,
    timeMs: a.time_ms,
    timedOut: !!a.timed_out,
    answeredAt: a.answered_at ?? 0,
  }
}

export function attemptsInSession(db: DatabaseSync, id: string): AttemptView[] {
  return rows<AttemptRow>(db, 'SELECT * FROM attempts WHERE session_id = ? AND deleted = 0 ORDER BY seq', id).map(
    toAttempt,
  )
}

export function sessionDetail(db: DatabaseSync, id: string): SessionDetail | null {
  const r = getSession(db, id)
  if (!r) return null
  const attempts = attemptsInSession(db, id)
  const byQid: Record<string, AttemptView> = {}
  for (const a of attempts) byQid[a.qid] = a

  // 题目清单不同步：在别的设备上创建的会话这里没有，能回看的只有作答记录里带着的那几道题
  const linked = questionsInSession(db, id)
  const questions: SessionQuestionMeta[] = linked.length
    ? linked.map((q) => ({
        qid: q.qid,
        seq: q.seq,
        module: q.module ?? '',
        category: q.category ?? '',
        qtype: (q.qtype as QType) ?? 'single',
        hasImage: !!q.has_image,
      }))
    : attempts.map((a) => ({ qid: a.qid, seq: a.seq, module: a.module, category: a.category, qtype: a.qtype, hasImage: false }))
  return { session: toSession(db, r), questions, attempts: byQid }
}

/** 没答完的会话中途结束算放弃；全部答完算完成 */
export function finishSession(db: DatabaseSync, r: SessionRow): void {
  const session = toSession(db, r)
  const status = session.answered >= r.total ? 'done' : 'abandoned'
  const now = Date.now()
  db.prepare('UPDATE sessions SET status = ?, ended_at = COALESCE(ended_at, ?), updated_at = ? WHERE id = ?').run(
    status,
    now,
    now,
    r.id,
  )
}
