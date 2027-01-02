/**
 * 贴着锚点（高亮、选区）浮出的卡片的摆放几何：默认放锚点下方，下方放不下就翻到上方，哪边宽用哪边。
 * 高度不先测量——按所在那侧的可用空间卡 max-height，内容在里面自己滚动或缩小，整张卡不出视口。
 * 划词批注的悬停预览卡和编辑弹层共用这一套，两处的避让规则不会走散。
 */
export const POPOVER_GAP = 6
/** 卡片离视口边缘至少留的空 */
export const POPOVER_MARGIN = 8

export interface PopoverFit {
  /** 放在锚点下方时的 top（视口坐标） */
  top?: number
  /** 翻到锚点上方时的 bottom（视口底算起）。不用 translateY(-100%)：transform 会让卡片内部
   *  position: fixed 的元素（编辑器的划词工具条）改成相对卡片定位 */
  bottom?: number
  up: boolean
  /** 卡片的 max-height（px）：≥ floor、≤ max，常态下正好是所在侧的可用空间 */
  maxHeight: number
}

export function fitPopover(
  anchor: { above: number; below: number; vh: number },
  size: { prefer?: number; floor?: number; max?: number } = {},
): PopoverFit {
  const { above, below, vh } = anchor
  const prefer = size.prefer ?? 0
  const floor = size.floor ?? 0
  const max = size.max ?? Infinity
  const roomBelow = vh - POPOVER_MARGIN - (below + POPOVER_GAP)
  const roomAbove = above - POPOVER_GAP - POPOVER_MARGIN
  // 下方够宽（≥ prefer）就不翻；不够时哪边宽用哪边
  const up = roomBelow < prefer && roomAbove > roomBelow
  const maxHeight = Math.min(max, vh - 2 * POPOVER_MARGIN, Math.max(floor, up ? roomAbove : roomBelow))
  // 常态下 maxHeight 就是所在侧的可用空间，贴着锚点放正好贴边；可用空间连 floor 都没有时
  // 不再贴锚点，往视口里挪——宁可盖住锚点也不出视口
  const limit = vh - POPOVER_MARGIN - maxHeight
  return up
    ? { up: true, maxHeight, bottom: Math.min(vh - above + POPOVER_GAP, limit) }
    : { up: false, maxHeight, top: Math.min(below + POPOVER_GAP, limit) }
}
