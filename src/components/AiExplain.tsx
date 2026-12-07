import { Suspense, lazy, useRef, useState } from 'react'
import { Maximize2, Minimize2, X } from 'lucide-react'
import styles from './AiExplain.module.css'
import type { AttemptView } from '../../shared/types'

const AiContent = lazy(() => import('./AiContent'))

export default function AiExplain(props: { sessionId: string; attempt: AttemptView }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [large, setLarge] = useState(false)
  const [opened, setOpened] = useState(false)
  return (
    <section className={styles.ai}>
      <button type="button" className={styles.trigger} onClick={() => {
        setOpened(true)
        dialog.current?.showModal()
      }}>
        <span className={styles.mark} aria-hidden>AI</span> <span className={styles.title}>AI 解析</span><span className={styles.go}>打开 →</span>
      </button>
      <dialog ref={dialog} data-lightbox className={large ? styles.dialogLarge : styles.dialog} aria-label="AI 解析">
        <header className={styles.dialogHeader}>
          <strong>AI 解析</strong>
          <button type="button" className={styles.iconBtn} title={large ? '还原' : '放大'} aria-label={large ? '还原' : '放大'} onClick={() => setLarge(!large)}>
            {large ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          <button type="button" className={styles.iconBtn} title="关闭" aria-label="关闭" onClick={() => dialog.current?.close()}>
            <X size={16} />
          </button>
        </header>
        <div className={styles.dialogBody}>
          {opened && <Suspense fallback={<p role="status">正在加载 AI 解析…</p>}><AiContent {...props} /></Suspense>}
        </div>
      </dialog>
    </section>
  )
}
