import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { Check, Edit2, Plus, Search, Trash2, X } from 'lucide-react'
import type { ShenlunMaterialCategory, ShenlunStudyMaterial } from '../../shared/types'
import NoteEditor from '../components/NoteEditor'
import { stripTextColorTags } from '../lib/noteColor'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import styles from './ShenlunMaterialsView.module.css'

/**
 * 申论个人自定义 Markdown 素材库：
 * - 不预设模板教条：自由新建/重命名/删除分类 + 标题 + Markdown 正文（复用 NoteEditor，支持粘贴配图走 uploads 同步）+ 自由标签 + 关键词搜索；
 * - 所有内容存 app.db 并自动随同步仓库跨设备同步。
 */
export default function ShenlunMaterialsView() {
  const [categories, setCategories] = useState<ShenlunMaterialCategory[]>([])
  const [materials, setMaterials] = useState<ShenlunStudyMaterial[]>([])
  const [selectedCategory, setSelectedCategory] = useState<string>('__all__')
  const [selectedTag, setSelectedTag] = useState<string>('')
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState('')

  // 分类管理状态
  const [addingCat, setAddingCat] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const [renamingCatId, setRenamingCatId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')

  // 右栏当前编辑表单状态
  const [editTitle, setEditTitle] = useState('')
  const [editCategory, setEditCategory] = useState('')
  const [editTagsText, setEditTagsText] = useState('')
  const [editContent, setEditContent] = useState('')
  const [editorRevision, setEditorRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState('')
  const editContentRef = useRef('')
  editContentRef.current = editContent

  const loadAll = async () => {
    try {
      const [cRes, mRes] = await Promise.all([
        api.get<{ categories: ShenlunMaterialCategory[] }>('/api/shenlun/material-categories'),
        api.get<{ materials: ShenlunStudyMaterial[] }>('/api/shenlun/materials'),
      ])
      setCategories(cRes.categories)
      setMaterials(mRes.materials)
      return mRes.materials
    } catch (err) {
      setError(describeError(err))
      return []
    }
  }

  useEffect(() => {
    void loadAll().then((list) => {
      if (list[0]) selectItem(list[0])
    })
  }, [])

  const selectItem = (m: ShenlunStudyMaterial) => {
    setActiveId(m.id)
    setEditTitle(m.title)
    setEditCategory(m.category)
    setEditTagsText(m.tags.join(' '))
    setEditContent(m.content)
    setEditorRevision((r) => r + 1)
    setSavedNotice('')
  }

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const m of materials) {
      for (const t of m.tags) counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
  }, [materials])

  const uncategorizedCount = useMemo(() => materials.filter((m) => !m.category).length, [materials])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return materials.filter((m) => {
      if (selectedCategory !== '__all__' && m.category !== selectedCategory) return false
      if (selectedTag && !m.tags.includes(selectedTag)) return false
      if (q) {
        const hit =
          m.title.toLowerCase().includes(q) ||
          stripTextColorTags(m.content).toLowerCase().includes(q) ||
          m.category.toLowerCase().includes(q) ||
          m.tags.some((t) => t.toLowerCase().includes(q))
        if (!hit) return false
      }
      return true
    })
  }, [materials, selectedCategory, selectedTag, query])

  const activeItem = useMemo(() => materials.find((m) => m.id === activeId) ?? null, [materials, activeId])

  const handleCreateCategory = async (e: SyntheticEvent) => {
    e.preventDefault()
    if (!newCatName.trim()) return
    setError('')
    try {
      await api.post('/api/shenlun/material-categories', { name: newCatName.trim() })
      setNewCatName('')
      setAddingCat(false)
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    }
  }

  const handleRenameCategory = async (id: string) => {
    if (!renameText.trim()) return
    setError('')
    try {
      const res = await api.put<{ category: ShenlunMaterialCategory }>(
        `/api/shenlun/material-categories/${encodeURIComponent(id)}`,
        { name: renameText.trim() },
      )
      setRenamingCatId(null)
      setRenameText('')
      if (selectedCategory !== '__all__' && selectedCategory !== '') {
        setSelectedCategory(res.category.name)
      }
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    }
  }

  const handleDeleteCategory = async (cat: ShenlunMaterialCategory) => {
    if (!window.confirm(`删除分类「${cat.name}」？该分类下的素材会保留并移至「未分类」。`)) return
    setError('')
    try {
      await api.del(`/api/shenlun/material-categories/${encodeURIComponent(cat.id)}`)
      if (selectedCategory === cat.name) setSelectedCategory('__all__')
      await loadAll()
    } catch (err) {
      setError(describeError(err))
    }
  }

  const handleCreateMaterial = async () => {
    setError('')
    try {
      const initialCat = selectedCategory !== '__all__' ? selectedCategory : ''
      const res = await api.post<{ material: ShenlunStudyMaterial }>('/api/shenlun/materials', {
        category: initialCat,
        title: '未命名素材',
        content: '',
        tags: selectedTag ? [selectedTag] : [],
      })
      await loadAll()
      selectItem(res.material)
    } catch (err) {
      setError(describeError(err))
    }
  }

  const saveCurrent = async (contentOverride?: string) => {
    if (!activeItem || saving) return
    const title = editTitle.trim()
    if (!title) {
      setError('素材标题不能为空')
      return
    }
    const content = contentOverride ?? editContentRef.current
    const tags = editTagsText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    setSaving(true)
    setError('')
    try {
      const res = await api.put<{ material: ShenlunStudyMaterial }>(
        `/api/shenlun/materials/${encodeURIComponent(activeItem.id)}`,
        {
          category: editCategory.trim(),
          title,
          content,
          tags,
        },
      )
      setMaterials((prev) => prev.map((m) => (m.id === res.material.id ? res.material : m)))
      // 刷新分类计数
      const cRes = await api.get<{ categories: ShenlunMaterialCategory[] }>('/api/shenlun/material-categories')
      setCategories(cRes.categories)
      setSavedNotice('已保存')
      setTimeout(() => setSavedNotice((cur) => (cur === '已保存' ? '' : cur)), 1600)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteMaterial = async (m: ShenlunStudyMaterial) => {
    if (!window.confirm(`确认删除素材「${m.title}」？`)) return
    setError('')
    try {
      await api.del(`/api/shenlun/materials/${encodeURIComponent(m.id)}`)
      const list = await loadAll()
      if (activeId === m.id) {
        if (list[0]) selectItem(list[0])
        else setActiveId(null)
      }
    } catch (err) {
      setError(describeError(err))
    }
  }

  return (
    <Sheet>
      <TopBar active="materials" subject="shenlun" />
      <main className={styles.page}>
        <div className={styles.header}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>自定义素材库</h1>
            <span className={`${styles.sub} num`}>共 {materials.length} 条 · 自由分类 · Markdown 正文（可粘贴配图）</span>
          </div>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => void handleCreateMaterial()}>
            <Plus size={13} aria-hidden />
            <span>新建素材</span>
          </button>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        <div className={styles.grid}>
          {/* 左栏：分类与标签 */}
          <aside className={styles.sidebar} aria-label="素材分类管理">
            <div className={styles.sideHead}>
              <span className="label">分类</span>
              <button
                type="button"
                className={styles.miniBtn}
                title="新建分类"
                aria-label="新建分类"
                onClick={() => setAddingCat((v) => !v)}
              >
                <Plus size={14} />
              </button>
            </div>

            {addingCat && (
              <form className={styles.catAddForm} onSubmit={handleCreateCategory}>
                <input
                  type="text"
                  className={styles.input}
                  value={newCatName}
                  maxLength={60}
                  placeholder="新分类名"
                  autoFocus
                  onChange={(e) => setNewCatName(e.target.value)}
                />
                <button type="submit" className="btn btn--sm btn--primary">
                  加
                </button>
              </form>
            )}

            <div className={styles.catList}>
              <button
                type="button"
                className={`${styles.catBtn}${selectedCategory === '__all__' ? ` ${styles.catBtnOn}` : ''}`}
                onClick={() => setSelectedCategory('__all__')}
              >
                <span className={styles.catName}>全部素材</span>
                <span className={`${styles.catCount} num`}>{materials.length}</span>
              </button>
              <button
                type="button"
                className={`${styles.catBtn}${selectedCategory === '' ? ` ${styles.catBtnOn}` : ''}`}
                onClick={() => setSelectedCategory('')}
              >
                <span className={styles.catName}>未分类</span>
                <span className={`${styles.catCount} num`}>{uncategorizedCount}</span>
              </button>

              {categories.map((cat) => (
                <div key={cat.id} className={styles.catRow}>
                  {renamingCatId === cat.id ? (
                    <div className={styles.catAddForm} style={{ flex: 1 }}>
                      <input
                        type="text"
                        className={styles.input}
                        value={renameText}
                        maxLength={60}
                        autoFocus
                        onChange={(e) => setRenameText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleRenameCategory(cat.id)
                          if (e.key === 'Escape') setRenamingCatId(null)
                        }}
                      />
                      <button
                        type="button"
                        className={styles.miniBtn}
                        aria-label="确认重命名"
                        onClick={() => void handleRenameCategory(cat.id)}
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        className={styles.miniBtn}
                        aria-label="取消重命名"
                        onClick={() => setRenamingCatId(null)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`${styles.catBtn}${selectedCategory === cat.name ? ` ${styles.catBtnOn}` : ''}`}
                        onClick={() => setSelectedCategory(cat.name)}
                      >
                        <span className={styles.catName} title={cat.name}>
                          {cat.name}
                        </span>
                        <span className={`${styles.catCount} num`}>{cat.count}</span>
                      </button>
                      {!cat.id.startsWith('virtual:') && (
                        <div className={styles.catOps}>
                          <button
                            type="button"
                            className={styles.miniBtn}
                            title="重命名分类"
                            aria-label={`重命名分类 ${cat.name}`}
                            onClick={() => {
                              setRenamingCatId(cat.id)
                              setRenameText(cat.name)
                            }}
                          >
                            <Edit2 size={12} />
                          </button>
                          <button
                            type="button"
                            className={styles.miniBtn}
                            title="删除分类（素材不删，归入未分类）"
                            aria-label={`删除分类 ${cat.name}`}
                            onClick={() => void handleDeleteCategory(cat)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>

            {allTags.length > 0 && (
              <div className={styles.tagSection}>
                <span className="label">自由标签</span>
                <div className={styles.tagChips}>
                  {allTags.map(([t, cnt]) => (
                    <button
                      key={t}
                      type="button"
                      className={`${styles.tagChip}${selectedTag === t ? ` ${styles.tagChipOn}` : ''}`}
                      onClick={() => setSelectedTag((cur) => (cur === t ? '' : t))}
                    >
                      #{t} ({cnt})
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>

          {/* 中栏：素材列表 */}
          <section className={styles.listCol} aria-label="素材列表">
            <div className={styles.searchBar}>
              <div className={styles.searchBox}>
                <Search size={13} aria-hidden />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索标题、正文、标签…"
                  aria-label="搜索素材"
                />
              </div>
            </div>

            <div className={styles.items}>
              {filtered.length === 0 ? (
                <div className={styles.emptyCol}>
                  <p>当前筛选下没有素材。</p>
                  <button type="button" className="btn btn--sm" onClick={() => void handleCreateMaterial()}>
                    <Plus size={12} /> 新建一条素材
                  </button>
                </div>
              ) : (
                filtered.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`${styles.itemBtn}${activeId === m.id ? ` ${styles.itemBtnOn}` : ''}`}
                    onClick={() => selectItem(m)}
                  >
                    <span className={styles.itemTitle}>{m.title}</span>
                    <span className={styles.itemMeta}>
                      <span>{m.category || '未分类'}</span>
                      {m.tags.map((t) => (
                        <span key={t}>#{t}</span>
                      ))}
                    </span>
                    {m.content && (
                      <span className={styles.itemPreview}>
                        {stripTextColorTags(m.content).replace(/\s+/g, ' ').slice(0, 60)}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </section>

          {/* 右栏：Markdown 素材编辑区 */}
          <section className={styles.editorCol} aria-label="素材编辑器">
            {!activeItem ? (
              <div className={styles.emptyCol}>
                <p>从左侧选择一条素材，或点击「新建素材」开始整理你的个人申论素材库。</p>
                <p>支持自由分类、自由标签、Markdown 排版以及直接粘贴/拖入配图。</p>
              </div>
            ) : (
              <>
                <div className={styles.editorTop}>
                  <span className="num" style={{ color: 'var(--ink-3)', fontSize: 12 }}>
                    最近更新：{formatDateTime(activeItem.updatedAt)}
                  </span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {savedNotice && <span className={styles.savedBadge}>{savedNotice}</span>}
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      disabled={saving}
                      onClick={() => void saveCurrent()}
                    >
                      {saving ? '保存中…' : '保存'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => void handleDeleteMaterial(activeItem)}
                    >
                      <Trash2 size={12} /> 删除
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  className={styles.titleInput}
                  value={editTitle}
                  maxLength={200}
                  placeholder="素材标题"
                  aria-label="素材标题"
                  onChange={(e) => setEditTitle(e.target.value)}
                  onBlur={() => void saveCurrent()}
                />

                <div className={styles.metaInputs}>
                  <div className={styles.fieldGroup}>
                    <label className={styles.fieldLabel} htmlFor="sl-mat-cat">
                      所属分类（可直接输入新名）
                    </label>
                    <input
                      id="sl-mat-cat"
                      type="text"
                      list="sl-mat-cat-list"
                      className={styles.input}
                      value={editCategory}
                      maxLength={60}
                      placeholder="未分类"
                      onChange={(e) => setEditCategory(e.target.value)}
                      onBlur={() => void saveCurrent()}
                    />
                    <datalist id="sl-mat-cat-list">
                      {categories.map((c) => (
                        <option key={c.id} value={c.name} />
                      ))}
                    </datalist>
                  </div>
                  <div className={styles.fieldGroup}>
                    <label className={styles.fieldLabel} htmlFor="sl-mat-tags">
                      自由标签（空格或逗号分隔）
                    </label>
                    <input
                      id="sl-mat-tags"
                      type="text"
                      className={styles.input}
                      value={editTagsText}
                      placeholder="例如：基层治理 案例 金句"
                      onChange={(e) => setEditTagsText(e.target.value)}
                      onBlur={() => void saveCurrent()}
                    />
                  </div>
                </div>

                <div className={styles.noteWrap}>
                  <NoteEditor
                    key={`${activeItem.id}-${editorRevision}`}
                    value={editContent}
                    className={styles.editorBox}
                    placeholder="用 Markdown 整理素材，可直接粘贴或拖入配图…"
                    onChange={(md) => setEditContent(md)}
                    onBlur={() => void saveCurrent(editContentRef.current)}
                  />
                </div>
              </>
            )}
          </section>
        </div>
      </main>
    </Sheet>
  )
}
