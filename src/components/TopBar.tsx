import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import styles from './TopBar.module.css'

export type Tab = 'home' | 'stats' | 'settings'

const LINKS: { name: Tab; label: string; href: string }[] = [
  { name: 'home', label: '刷题', href: '#/' },
  { name: 'stats', label: '统计', href: '#/stats' },
  { name: 'settings', label: '设置', href: '#/settings' },
]

let versionRequest: Promise<string> | null = null

/** 顶栏：字标、三个页面的入口、版本号。答题页不用它——做题时不该顺手点到别处。 */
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

  return (
    <header className={styles.bar}>
      <a className={`${styles.wordmark} num`} href="#/" aria-label="Chronus 首页">
        Chronus<span className={styles.dot}>.</span>
      </a>
      <nav className={styles.nav} aria-label="主导航">
        {LINKS.map((l) => (
          <a key={l.name} href={l.href} aria-current={active === l.name ? 'page' : undefined}>
            {l.label}
          </a>
        ))}
      </nav>
      <span className={`${styles.version} num`}>{version ? `v${version}` : ''}</span>
    </header>
  )
}
