import { useState } from 'react'
import type { Annotation, DeepNotes } from '../../shared/types'
import RichText, { type AnnotationDraft } from './RichText'
import styles from './Notes.module.css'

/** 题库自带的解题思路是带少量标记的纯文本，这里把标记去掉、按行拆开 */

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 「1. 第1步：……」→「**第1步** ……」；没有「第 N 步」的只去掉序号 */
function stepText(s: string): string {
  const m = /^\d+\.\s*(第\d+步)[：:]\s*/.exec(s)
  if (m) return s.slice(m[0].length).replace(/^/, `**${m[1]}** `)
  return s.replace(/^\d+\.\s*/, '')
}

/** 纯文本转安全 html：先转义，再把 **粗体** 换成 <b>（内容是自家拼的，转义后就够了） */
function inline(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
}

/** 一条「标签 + 内容」：<div> 包着 dt/dd（dl 的合法写法），类名原样带上保住排版 */
function entry(k: string, inner: string): string {
  return `<div class="${styles.entry}"><dt>${k}</dt><dd>${inner}</dd></div>`
}

/** 把解题思路的各段拼成一段 html：结构、类名和原来的 React 版一致，只是改由 RichText 渲染以支持划词 */
function bodyHtml(data: DeepNotes): string {
  const steps = lines(data.reasoning).map(stepText)
  const pitfalls = lines(data.pitfalls).map((s) => s.replace(/^[-•]\s*/, '').replace(/^⚠\s*/, ''))
  const fastest = data.fastest.replace(/^⚡\s*/, '')
  const [motherHead, ...motherRest] = data.mother.split('**同类特征**').map((s) => s.trim())
  const mother = motherHead?.replace(/^>\s*🧩\s*/, '')
  const kinship = motherRest.join('').replace(/^[：:]\s*/, '')

  const parts: string[] = []
  if (data.askModel) parts.push(entry('提问模型', `<p>${inline(data.askModel)}</p>`))
  if (steps.length) {
    parts.push(
      entry(
        '推理步骤',
        `<ol class="${styles.steps}">${steps
          .map((s, i) => `<li><span class="${styles.stepNo} num">${String(i + 1).padStart(2, '0')}</span><span>${inline(s)}</span></li>`)
          .join('')}</ol>`,
      ),
    )
  }
  if (fastest) parts.push(entry('最快解法', `<p>${inline(fastest)}</p>`))
  if (pitfalls.length) {
    parts.push(entry('易错点', `<ul class="${styles.bullets}">${pitfalls.map((s) => `<li>${inline(s)}</li>`).join('')}</ul>`))
  }
  if (mother) parts.push(entry('母题思路', `<p>${inline(mother)}</p>`))
  if (kinship) parts.push(entry('同类特征', `<p>${inline(kinship)}</p>`))
  return `<dl class="${styles.body}">${parts.join('')}</dl>`
}

export default function Notes({
  data,
  annotations,
  onCreate,
  onUpdate,
  onRemove,
}: {
  data: DeepNotes
  /** 这道题的批注（调用方按 field = 'notes' 过滤好）；传了才启用划词 */
  annotations?: Annotation[]
  onCreate?: (draft: AnnotationDraft) => void
  onUpdate?: (id: string, patch: { color?: Annotation['color']; note?: string }) => void
  onRemove?: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const hasAny = data.askModel || lines(data.reasoning).length || data.fastest || lines(data.pitfalls).length || data.mother

  return (
    <section className={styles.notes}>
      <button type="button" className={styles.head} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={styles.caret} aria-hidden>
          {open ? '−' : '+'}
        </span>
        <span className="label">解题思路</span>
        {!open && data.askModel && <span className={styles.teaser}>{data.askModel}</span>}
      </button>
      {open && hasAny && (
        <RichText html={bodyHtml(data)} annotations={annotations} onCreate={onCreate} onUpdate={onUpdate} onRemove={onRemove} />
      )}
    </section>
  )
}
