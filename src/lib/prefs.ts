import { useEffect, useSyncExternalStore } from 'react'
import type { AnswerMode, Theme } from '../../shared/types'

/** 界面偏好存在本机浏览器存储里：主题要在首帧前生效，作答方式各设备可以不同，都不参与同步。 */
export interface Prefs {
  theme: Theme
  answerMode: AnswerMode
}

const KEY = 'chronus.prefs'

const defaults: Prefs = {
  theme: 'system',
  answerMode: 'confirm',
}

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<Prefs>
    return {
      theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
      answerMode: parsed.answerMode === 'instant' ? 'instant' : 'confirm',
    }
  } catch {
    return defaults
  }
}

let current = load()
const listeners = new Set<() => void>()

export const prefsStore = {
  get: () => current,
  set(next: Partial<Prefs>) {
    current = { ...current, ...next }
    try {
      localStorage.setItem(KEY, JSON.stringify(current))
    } catch {
      /* 存不下就只在本次运行内生效 */
    }
    for (const l of listeners) l()
  },
  subscribe(l: () => void) {
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  },
}

export function usePrefs(): [Prefs, (next: Partial<Prefs>) => void] {
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.get)
  return [prefs, prefsStore.set]
}

const mql = () => window.matchMedia('(prefers-color-scheme: dark)')

function resolved(theme: Theme): 'light' | 'dark' {
  return theme === 'system' ? (mql().matches ? 'dark' : 'light') : theme
}

/** 把主题写到 <html data-theme>，并让 Electron 窗口底色跟着变（拖动缩放时不闪白）。 */
export function useTheme(theme: Theme): void {
  useEffect(() => {
    const apply = () => {
      const mode = resolved(theme)
      document.documentElement.dataset.theme = mode
      window.Chronus?.setBackground(getComputedStyle(document.documentElement).getPropertyValue('--paper').trim())
    }
    apply()
    const mq = mql()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
}
