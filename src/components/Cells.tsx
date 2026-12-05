import type { ReactNode } from 'react'

export interface CellOption<V extends string | number> {
  value: V
  label: ReactNode
  /** 格子右侧的小字，一般是题数 */
  hint?: ReactNode
  disabled?: boolean
}

interface CellsProps<V extends string | number> {
  options: CellOption<V>[]
  /** 选中的值。多选时可以有几个；单选时最多一个 */
  value: V[]
  onChange: (next: V[]) => void
  /** 多选：点一下选中，再点一下取消。单选：只能选中一个 */
  multi?: boolean
  label: string
  /** 每个格子的最小宽度（像素），决定一行放几个 */
  min?: number
  /** 文字居中（只有数字、没有小字的格子） */
  center?: boolean
  /**
   * 定宽格子：选项个数不固定（题库里的模块、年份、地区）时用。
   * 每个格子一样宽，最后一行不满也不拉开；不开的话格子会撑满整行。
   */
  grid?: boolean
}

/**
 * 一排发丝线分隔的格子，用来做单选或多选。
 * 「不限」之类的语义由调用方处理：把它当成一个普通的值传进来。
 */
export default function Cells<V extends string | number>({ options, value, onChange, multi, label, min = 72, center, grid }: CellsProps<V>) {
  const pick = (v: V) => {
    if (!multi) {
      onChange([v])
      return
    }
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v])
  }

  return (
    <div
      className={grid ? 'cells cellsGrid' : center ? 'cells cellsCenter' : 'cells'}
      role={multi ? 'group' : 'radiogroup'}
      aria-label={label}
      style={{ ['--cell-min' as string]: `${min}px` }}
    >
      {options.map((o) => {
        const on = value.includes(o.value)
        return (
          <button
            key={String(o.value)}
            type="button"
            role={multi ? 'checkbox' : 'radio'}
            aria-checked={on}
            disabled={o.disabled}
            className={`cell${on ? ' cellOn' : ''}`}
            // 鼠标点选不抢焦点：点完格子按回车是「开始练习」；键盘 Tab 过来仍然可以正常聚焦
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(o.value)}
          >
            <span>{o.label}</span>
            {o.hint != null && <span className="cellHint num">{o.hint}</span>}
          </button>
        )
      })}
    </div>
  )
}
