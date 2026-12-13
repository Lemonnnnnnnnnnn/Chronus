import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * 列表 FLIP（First–Last–Invert–Play）：数据变化导致行上下挪动时，
 * 先记下每行的旧位置，渲染后量新位置，用 WAAPI 把行从旧位置平移过去。
 * 自实现而不引 react-flip-toolkit / motion：这里只需要竖直位移一件事，几十行就够了。
 *
 * 观感是「整块下推」：顶部插入新行时，所有旧行的位移相同、同步滑动，
 * 像一张纸片整体下移，把下方的行露出来——所以行必须不透明（行背景压住下方的行），
 * 新行不做淡入，直接以最终位置渲染，等上方滑过来的行把它「让出来」。
 * 行元素靠 React 的 key 复用，跨渲染能对上；移除的行直接消失，不做离场（要做得延迟卸载，不值）。
 *
 * 用法：ref 挂在列表容器（ul）上，dep 传列表数据本身。
 * 只有 dep 变化才量位置——窗口滚动、resize 引起的移动不该播动画。
 */
export function useFlipList(ref: RefObject<HTMLElement | null>, dep: unknown): void {
  // 上次渲染后每个行元素的纵坐标
  const prev = useRef(new Map<Element, number>())

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) {
      // 列表暂时不在（加载中 / 报错分支），清掉旧位置，重新出现时不算「挪动」
      prev.current = new Map()
      return
    }
    const tops = new Map<Element, number>()
    for (const row of Array.from(el.children)) tops.set(row, row.getBoundingClientRect().top)
    const old = prev.current
    // reduced-motion 要自己查：全局 CSS 那条规则只管 CSS 动画，管不到 WAAPI
    if (old.size > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const [row, before] of old) {
        const after = tops.get(row)
        if (after === undefined) continue // 移除的行直接消失
        const dy = before - after
        if (Math.abs(dy) < 1) continue
        row.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
          duration: 320,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        })
      }
    }
    prev.current = tops
  }, [dep, ref])
}
