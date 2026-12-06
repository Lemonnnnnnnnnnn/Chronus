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
export function useAnnotations(qid: string | undefined, onError: (message: string) => void = () => {}) {
  const [list, setList] = useState<Annotation[] | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const errorRef = useRef(onError)
  errorRef.current = onError

  useEffect(() => {
    let cancelled = false
    setList(null)
    if (!qid) return
    api.get<{ annotations: Annotation[] }>(`/api/annotations?qid=${encodeURIComponent(qid)}`).then(
      (r) => {
        if (!cancelled) setList(r.annotations)
      },
      () => {
        if (!cancelled) setList([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [qid])

  const create = useCallback(
    (input: NewAnnotation): void => {
      if (!qid) return
      const running = queue.current.then(async () => {
        try {
          const r = await api.post<{ annotation: Annotation }>('/api/annotations', { qid, ...input })
          setList((l) => (l ? [...l, r.annotation] : l))
        } catch (err) {
          errorRef.current(describeError(err))
        }
      })
      queue.current = running.catch(() => {})
    },
    [qid],
  )

  const update = useCallback((id: string, patch: { color?: AnnotationColor; note?: string }): void => {
    setList((l) => l?.map((a) => (a.id === id ? { ...a, ...patch } : a)) ?? l)
    const running = queue.current.then(async () => {
      try {
        const r = await api.put<{ annotation: Annotation }>(`/api/annotations/${id}`, patch)
        setList((l) => l?.map((a) => (a.id === id ? r.annotation : a)) ?? l)
      } catch (err) {
        errorRef.current(describeError(err))
      }
    })
    queue.current = running.catch(() => {})
  }, [])

  const remove = useCallback((id: string): void => {
    setList((l) => l?.filter((a) => a.id !== id) ?? l)
    const running = queue.current.then(async () => {
      try {
        await api.del(`/api/annotations/${id}`)
      } catch (err) {
        errorRef.current(describeError(err))
      }
    })
    queue.current = running.catch(() => {})
  }, [])

  return { list, create, update, remove }
}
