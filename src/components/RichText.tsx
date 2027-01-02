import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { PenLine } from 'lucide-react'
import { renderHtml } from '../lib/sanitize'
import { ANNOTATION_COLORS, type Annotation, type AnnotationColor } from '../../shared/types'
import { fitPopover, POPOVER_MARGIN } from '../lib/popover'
import ImageLightbox from './ImageLightbox'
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
  /** 批注挂在哪一段（analysis / stem / material）。带 annotations 才启用批注；还决定横线画到什么范围 */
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

// 悬停预览连带 Streamdown + KaTeX（几百 KB），按需加载
const AnnotationPreview = lazy(() => import('./AnnotationPreview'))

/** 鼠标在高亮上停这么久才弹预览：短了扫过文字时乱弹，长了显得迟钝 */
const HOVER_SHOW_MS = 180
/** 从高亮移到卡片上要跨过一道缝，这点宽限里不算离开 */
const HOVER_HIDE_MS = 120

/** 高亮的悬停状态：当前这条批注的 id 和两个定时器 */
interface Hover {
  id: string
  show: number
  hide: number
}

const clearHoverTimers = (h: Hover): void => {
  window.clearTimeout(h.show)
  window.clearTimeout(h.hide)
}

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
  // 横线：题干连最开头的空位一起画，解析只画句中的（引用题干的地方），选项和材料不画
  const clean = useMemo(
    () => renderHtml(html, { blanks: field === 'stem' ? 'leading' : field === 'analysis' ? 'inline' : undefined }),
    [html, field],
  )
  const ref = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState<string | null>(null)
  // 划词后的颜色工具条：记着草稿和摆放位置（视口坐标）
  const [draft, setDraft] = useState<(AnnotationDraft & { x: number; y: number }) | null>(null)
  // 点了已有高亮后的批注弹层（记高亮在视口里的位置）
  const [active, setActive] = useState<{ id: string; left: number; above: number; below: number } | null>(null)
  // 刚创建完的那一下 click 不当作「点高亮」
  const lastCreateAt = useRef(0)
  // 「写笔记」创建了批注之后，等它渲染出来就弹开笔记框（按原文匹配刚创建的这条）
  const pendingNote = useRef<string | null>(null)

  // 悬停预览：鼠标停在写了批注的高亮上，只读显示批注文字；点高亮才开编辑器
  const [preview, setPreview] = useState<{ id: string; left: number; below: number; above: number } | null>(null)
  const hover = useRef<Hover>({ id: '', show: 0, hide: 0 })
  const dismissPreview = useCallback(() => {
    clearHoverTimers(hover.current)
    hover.current.id = ''
    setPreview(null)
  }, [])
  /** 延一点再收：鼠标可能正从高亮移到卡片上 */
  const scheduleHide = useCallback(() => {
    window.clearTimeout(hover.current.show)
    hover.current.hide = window.setTimeout(() => {
      hover.current.id = ''
      setPreview(null)
    }, HOVER_HIDE_MS)
  }, [])
  // 滚动后高亮走了，卡片留在原地会张冠李戴，直接收掉。
  // 但捕获阶段收到的事件也包括卡片自己的内部滚动（长批注要能滚着看），这种不能收
  useEffect(() => {
    if (!preview) return
    const onScroll = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('[data-annotation-preview]')) return
      dismissPreview()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [preview, dismissPreview])

  const hasAnnotations = !!annotations

  // ---------- 高亮渲染：批注或内容变化时，拆掉旧标记按锚点重标 ----------
  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const annoKey = annotations?.map((a) => `${a.id}:${a.color}:${a.note}`).join('|') ?? ''
  useEffect(() => {
    // 标记要全部重建，悬停中的那个会消失：先把预览收掉
    dismissPreview()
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
        setActive({ id: created.id, left: rect.left, above: rect.top, below: rect.bottom })
      }
    }
  }, [annoKey, clean, dismissPreview])

  // 颜色工具条开着时，点它以外的任何地方都收掉。原先只靠 rich 容器的 mouseup
  // 判断选区是否塌缩，有三种点法关不掉：点已选中的文字——浏览器要等你拖拽，
  // 塌缩发生在 mouseup 默认动作里（晚于处理器）；点容器外的页面空白——触发不到
  // 容器的 mouseup；点提交后禁用的选项按钮——Chromium 把 mousedown/mouseup
  // 一并压掉，只放行 pointerdown。故监听 pointerdown 捕获阶段统一收，
  // 点工具条自身除外。落点和当时的选区记下来，给 onMouseUp 区分「普通点击」用。
  const closingClick = useRef<{ x: number; y: number; t: number; sel: string } | null>(null)
  useEffect(() => {
    if (!draft) return
    const close = (e: globalThis.PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest('[data-annotation-toolbar]')) return
      const sel = window.getSelection()
      closingClick.current = { x: e.clientX, y: e.clientY, t: Date.now(), sel: sel ? sel.toString() : '' }
      setDraft(null)
    }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [draft])

  /** 高亮并写批注：用当前颜色创建，笔记框随后自动弹开 */
  const noteWith = (color: AnnotationColor): void => {
    if (!draft || !onCreate) return
    pendingNote.current = draft.quote
    create(color)
  }

  // Esc 关闭、点任意处关闭、加载后适度放大，都在 ImageLightbox 里
  const onClick = (e: MouseEvent) => {
    dismissPreview()
    if (Date.now() - lastCreateAt.current < 300) return
    const mark = (e.target as HTMLElement).closest('mark[data-annotation]')
    if (mark && onUpdate) {
      const rect = mark.getBoundingClientRect()
      setActive({ id: mark.getAttribute('data-annotation')!, left: rect.left, above: rect.top, below: rect.bottom })
      return
    }
    setActive(null)
    const img = (e.target as HTMLElement).closest('img')
    if (img) setZoom(img.getAttribute('src') ?? img.src)
  }

  // 划词：松开鼠标时选区落在正文里就弹颜色工具条。原生选区保留着，选完颜色才清
  const onMouseUp = (e: MouseEvent<HTMLDivElement>) => {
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
    // 关工具条的那一拍若零位移且选区纹丝未动，就是「点已选中的文字」：选区要到
    // mouseup 默认动作才塌缩，不拦住的话工具条会先关又弹回来。选区内容变了不算——
    // 双击选词的第二次抬起也是零位移，但选区已被 mousedown 换成新词。
    const down = closingClick.current
    closingClick.current = null
    if (
      down &&
      Date.now() - down.t < 1500 &&
      Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4 &&
      sel.toString() === down.sel
    ) {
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
  const previewAnnotation = preview ? annotations?.find((a) => a.id === preview.id) : null

  const onMouseOver = (e: MouseEvent<HTMLDivElement>) => {
    // 拖选区（按着鼠标）、正在选颜色、正在编辑批注时不弹
    if (e.buttons !== 0 || draft || active) return
    const mark = (e.target as HTMLElement).closest<HTMLElement>('mark[data-annotation]')
    const id = mark?.dataset.annotation
    if (!mark || !id) return
    // 没写批注的高亮没什么可看
    if (!annotations?.some((a) => a.id === id && a.note.trim())) return
    const rect = mark.getBoundingClientRect()
    // 同一条批注（几段之间移、从卡片回来）：不重新计时，只跟着当前这段挪位置
    if (hover.current.id === id) {
      window.clearTimeout(hover.current.hide)
      setPreview((p) => (p?.id === id ? { ...p, left: rect.left, below: rect.bottom, above: rect.top } : p))
      return
    }
    clearHoverTimers(hover.current)
    hover.current.id = id
    // 换了另一条：旧的先收，新的停够时间再弹
    setPreview(null)
    // 渲染器按需加载，趁停留这点时间先拉下来
    void import('./AnnotationPreview')
    hover.current.show = window.setTimeout(() => {
      setPreview({ id, left: rect.left, below: rect.bottom, above: rect.top })
    }, HOVER_SHOW_MS)
  }

  const onMouseOut = (e: MouseEvent<HTMLDivElement>) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>('mark[data-annotation]')
    if (!mark) return
    if (e.relatedTarget instanceof Node && mark.contains(e.relatedTarget)) return
    scheduleHide()
  }

  return (
    <>
      <div
        ref={ref}
        className={[styles.rich, className].filter(Boolean).join(' ')}
        onClick={onClick}
        onMouseUp={onMouseUp}
        onMouseOver={onMouseOver}
        onMouseOut={onMouseOut}
        dangerouslySetInnerHTML={{ __html: clean }}
      />
      {draft &&
        createPortal(
          <div
            className={styles.selToolbar}
            data-annotation-toolbar=""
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
            left={active.left}
            above={active.above}
            below={active.below}
            onUpdate={onUpdate}
            onRemove={onRemove}
            onClose={() => setActive(null)}
          />,
          document.body,
        )}
      {preview &&
        previewAnnotation &&
        createPortal(
          <Suspense fallback={null}>
            <AnnotationPreview
              note={toMarkdown(previewAnnotation.note)}
              left={preview.left}
              below={preview.below}
              above={preview.above}
              onKeep={() => clearHoverTimers(hover.current)}
              onLeave={scheduleHide}
            />
          </Suspense>,
          document.body,
        )}
      {zoom && <ImageLightbox src={zoom} onClose={() => setZoom(null)} invertInDark />}
    </>
  )
}

/**
 * 旧笔记是纯文本：单独的换行补成 markdown 硬换行（行尾两空格），渲染时不会把行并成一行。
 * 行尾反斜杠除外：\ + 换行本身就是硬换行（Milkdown 序列化硬换行的产物），后面再补空格
 * 反而会把 \ 变成可见的正文（还删不干净——删掉可见的 \，底下的硬换行节点还在，下次又拼出来）。
 * 已经被这么搞坏的行（\ 后跟了空格）顺手修复，把空格去掉让硬换行还原。
 */
function toMarkdown(text: string): string {
  return text
    .split('\n')
    .map((line, i, arr) => {
      if (i >= arr.length - 1 || line.trim() === '') return line
      if (/\\\s*$/.test(line)) return line.replace(/\s+$/, '')
      return line.endsWith('  ') ? line : `${line}  `
    })
    .join('\n')
}

const NOTE_MAX_LENGTH = 2000

/** 批注弹层除编辑区外的固定开销：上下内边距与边框、色块行、操作行、两道间距（见 .notePop） */
const NOTE_POPOVER_CHROME = 92
/** 编辑区不受限时最多占视口这么高；空间不够时随弹层一起缩 */
const NOTE_EDITOR_MAX_VH = 0.44
/** 编辑区最少给这么高，再小就没法写；连这点都放不下时弹层宁可盖住高亮 */
const NOTE_EDITOR_MIN = 120

/**
 * 点了已有高亮：写批注文字、换颜色、删除。
 * 批注文字复用整题笔记的 Milkdown 编辑器（支持 markdown 和 LaTeX），失焦即存，Esc / 卸载时兜底补存。
 *
 * 摆放走 fitPopover：下方放不下整张卡就翻到高亮上方，两边都窄就哪边宽用哪边，
 * 编辑区的高度上限按弹层分到的空间算（--note-editor-h），长笔记在编辑区里滚，卡本身不出视口。
 */
function NotePopover({
  annotation,
  left,
  above,
  below,
  onUpdate,
  onRemove,
  onClose,
}: {
  annotation: Annotation
  /** 高亮的位置（视口坐标）：左边缘、上边缘、下边缘 */
  left: number
  above: number
  below: number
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
  const vw = window.innerWidth
  const width = Math.min(560, vw - 32)
  // 编辑区不受限时弹层有多高：下方放得下这么高才不翻
  const natural = NOTE_POPOVER_CHROME + NOTE_EDITOR_MAX_VH * window.innerHeight
  const fit = fitPopover(
    { above, below, vh: window.innerHeight },
    { prefer: natural, floor: NOTE_POPOVER_CHROME + NOTE_EDITOR_MIN, max: natural },
  )
  return (
    <div
      className={styles.notePop}
      style={
        {
          left: Math.max(POPOVER_MARGIN, Math.min(left, vw - width - POPOVER_MARGIN)),
          top: fit.top,
          bottom: fit.bottom,
          '--note-editor-h': `${fit.maxHeight - NOTE_POPOVER_CHROME}px`,
        } as CSSProperties
      }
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
