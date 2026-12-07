import { useEffect, useMemo, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { PenLine } from 'lucide-react'
import { renderHtml } from '../lib/sanitize'
import { ANNOTATION_COLORS, type Annotation, type AnnotationColor } from '../../shared/types'
import NoteEditor from './NoteEditor'
import styles from './RichText.module.css'

export interface AnnotationDraft {
  quote: string
  prefix: string
  suffix: string
  color: AnnotationColor
}

interface RichTextProps {
  html: string
  className?: string
  /** 批注挂在哪一段（analysis / stem / material）。带 annotations 才启用批注 */
  field?: string
  /** 属于这一段的批注（调用方按 field 过滤好） */
  annotations?: Annotation[]
  /** 划词选完颜色后创建 */
  onCreate?: (draft: AnnotationDraft) => void
  /** 点已有高亮：改颜色 / 写批注 */
  onUpdate?: (id: string, patch: { color?: AnnotationColor; note?: string }) => void
  onRemove?: (id: string) => void
}

const COLOR_NAMES: Record<AnnotationColor, string> = { yellow: '黄', green: '绿', blue: '蓝', rose: '粉', purple: '紫' }
const HL_CLASS: Record<AnnotationColor, string> = {
  yellow: styles.hlYellow,
  green: styles.hlGreen,
  blue: styles.hlBlue,
  rose: styles.hlRose,
  purple: styles.hlPurple,
}
/** 上次用的颜色：划词工具条默认亮着它 */
let lastColor: AnnotationColor = 'yellow'

/** 深度优先列出 root 里的全部文本节点（文档顺序） */
function textNodesUnder(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const out: Text[] = []
  let n = walker.nextNode()
  while (n) {
    out.push(n as Text)
    n = walker.nextNode()
  }
  return out
}

/** 拆掉上一轮的高亮标记，文本合并回原样 */
function unwrapMarks(root: HTMLElement): void {
  const marks = root.querySelectorAll('mark[data-annotation]')
  for (const mark of marks) {
    const parent = mark.parentNode
    if (!parent) continue
    let child = mark.firstChild
    while (child) {
      const next = child.nextSibling
      parent.insertBefore(child, mark)
      child = next
    }
    mark.remove()
  }
  root.normalize()
}

/**
 * 把一条批注锚定到正文：在拼好的全文里找「前缀 + 原文 + 后缀」（找不到退化为只找原文），
 * 再把命中区间按文本节点切开，逐段包上高亮标记。跨标签、跨段落都能找回来。
 * 别的批注已经标过的文本跳过（同一段不做重叠高亮）。
 */
function anchor(root: HTMLElement, a: Annotation): void {
  const nodes = textNodesUnder(root)
  const full = nodes.map((n) => n.data).join('')
  const withCtx = a.prefix + a.quote + a.suffix
  let start = a.prefix ? full.indexOf(withCtx) : -1
  if (start >= 0) start += a.prefix.length
  else start = full.indexOf(a.quote)
  if (start < 0) return
  const end = start + a.quote.length
  let acc = 0
  for (const node of nodes) {
    const ns = acc
    acc += node.data.length
    if (acc <= start || ns >= end) continue
    if ((node.parentElement as HTMLElement | null)?.closest('mark[data-annotation]')) continue
    const from = Math.max(start, ns) - ns
    const to = Math.min(end, acc) - ns
    if (from >= to) continue
    const range = document.createRange()
    range.setStart(node, from)
    range.setEnd(node, to)
    const mark = document.createElement('mark')
    mark.dataset.annotation = a.id
    mark.className = HL_CLASS[a.color]
    try {
      range.surroundContents(mark)
    } catch {
      /* 区间切不开（极少见）：这条批注的这一小段不标 */
    }
  }
}

/**
 * 题库内容的富文本（题干、选项、材料、解析）。已净化。
 * 点击图片放大查看——资料分析的图表缩在栏里往往看不清。
 * 传入 annotations 时启用划词批注：划词弹颜色工具条，点高亮弹批注（写文字、换颜色、删除）。
 * 放大层挂在整个页面的最外层，不会被吸顶、吸底的栏压住。
 */
export default function RichText({ html, className, field, annotations, onCreate, onUpdate, onRemove }: RichTextProps) {
  const clean = useMemo(() => renderHtml(html), [html])
  const ref = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState<string | null>(null)
  // 划词后的颜色工具条：记着草稿和摆放位置（视口坐标）
  const [draft, setDraft] = useState<(AnnotationDraft & { x: number; y: number }) | null>(null)
  // 点了已有高亮后的批注弹层
  const [active, setActive] = useState<{ id: string; x: number; y: number } | null>(null)
  // 刚创建完的那一下 click 不当作「点高亮」
  const lastCreateAt = useRef(0)
  // 「写笔记」创建了批注之后，等它渲染出来就弹开笔记框（按原文匹配刚创建的这条）
  const pendingNote = useRef<string | null>(null)

  const hasAnnotations = !!annotations

  // ---------- 高亮渲染：批注或内容变化时，拆掉旧标记按锚点重标 ----------
  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const annoKey = annotations?.map((a) => `${a.id}:${a.color}:${a.note}`).join('|') ?? ''
  useEffect(() => {
    const root = ref.current
    const list = annotationsRef.current
    if (!root || !list) return
    unwrapMarks(root)
    for (const a of list) anchor(root, a)
    // 「写笔记」创建的那条：定位到它的高亮，直接弹开笔记框
    if (pendingNote.current) {
      const quote = pendingNote.current
      pendingNote.current = null
      const created = [...list].reverse().find((a) => a.quote === quote)
      const mark = created && root.querySelector(`mark[data-annotation="${created.id}"]`)
      if (created && mark) {
        const rect = mark.getBoundingClientRect()
        setActive({ id: created.id, x: rect.left, y: rect.bottom })
      }
    }
  }, [annoKey, clean])

  /** 高亮并写批注：用当前颜色创建，笔记框随后自动弹开 */
  const noteWith = (color: AnnotationColor): void => {
    if (!draft || !onCreate) return
    pendingNote.current = draft.quote
    create(color)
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

  const onClick = (e: MouseEvent) => {
    if (Date.now() - lastCreateAt.current < 300) return
    const mark = (e.target as HTMLElement).closest('mark[data-annotation]')
    if (mark && onUpdate) {
      const rect = mark.getBoundingClientRect()
      setActive({ id: mark.getAttribute('data-annotation')!, x: rect.left, y: rect.bottom })
      return
    }
    setActive(null)
    const img = (e.target as HTMLElement).closest('img')
    if (img) setZoom(img.src)
  }

  // 划词：松开鼠标时选区落在正文里就弹颜色工具条。原生选区保留着，选完颜色才清
  const onMouseUp = () => {
    if (!onCreate) {
      setDraft(null)
      return
    }
    const sel = window.getSelection()
    const root = ref.current
    const anchor = sel?.anchorNode
    const focus = sel?.focusNode
    if (!sel || sel.isCollapsed || !root || !anchor || !focus || !root.contains(anchor) || !root.contains(focus)) {
      setDraft(null)
      return
    }
    const nodes = textNodesUnder(root)
    const toOffset = (node: Node, offset: number): number | null => {
      let acc = 0
      for (const n of nodes) {
        if (n === node) return acc + offset
        acc += n.data.length
      }
      return null
    }
    const s = toOffset(anchor, sel.anchorOffset)
    const t = toOffset(focus, sel.focusOffset)
    if (s == null || t == null || s === t) {
      setDraft(null)
      return
    }
    const [start, end] = s < t ? [s, t] : [t, s]
    const full = nodes.map((n) => n.data).join('')
    const rect = sel.getRangeAt(0).getBoundingClientRect()
    setDraft({
      quote: full.slice(start, end),
      prefix: full.slice(Math.max(0, start - 24), start),
      suffix: full.slice(end, end + 24),
      color: lastColor,
      x: rect.left + rect.width / 2,
      y: rect.top,
    })
  }

  const create = (color: AnnotationColor) => {
    if (!draft || !onCreate) return
    lastColor = color
    lastCreateAt.current = Date.now()
    onCreate({ quote: draft.quote, prefix: draft.prefix, suffix: draft.suffix, color })
    window.getSelection()?.removeAllRanges()
    setDraft(null)
  }

  const activeAnnotation = active ? annotations?.find((a) => a.id === active.id) : null

  return (
    <>
      <div
        ref={ref}
        className={[styles.rich, className].filter(Boolean).join(' ')}
        onClick={onClick}
        onMouseUp={onMouseUp}
        dangerouslySetInnerHTML={{ __html: clean }}
      />
      {draft &&
        createPortal(
          <div
            className={styles.selToolbar}
            style={{ left: Math.max(8, draft.x - 108), top: Math.max(8, draft.y - 42) }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                title={`${COLOR_NAMES[c]}色高亮`}
                className={`${styles.swatch} ${HL_CLASS[c]}${draft.color === c ? ` ${styles.swOn}` : ''}`}
                onClick={() => create(c)}
              />
            ))}
            <span className={styles.toolbarDivider} />
            <button type="button" className={styles.toolbarNote} title={`高亮（${COLOR_NAMES[draft.color]}）并写批注`} onClick={() => noteWith(draft.color)}>
              <PenLine size={11} strokeWidth={1.75} aria-hidden />
              写笔记
            </button>
            <button
              type="button"
              className={styles.toolbarClose}
              title="取消"
              onClick={() => {
                window.getSelection()?.removeAllRanges()
                setDraft(null)
              }}
            >
              ✕
            </button>
          </div>,
          document.body,
        )}
      {active &&
        activeAnnotation &&
        createPortal(
          <NotePopover
            annotation={activeAnnotation}
            x={active.x}
            y={active.y}
            onUpdate={onUpdate}
            onRemove={onRemove}
            onClose={() => setActive(null)}
          />,
          document.body,
        )}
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

/** 旧笔记是纯文本：单独的换行补成 markdown 硬换行（行尾两空格），渲染时不会把行并成一行 */
function toMarkdown(text: string): string {
  return text
    .split('\n')
    .map((line, i, arr) => (i < arr.length - 1 && line.trim() !== '' && !line.endsWith('  ') ? `${line}  ` : line))
    .join('\n')
}

const NOTE_MAX_LENGTH = 2000

/**
 * 点了已有高亮：写批注文字、换颜色、删除。
 * 批注文字复用整题笔记的 Milkdown 编辑器（支持 markdown 和 LaTeX），失焦即存，Esc / 卸载时兜底补存。
 */
function NotePopover({
  annotation,
  x,
  y,
  onUpdate,
  onRemove,
  onClose,
}: {
  annotation: Annotation
  x: number
  y: number
  onUpdate?: (id: string, patch: { color?: AnnotationColor; note?: string }) => void
  onRemove?: (id: string) => void
  onClose: () => void
}) {
  const [note, setNote] = useState(() => toMarkdown(annotation.note))
  const [error, setError] = useState('')
  const noteRef = useRef(note)
  const onUpdateRef = useRef(onUpdate)
  noteRef.current = note
  onUpdateRef.current = onUpdate
  // 失焦即存
  const save = () => {
    const onUpdateNow = onUpdateRef.current
    if (!onUpdateNow || noteRef.current === annotation.note) return
    onUpdateNow(annotation.id, { note: noteRef.current })
  }
  const change = (markdown: string) => {
    setNote(markdown)
    if (error) setError('')
  }
  // Esc 或点外面关闭时，编辑器来不及失焦保存，这里兜底补一刀；超长不存，只提示
  useEffect(() => {
    const close = () => onClose()
    document.addEventListener('mousedown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      const text = noteRef.current
      const onUpdateNow = onUpdateRef.current
      if (onUpdateNow && text !== annotation.note && text.length <= NOTE_MAX_LENGTH) {
        onUpdateNow(annotation.id, { note: text })
      }
    }
  }, [onClose, annotation])
  const left = Math.max(8, Math.min(x, window.innerWidth - Math.min(560, window.innerWidth - 32) - 8))
  const top = Math.max(8, Math.min(y + 6, window.innerHeight - 380))
  return (
    <div
      className={styles.notePop}
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className={styles.noteColors}>
        {ANNOTATION_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            title={`${COLOR_NAMES[c]}色`}
            className={`${styles.swatch} ${HL_CLASS[c]}${annotation.color === c ? ` ${styles.swOn}` : ''}`}
            onClick={() => onUpdate?.(annotation.id, { color: c })}
          />
        ))}
      </div>
      <NoteEditor
        value={toMarkdown(annotation.note)}
        placeholder="为什么划这一段…支持 markdown 和 LaTeX（$x^2$）"
        className={styles.noteEditor}
        autoFocus
        onChange={change}
        onBlur={save}
      />
      <div className={styles.noteActions}>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => {
            onRemove?.(annotation.id)
            onClose()
          }}
        >
          删除
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onClose}>
          收起
        </button>
        {error
          ? <span className={styles.noteErr} role="alert">{error}</span>
          : <span className={styles.noteMeta}>{note.length}/{NOTE_MAX_LENGTH}</span>}
      </div>
    </div>
  )
}
