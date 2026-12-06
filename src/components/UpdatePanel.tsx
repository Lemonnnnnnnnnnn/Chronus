import { useEffect, useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import type { UpdateInfo } from '../../shared/types'
import styles from './UpdatePanel.module.css'

/**
 * 设置页「数据」下面的应用更新一行。
 * 只在打包后的应用里出现：浏览器开发模式下没有这套接口，开发模式启动的应用没有更新来源。
 */
export default function UpdatePanel() {
  const bridge = typeof window === 'undefined' ? undefined : window.Chronus
  const capable = !!bridge?.update
  const [info, setInfo] = useState<UpdateInfo | null>(null)

  useEffect(() => {
    if (!bridge?.update || !bridge.onUpdate) return
    let alive = true
    bridge.update().then(
      (current) => {
        if (alive) setInfo(current)
      },
      () => {},
    )
    const off = bridge.onUpdate((next) => setInfo(next))
    return () => {
      alive = false
      off()
    }
  }, [bridge])

  if (!capable || !bridge || !info?.supported) return null

  const { state } = info
  let text: ReactNode
  if (state.status === 'checking') text = '正在检查更新…'
  else if (state.status === 'available') {
    text = (
      <>
        有新版本 <b className="num">v{state.version}</b>
      </>
    )
  } else if (state.status === 'downloading') {
    text = (
      <>
        正在下载 <b className="num">v{state.version}</b>
      </>
    )
  } else if (state.status === 'ready') {
    text = (
      <>
        新版本 <b className="num">v{state.version}</b> 已下载，重启后生效
      </>
    )
  } else if (state.status === 'error') {
    // 没网、还没有发布过版本都会走到这里：不算故障，不抢注意力，具体原因放在悬停提示里
    text = (
      <span title={state.message}>检查更新没有成功，稍后再试</span>
    )
  } else text = info.checked ? '已是最新版本' : '有新版本时会在这里提示'

  const busy = state.status === 'checking' || state.status === 'downloading'
  return (
    <div className={styles.panel}>
      <span className={styles.text} role="status">
        {text}
      </span>
      {state.status === 'downloading' && (
        <span className={styles.bar} aria-hidden>
          <span className={styles.fill} style={{ width: `${state.percent}%` }} />
        </span>
      )}
      <span className={styles.actions}>
        {(state.status === 'available' || state.status === 'ready') && (
          <button type="button" className="btn btn--sm btn--primary" onClick={() => void bridge.installUpdate()}>
            {state.status === 'ready' ? '重启更新' : '去下载'}
          </button>
        )}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void bridge.checkUpdate()}>
          <RotateCw size={13} strokeWidth={1.75} aria-hidden />
          检查更新
        </button>
      </span>
    </div>
  )
}
