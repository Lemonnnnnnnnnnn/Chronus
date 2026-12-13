import { X } from 'lucide-react'
import { DURATIONS } from '../../shared/duration'
import type { QuestionFilter } from '../lib/filters'
import { RESULTS } from './SideFilters'
import styles from './QuestionList.module.css'

/** 范围条上的一枚 chip：label 展示维度和值，✕ 单独移除这一个值 */
export interface ScopeChip {
  key: string
  label: string
  remove: () => void
}

const durationName = (v: string): string => DURATIONS.find((d) => d.id === v)?.label ?? v
const resultName = (v: string): string => RESULTS.find((r) => r.value === v)?.label ?? v

/**
 * 从筛选对象构建范围 chips。模块、大类不进范围条：它们是下钻维度，归侧栏管。
 * 作答记录页的统计卡片层和错题本/收藏的统计层共用这套口径。
 */
export function scopeChipsOf(filter: QuestionFilter, write: (next: QuestionFilter) => void): ScopeChip[] {
  const chips: ScopeChip[] = []
  for (const v of filter.durations) {
    chips.push({
      key: `durations:${v}`,
      label: `时长 ${durationName(v)}`,
      remove: () => write({ ...filter, durations: filter.durations.filter((x) => x !== v) }),
    })
  }
  for (const v of filter.results) {
    chips.push({
      key: `results:${v}`,
      label: `结果 ${resultName(v)}`,
      remove: () => write({ ...filter, results: filter.results.filter((x) => x !== v) }),
    })
  }
  for (const v of filter.tags) {
    chips.push({
      key: `tags:${v}`,
      label: `标签 ${v}`,
      remove: () => write({ ...filter, tags: filter.tags.filter((x) => x !== v) }),
    })
  }
  for (const y of filter.years) {
    chips.push({
      key: `years:${y}`,
      label: `年份 ${y}`,
      remove: () => write({ ...filter, years: filter.years.filter((x) => x !== y) }),
    })
  }
  for (const v of filter.regions) {
    chips.push({
      key: `regions:${v}`,
      label: `地区 ${v}`,
      remove: () => write({ ...filter, regions: filter.regions.filter((x) => x !== v) }),
    })
  }
  return chips
}

/** 清除全部范围筛选（模块、大类归侧栏管，不归它管） */
export const clearScope = (filter: QuestionFilter): QuestionFilter => ({
  ...filter,
  tags: [],
  durations: [],
  results: [],
  years: [],
  regions: [],
})

/** 统计卡片上方的范围条：URL 上有激活筛选时才出现；✕ 单独移除一个值，「清除全部」清掉整个范围 */
export function ScopeBar({ chips, onClear }: { chips: ScopeChip[]; onClear: () => void }) {
  return (
    <div className={styles.scopeBar} role="group" aria-label="当前筛选范围">
      {chips.map((c) => (
        <span key={c.key} className={styles.scopeChip}>
          {c.label}
          <button
            type="button"
            className={styles.scopeChipX}
            title={`移除${c.label}`}
            aria-label={`移除${c.label}`}
            onClick={c.remove}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </button>
        </span>
      ))}
      <button type="button" className={styles.scopeClear} onClick={onClear}>
        清除全部
      </button>
    </div>
  )
}
