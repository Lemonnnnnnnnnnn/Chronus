/**
 * 列表按模块和大类分组展示。组内保持原来的排序（最近作答在前），
 * 模块按题库的固定顺序排，大类按题数从多到少。
 */
export interface CategoryGroup<T> {
  category: string
  items: T[]
}

export interface ModuleGroup<T> {
  module: string
  total: number
  /** 只有一个大类时不单独立小标题 */
  categories: CategoryGroup<T>[]
}

export function groupByModule<T extends { module: string; category: string }>(
  items: T[],
  rank: (module: string) => number,
): ModuleGroup<T>[] {
  const modules = new Map<string, Map<string, T[]>>()
  for (const item of items) {
    const m = item.module || '未分类'
    const c = item.category || '未分类'
    const cats = modules.get(m)
    if (cats) {
      const list = cats.get(c)
      if (list) list.push(item)
      else cats.set(c, [item])
    } else {
      modules.set(m, new Map([[c, [item]]]))
    }
  }
  return [...modules.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, 'zh'))
    .map(([module, cats]) => {
      const categories = [...cats.entries()]
        .sort(([a, xa], [b, xb]) => xb.length - xa.length || a.localeCompare(b, 'zh'))
        .map(([category, list]) => ({ category, items: list }))
      return { module, total: categories.reduce((s, c) => s + c.items.length, 0), categories }
    })
}

/** 以大类为单位的分节（作答记录的下钻列表用）：一节一个（模块, 大类），节内保持原来的顺序 */
export interface CategorySection<T> {
  module: string
  category: string
  items: T[]
}

/** 分节顺序：模块按题库固定顺序，同一模块内大类按条数从多到少，同名再按字典序 */
export function groupByCategory<T extends { module: string; category: string }>(
  items: T[],
  rank: (module: string) => number,
): CategorySection<T>[] {
  const cats = new Map<string, CategorySection<T>>()
  for (const item of items) {
    const m = item.module || '未分类'
    const c = item.category || '未分类'
    const key = `${m}\n${c}`
    const sec = cats.get(key)
    if (sec) sec.items.push(item)
    else cats.set(key, { module: m, category: c, items: [item] })
  }
  return [...cats.values()].sort(
    (a, b) =>
      rank(a.module) - rank(b.module) || b.items.length - a.items.length || a.category.localeCompare(b.category, 'zh'),
  )
}
