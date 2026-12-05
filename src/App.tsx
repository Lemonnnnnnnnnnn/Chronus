import { useEffect, useState } from 'react'
import Sheet from './components/Sheet'
import TopBar from './components/TopBar'
import PracticeView from './views/PracticeView'
import StatsView from './views/StatsView'
import SettingsView from './views/SettingsView'
import HomeView from './views/HomeView'
import { bootstrap } from './lib/api'
import { parseRoute, useHashPath } from './lib/router'
import { usePrefs, useTheme } from './lib/prefs'
import styles from './App.module.css'

export default function App() {
  const [boot, setBoot] = useState<{ ok: true } | { ok: false; error: string }>({ ok: true })
  const [prefs] = usePrefs()
  const [path] = useHashPath()
  useTheme(prefs.theme)

  useEffect(() => {
    bootstrap().then(
      () => setBoot({ ok: true }),
      (err) => setBoot({ ok: false, error: String(err) }),
    )
  }, [])

  const route = parseRoute(path)
  if (!boot.ok) {
    return (
      <Sheet>
        <div className={styles.center}>
          <p className="label">启动失败</p>
          <p>{boot.error}</p>
        </div>
      </Sheet>
    )
  }

  switch (route.name) {
    case 'home':
      return <HomeView />
    case 'stats':
      return <StatsView />
    case 'settings':
      return <SettingsView />
    case 'practice':
      // 以会话 id（和回看的题号）作为 key：换一组题、换一道题回看时整个答题页从头开始
      return <PracticeView key={route.seq ? `${route.id}/${route.seq}` : route.id} id={route.id} seq={route.seq} />
    default:
      return (
        <Sheet>
          <div className={styles.center}>
            <p className="label">404</p>
            <p>没有这个页面。</p>
            <a className="btn" href="#/">
              回到首页
            </a>
          </div>
        </Sheet>
      )
  }
}
