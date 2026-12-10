import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { Plus, X } from 'lucide-react'
import type { TagInfo } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './TagEditor.module.css'

/**
 * 一道题的自定义标签：纯筛选维度（错题本、收藏、作答记录按它筛），不是收藏那种标记。
 * 答题页、回看页都能打；没答过的题也能打。请求排队发，连点几下最后停在哪步和服务器一致。
 * focusRef 交给页面的快捷键（T）：把它拨到「输入标签」的状态并聚焦输入框。
 */
export default function TagEditor({
  qid,
  onError = () => {},
  focusRef,
}: {
  qid: string | undefined
  onError?: (message: string) => void
  /** 页面快捷键通过它聚焦标签输入框 */
  focusRef?: MutableRefObject<(() => void) | null>
}) {
  const [tags, setTags] = useState<string[] | null>(null)
  const [all, setAll] = useState<TagInfo[]>([])
  const [editing, setEditing] = useState(false)
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLSpanElement>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const errorRef = useRef(onError)
  errorRef.current = onError

  // 换题就重取这道题的标签；全部标签（补全用）只取一次
  useEffect(() => {
    let cancelled = false
    setTags(null)
    setEditing(false)
    setInput('')
    if (!qid) return
    api.get<{ tags: string[] }>(`/api/tags/${encodeURIComponent(qid)}`).then(
      (r) => {
        if (!cancelled) setTags(r.tags)
      },
      () => {
        if (!cancelled) setTags([])
      },
    )
    return () => {
      cancelled = true
    }
  }, [qid])

  useEffect(() => {
    api.get<{ tags: TagInfo[] }>('/api/tags').then(
      (r) => setAll(r.tags),
      () => {},
    )
  }, [])

  // 快捷键入口：进编辑态并聚焦。没加载完时也能开（保存会排在队列里）
  useEffect(() => {
    if (!focusRef) return
    focusRef.current = () => {
      setEditing(true)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
    return () => {
      focusRef.current = null
    }
  }, [focusRef])

  // 点别处收起输入框（补全项用 onMouseDown 抢在 blur 前处理，不会被这里吞掉）
  useEffect(() => {
    if (!editing) return
    const close = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setEditing(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [editing])

  const save = (next: string[]): void => {
    if (!qid) return
    const current = tags ?? []
    setTags(next)
    const running = queue.current.then(async () => {
      try {
        const r = await api.put<{ tags: string[] }>(`/api/tags/${encodeURIComponent(qid)}`, { tags: next })
        setTags(r.tags)
      } catch (err) {
        setTags(current)
        errorRef.current(describeError(err))
      }
    })
    queue.current = running.catch(() => {})
  }

  const add = (raw: string): void => {
    const tag = raw.trim()
    if (!tag) return
    if (tags?.includes(tag)) {
      setInput('')
      return
    }
    save([...(tags ?? []), tag])
    setInput('')
  }

  const remove = (tag: string): void => {
    save((tags ?? []).filter((t) => t !== tag))
  }

  // 补全：已打过的标签按输入过滤；没打过的才允许新建
  const suggestions = useMemo(() => {
    const q = input.trim().toLowerCase()
    if (!q) return []
    return all.filter((t) => !tags?.includes(t.tag) && t.tag.toLowerCase().includes(q)).slice(0, 6)
  }, [input, all, tags])

  if (!qid || tags === null) return null

  return (
    <span className={styles.root} ref={rootRef} data-separator>
      {tags.map((t) => (
        <span key={t} className={styles.chip}>
          {t}
          <button type="button" className={styles.x} aria-label={`删除标签 ${t}`} title={`删除标签 ${t}`} onClick={() => remove(t)}>
            <X size={10} strokeWidth={2} aria-hidden />
          </button>
        </span>
      ))}
      {editing ? (
        <span className={styles.editor}>
          <input
            ref={inputRef}
            className={styles.input}
            value={input}
            placeholder="标签名，回车添加"
            maxLength={40}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                // 输入和某个补全项完全一致时采纳补全（保持已用标签的写法），否则照字面新建
                const raw = input.trim()
                const hit = suggestions.find((t) => t.tag.toLowerCase() === raw.toLowerCase())
                add(hit ? hit.tag : raw)
              } else if (e.key === 'Escape') {
                e.stopPropagation()
                setEditing(false)
              } else if (e.key === 'Backspace' && !input && tags.length) {
                // 空输入上退格：删掉最后一个标签，输入框留住继续打
                e.preventDefault()
                remove(tags[tags.length - 1]!)
              }
            }}
          />
          {suggestions.length > 0 && (
            <span className={styles.suggest}>
              {suggestions.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  className={styles.suggestItem}
                  // mousedown 抢在 input blur 前把标签加上
                  onMouseDown={(e) => {
                    e.preventDefault()
                    add(t.tag)
                    inputRef.current?.focus()
                  }}
                >
                  {t.tag}
                  <span className={styles.suggestCount}>{t.count}</span>
                </button>
              ))}
            </span>
          )}
        </span>
      ) : (
        <button
          type="button"
          className={styles.add}
          title="给这道题打标签（快捷键 T）"
          onClick={() => {
            setEditing(true)
            requestAnimationFrame(() => inputRef.current?.focus())
          }}
        >
          <Plus size={11} strokeWidth={1.75} aria-hidden />
          <span>标签</span>
        </button>
      )}
    </span>
  )
}
