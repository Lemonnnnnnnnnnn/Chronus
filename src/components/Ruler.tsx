import styles from './Ruler.module.css'

export type TickState = 'unanswered' | 'submitted' | 'correct' | 'wrong' | 'timeout'

interface RulerProps {
  states: TickState[]
  current: number
  onSelect?: (index: number) => void
}

/**
 * 刻度尺进度条：一格一题。已答的部分按对错着色，当前题有一道竖线标记。
 * 点击某一格可以跳过去（只允许跳到已答的题或当前题，由调用方保证）。
 */
export default function Ruler({ states, current, onSelect }: RulerProps) {
  return (
    <div
      className={styles.ruler}
      style={{ ['--n' as string]: states.length, ['--cur' as string]: current + 1 }}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={states.length}
      aria-valuenow={states.filter((s) => s !== 'unanswered').length}
    >
      {states.map((state, i) => (
        <button
          key={i}
          type="button"
          className={[styles.tick, styles[state], i === current ? styles.current : '']
            .filter(Boolean)
            .join(' ')}
          aria-label={`第 ${i + 1} 题${state === 'unanswered' ? '' : state === 'submitted' ? '，已提交' : state === 'correct' ? '，答对' : state === 'wrong' ? '，答错' : '，超时'}`}
          tabIndex={-1}
          onClick={() => onSelect?.(i)}
        />
      ))}
    </div>
  )
}
