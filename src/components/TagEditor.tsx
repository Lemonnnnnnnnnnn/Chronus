import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { Plus, X } from 'lucide-react'
import type { Subject, TagInfo } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './TagEditor.module.css'

/**
 * 一道题的自定义标签：纯筛选维度（错题本、收藏、作答记录按它筛），不是收藏那种标记。
 * 答题页、回看页都能打；没答过的题也能打。搜索选用：输入框列出已有标签（键盘上下选、回车/点击采用），
 * 没有完全对应的才给「新建」一行。补全按大类隔离：module 是这道题的大类，只列同大类的标签，
 * 大类拿不到时退回全量列表。请求排队发，连点几下最后停在哪步和服务器一致。
 * focusRef 交给页面的快捷键（T）：把它拨到「输入标签」的状态并聚焦输入框。
 */
export default function TagEditor({
  qid,
  module: questionModule = '',
  subject = 'xingce',
  onError = () => {},
  focusRef,
}: {
  qid: string | undefined
  /** 这道题的大类（题库一级模块）：补全按它隔离 */
  module?: string
  /** 科目：行测与申论的标签池互不串联 */
  subject?: Subject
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

  // 换题就重取这道题的标签，顺手收起输入框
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

  // 全部标签（搜索补全用，服务端已剔除停练标签，新建/选用都不会再碰到它们）：
  // - 行测按大类隔离（?module=…），维持与既有行为一致；
  // - 申论按科目隔离但不按题型隔离（?subject=shenlun），跨五大题型共享标签并按名字合并计数。
  useEffect(() => {
    if (!editing) return
    const params = new URLSearchParams()
    if (subject === 'shenlun') {
      params.set('subject', 'shenlun')
    } else if (questionModule) {
      params.set('module', questionModule)
    }
    const qs = params.toString() ? `?${params.toString()}` : ''
    api.get<{ tags: TagInfo[] }>(`/api/tags${qs}`).then(
      (r) => {
        if (subject !== 'shenlun') {
          setAll(r.tags)
          return
        }
        // 申论同名标签可能挂在不同题型下产生多条记录，补全下拉里合并为一条并累加次数
        const merged = new Map<string, TagInfo>()
        for (const item of r.tags) {
          const prev = merged.get(item.tag)
          if (prev) prev.count += item.count
          else merged.set(item.tag, { ...item })
        }
        setAll([...merged.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh')))
      },
      () => {},
    )
  }, [editing, questionModule, subject])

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
        // 刚用过的标签立刻进补全缓存，下一题打开就能搜到（下次打开还会再拉一遍最新的）
        setAll((prev) => {
          const known = new Set(prev.map((t) => t.tag))
          const added = r.tags.filter((t) => !known.has(t)).map((t) => ({ tag: t, module: questionModule, count: 1 }))
          return added.length ? [...prev, ...added] : prev
        })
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

  // 搜索选用：列出已有标签（用得多的在前，不含本题已挂的），输入即筛；
  // 输入没有完全对应的已有标签时，末尾才给一行「新建」
  const rows = useMemo<{ tag: string; count?: number; isNew: boolean }[]>(() => {
    const raw = input.trim()
    const lower = raw.toLowerCase()
    const pool: { tag: string; count?: number; isNew: boolean }[] = all
      .filter((t) => !tags?.includes(t.tag) && (!lower || t.tag.toLowerCase().includes(lower)))
      .slice(0, 8)
      .map((t) => ({ tag: t.tag, count: t.count, isNew: false }))
    const exists = lower && all.some((t) => t.tag.toLowerCase() === lower)
    const onQuestion = lower && tags?.some((t) => t.toLowerCase() === lower)
    if (lower && !exists && !onQuestion) pool.push({ tag: raw, isNew: true })
    return pool
  }, [input, all, tags])

  // 键盘高亮行：输入变化时回到第一行
  const [highlight, setHighlight] = useState(0)
  useEffect(() => setHighlight(0), [input, editing])
  const picked = Math.max(0, Math.min(highlight, rows.length - 1))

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
            placeholder="搜已有标签，或新建"
            maxLength={40}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setHighlight((h) => Math.min(h + 1, rows.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setHighlight((h) => Math.max(h - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                // 采纳高亮行：搜到就选用已有的，停在「新建」行才照字面新建
                const row = rows[picked]
                if (row) add(row.tag)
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
          {rows.length > 0 && (
            <span className={styles.suggest}>
              {rows.map((t, i) => (
                <button
                  key={t.isNew ? `new:${t.tag}` : t.tag}
                  type="button"
                  className={`${styles.suggestItem}${i === picked ? ` ${styles.picked}` : ''}`}
                  onMouseEnter={() => setHighlight(i)}
                  // mousedown 抢在 input blur 前把标签加上
                  onMouseDown={(e) => {
                    e.preventDefault()
                    add(t.tag)
                    inputRef.current?.focus()
                  }}
                >
                  {t.isNew ? `新建「${t.tag}」` : t.tag}
                  {!t.isNew && <span className={styles.suggestCount}>{t.count}</span>}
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
