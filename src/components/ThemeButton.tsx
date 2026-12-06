import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react'
import type { Theme } from '../../shared/types'
import { usePrefs } from '../lib/prefs'
import styles from './ThemeButton.module.css'

const THEME_LABEL: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' }
const THEME_ICON: Record<Theme, LucideIcon> = { system: Monitor, light: Sun, dark: Moon }
/** 点一下在浅色和深色之间切换。「跟随系统」只是没选过时的初始值，不是可切换的一档 */
const NEXT_THEME: Record<'light' | 'dark', 'light' | 'dark'> = { light: 'dark', dark: 'light' }

/** 主题切换按钮：顶栏和答题页共用 */
export default function ThemeButton() {
  const [prefs, setPrefs] = usePrefs()
  const theme = prefs.theme
  // 还在「跟随系统」时，从当前实际的明暗切到另一种；之后就在浅色 ↔ 深色之间往返
  const next =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'light'
        : 'dark'
      : NEXT_THEME[theme]
  const Icon = THEME_ICON[theme]
  return (
    <button
      type="button"
      className={styles.theme}
      aria-label={`主题：${THEME_LABEL[theme]}，点击切换为${THEME_LABEL[next]}`}
      title={`主题：${THEME_LABEL[theme]} · 点击切换为${THEME_LABEL[next]}`}
      onClick={(e) => {
        setPrefs({ theme: next })
        // 答题页里空格是「下一题」：点完按钮把焦点让开，免得空格又点到它
        e.currentTarget.blur()
      }}
    >
      <Icon size={14} strokeWidth={1.75} aria-hidden />
    </button>
  )
}
