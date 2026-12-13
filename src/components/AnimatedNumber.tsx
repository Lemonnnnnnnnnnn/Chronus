import { useEffect, useRef, useState } from 'react'

/**
 * 数字滚动：值变化时从「当前显示值」平滑滚到新值（NumberFlow 的极简版，只留滚动这一件事）。
 * 首页左栏的「今天 / 累计 / 连续」和范围内的可出题数都靠它：从练习回到首页时，
 * 缓存先把旧数摆出来，接口刷新后差额滚动补齐，变化一眼可见。
 * 挂载时不动画（首帧直接显示），免得开屏所有数字从 0 滚一遍。
 */
export default function AnimatedNumber({
  value,
  format = (n) => String(Math.round(n)),
  duration = 600,
}: {
  value: number
  /** 滚动中的中间值是浮点数，显示成什么由调用方定：计数要取整、百分比要补 % */
  format?: (n: number) => string
  duration?: number
}) {
  const [display, setDisplay] = useState(value)
  // 动画中途值又变了（连续刷新），从正在显示的数接着滚，不跳帧
  const displayRef = useRef(value)

  useEffect(() => {
    const from = displayRef.current
    if (from === value) return
    // 系统要求减少动效时直接跳终值；全局 CSS 的 reduced-motion 规则管不到 rAF，得自己查
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || duration <= 0) {
      displayRef.current = value
      setDisplay(value)
      return
    }
    const start = performance.now()
    // easeOutCubic：起步快、收尾缓
    const ease = (t: number) => 1 - (1 - t) ** 3
    let raf = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const v = from + (value - from) * ease(t)
      displayRef.current = v
      setDisplay(v)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, duration])

  return <>{format(display)}</>
}
