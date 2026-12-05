import { useState, type ReactNode } from 'react'
import type { DeepNotes } from '../../shared/types'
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

/** 最小的一套行内标记：**粗体** */
function Bold({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g)
  return <>{parts.map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p))}</>
}

export default function Notes({ data }: { data: DeepNotes }) {
  const [open, setOpen] = useState(false)

  const steps = lines(data.reasoning).map(stepText)
  const pitfalls = lines(data.pitfalls).map((s) => s.replace(/^[-•]\s*/, '').replace(/^⚠\s*/, ''))
  const fastest = data.fastest.replace(/^⚡\s*/, '')
  const [motherHead, ...motherRest] = data.mother.split('**同类特征**').map((s) => s.trim())
  const mother = motherHead?.replace(/^>\s*🧩\s*/, '')
  const kinship = motherRest.join('').replace(/^[：:]\s*/, '')

  const hasAny = data.askModel || steps.length || fastest || pitfalls.length || mother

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
        <dl className={styles.body}>
          {data.askModel && (
            <Entry k="提问模型">
              <p>
                <Bold text={data.askModel} />
              </p>
            </Entry>
          )}
          {steps.length > 0 && (
            <Entry k="推理步骤">
              <ol className={styles.steps}>
                {steps.map((s, i) => (
                  <li key={i}>
                    <span className={`${styles.stepNo} num`}>{String(i + 1).padStart(2, '0')}</span>
                    <span>
                      <Bold text={s} />
                    </span>
                  </li>
                ))}
              </ol>
            </Entry>
          )}
          {fastest && (
            <Entry k="最快解法">
              <p>
                <Bold text={fastest} />
              </p>
            </Entry>
          )}
          {pitfalls.length > 0 && (
            <Entry k="易错点">
              <ul className={styles.bullets}>
                {pitfalls.map((s, i) => (
                  <li key={i}>
                    <Bold text={s} />
                  </li>
                ))}
              </ul>
            </Entry>
          )}
          {mother && (
            <Entry k="母题思路">
              <p>
                <Bold text={mother} />
              </p>
            </Entry>
          )}
          {kinship && (
            <Entry k="同类特征">
              <p>
                <Bold text={kinship} />
              </p>
            </Entry>
          )}
        </dl>
      )}
    </section>
  )
}

function Entry({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className={styles.entry}>
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  )
}
