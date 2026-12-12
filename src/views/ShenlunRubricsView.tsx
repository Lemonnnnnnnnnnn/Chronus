import { useEffect, useMemo, useState, type SyntheticEvent } from 'react'
import { Edit2, Plus, Power, Trash2 } from 'lucide-react'
import { SHENLUN_MODULES, type ShenlunRubric, type ShenlunRubricScope } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import styles from './ShenlunRubricsView.module.css'

const SCOPES: { value: ShenlunRubricScope; label: string }[] = [
  { value: 'global', label: '通用（全部题型）' },
  ...SHENLUN_MODULES.map((m) => ({ value: m as ShenlunRubricScope, label: m })),
]

const scopeLabel = (scope: ShenlunRubricScope) => (scope === 'global' ? '通用' : scope)

/**
 * 可选评分准则管理页：
 * - 全部准则默认为空且完全可选，不填也可以正常进行 AI 批改；
 * - 用户可自由为通用或五大题型写下自己总结的注意项（如公文格式、字数扣分、序号要求等），
 *   启用后 AI 批改对应题型时自动带入，并在结果里逐条对照检查；所有准则随同步仓库跨设备同步。
 */
export default function ShenlunRubricsView() {
  const [rubrics, setRubrics] = useState<ShenlunRubric[]>([])
  const [scopeFilter, setScopeFilter] = useState<string>('all')
  const [creating, setCreating] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [scope, setScope] = useState<ShenlunRubricScope>('global')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const reload = async () => {
    try {
      const r = await api.get<{ rubrics: ShenlunRubric[] }>('/api/shenlun/rubrics')
      setRubrics(r.rubrics)
    } catch (err) {
      setError(describeError(err))
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  const filtered = useMemo(() => {
    if (scopeFilter === 'all') return rubrics
    return rubrics.filter((r) => r.scope === scopeFilter)
  }, [rubrics, scopeFilter])

  const openCreate = () => {
    setEditingId(null)
    setScope(scopeFilter !== 'all' ? (scopeFilter as ShenlunRubricScope) : 'global')
    setTitle('')
    setContent('')
    setCreating(true)
  }

  const openEdit = (r: ShenlunRubric) => {
    setEditingId(r.id)
    setScope(r.scope)
    setTitle(r.title)
    setContent(r.content)
    setCreating(true)
  }

  const submitForm = async (e: SyntheticEvent) => {
    e.preventDefault()
    if (!title.trim() || !content.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      if (editingId) {
        await api.put(`/api/shenlun/rubrics/${encodeURIComponent(editingId)}`, {
          scope,
          title: title.trim(),
          content: content.trim(),
        })
      } else {
        await api.post('/api/shenlun/rubrics', {
          scope,
          title: title.trim(),
          content: content.trim(),
          enabled: true,
        })
      }
      setCreating(false)
      setEditingId(null)
      setTitle('')
      setContent('')
      await reload()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }

  const toggleEnabled = async (r: ShenlunRubric) => {
    setError('')
    try {
      const res = await api.put<{ rubric: ShenlunRubric }>(`/api/shenlun/rubrics/${encodeURIComponent(r.id)}`, {
        enabled: !r.enabled,
      })
      setRubrics((prev) => prev.map((item) => (item.id === r.id ? res.rubric : item)))
    } catch (err) {
      setError(describeError(err))
    }
  }

  const remove = async (r: ShenlunRubric) => {
    if (!window.confirm(`确认删除评分准则「${r.title}」？`)) return
    setError('')
    try {
      await api.del(`/api/shenlun/rubrics/${encodeURIComponent(r.id)}`)
      setRubrics((prev) => prev.filter((item) => item.id !== r.id))
    } catch (err) {
      setError(describeError(err))
    }
  }

  const enabledCount = rubrics.filter((r) => r.enabled).length

  return (
    <Sheet>
      <TopBar active="rubrics" subject="shenlun" />
      <main className={styles.page}>
        <div className={styles.header}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'baseline' }}>
            <h1 className={styles.title}>评分准则（可选）</h1>
            <span className="num" style={{ color: 'var(--ink-3)', fontSize: 13 }}>
              已启用 {enabledCount} / {rubrics.length} 条
            </span>
          </div>
          <button type="button" className="btn btn--primary btn--sm" onClick={openCreate}>
            <Plus size={13} aria-hidden />
            <span>新增准则</span>
          </button>
        </div>

        <div className={styles.notice}>
          这里的每一条评分准则都是<strong>完全可选</strong>的——即使全部留空，AI 批改也会严格基于给定材料、题干要求和参考答案进行有据点评。
          如果你希望 AI 重点检查自己总结的考场规范（例如：公文格式要素、错别字与标点、分条总括词、大作文字数底线等），可以在此添加并按需启停；
          改动准则后，同一份作答再次点 AI 批改会自动按新准则重新评估。
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {creating && (
          <form className={styles.formCard} onSubmit={submitForm}>
            <span className="label">{editingId ? '编辑评分准则' : '新增评分准则'}</span>
            <div className={styles.formRow}>
              <select
                className={styles.select}
                aria-label="适用范围"
                value={scope}
                onChange={(e) => setScope(e.target.value as ShenlunRubricScope)}
              >
                {SCOPES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className={styles.input}
                value={title}
                maxLength={120}
                placeholder="准则简短标题（如：公文格式完整性、分条前置总括词）"
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <textarea
              className={styles.textarea}
              value={content}
              maxLength={4000}
              placeholder="写清楚具体检查要求，AI 批改时将逐条对照你的作答给出反馈…"
              onChange={(e) => setContent(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  setCreating(false)
                  setEditingId(null)
                }}
              >
                取消
              </button>
              <button type="submit" className="btn btn--sm btn--primary" disabled={!title.trim() || !content.trim() || saving}>
                {saving ? '保存中…' : '保存准则'}
              </button>
            </div>
          </form>
        )}

        <div className={styles.scopeBar} role="tablist" aria-label="按适用范围筛选准则">
          <button
            type="button"
            className={`${styles.chip}${scopeFilter === 'all' ? ` ${styles.chipOn}` : ''}`}
            onClick={() => setScopeFilter('all')}
          >
            全部（{rubrics.length}）
          </button>
          {SCOPES.map((s) => {
            const cnt = rubrics.filter((r) => r.scope === s.value).length
            return (
              <button
                key={s.value}
                type="button"
                className={`${styles.chip}${scopeFilter === s.value ? ` ${styles.chipOn}` : ''}`}
                onClick={() => setScopeFilter(s.value)}
              >
                {s.value === 'global' ? '通用' : s.label}（{cnt}）
              </button>
            )
          })}
        </div>

        <section className={styles.listCard}>
          {filtered.length === 0 ? (
            <div className={styles.empty}>
              <p>当前范围还没有配置评分准则。</p>
              <p style={{ marginTop: 8 }}>不配置也能正常使用 AI 批改；需要时点右上角「新增准则」即可。</p>
            </div>
          ) : (
            filtered.map((r) => (
              <div key={r.id} className={`${styles.item}${!r.enabled ? ` ${styles.itemDisabled}` : ''}`}>
                <div className={styles.itemHead}>
                  <div className={styles.itemLeft}>
                    <span className={`${styles.scopeBadge}${r.scope === 'global' ? ` ${styles.scopeGlobal}` : ''}`}>
                      {scopeLabel(r.scope)}
                    </span>
                    <span className={styles.itemTitle}>{r.title}</span>
                  </div>
                  <div className={styles.itemActions}>
                    <button
                      type="button"
                      className={`${styles.toggle}${r.enabled ? ` ${styles.toggleOn}` : ''}`}
                      aria-pressed={r.enabled}
                      onClick={() => void toggleEnabled(r)}
                    >
                      <Power size={12} />
                      <span>{r.enabled ? '已启用' : '已停用'}</span>
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => openEdit(r)}>
                      <Edit2 size={12} /> 编辑
                    </button>
                    <button type="button" className="btn btn--sm btn--ghost" onClick={() => void remove(r)}>
                      <Trash2 size={12} /> 删除
                    </button>
                  </div>
                </div>
                <div className={styles.itemBody}>{r.content}</div>
              </div>
            ))
          )}
        </section>
      </main>
    </Sheet>
  )
}
