/**
 * 列表页把当前可见顺序里每条记录的前后邻居记在这儿，详情页的上一题/下一题优先按它走。
 * 列表是按模块分组显示的，相邻两行往往不是时间上相邻的两次作答——导航要跟用户看到的列表一致，
 * 服务端只有时间排序的接口，补不了这个差别。内存临时缓存：刷新后由列表页重建，不落盘。
 */

export interface NavStep {
  sessionId: string
  position: number
}

export interface NavEntry {
  prev: NavStep | null
  next: NavStep | null
  /** 在可见列表里的序号（从 0 数）和条数：详情页显示「第 N / M 条」用 */
  index: number
  total: number
}

const around = new Map<string, NavEntry>()

export function setNavNeighbors(key: string, entry: NavEntry): void {
  around.set(key, entry)
}

export function getNavNeighbors(key: string): NavEntry | undefined {
  return around.get(key)
}
