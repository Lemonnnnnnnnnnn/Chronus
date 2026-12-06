import Cells from './Cells'
import { DURATIONS } from '../../shared/duration'
import type { BankInfo } from '../../shared/types'
import { ALL, facet, shown } from '../lib/filters'
import { formatCount } from '../lib/format'
import styles from './QuestionList.module.css'

/** 列表的筛选条件。空数组表示不限 */
export interface QuestionFilter {
  modules: string[]
  categories: string[]
  /** 解题时长的档位，见 shared/duration.ts */
  durations: string[]
  results: string[]
}

export const EMPTY_FILTER: QuestionFilter = { modules: [], categories: [], durations: [], results: [] }

const RESULTS = [
  { value: 'correct', label: '答对' },
  { value: 'wrong', label: '答错' },
  { value: 'timeout', label: '超时' },
]

/** 按模块、大类、解题时长（可选：结果）筛选的几行格子。「不限」的用法和首页一样 */
export default function QuestionFilters({
  bank,
  value,
  onChange,
  results = false,
}: {
  bank: BankInfo | null
  value: QuestionFilter
  onChange: (next: QuestionFilter) => void
  results?: boolean
}) {
  const categories = bank?.modules.filter((m) => value.modules.includes(m.module)).flatMap((m) => m.categories) ?? []

  // 换了模块，就不再属于这些模块的大类去掉
  const changeModules = (next: string[]) => {
    const modules = facet(value.modules)(next)
    const allowed = new Set(
      bank?.modules.filter((m) => modules.includes(m.module)).flatMap((m) => m.categories.map((c) => c.category)) ?? [],
    )
    onChange({ ...value, modules, categories: value.categories.filter((c) => allowed.has(c)) })
  }

  return (
    <div className={styles.filters}>
      <div className={styles.filterRow}>
        <span className={styles.filterLabel}>模块</span>
        {bank ? (
          <Cells
            multi
            grid
            min={110}
            label="模块"
            value={shown(value.modules)}
            onChange={changeModules}
            options={[
              { value: ALL, label: '不限' },
              ...bank.modules.map((m) => ({ value: m.module, label: m.module, hint: formatCount(m.count) })),
            ]}
          />
        ) : (
          <p className={styles.filterNote}>题库还没装好</p>
        )}
      </div>
      <div className={styles.filterRow}>
        <span className={styles.filterLabel}>大类</span>
        <Cells
          multi
          grid
          min={124}
          label="大类"
          value={shown(value.categories)}
          onChange={(next) => onChange({ ...value, categories: facet(value.categories)(next) })}
          options={[{ value: ALL, label: '不限' }, ...categories.map((c) => ({ value: c.category, label: c.category }))]}
        />
      </div>
      <div className={styles.filterRow}>
        <span className={styles.filterLabel}>解题时长</span>
        <Cells
          multi
          min={124}
          label="解题时长"
          value={shown(value.durations)}
          onChange={(next) => onChange({ ...value, durations: facet(value.durations)(next) })}
          options={[{ value: ALL, label: '不限' }, ...DURATIONS.map((d) => ({ value: d.id, label: d.label }))]}
        />
      </div>
      {results && (
        <div className={styles.filterRow}>
          <span className={styles.filterLabel}>结果</span>
          <Cells
            multi
            min={84}
            label="结果"
            value={shown(value.results)}
            onChange={(next) => onChange({ ...value, results: facet(value.results)(next) })}
            options={[{ value: ALL, label: '不限' }, ...RESULTS]}
          />
        </div>
      )}
    </div>
  )
}
