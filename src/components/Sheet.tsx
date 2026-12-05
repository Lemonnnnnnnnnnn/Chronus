import type { CSSProperties, ReactNode } from 'react'
import styles from './Sheet.module.css'

interface SheetProps {
  children: ReactNode
  /** 覆盖默认宽度（如统计页用更宽的版心） */
  width?: number
  className?: string
}

/**
 * 图纸栏：无网格的纸面，两侧发丝线压边，浮在制图网格上。
 * 所有页面都画在这张纸上，页面内部只用横向发丝线分段。
 */
export default function Sheet({ children, width, className }: SheetProps) {
  const style = width ? ({ '--sheet-w': `${width}px` } as CSSProperties) : undefined
  return (
    <div className={styles.frame}>
      <div className={[styles.sheet, className].filter(Boolean).join(' ')} style={style}>
        {children}
      </div>
    </div>
  )
}
