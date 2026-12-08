import type { ReactNode } from 'react'
import type { AttemptRecord } from '../../shared/types'
import { formatDate, formatDuration } from '../lib/format'
import { stemLine } from '../lib/stems'
import styles from './QuestionList.module.css'

const RESULT: Record<AttemptRecord['result'], { text: string; className: string }> = {
  correct: { text: '答对', className: styles.ok },
  wrong: { text: '答错', className: styles.bad },
  timeout: { text: '超时', className: styles.none },
  subjective: { text: '已答', className: styles.none },
}

/** 题目在哪个模块、大类；两者都没有（题库里已经没有了）就写「未分类」 */
const area = (module: string, category: string): string => [module, category].filter(Boolean).join(' · ') || '未分类'

/**
 * 列表里的一行题：一行题干、一行说明（模块 · 大类 · 补充 · 用时 · 日期）。
 * 点进去回看那一次作答。attempt 为 null 是还没答过的题，没有可回看的。
 * showResult 是作答记录页用的：那里「答得怎么样」是筛选的维度，行上要标出来；
 * selectable 开出勾选和删除按钮，给作答记录的单删 / 批量删用。
 */
export default function QuestionRow({
  qid,
  attempt,
  stem,
  badge,
  actions,
  showResult = false,
  query,
  selectMode = false,
  selected = false,
  onToggleSelect,
  twoLine = false,
}: {
  qid: string
  attempt: AttemptRecord | null
  stem: string | undefined
  /** 跟在模块、大类后面的补充说明 */
  badge?: ReactNode
  /** 行右上角的图标操作 */
  actions?: ReactNode
  showResult?: boolean
  /** 回看地址上的查询串：从哪个列表进来的（?from=…），下一题沿列表走 */
  query?: string
  /** 删除模式：点整行切换选中，不跳回看 */
  selectMode?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  /** 窄列里用：题干放宽到两行再省略（一行省略号在 300px 里什么都看不出来） */
  twoLine?: boolean
}) {
  const where = attempt ? area(attempt.module, attempt.category) : ''
  const bits: ReactNode[] = [where, badge, attempt ? formatDuration(attempt.timeMs) : null, attempt ? formatDate(attempt.answeredAt) : null]
  const meta = bits.filter((x): x is ReactNode => x != null && x !== '' && x !== false)

  const row = <RowBody attempt={attempt} stem={stem} where={where} meta={meta} showResult={showResult} twoLine={twoLine} />

  return (
    <li className={`${styles.item}${selectMode && selected ? ` ${styles.itemSel}` : ''}`}>
      {attempt ? (
        <a
          className={styles.row}
          href={`#/practice/${attempt.sessionId}/${attempt.position}${query ? `?${query}` : ''}`}
          onClick={
            selectMode
              ? (e) => {
                  e.preventDefault()
                  onToggleSelect?.()
                }
              : undefined
          }
        >
          {row}
          {selectMode && (
            <span className={`${styles.selBadge}${selected ? ` ${styles.selBadgeOn}` : ''}`} aria-hidden>
              ✓
            </span>
          )}
        </a>
      ) : (
        <div className={styles.row} data-qid={qid}>
          {row}
        </div>
      )}
      {actions && <span className={styles.actions}>{actions}</span>}
    </li>
  )
}

function RowBody({
  attempt,
  stem,
  where,
  meta,
  showResult,
  twoLine,
}: {
  attempt: AttemptRecord | null
  stem: string | undefined
  where: string
  meta: ReactNode[]
  showResult: boolean
  twoLine: boolean
}) {
  return (
    <>
      {showResult && (
        <span className={`${styles.result} ${attempt ? RESULT[attempt.result].className : styles.none}`}>
          {attempt ? RESULT[attempt.result].text : '未答'}
        </span>
      )}
      <span className={styles.main}>
        <span className={twoLine ? `${styles.stem} ${styles.stemTwo}` : styles.stem}>{stemLine(stem) || where || '题目已不在题库里'}</span>
        <span className={styles.meta}>
          {meta.map((bit, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              {bit}
            </span>
          ))}
        </span>
      </span>
    </>
  )
}
