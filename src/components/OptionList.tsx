import type { QType, QuestionOption } from '../../shared/types'
import RichText from './RichText'
import styles from './OptionList.module.css'

export type AnswerPhase = 'answering' | 'submitting' | 'submitted' | 'revealed'

interface OptionListProps {
  options: QuestionOption[]
  qtype: QType
  phase: AnswerPhase
  selection: string[]
  answer: string | null
  chosen: string | null
  onSelect: (key: string) => void
}

/** 每个选项的状态类名：提交前只有选中态，提交后才有对错颜色 */
function stateClass(phase: AnswerPhase, selected: boolean, key: string, answer: string | null, chosen: string | null): string {
  if (phase !== 'revealed') return selected ? styles.sel : ''
  const isAnswer = !!answer?.includes(key)
  const isChosen = !!chosen?.includes(key)
  if (isAnswer) return styles.ok
  if (isChosen) return styles.bad
  return styles.dim
}

/**
 * 选项：用发丝线分隔的一列。
 * 选项内容都为空时（图形推理的图在题干里，选项只是 A/B/C/D），改成一排方块。
 * 单选是一个单选组，多选是复选组——读屏软件和键盘都能正常用。
 */
export default function OptionList({ options, qtype, phase, selection, answer, chosen, onSelect }: OptionListProps) {
  const locked = phase !== 'answering'
  const multi = qtype === 'multi'
  const letterOnly = options.every((o) => !o.html.trim())

  if (letterOnly) {
    return (
      <div className={styles.tiles} role={multi ? 'group' : 'radiogroup'} aria-label="选项">
        {options.map((o) => {
          const cls = stateClass(phase, selection.includes(o.key), o.key, answer, chosen)
          return (
            <button
              key={o.key}
              type="button"
              className={`${styles.tile} ${cls}`}
              role={multi ? 'checkbox' : 'radio'}
              aria-checked={selection.includes(o.key)}
              disabled={locked}
              onClick={() => onSelect(o.key)}
            >
              {o.key}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <ol className={styles.options}>
      {options.map((o) => {
        const selected = selection.includes(o.key)
        const isAnswer = phase === 'revealed' && !!answer?.includes(o.key)
        const isChosen = phase === 'revealed' && !!chosen?.includes(o.key)
        const note = locked
          ? isAnswer && isChosen
            ? '你的选择 · 正确'
            : isAnswer
              ? '正确答案'
              : isChosen
                ? '你的选择'
                : null
          : null
        return (
          <li key={o.key}>
            <button
              type="button"
              className={`${styles.opt} ${stateClass(phase, selected, o.key, answer, chosen)}`}
              role={multi ? 'checkbox' : 'radio'}
              aria-checked={selected}
              disabled={locked}
              onClick={() => onSelect(o.key)}
            >
              <span className={styles.key}>{o.key}</span>
              <RichText className={styles.body} html={o.html} />
              {note && <span className={styles.note}>{note}</span>}
            </button>
          </li>
        )
      })}
    </ol>
  )
}
