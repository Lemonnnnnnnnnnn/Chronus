import type { ReactNode } from 'react'
import type { ModuleGroup } from '../lib/group'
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
