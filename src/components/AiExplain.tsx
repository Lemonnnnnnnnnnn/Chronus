import { Suspense, lazy, useRef, useState, type RefObject } from 'react'
import { Maximize2, Minimize2, X } from 'lucide-react'
import styles from './AiExplain.module.css'
import type { AttemptView } from '../../shared/types'
import type { NoteApi } from './QuestionNote'

const AiContent = lazy(() => import('./AiContent'))

/** 「解析」标题行里的小入口，点开弹窗和 AI 对话 */
export default function AiExplain(props: { sessionId: string; attempt: AttemptView; noteApi?: RefObject<NoteApi | null> }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [large, setLarge] = useState(false)
  const [opened, setOpened] = useState(false)
  const { sessionId, attempt, noteApi } = props
  return (
    <>
      <button
        type="button"
        className={styles.inlineTrigger}
        title="就这道题和 AI 对话"
        onClick={() => {
          setOpened(true)
          dialog.current?.showModal()
        }}
      >
        <span className={styles.mark} aria-hidden>AI</span>
        AI 解析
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
          {opened && <Suspense fallback={<p role="status">正在加载 AI 解析…</p>}><AiContent sessionId={sessionId} attempt={attempt} noteApi={noteApi} /></Suspense>}
        </div>
      </dialog>
    </>
  )
}
