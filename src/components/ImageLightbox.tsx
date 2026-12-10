import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import styles from './ImageLightbox.module.css'

interface ImageLightboxProps {
  /** 放大显示的图片地址（要带令牌的最终地址，img 标签带不了请求头） */
  src: string
  onClose: () => void
  /** 暗色下是否反色：题库的白底黑线题图要翻色，用户截图保持原样 */
  invertInDark?: boolean
}

/**
 * 图片查看层：打开时按「不超过窗口、小图适度放大（≤2 倍）」算出基准尺寸居中显示，
 * 滚轮/＋− 按钮以光标为中心缩放，按住拖动平移，点击百分比或「复位」回到基准。
 * 点击空白或按 Esc 关闭（拖动后的那一下 click 不算）。挂在 body 的 portal 上，不被吸顶栏压住。
 */
export default function ImageLightbox({ src, onClose, invertInDark = false }: ImageLightboxProps) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // 基准尺寸：加载后算一次（定 img 的 width 样式，高度按比例自然跟随）；view 相对基准再缩放平移
  const [base, setBase] = useState<{ w: number; h: number; scale: number } | null>(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const boxRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  // 拖动状态：move 超过阈值就算拖过，随后的 click 不当作「点击关闭」
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const dragged = useRef(false)

  // Esc 用捕获阶段，赶在页面的答题快捷键之前
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const natW = e.currentTarget.naturalWidth || 1
    const natH = e.currentTarget.naturalHeight || 1
    // 想要的尺寸：小图放大到看得清（≤2 倍），再收进窗口内；纵横比只由宽高自然比决定，不会变形
    const availW = window.innerWidth * 0.92
    const availH = window.innerHeight - 140
    let scale = natW < 900 ? Math.min(2, 900 / natW) : 1
    scale = Math.min(scale, availW / natW, availH / natH)
    setBase({ w: natW, h: natH, scale })
    setView({ scale: 1, x: 0, y: 0 })
  }

  /** 以 (cx, cy) 为中心缩放到 next（绝对倍率，1 = 基准尺寸）；不传中心则绕图片中心 */
  const zoomTo = (next: number, cx?: number, cy?: number) => {
    const s = Math.min(8, Math.max(0.2, next))
    setView((v) => {
      const box = boxRef.current
      if (!box || cx === undefined || cy === undefined) return { ...v, scale: s }
      // 缩放前后光标下的图片像素要保持不动：反推平移量
      const rect = box.getBoundingClientRect()
      const px = cx - (rect.left + rect.width / 2)
      const py = cy - (rect.top + rect.height / 2)
      const k = s / v.scale
      return { scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
    })
  }

  // 滚轮缩放。React 的 onWheel 是被动监听，preventDefault 必须自己挂
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const v = viewRef.current
      zoomTo(v.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [zoomTo])

  const onMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    drag.current = { sx: e.clientX, sy: e.clientY, ox: viewRef.current.x, oy: viewRef.current.y }
    dragged.current = false
  }
  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (Math.abs(dx) + Math.abs(dy) > 3) dragged.current = true
    if (dragged.current) setView((v) => ({ ...v, x: d.ox + dx, y: d.oy + dy }))
  }
  const onMouseUp = () => {
    drag.current = null
  }
  // 拖动结束的那一下 click 不关闭；点到工具条也不关闭（工具条自己 stopPropagation）
  const onClick = () => {
    if (dragged.current) {
      dragged.current = false
      return
    }
    onCloseRef.current()
  }
  const reset = () => setView({ scale: 1, x: 0, y: 0 })

  return createPortal(
    <div
      ref={boxRef}
      className={[styles.zoom, invertInDark ? styles.invert : ''].filter(Boolean).join(' ')}
      data-lightbox
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onClick={onClick}
      role="dialog"
      aria-label="查看大图"
    >
      {/* base 没算出来前先藏着：onLoad 后按基准尺寸显示，之后 transform 负责缩放平移 */}
      <img
        className={styles.zoomImg}
        src={src}
        alt=""
        onLoad={onLoad}
        width={base ? Math.round(base.w * base.scale) : undefined}
        draggable={false}
        style={{
          visibility: base ? undefined : 'hidden',
          transform: base ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : undefined,
        }}
      />
      <div className={styles.toolbar} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <button type="button" className={styles.toolBtn} aria-label="缩小" onClick={() => zoomTo(viewRef.current.scale / 1.25)}>
          −
        </button>
        <button type="button" className={styles.pct} title="回到打开时的尺寸" onClick={reset}>
          {Math.round(view.scale * 100)}%
        </button>
        <button type="button" className={styles.toolBtn} aria-label="放大" onClick={() => zoomTo(viewRef.current.scale * 1.25)}>
          ＋
        </button>
      </div>
      <span className={styles.hint}>滚轮缩放 · 拖动平移 · 点击空白或按 Esc 关闭</span>
    </div>,
    document.body,
  )
}
