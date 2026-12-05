import { useCallback, useEffect, useState } from 'react'

/** 极简哈希路由：#/ 、 #/practice/abc 、 #/stats 。刷新和后退都可用，不引入依赖。 */

function read(): string {
  const h = window.location.hash
  return h.startsWith('#/') ? h.slice(1) : '/'
}

export function useHashPath(): [string, (to: string) => void] {
  const [path, setPath] = useState(read)

  useEffect(() => {
    const onChange = () => setPath(read())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])

  const navigate = useCallback((to: string) => {
    window.location.hash = to
  }, [])

  return [path, navigate]
}

export type Route =
  | { name: 'home' }
  /** 带题号的地址是回看某一题：#/practice/<会话 id>/<题号> */
  | { name: 'practice'; id: string; seq?: number }
  | { name: 'stats' }
  | { name: 'settings' }
  | { name: 'not-found' }

export function parseRoute(path: string): Route {
  const seg = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (seg.length === 0) return { name: 'home' }
  const [head, second, third] = seg
  if (head === 'practice' && second) {
    const seq = Number(third)
    return seg.length === 3 && Number.isInteger(seq) && seq > 0
      ? { name: 'practice', id: second, seq }
      : { name: 'practice', id: second }
  }
  if (head === 'stats' && seg.length === 1) return { name: 'stats' }
  if (head === 'settings' && seg.length === 1) return { name: 'settings' }
  return { name: 'not-found' }
}
