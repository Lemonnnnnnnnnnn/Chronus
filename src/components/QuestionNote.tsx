import { useEffect, useRef, useState } from 'react'
import type { QuestionNote as SavedNote } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import NoteEditor from './NoteEditor'
import styles from './AiExplain.module.css'

const MAX_LENGTH = 20_000

export default function QuestionNote({ qid }: { qid: string }) {
  const path = `/api/notes/${encodeURIComponent(qid)}`
  const [saved, setSaved] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // 镜像一份到 ref：卸载时（切题）若还有没保存的内容，来不及走正常的失焦保存，这里兜底补一刀
  const textRef = useRef('')
  const savedRef = useRef<string | null>(null)
  const savingRef = useRef(false)
  textRef.current = text
  savedRef.current = saved
  savingRef.current = saving
  useEffect(() => {
    let cancelled = false
    api.get<SavedNote>(path).then(
      (note) => {
        if (cancelled) return
        setSaved(note.text)
        setText(note.text)
      },
      (err: unknown) => { if (!cancelled) setError(describeError(err)) },
    )
    return () => {
      cancelled = true
      const pending = textRef.current
      if (savedRef.current !== null && pending !== savedRef.current && !savingRef.current) {
        void api.put<SavedNote>(path, { text: pending }).catch(() => {})
      }
    }
  }, [path])
  const save = async () => {
    if (saving || saved === null || text === saved) return
    if (text.length > MAX_LENGTH) {
      setError(`笔记最长 ${MAX_LENGTH} 字，请精简后再保存`)
      return
    }
    setSaving(true)
    setError('')
    try {
      const note = await api.put<SavedNote>(path, { text })
      setSaved(note.text)
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className={styles.ai}>
      <div className={styles.note}>
        <span className="label">我的笔记</span>
        {saved === null
          ? error && <p role="alert">{error}</p>
          : <NoteEditor value={saved} placeholder="记录这道题的思路或易错点，支持 markdown 和 LaTeX（$x^2$）" onChange={setText} onBlur={() => void save()} />}
        {saved !== null && error && <p role="alert">{error}</p>}
      </div>
    </section>
  )
}
