import { Streamdown } from 'streamdown'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { resolveNoteImages } from '../lib/uploads'
import { cjkPlugin, mathPlugin, normalizeMathDelimiters } from '../lib/markdown'
import { fitPopover, POPOVER_MARGIN } from '../lib/popover'
import { STREAMDOWN_TEXT_COLOR_TAGS } from '../lib/noteColor'
import styles from './AnnotationPreview.module.css'

const MAX_WIDTH = 420
/** 下方至少有这么高才不翻到高亮上方；真放不下时保住这个数的一半，再小就只能挪进视口 */
const MIN_ROOM = 160

// 和编辑器解析端同一个 cjk-friendly 扩展，两侧判读一致（见 src/lib/markdown.ts）
const plugins = { math: mathPlugin, cjk: cjkPlugin }

/**
 * 划词批注的悬停预览卡片：只读渲染批注文字（markdown + LaTeX），不开编辑器。
 * 渲染器和 AI 面板同一套（Streamdown + KaTeX）；这些依赖较重，所以由 RichText 懒引入，悬停时才加载。
 */
export default function AnnotationPreview({
  note,
  left,
  below,
  above,
  onKeep,
  onLeave,
}: {
  /** 已转成 markdown 的批注文字 */
  note: string
  /** 高亮的位置（视口坐标）：左边缘、下边缘、上边缘 */
  left: number
  below: number
  above: number
  /** 鼠标移到卡片上：别收（长批注要能滚动能选中） */
  onKeep: () => void
  onLeave: () => void
}) {
  const vw = window.innerWidth
  const width = Math.min(MAX_WIDTH, vw - 16)
  // 高度取决于内容，不先测量：直接用可用空间卡 max-height，超出滚动。下方连一张小卡都放不下才翻上去
  const fit = fitPopover(
    { above, below, vh: window.innerHeight },
    { prefer: MIN_ROOM, floor: MIN_ROOM / 2 },
  )
  return (
    <div
      className={styles.root}
      data-annotation-preview=""
      style={{
        left: Math.max(POPOVER_MARGIN, Math.min(left, vw - width - POPOVER_MARGIN)),
        top: fit.top,
        bottom: fit.bottom,
        maxHeight: fit.maxHeight,
      }}
      role="tooltip"
      onMouseEnter={onKeep}
      onMouseLeave={onLeave}
    >
      {/*
        controls / tableMaxHeight 都关掉：Streamdown 的表格工具条（复制/下载）和 300px 限高
        靠 Tailwind 类配套（overflow-auto 之类），本项目没 Tailwind，开着会按钮堆叠、
        高表格溢出限高容器跟后续正文重叠。卡片自己就能滚动，表格完整排开即可。
      */}
      <Streamdown plugins={plugins} allowedTags={STREAMDOWN_TEXT_COLOR_TAGS} className={styles.body} controls={false} tableMaxHeight={0}>
        {normalizeMathDelimiters(resolveNoteImages(note))}
      </Streamdown>
    </div>
  )
}
