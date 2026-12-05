import { useEffect, useMemo, useState, type MouseEvent, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { renderHtml } from '../lib/sanitize'
import styles from './RichText.module.css'

interface RichTextProps {
  html: string
  className?: string
}

/**
 * 题库里的 HTML 内容（题干、选项、材料、解析）。已净化。
 * 点击图片放大查看——资料分析的图表缩在栏里往往看不清。
 * 放大层挂在整个页面的最外层，不会被吸顶、吸底的栏压住。
 */
export default function RichText({ html, className }: RichTextProps) {
  const clean = useMemo(() => renderHtml(html), [html])
  const [zoom, setZoom] = useState<string | null>(null)

  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const img = (e.target as HTMLElement).closest('img')
    if (img) setZoom(img.src)
  }

  // Esc 关闭放大层；用捕获阶段，赶在页面的答题快捷键之前
  useEffect(() => {
    if (!zoom) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setZoom(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [zoom])

  // 题库里的图原始尺寸不大，放大层里适度放大，但不超过两倍
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const el = e.currentTarget
    const scale = el.naturalWidth < 900 ? Math.min(2, 900 / el.naturalWidth) : 1
    el.style.width = `${Math.round(el.naturalWidth * scale)}px`
  }

  return (
    <>
      <div
        className={[styles.rich, className].filter(Boolean).join(' ')}
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: clean }}
      />
      {zoom &&
        createPortal(
          <div className={styles.zoom} data-lightbox onClick={() => setZoom(null)} role="dialog" aria-label="查看大图">
            <img className={styles.zoomImg} src={zoom} alt="" onLoad={onLoad} />
            <span className={styles.zoomHint}>点击任意处或按 Esc 关闭</span>
          </div>,
          document.body,
        )}
    </>
  )
}
