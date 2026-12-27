import { useEffect, useState, type SyntheticEvent } from 'react'
import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'
import { Check, Copy, FolderKanban, Plus, Search, X } from 'lucide-react'
import type { ShenlunMaterialCategory, ShenlunStudyMaterial } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { cjkPlugin } from '../lib/markdown'
import { STREAMDOWN_TEXT_COLOR_TAGS, stripTextColorTags } from '../lib/noteColor'
import { resolveNoteImages } from '../lib/uploads'
import styles from './ShenlunMaterialDrawer.module.css'

/**
 * 答题工作台右侧可折叠「素材抽屉」：
 * 练习时可随时按分类/关键词查阅个人素材、一键复制片段，或就地新建一条素材。
 */
export default function ShenlunMaterialDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [categories, setCategories] = useState<ShenlunMaterialCategory[]>([])
  const [materials, setMaterials] = useState<ShenlunStudyMaterial[]>([])
  const [category, setCategory] = useState<string>('__all__')
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // 快速新建表单
  const [newCategory, setNewCategory] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newTags, setNewTags] = useState('')
  const [newContent, setNewContent] = useState('')

  const reload = () => {
    api.get<{ categories: ShenlunMaterialCategory[] }>('/api/shenlun/material-categories').then(
      (r) => setCategories(r.categories),
      () => {},
    )
    const params = new URLSearchParams()
    if (category !== '__all__') params.set('category', category)
    if (query.trim()) params.set('q', query.trim())
    api.get<{ materials: ShenlunStudyMaterial[] }>(`/api/shenlun/materials?${params}`).then(
      (r) => setMaterials(r.materials),
      (err: unknown) => setError(describeError(err)),
    )
  }

  useEffect(() => {
    if (!open) return
    reload()
  }, [open, category, query])

  if (!open) return null

  const createQuick = async (e: SyntheticEvent) => {
    e.preventDefault()
    if (!newTitle.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      const tags = newTags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await api.post<{ material: ShenlunStudyMaterial }>('/api/shenlun/materials', {
        category: newCategory.trim(),
        title: newTitle.trim(),
        content: newContent,
        tags,
      })
      setNewTitle('')
      setNewTags('')
      setNewContent('')
      setCreating(false)
      setExpandedId(res.material.id)
      reload()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const copyContent = async (m: ShenlunStudyMaterial) => {
    try {
      await navigator.clipboard.writeText(stripTextColorTags(m.content) || m.title)
      setCopiedId(m.id)
      setTimeout(() => setCopiedId((cur) => (cur === m.id ? '' : cur)), 1500)
    } catch {
      /* 剪贴板不可用忽略 */
    }
  }

  return (
    <aside className={styles.drawer} aria-label="申论素材抽屉">
      <div className={styles.head}>
        <span className={styles.headTitle}>
          <FolderKanban size={14} strokeWidth={1.75} aria-hidden />
          <span>素材抽屉</span>
        </span>
        <div className={styles.headActions}>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setCreating((v) => !v)}
          >
            <Plus size={12} aria-hidden />
            <span>{creating ? '收起表单' : '新建素材'}</span>
          </button>
          <a className="btn btn--sm btn--ghost" href="#/shenlun/materials">
            管理
          </a>
          <button type="button" className="btn btn--sm btn--ghost" aria-label="关闭素材抽屉" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className={styles.controls}>
        <div className={styles.searchRow}>
          <div className={styles.searchBox}>
            <Search size={13} aria-hidden />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="检索标题、正文或标签…"
              aria-label="搜索素材"
            />
          </div>
          <select
            className={styles.select}
            aria-label="按分类筛选素材"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="__all__">全部分类</option>
            <option value="">未分类</option>
            {categories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}（{c.count}）
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className={styles.body}>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {creating && (
          <form className={styles.createForm} onSubmit={createQuick}>
            <input
              type="text"
              className={styles.field}
              value={newTitle}
              placeholder="素材标题（必填）"
              maxLength={200}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <div className={styles.searchRow}>
              <input
                type="text"
                className={styles.field}
                list="shenlun-drawer-cats"
                value={newCategory}
                placeholder="分类（可选，输入新名自动建类）"
                maxLength={60}
                onChange={(e) => setNewCategory(e.target.value)}
              />
              <datalist id="shenlun-drawer-cats">
                {categories.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </div>
            <input
              type="text"
              className={styles.field}
              value={newTags}
              placeholder="自由标签（用空格或逗号分隔，可选）"
              onChange={(e) => setNewTags(e.target.value)}
            />
            <textarea
              className={`${styles.field} ${styles.textarea}`}
              value={newContent}
              placeholder="Markdown 正文（支持案例、金句、规范表达、政策表述等）"
              onChange={(e) => setNewContent(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn--sm" onClick={() => setCreating(false)}>
                取消
              </button>
              <button type="submit" className="btn btn--sm btn--primary" disabled={!newTitle.trim() || saving}>
                {saving ? '保存中…' : '保存素材'}
              </button>
            </div>
          </form>
        )}

        {materials.length === 0 ? (
          <div className={styles.empty}>
            <p>还没有匹配的个人素材。</p>
            <p style={{ marginTop: 6 }}>点右上角「新建素材」可随手记下好词好句或案例。</p>
          </div>
        ) : (
          materials.map((m) => {
            const expanded = expandedId === m.id
            return (
              <div key={m.id} className={styles.item}>
                <div
                  className={styles.itemHead}
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedId((cur) => (cur === m.id ? null : m.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setExpandedId((cur) => (cur === m.id ? null : m.id))
                    }
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className={styles.itemTitle}>{m.title}</div>
                    <div className={styles.itemMeta}>
                      <span>{m.category || '未分类'}</span>
                      {m.tags.map((t) => (
                        <span key={t}>#{t}</span>
                      ))}
                    </div>
                  </div>
                </div>
                {expanded && (
                  <div className={styles.itemBody}>
                    {m.content ? (
                      <Streamdown plugins={{ cjk: cjkPlugin }} allowedTags={STREAMDOWN_TEXT_COLOR_TAGS}>
                        {resolveNoteImages(m.content)}
                      </Streamdown>
                    ) : (
                      <p style={{ color: 'var(--ink-3)' }}>（无正文内容）</p>
                    )}
                    <div className={styles.itemFoot}>
                      <button type="button" className="btn btn--sm" onClick={() => void copyContent(m)}>
                        {copiedId === m.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedId === m.id ? '已复制' : '复制正文'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
