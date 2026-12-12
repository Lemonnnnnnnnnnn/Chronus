import type { ReactNode } from 'react'
import type { ModuleGroup, CategorySection } from '../lib/group'
import styles from './QuestionList.module.css'

/**
 * 按模块、大类分节的题目列表。模块节标题带题数（错题本和收藏的节标题上还有重做入口），
 * 大类在模块下再分小组；模块里只有一个大类时不再单独立小标题。
 */
export default function QuestionGroups<T extends { module: string; category: string }>({
  groups,
  render,
  redo,
}: {
  groups: ModuleGroup<T>[]
  /** 每道题的行（自带 li 格子） */
  render: (item: T) => ReactNode
  /** 模块节标题右侧的重做入口；不传就不显示 */
  redo?: (module: string, count: number) => ReactNode
}) {
  return (
    <div>
      {groups.map((g) => (
        <section key={g.module} className={styles.group}>
          <div className={styles.groupHead}>
            <h2 className={styles.groupName}>{g.module}</h2>
            <span className={`${styles.groupCount} num`}>{g.total} 题</span>
            {redo?.(g.module, g.total)}
          </div>
          {g.categories.map((c) => (
            <div key={c.category}>
              {g.categories.length > 1 && <p className={styles.groupCat}>{c.category} · {c.items.length}</p>}
              <ul className={styles.list}>{c.items.map(render)}</ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

/**
 * 以大类为单位的分节列表（作答记录的下钻列表用）：一节一个（模块, 大类），
 * 节头是大类名和条数；同名大类跨多个模块时在名字后面补上模块名，免得分不清是哪块。
 */
export function CategorySections<T extends { module: string; category: string }>({
  sections,
  unit = '题',
  render,
}: {
  sections: CategorySection<T>[]
  /** 节头条数的单位：题目列表是「题」，作答列表是「次」 */
  unit?: string
  /** 每条的行（自带 li 格子） */
  render: (item: T) => ReactNode
}) {
  const seen = new Set<string>()
  const ambiguous = new Set<string>()
  for (const s of sections) {
    if (seen.has(s.category)) ambiguous.add(s.category)
    seen.add(s.category)
  }
  return (
    <div>
      {sections.map((s) => (
        <section key={`${s.module}\n${s.category}`} className={styles.group}>
          <div className={styles.groupHead}>
            <h2 className={styles.groupName}>{ambiguous.has(s.category) ? `${s.category} · ${s.module}` : s.category}</h2>
            <span className={`${styles.groupCount} num`}>
              {s.items.length} {unit}
            </span>
          </div>
          <ul className={styles.list}>{s.items.map(render)}</ul>
        </section>
      ))}
    </div>
  )
}
