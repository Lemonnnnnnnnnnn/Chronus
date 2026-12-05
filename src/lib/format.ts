import type { LimitKind } from '../../shared/types'

/** 计时器显示：01:07 */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** 叙述里的时长：47 秒 / 1 分 12 秒 / 3 分钟 */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  return s % 60 ? `${m} 分 ${s % 60} 秒` : `${m} 分钟`
}

/** 用时对比：有本模块平均用时才比较，否则只报用时 */
export function paceText(timeMs: number, avgMs: number | null): string {
  if (avgMs == null) return `用时 ${formatDuration(timeMs)}`
  const diff = Math.round((timeMs - avgMs) / 1000)
  if (Math.abs(diff) < 2) return `用时 ${formatDuration(timeMs)}，与本模块平均持平`
  return `用时 ${formatDuration(timeMs)}，比本模块平均${diff > 0 ? '慢' : '快'} ${formatDuration(Math.abs(diff) * 1000)}`
}

/** 千分位计数：27,425 */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

/** 百分比；没有样本时是 — */
export function formatPercent(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : '—'
}

/** 日期：12-03；不是今年就带上年份 */
export function formatDate(ts: number, now: number = Date.now()): string {
  const d = new Date(ts)
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}-${md}`
}

/** 日期加时刻：12-03 14:20 */
export function formatDateTime(ts: number, now: number = Date.now()): string {
  const d = new Date(ts)
  return `${formatDate(ts, now)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 相对时间：刚刚 / 5 分钟前 / 3 小时前；再早就直接写日期时刻 */
export function formatAgo(ts: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 8 * 3_600_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return formatDateTime(ts, now)
}

/** 限时的说法：不限时 / 每题 60 秒 / 整组 15 分钟 */
export function limitText(limit: { kind: LimitKind; seconds: number | null }): string {
  if (limit.kind === 'none' || !limit.seconds) return '不限时'
  return `${limit.kind === 'per_question' ? '每题' : '整组'} ${formatDuration(limit.seconds * 1000)}`
}
