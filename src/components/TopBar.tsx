import { useEffect, useState } from 'react'
import {
  BookmarkCheck,
  BookOpen,
  Database,
  FileText,
  FolderKanban,
  History,
  type LucideIcon,
  PenLine,
  Settings2,
  Star,
  Tags,
} from 'lucide-react'
import type { Subject } from '../../shared/types'
import { api } from '../lib/api'
import ThemeButton from './ThemeButton'
import styles from './TopBar.module.css'

export type Tab =
  | 'home'
  | 'papers'
  | 'wrong'
  | 'starred'
  | 'history'
  | 'tags'
  | 'bank'
  | 'practice'
  | 'materials'
  | 'rubrics'
  | 'stats'
  | 'settings'

interface NavItem {
  name: Tab
  label: string
  href: string
  icon: LucideIcon
}

/** 行测主导航（与既有入口保持一致） */
const XINGCE_MAIN: NavItem[] = [
  { name: 'home', label: '刷题', href: '#/', icon: PenLine },
  { name: 'papers', label: '整套练习', href: '#/papers', icon: FileText },
  { name: 'wrong', label: '错题本', href: '#/wrong', icon: BookOpen },
  { name: 'starred', label: '收藏', href: '#/starred', icon: Star },
  { name: 'history', label: '作答记录', href: '#/history', icon: History },
  { name: 'tags', label: '标签', href: '#/tags', icon: Tags },
  { name: 'bank', label: '题库管理', href: '#/bank', icon: Database },
]

/** 申论主导航（三个公共页复用收藏 / 作答记录 / 标签，底层按 subject 严格隔离） */
const SHENLUN_MAIN: NavItem[] = [
  { name: 'practice', label: '练习', href: '#/shenlun', icon: PenLine },
  { name: 'materials', label: '素材', href: '#/shenlun/materials', icon: FolderKanban },
  { name: 'starred', label: '收藏', href: '#/shenlun/starred', icon: Star },
  { name: 'history', label: '作答记录', href: '#/shenlun/history', icon: History },
  { name: 'tags', label: '标签', href: '#/shenlun/tags', icon: Tags },
  { name: 'rubrics', label: '评分准则', href: '#/shenlun/rubrics', icon: BookmarkCheck },
]

const EDGE: NavItem[] = [{ name: 'settings', label: '设置', href: '#/settings', icon: Settings2 }]

const SHARED_TABS: Record<'starred' | 'history' | 'tags', Record<Subject, string>> = {
  starred: { xingce: '#/starred', shenlun: '#/shenlun/starred' },
  history: { xingce: '#/history', shenlun: '#/shenlun/history' },
  tags: { xingce: '#/tags', shenlun: '#/shenlun/tags' },
}

/** 切换科目时的跳转目标：公共页切到目标科目的同一公共页，科目专属页切到目标科目首页 */
function switchHref(active: Tab, target: Subject): string {
  if (active === 'starred' || active === 'history' || active === 'tags') {
    return SHARED_TABS[active][target]
  }
  return target === 'shenlun' ? '#/shenlun' : '#/'
}

let versionRequest: Promise<string> | null = null

/**
 * 顶栏：
 * 字标 Chronus. 旁置「行测 | 申论」两段式科目切换，主导航随当前科目切换；
 * 主题切换与设置退到视野边缘，版本号在最右。答题页不使用顶栏。
 */
export default function TopBar({ active, subject = 'xingce' }: { active: Tab; subject?: Subject }) {
  const [version, setVersion] = useState('')

  useEffect(() => {
    // 接口要等 bootstrap 之后才能调，所以放在 effect 里
    versionRequest ??= api.get<{ version: string }>('/api/health').then(
      (h) => h.version,
      () => '',
    )
    versionRequest.then(setVersion)
  }, [])

  const main = subject === 'shenlun' ? SHENLUN_MAIN : XINGCE_MAIN

  const link = (l: NavItem) => (
    <a key={l.name} href={l.href} aria-current={active === l.name ? 'page' : undefined}>
      <l.icon size={14} strokeWidth={1.75} aria-hidden />
      {l.label}
    </a>
  )

  return (
    <header className={styles.bar}>
      <a
        className={`${styles.wordmark} num`}
        href={subject === 'shenlun' ? '#/shenlun' : '#/'}
        aria-label={subject === 'shenlun' ? 'Chronus 申论首页' : 'Chronus 行测首页'}
      >
        Chronus<span className={styles.dot}>.</span>
      </a>
      <div className={styles.subjectSwitch} role="group" aria-label="切换科目">
        <a
          href={switchHref(active, 'xingce')}
          className={styles.subjectBtn}
          aria-current={subject === 'xingce' ? 'true' : undefined}
        >
          行测
        </a>
        <a
          href={switchHref(active, 'shenlun')}
          className={styles.subjectBtn}
          aria-current={subject === 'shenlun' ? 'true' : undefined}
        >
          申论
        </a>
      </div>
      <nav className={styles.nav} aria-label="主导航">
        {main.map(link)}
      </nav>
      <nav className={styles.edge} aria-label="次级导航">
        <ThemeButton />
        {EDGE.map(link)}
      </nav>
      <span className={`${styles.version} num`}>{version ? `v${version}` : ''}</span>
    </header>
  )
}
