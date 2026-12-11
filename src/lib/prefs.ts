import { useEffect, useSyncExternalStore } from 'react'
import type { AnswerMode, Theme } from '../../shared/types'

/** 界面偏好存在本机浏览器存储里：主题要在首帧前生效，都不参与同步。 */
export interface Prefs {
  theme: Theme
  /** 作答方式不再提供配置界面：沿用设备上已存的值（没存过是 confirm），PracticeView 直接读 */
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

/** 把明暗写到 <html data-theme>，并让 Electron 窗口底色跟着变（拖动缩放时不闪白）。 */
function applyTheme(mode: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = mode
  window.Chronus?.setBackground(getComputedStyle(document.documentElement).getPropertyValue('--paper').trim())
}

export function useTheme(theme: Theme): void {
  useEffect(() => {
    const apply = () => applyTheme(resolved(theme))
    apply()
    const mq = mql()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
}

let inFlight: ViewTransition | undefined

/**
 * 用户主动切换主题：用 View Transition 做「百叶窗」过渡（样式见 styles/theme-transition.css），
 * 切换期间 <html> 带 data-vt="blinds"。系统要求减少动效、或浏览器不支持时直接切。
 * 系统明暗变化仍走 useTheme 即时生效，不过渡。
 */
export function setTheme(next: Theme): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('startViewTransition' in document)) {
    prefsStore.set({ theme: next })
    return
  }
  const html = document.documentElement
  html.dataset.vt = 'blinds'
  const transition = document.startViewTransition(() => {
    // 属性要在回调里同步写好，新快照拿到的才是终态；不能等 React 的 effect
    applyTheme(resolved(next))
    prefsStore.set({ theme: next })
  })
  inFlight = transition
  // 连点会让浏览器跳过前一个过渡，它的 finished 会被提前 settle（resolve 或 reject），所以只由最后那个负责清标记
  const done = () => {
    if (inFlight === transition) {
      delete html.dataset.vt
      inFlight = undefined
    }
  }
  transition.finished.then(done, done)
}
