import { useEffect, useState } from 'react'
import { BookOpen, FileText, History, type LucideIcon, PenLine, ScrollText, Settings2, Star, Tags } from 'lucide-react'
import { api } from '../lib/api'
import ThemeButton from './ThemeButton'
import styles from './TopBar.module.css'

export type Tab = 'home' | 'papers' | 'wrong' | 'starred' | 'history' | 'tags' | 'shenlun' | 'settings'

const MAIN: { name: Tab; label: string; href: string; icon: LucideIcon }[] = [
  { name: 'home', label: '刷题', href: '#/', icon: PenLine },
  { name: 'papers', label: '整套练习', href: '#/papers', icon: FileText },
  { name: 'wrong', label: '错题本', href: '#/wrong', icon: BookOpen },
  { name: 'starred', label: '收藏', href: '#/starred', icon: Star },
  { name: 'history', label: '作答记录', href: '#/history', icon: History },
  { name: 'tags', label: '标签', href: '#/tags', icon: Tags },
  { name: 'shenlun', label: '申论', href: '#/shenlun', icon: ScrollText },
]
const EDGE: { name: Tab; label: string; href: string; icon: LucideIcon }[] = [
  { name: 'settings', label: '设置', href: '#/settings', icon: Settings2 },
]

let versionRequest: Promise<string> | null = null

/** 顶栏：字标、刷题 / 错题本 / 收藏 / 作答记录在左；主题切换和设置退到视野边缘；版本号在最右。答题页不用它——做题时不该顺手点到别处。 */
export default function TopBar({ active }: { active: Tab }) {
  const [version, setVersion] = useState('')

  useEffect(() => {
    // 接口要等 bootstrap 之后才能调，所以放在 effect 里
    versionRequest ??= api.get<{ version: string }>('/api/health').then(
      (h) => h.version,
      () => '',
    )
    versionRequest.then(setVersion)
  }, [])

  const link = (l: (typeof MAIN)[number]) => (
    <a key={l.name} href={l.href} aria-current={active === l.name ? 'page' : undefined}>
      <l.icon size={14} strokeWidth={1.75} aria-hidden />
      {l.label}
    </a>
  )

  return (
    <header className={styles.bar}>
      <a className={`${styles.wordmark} num`} href="#/" aria-label="Chronus 首页">
        Chronus<span className={styles.dot}>.</span>
      </a>
      <nav className={styles.nav} aria-label="主导航">
        {MAIN.map(link)}
      </nav>
      <nav className={styles.edge} aria-label="次级导航">
        <ThemeButton />
        {EDGE.map(link)}
      </nav>
      <span className={`${styles.version} num`}>{version ? `v${version}` : ''}</span>
    </header>
  )
}
