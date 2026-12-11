import { Streamdown } from 'streamdown'
import { createMathPlugin } from '@streamdown/math'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import { resolveNoteImages } from '../lib/uploads'
import { cjkPlugin } from '../lib/markdown'
import styles from './AnnotationPreview.module.css'

const MAX_WIDTH = 420

// 笔记里行内公式写的是 $x^2$（编辑器的提示语就这么写），Streamdown 默认只认 $$…$$，这里把单 $ 打开
const math = createMathPlugin({ singleDollarTextMath: true })

// 和编辑器解析端同一个 cjk-friendly 扩展，两侧判读一致（见 src/lib/markdown.ts）
const plugins = { math, cjk: cjkPlugin }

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
  const vh = window.innerHeight
  const width = Math.min(MAX_WIDTH, vw - 16)
  // 下面放不下就翻到高亮上方。高度取决于内容，不先测量：直接用可用空间卡 max-height，超出滚动
  const roomBelow = vh - 8 - (below + 6)
  const roomAbove = above - 6 - 8
  const up = roomBelow < 160 && roomAbove > roomBelow
  return (
    <div
      className={styles.root}
      data-annotation-preview=""
      style={{
        left: Math.max(8, Math.min(left, vw - width - 8)),
        top: up ? above - 6 : below + 6,
        maxHeight: Math.max(80, up ? roomAbove : roomBelow),
        transform: up ? 'translateY(-100%)' : undefined,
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
      <Streamdown plugins={plugins} className={styles.body} controls={false} tableMaxHeight={0}>
        {resolveNoteImages(note)}
      </Streamdown>
    </div>
  )
}
