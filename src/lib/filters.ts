import { durationIds } from '../../shared/duration'

/** 格子里的「不限」 */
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

/** 列表页侧栏的筛选条件。空数组表示不限。
 *  题型（qtypes）已退役：多选、判断全系统默认不展示（shared/types 的 HIDDEN_QTYPES），
 *  服务器端统一过滤，这里不再有题型维度；旧深链里的 qtypes 参数直接忽略 */
export interface QuestionFilter {
  modules: string[]
  categories: string[]
  /** 手动标签：打了这些标签（任一）的题才算；空数组 = 不限 */
  tags: string[]
  /** 解题时长的档位，见 shared/duration.ts */
  durations: string[]
  results: string[]
  /** 题目出处的年份（作答记录页用）；空数组 = 不限 */
  years: number[]
  /** 题目出处的地区；空数组 = 不限 */
  regions: string[]
}

/** 筛选里的时长档位是否合法（从别处恢复时兜底用） */
export const isDurationId = (v: string): boolean => (durationIds as readonly string[]).includes(v)

/* —— 列表页的筛选 ↔ URL 查询串 ——
   三个列表页（错题本、收藏、作答记录）的筛选全部住在地址栏里：统计卡片层和明细列表层
   共用同一段查询串，参数名与接口一致。模块、大类是下钻维度：只在列表层的 URL 上，统计层永远不带。 */

/**
 * URL 查询串 → 筛选对象。缺的维度 = 不限（空数组）。
 * 深链里可能带来乱值：空串和「不限」的占位值丢掉，年份只留正整数，时长档位不在表里也丢掉，剩下的照单全收。
 * qtypes 参数（历史遗留）直接忽略：多选、判断全系统不展示，单选之外没有可筛的题型。
 */
export function filterFromQuery(qs: URLSearchParams): QuestionFilter {
  const list = (key: string): string[] => qs.getAll(key).filter((v) => v !== '' && v !== ALL)
  return {
    modules: list('modules'),
    categories: list('categories'),
    tags: list('tags'),
    durations: list('durations').filter(isDurationId),
    results: list('results'),
    years: list('years')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0),
    regions: list('regions'),
  }
}

/**
 * 筛选对象 → URL 查询串。空维度省略（= 不限）；顺序固定（模块、大类在前，其余按侧栏的顺序），
 * 同一个筛选永远序列化成同一个串：地址栏、请求串、缓存键才对得上。
 */
export function filterToQuery(f: QuestionFilter): string {
  const qs = new URLSearchParams()
  const add = (key: string, values: readonly (string | number)[]): void => {
    for (const v of values) qs.append(key, String(v))
  }
  add('modules', f.modules)
  add('categories', f.categories)
  add('tags', f.tags)
  add('durations', f.durations)
  add('results', f.results)
  add('years', f.years)
  add('regions', f.regions)
  return qs.toString()
}
