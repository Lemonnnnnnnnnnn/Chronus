import { useCallback, useEffect, useRef, useState } from 'react'
import type { Annotation, AnnotationColor, AnnotationField } from '../../shared/types'
import { api } from './api'
import { describeError } from './errors'

/** 一条新建批注的内容（位置 + 颜色） */
export interface NewAnnotation {
  field: AnnotationField
  quote: string
  prefix: string
  suffix: string
  color: AnnotationColor
}

/**
 * 一道题的划词批注。增删改都排队发，界面先按点到的样子显示，失败退回去并报错。
 */
// 批注按题缓存：回看翻页时高亮不会先消失再冒出来。取失败的不进缓存，下次再取
const cache = new Map<string, Annotation[]>()

export function useAnnotations(qid: string | undefined, onError: (message: string) => void = () => {}) {
  const [list, setList] = useState<Annotation[] | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const errorRef = useRef(onError)
  errorRef.current = onError
  // 改动要写回缓存时用当前 qid 当键：update / remove 是跨题稳定的回调，不能直接闭住 qid
  const qidRef = useRef<string | undefined>(qid)
  qidRef.current = qid

  useEffect(() => {
    let cancelled = false
    const hit = qid ? cache.get(qid) : undefined
    setList(hit ? [...hit] : null)
    if (!qid || hit) return
    api.get<{ annotations: Annotation[] }>(`/api/annotations?qid=${encodeURIComponent(qid)}`).then(
      (r) => {
        if (!cancelled) {
          cache.set(qid, r.annotations)
          setList(r.annotations)
        }
      },
      () => {
        if (!cancelled) setList([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [qid])

  /** 改本地列表并镜像进缓存：缓存始终和界面一致，翻回来不会冒出已改掉/删掉的旧批注 */
  const applyList = useCallback((fn: (l: Annotation[]) => Annotation[]): void => {
    setList((l) => {
      if (!l) return l
      const next = fn(l)
      if (qidRef.current) cache.set(qidRef.current, next)
      return next
    })
  }, [])

  const create = useCallback(
    (input: NewAnnotation): void => {
      if (!qid) return
      const running = queue.current.then(async () => {
        try {
          const r = await api.post<{ annotation: Annotation }>('/api/annotations', { qid, ...input })
          applyList((l) => [...l, r.annotation])
        } catch (err) {
          errorRef.current(describeError(err))
        }
      })
      queue.current = running.catch(() => {})
    },
    [qid, applyList],
  )

  const update = useCallback(
    (id: string, patch: { color?: AnnotationColor; note?: string }): void => {
      // 先按点到的样子显示，服务端确认后再对齐一次
      applyList((l) => l.map((a) => (a.id === id ? { ...a, ...patch } : a)))
      const running = queue.current.then(async () => {
        try {
          const r = await api.put<{ annotation: Annotation }>(`/api/annotations/${id}`, patch)
          applyList((l) => l.map((a) => (a.id === id ? r.annotation : a)))
        } catch (err) {
          errorRef.current(describeError(err))
        }
      })
      queue.current = running.catch(() => {})
    },
    [applyList],
  )

  const remove = useCallback(
    (id: string): void => {
      applyList((l) => l.filter((a) => a.id !== id))
      const running = queue.current.then(async () => {
        try {
          await api.del(`/api/annotations/${id}`)
        } catch (err) {
          errorRef.current(describeError(err))
        }
      })
      queue.current = running.catch(() => {})
    },
    [applyList],
  )

  return { list, create, update, remove }
}
