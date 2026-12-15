import { useEffect, useState } from 'react'
import Sheet from './components/Sheet'
import PracticeView from './views/PracticeView'
import PapersView from './views/PapersView'
import WrongBookView from './views/WrongBookView'
import StarredView from './views/StarredView'
import HistoryView from './views/HistoryView'
import GroupsView from './views/GroupsView'
import SettingsView from './views/SettingsView'
import TagsView from './views/TagsView'
import BankManageView from './views/BankManageView'
import HomeView from './views/HomeView'
import ShenlunPracticeView from './views/ShenlunPracticeView'
import ShenlunMaterialsView from './views/ShenlunMaterialsView'
import ShenlunLibraryView from './views/ShenlunLibraryView'
import ShenlunHistoryView from './views/ShenlunHistoryView'
import ShenlunRubricsView from './views/ShenlunRubricsView'
import ShenlunStatsView from './views/ShenlunStatsView'
import ShenlunWorkView from './views/ShenlunWorkView'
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
    case 'papers':
      return <PapersView />
    case 'wrong':
      return <WrongBookView />
    case 'starred':
      return <StarredView />
    case 'history':
      return <HistoryView />
    case 'groups':
      return <GroupsView />
    case 'settings':
      return <SettingsView />
    case 'tags':
      return <TagsView subject="xingce" />
    case 'bank':
      return <BankManageView />
    case 'shenlun':
      if (route.sub === 'materials') return <ShenlunMaterialsView />
      if (route.sub === 'starred') return <ShenlunLibraryView />
      if (route.sub === 'history') return <ShenlunHistoryView />
      if (route.sub === 'tags') return <TagsView subject="shenlun" />
      if (route.sub === 'rubrics') return <ShenlunRubricsView />
      if (route.sub === 'stats') return <ShenlunStatsView />
      return <ShenlunPracticeView />
    case 'shenlun-work':
      return <ShenlunWorkView key={route.qid} qid={route.qid} attemptId={route.attemptId} />
    case 'practice':
      // key 只用会话 id：换一组题才整个答题页重来；回看的题号（seq）在页内跟着地址走，
      // 整页重挂载会让每切一题都重新拉会话、闪一遍加载态。ctx 是从哪个列表进来的（?from=…）：下一题沿列表走
      return <PracticeView key={route.id} id={route.id} seq={route.seq} ctx={route.query} />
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
