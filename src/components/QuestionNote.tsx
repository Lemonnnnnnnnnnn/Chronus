import { useEffect, useRef, useState, type RefObject } from 'react'
import type { QuestionNote as SavedNote } from '../../shared/types'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { normalizeMathDelimiters } from '../lib/markdown'
import NoteEditor from './NoteEditor'
import styles from './AiExplain.module.css'

const MAX_LENGTH = 20_000

/** 给 AI 弹窗等外部组件的追加入口：把 markdown 合进当前笔记并立即保存 */
export interface NoteApi {
  append(markdown: string): Promise<{ ok: true } | { ok: false; reason: string }>
}

export default function QuestionNote({ qid, apiRef }: { qid: string; apiRef: RefObject<NoteApi | null> }) {
  const path = `/api/notes/${encodeURIComponent(qid)}`
  const [saved, setSaved] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // 追加内容后要重建编辑器才看得见（编辑器只吃初始值），递增它换 key
  const [revision, setRevision] = useState(0)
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

  // 给 AI 弹窗的追加入口。合并时用 textRef（编辑器当前内容，含没保存的草稿），不会覆盖用户正在写的东西
  useEffect(() => {
    apiRef.current = {
      append: async (markdown) => {
        if (savedRef.current === null) return { ok: false, reason: '笔记还没加载好' }
        // AI 回答里的 \(…\) 定界符 MilkDown 不认（解析时反斜杠被转义吃掉），入库前先归一化成 $…$
        const normalized = normalizeMathDelimiters(markdown)
        const merged = textRef.current + normalized
        if (merged.length > MAX_LENGTH) return { ok: false, reason: `笔记最长 ${MAX_LENGTH} 字，装不下了` }
        try {
          const note = await api.put<SavedNote>(path, { text: merged })
          setSaved(note.text)
          setText(merged)
          setRevision((r) => r + 1)
          return { ok: true }
        } catch (err) {
          return { ok: false, reason: describeError(err) }
        }
      },
    }
    return () => { apiRef.current = null }
  }, [apiRef, path])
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
          : <NoteEditor key={`${qid}-${revision}`} value={saved} placeholder="记录这道题的思路或易错点，支持 markdown 和 LaTeX（$x^2$）" onChange={setText} onBlur={() => void save()} />}
        {saved !== null && error && <p role="alert">{error}</p>}
      </div>
    </section>
  )
}
