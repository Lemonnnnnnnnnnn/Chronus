import { useEffect, useState } from 'react'
import { api } from './api'

/**
 * 列表里每行要一行题干，方便认出是哪道题。
 * 题干按题目缓存；一次取一批（接口一次最多给 100 道的）。
 */

const cache = new Map<string, string>()

/** 取不到的先不进缓存：下次打开页面再试 */
async function load(qids: string[]): Promise<Map<string, string>> {
  const missing = [...new Set(qids)].filter((q) => !cache.has(q))
  for (let i = 0; i < missing.length; i += 60) {
    const part = missing.slice(i, i + 60)
    const qs = part.map((q) => `qids=${encodeURIComponent(q)}`).join('&')
    try {
      const r = await api.get<{ stems: Record<string, string> }>(`/api/questions/stems?${qs}`)
      for (const q of part) cache.set(q, r.stems[q] ?? '')
    } catch {
      /* 题库没装好或者题目没了：这一行只显示模块和大类 */
    }
  }
  return new Map(qids.map((q) => [q, cache.get(q) ?? '']))
}

/** 要显示的题干：接口给的是纯文本（分段落、图片是 [图N]），列表里压成一行 */
export function stemLine(raw: string | undefined): string {
  const text = (raw ?? '').replace(/\[图\d+\]/g, '').replace(/\s+/g, ' ').trim()
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

export function useStems(qids: string[]): Map<string, string> {
  const [stems, setStems] = useState<Map<string, string>>(() => new Map(cache))
  const key = qids.join('\n')
  useEffect(() => {
    let cancelled = false
    // qids 每次渲染都是新数组，靠拼出来的字符串判断变没变
    if (qids.some((q) => !cache.has(q))) {
      void load(qids).then((all) => {
        if (!cancelled) setStems(all)
      })
    }
    return () => {
      cancelled = true
    }
  }, [key])
  return stems
}
