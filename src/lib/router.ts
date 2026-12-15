import { useCallback, useEffect, useState } from 'react'

/** 极简哈希路由：#/ 、 #/practice/abc 、 #/book 、 #/history 。刷新和后退都可用，不引入依赖。 */

function read(): string {
  const h = window.location.hash
  return h.startsWith('#/') ? h.slice(1) : '/'
}

export function useHashPath(): [string, (to: string, opts?: { replace?: boolean }) => void] {
  const [path, setPath] = useState(read)

  useEffect(() => {
    const onChange = () => setPath(read())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    if (opts?.replace) {
      // replace：筛选项的微调（点格子、点 chip）不把每一步都压进浏览器历史。
      // replaceState 不触发 hashchange，手动广播一次，让所有 useHashPath 的实例一起跟上新地址
      history.replaceState(null, '', `#${to}`)
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      return
    }
    window.location.hash = to
  }, [])

  return [path, navigate]
}

export type Route =
  | { name: 'home' }
  /**
   * 带题号的地址是回看某一题：#/practice/<会话 id>/<题号>。
   * 从列表页进来时带着上下文（?from=history&…）：「下一题」沿列表走，而不是原来那组题
   */
  | { name: 'practice'; id: string; seq?: number; query?: string }
  /** 错题本：不带 /list 是统计，带 /list 是某块（modules/categories 查询串）的列表。#/book 是拆分前的旧地址 */
  | { name: 'wrong'; list?: boolean; modules?: string[]; categories?: string[] }
  /** 收藏，同错题本的两层 */
  | { name: 'starred'; list?: boolean; modules?: string[]; categories?: string[] }
  /** 作答记录，同错题本的两层 */
  | { name: 'history'; list?: boolean; modules?: string[]; categories?: string[] }
  /** 整套练习：选一套真题整卷按卷面顺序练 */
  | { name: 'papers' }
  /** 题组记录：#/groups 是列表，#/groups/<会话 id> 选中了某一组（右栏看它的明细） */
  | { name: 'groups'; picked?: string }
  | { name: 'settings' }
  /** 标签管理：给题打的自由标签统一改名、删除 */
  | { name: 'tags' }
  /** 题库管理：按标签停练等刷题范围规则 */
  | { name: 'bank' }
  /** 申论模块各页面：练习、素材、收藏（两层）、作答记录、标签、评分准则、统计 */
  | { name: 'shenlun'; sub: 'practice' | 'materials' | 'starred' | 'history' | 'tags' | 'rubrics' | 'stats'; list?: boolean }
  /** 申论答题与复盘工作台：#/shenlun/work/<qid>?attempt=<id> */
  | { name: 'shenlun-work'; qid: string; attemptId?: string }
  | { name: 'not-found' }

/** 列表页的两层：/list 加 modules / categories 查询串表示进入了某块的列表 */
function bookRoute(name: 'wrong' | 'starred' | 'history', seg: string[], qs: URLSearchParams): Route {
  if (seg[1] === 'list') {
    return { name, list: true, modules: qs.getAll('modules'), categories: qs.getAll('categories') }
  }
  return { name }
}

export function parseRoute(path: string): Route {
  const [pure, query = ''] = path.split('?')
  const qs = new URLSearchParams(query)
  const seg = pure.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (seg.length === 0) return { name: 'home' }
  const [head, second, third] = seg
  if (head === 'practice' && second) {
    const seq = Number(third)
    const ok = seg.length === 3 && Number.isInteger(seq) && seq > 0
    return { name: 'practice', id: second, seq: ok ? seq : undefined, query: query || undefined }
  }
  if (head === 'wrong' || head === 'book') return bookRoute('wrong', seg, qs)
  if (head === 'starred') return bookRoute('starred', seg, qs)
  if (head === 'history') return bookRoute('history', seg, qs)
  if (head === 'papers' && seg.length === 1) return { name: 'papers' }
  if (head === 'groups' && (seg.length === 1 || seg.length === 2)) return { name: 'groups', picked: second }
  if (head === 'settings' && seg.length === 1) return { name: 'settings' }
  if (head === 'tags' && seg.length === 1) return { name: 'tags' }
  if (head === 'bank' && seg.length === 1) return { name: 'bank' }
  if (head === 'shenlun') {
    if (seg.length === 1) return { name: 'shenlun', sub: 'practice' }
    if (second === 'materials' && seg.length === 2) return { name: 'shenlun', sub: 'materials' }
    if (second === 'starred' && (seg.length === 2 || (seg.length === 3 && third === 'list'))) {
      return { name: 'shenlun', sub: 'starred', list: third === 'list' }
    }
    if (second === 'history' && seg.length === 2) return { name: 'shenlun', sub: 'history' }
    if (second === 'tags' && seg.length === 2) return { name: 'shenlun', sub: 'tags' }
    if (second === 'rubrics' && seg.length === 2) return { name: 'shenlun', sub: 'rubrics' }
    if (second === 'stats' && seg.length === 2) return { name: 'shenlun', sub: 'stats' }
    if (second === 'work' && third) {
      return {
        name: 'shenlun-work',
        qid: decodeURIComponent(third),
        attemptId: qs.get('attempt') ?? undefined,
      }
    }
  }
  return { name: 'not-found' }
}

/** 申论收藏页两层路由：#/shenlun/starred 是统计卡层，#/shenlun/starred/list?... 是筛选列表层 */
export interface ShenlunStarredRoute {
  list: boolean
  modules: string[]
  categories: string[]
  tags: string[]
  years: number[]
  regions: string[]
}

export function parseShenlunStarredRoute(path: string): ShenlunStarredRoute {
  const [pure, query = ''] = path.split('?')
  const qs = new URLSearchParams(query)
  const seg = pure.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  return {
    list: seg[2] === 'list',
    modules: qs.getAll('modules'),
    categories: qs.getAll('categories'),
    tags: qs.getAll('tags'),
    years: qs
      .getAll('years')
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n > 0),
    regions: qs.getAll('regions'),
  }
}

/** 列表页自己用的路由：统计层还是某块的列表层，带着路由里的模块、大类 */
export interface LibraryRoute {
  name: 'wrong' | 'starred' | 'history'
  list: boolean
  modules: string[]
  categories: string[]
}

export function parseLibraryRoute(path: string, name: 'wrong' | 'starred' | 'history'): LibraryRoute {
  const [pure, query = ''] = path.split('?')
  const qs = new URLSearchParams(query)
  const seg = pure.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  return {
    name,
    // #/book 是错题本拆分前的旧地址
    list: seg[1] === 'list' || seg[0] === 'book',
    modules: qs.getAll('modules'),
    categories: qs.getAll('categories'),
  }
}
