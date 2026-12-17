import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderInput, Plus, Search, X } from 'lucide-react'
import { SHENLUN_MODULES, type BankInfo, type Subject, type TagInfo } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { useHashPath } from '../lib/router'
import styles from './TagManager.module.css'

/** 一个标签条目 = （大类, 名字）；大类 '' = 未归类 */
type Entry = TagInfo

/**
 * 标签管理（按科目隔离，按大类/题型分组，顶部可按名字搜索）：
 * - 行测：按题库一级大类（判断推理、资料分析……）分组，打标补全只列同大类的标签；
 * - 申论：按五大题型（归纳概括、综合分析、提出对策、贯彻执行、文章写作）分组，打标补全共享本科目全部标签。
 * 停练（不再练习）的标签不在这里出现——停练/恢复统一在题库管理页操作。
 * 题数可点，跳作答记录列表看挂了该标签的题。都是全局操作，随做题记录同步。
 */
export default function TagManager({ subject = 'xingce' }: { subject?: Subject }) {
  const [tags, setTags] = useState<Entry[] | null>(null)
  /** 当前科目题库的大类/题型列表（按题库顺序）：分组、归类下拉都用它 */
  const [modules, setModules] = useState<string[]>([])
  /** 正在改名 / 确认删除 / 归类的条目 */
  const [renaming, setRenaming] = useState<Entry | null>(null)
  const [confirming, setConfirming] = useState<Entry | null>(null)
  const [classifying, setClassifying] = useState<Entry | null>(null)
  /** 正在新增：module = null 是标题行的（大类用下拉选），string 是组头的（固定本组大类） */
  const [adding, setAdding] = useState<{ module: string | null } | null>(null)
  const [addModule, setAddModule] = useState('')
  const [draft, setDraft] = useState('')
  // 新增输入框的开关镜像成 ref：Esc 取消后失焦触发的 create() 要能知道已取消（state 闭包是旧的）
  const addingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  /** 搜索框：按标签名过筛（不分大小写，不分大类——结果里保留组头才知道标签归在哪） */
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const [, navigate] = useHashPath()

  const subjectQs = subject === 'shenlun' ? '?subject=shenlun' : ''

  const load = (): void => {
    api.get<{ tags: Entry[] }>(`/api/tags${subjectQs}`).then(
      (r) => setTags(r.tags),
      (err: unknown) => setError(describeError(err)),
    )
  }

  useEffect(() => {
    load()
    api.get<{ banks: Record<string, BankInfo> }>('/api/bank').then(
      (r) => {
        const bank = r.banks[subject]
        if (bank?.modules.length) {
          setModules(bank.modules.map((m) => m.module))
        } else if (subject === 'shenlun') {
          setModules([...SHENLUN_MODULES])
        } else {
          setModules([])
        }
      },
      () => {
        if (subject === 'shenlun') setModules([...SHENLUN_MODULES])
      },
    )
  }, [subject])

  // 两步确认的「确认删除」三秒后自动退回
  useEffect(() => {
    if (!confirming) return
    const t = window.setTimeout(() => setConfirming(null), 3000)
    return () => window.clearTimeout(t)
  }, [confirming])

  const sameEntry = (a: Entry | null, b: Entry): boolean => a !== null && a.tag === b.tag && a.module === b.module

  const q = query.trim().toLowerCase()
  /** 参与展示的条目：搜索时按名字过筛，空组随之消失 */
  const visible = useMemo(
    () => (tags ?? []).filter((t) => !q || t.tag.toLowerCase().includes(q)),
    [tags, q],
  )

  /** 分好的组：题库大类的按题库顺序，题库里没有的遗留大类随后，未归类垫底；空组不出 */
  const groups = useMemo(() => {
    const byModule = new Map<string, Entry[]>()
    for (const t of visible) {
      const list = byModule.get(t.module)
      if (list) list.push(t)
      else byModule.set(t.module, [t])
    }
    const known = new Set(modules)
    const out = modules.filter((m) => byModule.has(m))
    out.push(...[...byModule.keys()].filter((m) => m !== '' && !known.has(m)))
    if (byModule.has('')) out.push('')
    return out
  }, [visible, modules])

  const entriesOf = (module: string): Entry[] => visible.filter((t) => t.module === module)

  const startRename = (entry: Entry): void => {
    setRenaming(entry)
    setDraft(entry.tag)
    setConfirming(null)
    requestAnimationFrame(() => inputRef.current?.select())
  }

  const saveRename = async (): Promise<void> => {
    if (!renaming) return
    const to = draft.trim()
    const from = renaming
    setRenaming(null)
    if (!to || to === from.tag) return
    try {
      await api.put('/api/tags', { from: from.tag, to, module: from.module, subject })
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const remove = async (entry: Entry): Promise<void> => {
    // 两步：第一下记下来，再点同一个才真删
    if (!sameEntry(confirming, entry)) {
      setConfirming(entry)
      return
    }
    setConfirming(null)
    try {
      const qs = new URLSearchParams({ tag: entry.tag, module: entry.module })
      if (subject === 'shenlun') qs.set('subject', 'shenlun')
      await api.del(`/api/tags?${qs}`)
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const move = async (entry: Entry, to: string): Promise<void> => {
    setClassifying(null)
    if (to === entry.module) return
    try {
      await api.put('/api/tags/classify', { tag: entry.tag, from: entry.module, to, subject })
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const create = async (): Promise<void> => {
    if (!addingRef.current) {
      setAdding(null)
      return
    }
    addingRef.current = false
    const name = draft.trim()
    const module = adding?.module ?? addModule
    setAdding(null)
    if (!name) return
    try {
      await api.post('/api/tags', { tag: name, module, subject })
      setDraft('')
      load()
    } catch (err: unknown) {
      setError(describeError(err))
    }
  }

  const openAdd = (module: string | null): void => {
    setAdding({ module })
    setAddModule('')
    addingRef.current = true
    setRenaming(null)
    setConfirming(null)
    setClassifying(null)
    requestAnimationFrame(() => inputRef.current?.focus())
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
          {addChip(null)}
        </div>
        <p className={styles.note}>
          {subject === 'shenlun'
            ? '还没有申论标签。点「＋ 新增」建一个，或在申论答题工作台审题区点「标签」直接打标；答题页补全会共享本科目全部标签。'
            : '还没有标签。点「＋ 新增」建一个（选好大类），或者出对错后在题目栏点「标签」或按 T——打上的标签会归进那道题的大类。'}
        </p>
      </div>
    )

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <h1 className={styles.title}>{subject === 'shenlun' ? '申论标签' : '标签'}</h1>
        <div className={styles.actions}>
          <label className={styles.search}>
            <Search size={13} strokeWidth={1.75} aria-hidden />
            <input
              type="text"
              value={query}
              spellCheck={false}
              placeholder="搜索标签"
              aria-label="搜索标签"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setQuery('')
                }
              }}
            />
          </label>
          {addChip(null)}
        </div>
      </div>
      {q && groups.length === 0 ? (
        <p className={styles.note}>没有匹配「{query.trim()}」的标签。</p>
      ) : (
        <div className={styles.groups}>
        {groups.map((module) => (
          <section key={module || '未归类'} className={styles.group}>
            <div className={styles.groupHead}>
              <h2 className={styles.groupTitle}>{module || '未归类'}</h2>
              {module !== '' && addChip(module)}
            </div>
            {module === '' && (
              <p className={styles.hint}>
                {subject === 'shenlun'
                  ? '尚未归到具体题型的申论标签，点「归类」可整理到五大题型下；答题页补全仍可正常选用。'
                  : '未归类的标签不出现在打标时的选项里，点「归类」归到大类后才能选到。'}
              </p>
            )}
            <div className={styles.flow}>
              {entriesOf(module).map((t) =>
                sameEntry(renaming, t) ? (
                  <span key={`${t.module}:${t.tag}`} className={styles.editChip}>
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
                ) : sameEntry(classifying, t) ? (
                  // 归类中：chip 原地变成大类下拉，选中即挪；Esc / 点别处取消
                  <select
                    key={`${t.module}:${t.tag}`}
                    className={styles.select}
                    value={t.module}
                    autoFocus
                    aria-label={`归类 ${t.tag}`}
                    onChange={(e) => void move(t, e.target.value)}
                    onBlur={() => setClassifying(null)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        setClassifying(null)
                      }
                    }}
                  >
                    <option value={t.module}>{t.module || '未归类'}</option>
                    {modules
                      .filter((m) => m !== t.module)
                      .map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    {t.module !== '' && <option value="">未归类</option>}
                  </select>
                ) : (
                  <span
                    key={`${t.module}:${t.tag}`}
                    className={`${styles.chip}${sameEntry(confirming, t) ? ` ${styles.danger}` : ''}`}
                  >
                    <button
                      type="button"
                      className={styles.name}
                      title={sameEntry(confirming, t) ? '再点一次确认删除' : `点击改名 ${t.tag}`}
                      onClick={() => (sameEntry(confirming, t) ? void remove(t) : startRename(t))}
                    >
                      {sameEntry(confirming, t) ? '确认删除？' : t.tag}
                    </button>
                    {countView(t)}
                    <button
                      type="button"
                      className={styles.classify}
                      aria-label={`归类 ${t.tag}`}
                      title={sameEntry(confirming, t) ? '再点一次确认删除' : '归类到别的大类'}
                      onClick={() => {
                        setConfirming(null)
                        setClassifying(t)
                      }}
                    >
                      <FolderInput size={10} strokeWidth={2} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className={styles.x}
                      aria-label={`删除标签 ${t.tag}`}
                      title={sameEntry(confirming, t) ? '再点一次确认删除' : '删除标签'}
                      onClick={() => void remove(t)}
                    >
                      <X size={10} strokeWidth={2} aria-hidden />
                    </button>
                  </span>
                ),
              )}
              {adding?.module === module && addInput()}
            </div>
          </section>
        ))}
        </div>
      )}
    </div>
  )

  /** 题数可点：跳作答记录列表看挂了这个标签的题/篇，地址带 ?tags= 筛选
   *  （标签只能做题时打，有标必有作答）。0 条也不给跳（过去是空列表） */
  function countView(t: Entry) {
    if (t.count === 0) {
      return <span className={styles.count}>{t.count}</span>
    }
    const to =
      subject === 'shenlun'
        ? `/shenlun/history?tags=${encodeURIComponent(t.tag)}`
        : `/history/list?tags=${encodeURIComponent(t.tag)}`
    return (
      <button
        type="button"
        className={styles.countBtn}
        title={`看这 ${t.count} 道${subject === 'shenlun' ? '篇' : ''}题的作答记录`}
        aria-label={`查看 ${t.tag} 的作答记录`}
        onClick={() => navigate(to)}
      >
        {t.count}
      </button>
    )
  }

  /** 「＋ 新增」：标题行的（module = null，大类用下拉选）和组头的（固定本组）共用一套输入框状态，
   *  但只有点开的那一枚变成输入框 */
  function addChip(module: string | null) {
    if (adding?.module === module) return addInput()
    return (
      <button type="button" className={styles.addChip} onClick={() => openAdd(module)}>
        <Plus size={11} strokeWidth={1.75} aria-hidden />
        <span>新增</span>
      </button>
    )
  }

  /** 新增输入框：组头的只有名字；标题行的名字旁边带一个大类下拉（默认未归类） */
  function addInput() {
    return (
      <span className={styles.editChip}>
        <input
          ref={inputRef}
          className={styles.input}
          value={draft}
          maxLength={40}
          placeholder={adding?.module !== null ? '标签名，回车创建' : '标签名'}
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
              setAdding(null)
              setDraft('')
            }
          }}
          onBlur={() => void create()}
        />
        {adding?.module === null && (
          <select
            className={styles.moduleSelect}
            value={addModule}
            aria-label="新标签的大类"
            title="标签归到哪个大类；未归类的打标时选不到"
            onChange={(e) => setAddModule(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void create()
              }
            }}
          >
            <option value="">未归类</option>
            {modules.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
      </span>
    )
  }
}
