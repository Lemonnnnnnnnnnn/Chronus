import { useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { TagInfo } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './TagManager.module.css'

/**
 * 标签管理（chip 形式）：每个标签一枚 chip，点 chip 改名，点 × 删除（再点一次确认）。
 * 末尾的「＋ 新增」往标签池里建一个还没挂题的标签（打标时就能选到）。
 * 都是全局操作：改名撞上已有标签时两边的题合并；随做题记录同步。
 */
export default function TagManager() {
  const [tags, setTags] = useState<TagInfo[] | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  // 新增输入框的开关镜像成 ref：Esc 取消后失焦触发的 create() 要能知道已取消（state 闭包是旧的）
  const addingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const load = (): void => {
    api.get<{ tags: TagInfo[] }>('/api/tags').then(
      (r) => setTags(r.tags),
      (err: unknown) => setError(describeError(err)),
    )
  }

  useEffect(load, [])

  // 两步确认的「确认删除」三秒后自动退回
  useEffect(() => {
    if (!confirming) return
    const t = window.setTimeout(() => setConfirming(null), 3000)
    return () => window.clearTimeout(t)
  }, [confirming])

  const startRename = (tag: string): void => {
    setRenaming(tag)
    setDraft(tag)
    setConfirming(null)
    requestAnimationFrame(() => inputRef.current?.select())
  }

  const saveRename = async (): Promise<void> => {
    if (!renaming) return
    const to = draft.trim()
    if (!to || to === renaming) {
      setRenaming(null)
      return
    }
    try {
      await api.put('/api/tags', { from: renaming, to })
      setRenaming(null)
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const remove = async (tag: string): Promise<void> => {
    // 两步：第一下记下来，再点同一个才真删
    if (confirming !== tag) {
      setConfirming(tag)
      return
    }
    setConfirming(null)
    try {
      await api.del(`/api/tags?tag=${encodeURIComponent(tag)}`)
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const create = async (): Promise<void> => {
    if (!addingRef.current) {
      setAdding(false)
      return
    }
    addingRef.current = false
    const name = draft.trim()
    if (!name) {
      setAdding(false)
      return
    }
    try {
      await api.post('/api/tags', { tag: name })
      setAdding(false)
      setDraft('')
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  if (error)
    return (
      <p className={styles.note} role="alert">
        {error}
      </p>
    )
  if (!tags) return <p className={styles.note}>正在加载…</p>
  if (tags.length === 0)
    return (
      <div className={styles.wrap}>
        <div className={styles.head}>
          <h1 className={styles.title}>标签</h1>
          {addChip()}
        </div>
        <p className={styles.note}>还没有标签。点「＋ 新增」建一个，或者出对错后在题目栏点「标签」或按 T。</p>
      </div>
    )

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <h1 className={styles.title}>标签</h1>
        {addChip()}
      </div>
      <div className={styles.flow}>
        {tags.map((t) =>
        renaming === t.tag ? (
          <span key={t.tag} className={styles.editChip}>
            <input
              ref={inputRef}
              className={styles.input}
              value={draft}
              maxLength={40}
              spellCheck={false}
              aria-label={`改名 ${t.tag}`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void saveRename()
                } else if (e.key === 'Escape') {
                  e.stopPropagation()
                  setRenaming(null)
                }
              }}
              onBlur={() => void saveRename()}
            />
          </span>
        ) : (
          <span key={t.tag} className={`${styles.chip}${confirming === t.tag ? ` ${styles.danger}` : ''}`}>
            <button
              type="button"
              className={styles.name}
              title={confirming === t.tag ? '再点一次确认删除' : `点击改名 ${t.tag}`}
              onClick={() => (confirming === t.tag ? void remove(t.tag) : startRename(t.tag))}
            >
              {confirming === t.tag ? '确认删除？' : t.tag}
              <span className={styles.count}>{t.count}</span>
            </button>
            <button
              type="button"
              className={styles.x}
              aria-label={`删除标签 ${t.tag}`}
              title={confirming === t.tag ? '再点一次确认删除' : '删除标签'}
              onClick={() => void remove(t.tag)}
            >
              <X size={10} strokeWidth={2} aria-hidden />
            </button>
          </span>
        ),
      )}
      </div>
    </div>
  )

  /** 标题行右边的「＋ 新增」：点开一个小输入框，回车/失焦创建（已存在就静默不动） */
  function addChip() {
    return adding ? (
      <span className={styles.editChip}>
        <input
          ref={inputRef}
          className={styles.input}
          value={draft}
          maxLength={40}
          placeholder="标签名，回车创建"
          spellCheck={false}
          aria-label="新增标签"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void create()
            } else if (e.key === 'Escape') {
              e.stopPropagation()
              addingRef.current = false
              setAdding(false)
              setDraft('')
            }
          }}
          onBlur={() => void create()}
        />
      </span>
    ) : (
      <button
        type="button"
        className={styles.addChip}
        title="新建一个还没挂题的标签（打标时可选到）"
        onClick={() => {
          setConfirming(null)
          setRenaming(null)
          setDraft('')
          addingRef.current = true
          setAdding(true)
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
      >
        <Plus size={12} strokeWidth={1.75} aria-hidden />
        新增
      </button>
    )
  }
}
