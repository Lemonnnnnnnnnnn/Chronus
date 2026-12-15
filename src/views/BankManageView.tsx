import { useEffect, useMemo, useState } from 'react'
import { Ban, Database, RotateCcw, Search, Tags } from 'lucide-react'
import type { BankManageInfo, TagInfo } from '../../shared/types'
import Sheet from '../components/Sheet'
import TopBar from '../components/TopBar'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { formatCount } from '../lib/format'
import { clearHomeMatchCache } from './HomeView'
import styles from './BankManageView.module.css'

/**
 * 题库管理页（行测）：
 * 集中管理刷题排除规则——目前支持按标签设为「不再练习」。
 * 规则按标签动态生效（随做题记录跨设备同步），只跳过首页默认组卷，不影响整套真题与历史记录。
 */
export default function BankManageView() {
  const [info, setInfo] = useState<BankManageInfo | null>(null)
  const [query, setQuery] = useState('')
  const [pendingTag, setPendingTag] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.get<BankManageInfo>('/api/bank/manage').then(
      (r) => setInfo(r),
      (err: unknown) => setError(describeError(err)),
    )
  }, [])

  const toggleTag = async (tag: string, nextRetired: boolean): Promise<void> => {
    if (pendingTag) return
    setPendingTag(tag)
    setError(null)
    try {
      const updated = await api.put<BankManageInfo>('/api/bank/retired-tags', {
        tag,
        retired: nextRetired,
        subject: 'xingce',
      })
      clearHomeMatchCache()
      setInfo(updated)
    } catch (err: unknown) {
      setError(describeError(err))
    } finally {
      setPendingTag(null)
    }
  }

  /** 按标签名快速过滤并按题库大类顺序分组，未归类垫底 */
  const groups = useMemo(() => {
    if (!info) return [] as Array<{ module: string; items: TagInfo[] }>
    const kw = query.trim().toLowerCase()
    const filtered = kw ? info.tags.filter((t) => t.tag.toLowerCase().includes(kw) || t.module.toLowerCase().includes(kw)) : info.tags
    const byModule = new Map<string, TagInfo[]>()
    for (const t of filtered) {
      const list = byModule.get(t.module)
      if (list) list.push(t)
      else byModule.set(t.module, [t])
    }
    const order = info.bank?.modules ?? []
    const known = new Set(order)
    const keys = [
      ...order.filter((m) => byModule.has(m)),
      ...[...byModule.keys()].filter((m) => m !== '' && !known.has(m)),
      ...(byModule.has('') ? [''] : []),
    ]
    return keys.map((module) => ({ module, items: byModule.get(module)! }))
  }, [info, query])

  const poolTotal = info?.pool ? info.pool.fresh + info.pool.review : null
  const retiredSet = useMemo(() => new Set(info?.retiredTags ?? []), [info])

  return (
    <Sheet>
      <TopBar active="bank" subject="xingce" />
      <main className={styles.body}>
        <section className={styles.card}>
          <div className={styles.head}>
            <div className={styles.headLeft}>
              <h1 className={styles.title}>
                <Database size={15} strokeWidth={1.75} aria-hidden />
                <span>题库管理</span>
              </h1>
              <p className={styles.desc}>
                设置首页自由组卷的排除规则：将某个标签设为「不再练习」后，首页组卷和练习池计数会自动跳过该标签下的全部题目，随时可恢复；整套真题保持整卷完整，不受停练影响。
              </p>
            </div>
            <a href="#/tags" className={styles.linkBtn}>
              <Tags size={13} strokeWidth={1.75} aria-hidden />
              <span>管理标签</span>
            </a>
          </div>

          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}

          {!info ? (
            <p className={styles.note}>正在加载…</p>
          ) : (
            <>
              <dl className={styles.facts}>
                <div>
                  <dt>行测题库</dt>
                  <dd className="num">
                    {info.bank ? `${formatCount(info.bank.questions)} 题` : '未安装'}
                    {info.bank && <span className={styles.version}>{info.bank.version}</span>}
                  </dd>
                </div>
                <div>
                  <dt>首页练习池</dt>
                  <dd className="num">
                    {poolTotal !== null ? `${formatCount(poolTotal)} 题可出` : '—'}
                  </dd>
                </div>
                <div>
                  <dt>停练标签</dt>
                  <dd className="num">
                    {info.retiredTags.length} 个
                    {info.retiredByTagsCount > 0 && (
                      <span className={styles.subFact}> · 排除 {formatCount(info.retiredByTagsCount)} 题</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>单题停练</dt>
                  <dd className="num">{formatCount(info.retiredQuestions)} 题</dd>
                </div>
              </dl>

              {info.retiredTags.length > 0 && (
                <div className={styles.retiredBar}>
                  <span className={styles.retiredLabel}>已停练标签</span>
                  <div className={styles.retiredList}>
                    {info.retiredTags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className={styles.retiredPill}
                        disabled={pendingTag !== null}
                        title={`恢复练习「${tag}」标签下的题目`}
                        onClick={() => void toggleTag(tag, false)}
                      >
                        <Ban size={11} strokeWidth={1.9} aria-hidden />
                        <span>{tag}</span>
                        <span className={styles.restore}>
                          <RotateCcw size={10} strokeWidth={2} aria-hidden />
                          恢复
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className={styles.toolbar}>
                <h2 className={styles.sectionTitle}>按标签不再练习</h2>
                <label className={styles.search}>
                  <Search size={13} strokeWidth={1.75} aria-hidden />
                  <input
                    type="text"
                    value={query}
                    spellCheck={false}
                    placeholder="筛选标签或大类…"
                    aria-label="筛选标签"
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
              </div>

              {info.tags.length === 0 ? (
                <p className={styles.note}>
                  还没有行测标签。先在答题页打标或去 <a href="#/tags">标签页</a> 新建标签，再回到这里设置不再练习。
                </p>
              ) : groups.length === 0 ? (
                <p className={styles.note}>没有匹配「{query.trim()}」的标签。</p>
              ) : (
                <div className={styles.groups}>
                  {groups.map(({ module, items }) => (
                    <section key={module || '未归类'} className={styles.group}>
                      <div className={styles.groupHead}>
                        <h3 className={styles.groupTitle}>{module || '未归类'}</h3>
                        <span className={`${styles.groupMeta} num`}>{items.length} 个标签</span>
                      </div>
                      <div className={styles.flow}>
                        {items.map((t) => {
                          const isRetired = retiredSet.has(t.tag)
                          const isPending = pendingTag === t.tag
                          return (
                            <button
                              key={`${t.module}:${t.tag}`}
                              type="button"
                              className={`${styles.tagBtn}${isRetired ? ` ${styles.tagBtnRetired}` : ''}`}
                              aria-pressed={isRetired}
                              disabled={pendingTag !== null}
                              title={
                                isRetired
                                  ? `点击恢复练习「${t.tag}」（${t.count} 题）`
                                  : `点击设为不再练习「${t.tag}」（${t.count} 题）`
                              }
                              onClick={() => void toggleTag(t.tag, !isRetired)}
                            >
                              {isRetired && <Ban size={11} strokeWidth={2} aria-hidden />}
                              <span className={styles.tagName}>{t.tag}</span>
                              <span className={`${styles.tagCount} num`}>{t.count}</span>
                              <span className={styles.tagAction}>
                                {isPending ? '…' : isRetired ? '已停练' : '停练'}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </Sheet>
  )
}
