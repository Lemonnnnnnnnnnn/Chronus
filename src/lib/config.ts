import type { CreateSessionBody, LimitKind, QType, Session, SessionMode } from '../../shared/types'
import type { BankInfo } from '../../shared/types'
import { formatDuration } from './format'

/**
 * 首页的选题设置。存在本机浏览器存储里：下次打开还是上次的选法。
 * 这是界面状态，不进数据库、不参与同步。
 */
export interface SessionConfig {
  mode: SessionMode
  /** 定向练习选的模块；空数组表示还没选（单选） */
  modules: string[]
  /** 在选中的模块里再收窄；空数组表示该模块的全部大类（单选） */
  categories: string[]
  years: number[]
  regions: string[]
  /** 出哪些题型；空数组 = 不限。默认只出单选，多选/判断要点了才进 */
  qtypes: QType[]
  count: number
  limitKind: LimitKind
  /** 单题限时存秒数，整组限时也存秒数 */
  limitSeconds: number
}

export const COUNTS = [10, 15, 20, 30, 50]
export const PER_QUESTION_SECONDS = [45, 60, 90, 120, 180]
export const SESSION_SECONDS = [5, 10, 15, 20, 30, 45].map((m) => m * 60)
/** 自定义时长的范围：单题 10 秒到 1 小时，整组 1 分钟到 12 小时 */
export const LIMIT_RANGE: Record<LimitKind, [number, number]> = {
  none: [0, 0],
  per_question: [10, 3600],
  session: [60, 12 * 3600],
}

export const DEFAULT_CONFIG: SessionConfig = {
  mode: 'mixed',
  modules: [],
  categories: [],
  years: [],
  regions: [],
  qtypes: ['single'],
  count: 15,
  limitKind: 'none',
  limitSeconds: 60,
}

const QTYPES: QType[] = ['single', 'multi', 'judge']

const KEY = 'chronus.config'

/** 去掉题库里已经没有的模块、大类、年份、地区（题库更新后可能变） */
export function pruneConfig(c: SessionConfig, bank: BankInfo | null): SessionConfig {
  if (!bank) return c
  const modules = new Set(bank.modules.map((m) => m.module))
  const categories = new Set(bank.modules.filter((m) => c.modules.includes(m.module)).flatMap((m) => m.categories.map((x) => x.category)))
  const years = new Set(bank.years.map((y) => y.value))
  const regions = new Set(bank.regions.map((r) => r.value))
  return {
    ...c,
    modules: c.modules.filter((m) => modules.has(m)),
    categories: c.categories.filter((x) => categories.has(x)),
    years: c.years.filter((y) => years.has(y)),
    regions: c.regions.filter((r) => regions.has(r)),
    qtypes: c.qtypes.filter((t) => QTYPES.includes(t)),
  }
}

export function loadConfig(bank?: BankInfo | null): SessionConfig {
  const merged: SessionConfig = { ...DEFAULT_CONFIG }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SessionConfig> | null
    if (raw && typeof raw === 'object') {
      const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [])
      merged.mode = raw.mode === 'targeted' ? 'targeted' : 'mixed'
      merged.modules = strings(raw.modules)
      merged.categories = strings(raw.categories)
      merged.years = numbers(raw.years)
      merged.regions = strings(raw.regions)
      // 旧存储里没有 qtypes：按当前默认走（只出单选）
      merged.qtypes = Array.isArray(raw.qtypes) ? raw.qtypes.filter((x): x is QType => QTYPES.includes(x as QType)) : DEFAULT_CONFIG.qtypes
      merged.count = typeof raw.count === 'number' && raw.count >= 1 && raw.count <= 200 ? Math.round(raw.count) : DEFAULT_CONFIG.count
      merged.limitKind = raw.limitKind === 'per_question' || raw.limitKind === 'session' ? raw.limitKind : 'none'
      const [lo, hi] = LIMIT_RANGE[merged.limitKind === 'none' ? 'per_question' : merged.limitKind]
      merged.limitSeconds = typeof raw.limitSeconds === 'number' && raw.limitSeconds >= lo && raw.limitSeconds <= hi ? raw.limitSeconds : DEFAULT_CONFIG.limitSeconds
    }
  } catch {
    /* 存储读不出来就用默认值 */
  }
  return pruneConfig(merged, bank ?? null)
}

export function saveConfig(c: SessionConfig): SessionConfig {
  try {
    localStorage.setItem(KEY, JSON.stringify(c))
  } catch {
    /* 存不下就只在本次运行内生效 */
  }
  return c
}

/** 转成组卷接口的请求体 */
export function configBody(c: SessionConfig): CreateSessionBody {
  const scope: NonNullable<CreateSessionBody['scope']> = {}
  if (c.modules.length) scope.modules = c.modules
  if (c.categories.length) scope.categories = c.categories
  if (c.years.length) scope.years = c.years
  if (c.regions.length) scope.regions = c.regions
  if (c.qtypes.length) scope.qtypes = c.qtypes
  return {
    subject: 'xingce',
    mode: 'targeted',
    scope,
    count: c.count,
    limit: { kind: c.limitKind, seconds: c.limitKind === 'none' ? null : c.limitSeconds },
  }
}

/** 范围部分的查询串，用来问接口「这个范围里有多少题」 */
export function matchQuery(c: SessionConfig): string {
  const qs = new URLSearchParams()
  const add = (key: string, values: (string | number)[]) => values.forEach((v) => qs.append(key, String(v)))
  if (c.mode === 'targeted') {
    add('modules', c.modules)
    add('categories', c.categories)
  }
  add('years', c.years)
  add('regions', c.regions)
  add('qtypes', c.qtypes)
  return qs.toString()
}

/** 年份筛选的说法：2024–2026 或 2024；空数组由调用方自己决定怎么说（首页写成「年份不限」） */
export function yearsText(years: number[]): string {
  if (!years.length) return ''
  const sorted = [...years].sort((a, b) => a - b)
  return sorted.length > 1 ? `${sorted[0]}–${sorted[sorted.length - 1]}` : String(sorted[0])
}

function scopeText(scope: Session['scope'], mode: SessionMode): string {
  if (mode === 'mixed') return '混合练习'
  const parts = [scope.modules?.join('、') || (scope.categories?.length ? '定向练习' : '')]
  if (scope.categories?.length) parts.push(scope.categories.join('、'))
  return parts.filter(Boolean).join(' · ')
}

/** 筛选的说法：2024–2026 · 国考、江苏；没有筛选时是空串 */
export function describeFilters(years: number[], regions: string[]): string {
  return [yearsText(years), regions.join('、')].filter(Boolean).join(' · ')
}

/** 这组题是什么范围，带不带筛选；模拟卷直接显示卷名 */
export function describeScope(session: Pick<Session, 'mode' | 'scope'>): string {
  if (session.scope.paper) return session.scope.paper
  const source = session.scope.source === 'wrong' ? '错题本' : session.scope.source === 'starred' ? '收藏' : session.scope.source === 'book' ? '习题本' : ''
  return [
    source,
    scopeText(session.scope, session.mode),
    describeFilters(session.scope.years ?? [], session.scope.regions ?? []),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** 底栏里的一句话：混合 · 每题 60 秒 */
export function describeConfig(c: SessionConfig): string {
  const limit =
    c.limitKind === 'none'
      ? '不限时'
      : `${c.limitKind === 'per_question' ? '每题' : '整组'} ${formatDuration(c.limitSeconds * 1000)}`
  return [c.mode === 'mixed' ? '混合' : c.modules.join('、'), limit].filter(Boolean).join(' · ')
}
