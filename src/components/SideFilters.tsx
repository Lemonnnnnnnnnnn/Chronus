import Cells from './Cells'
import { DURATIONS } from '../../shared/duration'
import type { AttemptFacets, BankInfo, TagInfo } from '../../shared/types'
import { ALL, facet, shown, type QuestionFilter } from '../lib/filters'
import { formatCount } from '../lib/format'
import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import styles from './QuestionList.module.css'

export type { QuestionFilter }

/** 标签条目按名字聚合：侧栏按标签名筛（不分大类），同名跨大类的条目合并计数 */
function aggregateTags(entries: TagInfo[]): TagInfo[] {
  const counts = new Map<string, number>()
  for (const t of entries) counts.set(t.tag, (counts.get(t.tag) ?? 0) + t.count)
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, module: '', count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
}

/** 结果格子与范围条 chip 共用的选项 */
export const RESULTS = [
  { value: 'correct', label: '答对' },
  { value: 'wrong', label: '答错' },
  { value: 'timeout', label: '超时' },
]

/** 侧栏里的筛选：模块、大类、标签、解题时长（结果只在作答记录页给，年份/地区跟着 facets 给）。「不限」的用法和首页一样 */
export default function SideFilters({
  bank,
  value,
  onChange,
  results = false,
  scope,
  tags,
}: {
  bank: BankInfo | null
  value: QuestionFilter
  onChange: (next: QuestionFilter) => void
  results?: boolean
  /** 作答过的年份、地区（attemptFacets），不传就不出这两组筛选项 */
  scope?: AttemptFacets | null
  /** 所有在用的标签（/api/tags）；没有打过任何标签时整组不出 */
  tags?: TagInfo[] | null
}) {
  const categories = bank?.modules.filter((m) => value.modules.includes(m.module)).flatMap((m) => m.categories) ?? []
  // 服务端的条目按（大类, 名字）分，侧栏只看名字
  const tagOptions = useMemo(() => (tags ? aggregateTags(tags) : null), [tags])

  // 标签不平铺展示：搜索后才列匹配项；没在搜时只回显已选中的（方便取消），其余一律收进搜索框
  const [tagQuery, setTagQuery] = useState('')
  const tagQ = tagQuery.trim().toLowerCase()
  const tagMatches = useMemo(
    () => (tagOptions ?? []).filter((t) => !tagQ || t.tag.toLowerCase().includes(tagQ)),
    [tagOptions, tagQ],
  )
  const tagPicked = useMemo(
    () => (tagOptions ?? []).filter((t) => value.tags.includes(t.tag)),
    [tagOptions, value.tags],
  )
  const tagCells = tagQ ? tagMatches : tagPicked

  // 换了模块，就不再属于这些模块的大类去掉
  const changeModules = (next: string[]) => {
    const modules = facet(value.modules)(next)
    const allowed = new Set(
      bank?.modules.filter((m) => modules.includes(m.module)).flatMap((m) => m.categories.map((c) => c.category)) ?? [],
    )
    onChange({ ...value, modules, categories: value.categories.filter((c) => allowed.has(c)) })
  }

  return (
    <div className={styles.sideFilters}>
      <div>
        <span className={styles.sideLabel}>模块</span>
        {bank ? (
          <Cells
            grid
            min={100}
            label="模块"
            value={shown(value.modules)}
            onChange={changeModules}
            options={[
              { value: ALL, label: '不限' },
              ...bank.modules.map((m) => ({ value: m.module, label: m.module, hint: formatCount(m.count) })),
            ]}
          />
        ) : (
          <p className={styles.sideNote}>题库还没装好</p>
        )}
      </div>
      <div>
        <span className={styles.sideLabel}>大类</span>
        <Cells
          grid
          min={104}
          label="大类"
          value={shown(value.categories)}
          onChange={(next) => onChange({ ...value, categories: facet(value.categories)(next) })}
          options={[{ value: ALL, label: '不限' }, ...categories.map((c) => ({ value: c.category, label: c.category }))]}
        />
      </div>
      {tagOptions && tagOptions.length > 0 && (
        <div>
          <span className={styles.sideLabel}>标签</span>
          <label className={styles.tagSearch}>
            <Search size={13} strokeWidth={1.75} aria-hidden />
            <input
              type="text"
              value={tagQuery}
              spellCheck={false}
              placeholder="搜索标签筛选…"
              aria-label="搜索标签"
              onChange={(e) => setTagQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setTagQuery('')
                }
              }}
            />
          </label>
          {tagCells.length > 0 ? (
            <Cells
              grid
              min={104}
              label="标签"
              value={value.tags}
              onChange={(next) => onChange({ ...value, tags: facet(value.tags)(next) })}
              options={tagCells.map((t) => ({ value: t.tag, label: t.tag, hint: formatCount(t.count) }))}
            />
          ) : (
            tagQ && <p className={styles.sideNote}>没有匹配「{tagQuery.trim()}」的标签</p>
          )}
        </div>
      )}
      <div>
        <span className={styles.sideLabel}>解题时长</span>
        <Cells
          grid
          min={104}
          label="解题时长"
          value={shown(value.durations)}
          onChange={(next) => onChange({ ...value, durations: facet(value.durations)(next) })}
          options={[{ value: ALL, label: '不限' }, ...DURATIONS.map((d) => ({ value: d.id, label: d.label }))]}
        />
      </div>
      {results && (
        <div>
          <span className={styles.sideLabel}>结果</span>
          <Cells
            grid
            min={84}
            label="结果"
            value={shown(value.results)}
            onChange={(next) => onChange({ ...value, results: facet(value.results)(next) })}
            options={[{ value: ALL, label: '不限' }, ...RESULTS]}
          />
        </div>
      )}
      {scope && scope.years.length > 0 && (
        <div>
          <span className={styles.sideLabel}>年份</span>
          <Cells
            grid
            min={104}
            label="年份"
            value={shown(value.years.map(String))}
            onChange={(next) => onChange({ ...value, years: facet(value.years.map(String))(next).map(Number) })}
            options={[
              { value: ALL, label: '不限' },
              ...scope.years.map((y) => ({
                value: String(y.value),
                label: <span className="num">{y.value}</span>,
                hint: formatCount(y.count),
              })),
            ]}
          />
        </div>
      )}
      {scope && scope.regions.length > 0 && (
        <div>
          <span className={styles.sideLabel}>地区</span>
          <Cells
            grid
            min={104}
            label="地区"
            value={shown(value.regions)}
            onChange={(next) => onChange({ ...value, regions: facet(value.regions)(next) })}
            options={[
              { value: ALL, label: '不限' },
              ...scope.regions.map((r) => ({ value: r.value, label: r.value, hint: formatCount(r.count) })),
            ]}
          />
        </div>
      )}
    </div>
  )
}
