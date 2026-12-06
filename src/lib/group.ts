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
