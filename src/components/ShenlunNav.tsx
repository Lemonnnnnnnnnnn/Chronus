import { BarChart3, BookmarkCheck, FileText, FolderKanban, type LucideIcon } from 'lucide-react'
import styles from './ShenlunNav.module.css'

export type ShenlunSubTab = 'practice' | 'materials' | 'history' | 'rubrics'

const ITEMS: { id: ShenlunSubTab; label: string; href: string; icon: LucideIcon }[] = [
  { id: 'practice', label: '练习（套卷 / 题型专项）', href: '#/shenlun', icon: FileText },
  { id: 'materials', label: '素材', href: '#/shenlun/materials', icon: FolderKanban },
  { id: 'history', label: '记录与统计', href: '#/shenlun/history', icon: BarChart3 },
  { id: 'rubrics', label: '评分准则', href: '#/shenlun/rubrics', icon: BookmarkCheck },
]

/** 申论模块内部的二级导航栏：贴在顶栏之下，靠发丝线与朱砂底线区分当前页 */
export default function ShenlunNav({ active, meta }: { active: ShenlunSubTab; meta?: string }) {
  return (
    <nav className={styles.subbar} aria-label="申论功能导航">
      {ITEMS.map((item) => (
        <a
          key={item.id}
          href={item.href}
          className={styles.tab}
          aria-current={active === item.id ? 'page' : undefined}
        >
          <item.icon size={13} strokeWidth={1.75} aria-hidden />
          <span>{item.label}</span>
        </a>
      ))}
      {meta && <span className={`${styles.meta} num`}>{meta}</span>}
    </nav>
  )
}
