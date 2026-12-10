import { useCallback, useSyncExternalStore } from 'react'
import { durationIds } from '../../shared/duration'

/** 筛选格子里的「不限」 */
export const ALL = 'all'

/**
 * 格子里的「不限」是选中状态的另一种写法（实际值是空数组）：
 *   没选任何一项时显示「不限」亮着；这时点具体的一项，就把「不限」换成它；
 *   已经选了东西时点「不限」，等于清空。
 */
export function facet(current: string[]): (next: string[]) => string[] {
  return (next) => (current.length ? (next.includes(ALL) ? [] : next) : next.filter((x) => x !== ALL))
}

/** 格子组件里该高亮哪些：没选任何一项时亮着「不限」 */
export const shown = (current: string[]): string[] => (current.length ? current : [ALL])

/** 列表页侧栏的筛选条件。空数组表示不限 */
export interface QuestionFilter {
  modules: string[]
  categories: string[]
  /** 手动标签：打了这些标签（任一）的题才算；空数组 = 不限 */
  tags: string[]
  /** 出哪些题型；空数组 = 不限。错题本、收藏的内存筛选默认只看单选（EMPTY_FILTER）；作答记录的默认不限，随 URL 走 */
  qtypes: string[]
  /** 解题时长的档位，见 shared/duration.ts */
  durations: string[]
  results: string[]
  /** 题目出处的年份（作答记录页用）；空数组 = 不限 */
  years: number[]
  /** 题目出处的地区；空数组 = 不限 */
  regions: string[]
}

export const EMPTY_FILTER: QuestionFilter = { modules: [], categories: [], tags: [], qtypes: ['single'], durations: [], results: [], years: [], regions: [] }

/**
 * 侧栏筛选的缓存：应用运行期间记得每个页面（wrong / starred / history）筛过什么——
 * 点进一道题的详情、返回来还是上次的样子。本质是临时缓存，不落盘：重启应用回到默认。
 * 模块、大类不归这里管：它们由列表页的路由带着走。
 */
const saved = new Map<string, QuestionFilter>()
const listeners = new Set<() => void>()

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** 读出来的条目补上缺的字段：加 qtypes 之前存的缓存里没有它。写入时补齐，读取才一直是同一个引用 */
const withDefaults = (f: QuestionFilter | undefined): QuestionFilter => ({ ...EMPTY_FILTER, ...f, qtypes: f?.qtypes ?? EMPTY_FILTER.qtypes })

export function useFilter(page: string): [QuestionFilter, (next: QuestionFilter | ((cur: QuestionFilter) => QuestionFilter)) => void] {
  const filter = useSyncExternalStore(
    subscribe,
    () => saved.get(page) ?? EMPTY_FILTER,
    () => saved.get(page) ?? EMPTY_FILTER,
  )
  const set = useCallback((next: QuestionFilter | ((cur: QuestionFilter) => QuestionFilter)) => {
    const value = typeof next === 'function' ? next(withDefaults(saved.get(page))) : withDefaults(next)
    saved.set(page, value)
    for (const l of listeners) l()
  }, [])
  return [filter, set]
}

/** 筛选里的时长档位是否合法（从别处恢复时兜底用） */
export const isDurationId = (v: string): boolean => (durationIds as readonly string[]).includes(v)
