import { $command, $markAttr, $markSchema, $remark } from '@milkdown/kit/utils'
import type { EditorState, Transaction } from '@milkdown/kit/prose/state'
import type { MarkType, Node as ProseNode } from '@milkdown/kit/prose/model'

/** 笔记预设文字颜色（语义色名，实际颜色由 tokens.css 按浅/深主题映射） */
export const NOTE_TEXT_COLORS = ['red', 'amber', 'green', 'blue', 'purple', 'muted'] as const

export type NoteTextColor = (typeof NOTE_TEXT_COLORS)[number]

export interface NoteTextColorMeta {
  id: NoteTextColor
  label: string
  cssVar: string
}

export const NOTE_TEXT_COLOR_META: readonly NoteTextColorMeta[] = [
  { id: 'red', label: '朱砂红', cssVar: 'var(--text-red)' },
  { id: 'amber', label: '琥珀黄', cssVar: 'var(--text-amber)' },
  { id: 'green', label: '黛绿', cssVar: 'var(--text-green)' },
  { id: 'blue', label: '制图蓝', cssVar: 'var(--text-blue)' },
  { id: 'purple', label: '绛紫', cssVar: 'var(--text-purple)' },
  { id: 'muted', label: '淡灰', cssVar: 'var(--text-muted)' },
]

const COLOR_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLORS)

export function isNoteTextColor(value: unknown): value is NoteTextColor {
  return typeof value === 'string' && COLOR_SET.has(value)
}

/** Streamdown 预览端放行带 data-color 的 span（hast-util-sanitize 按 HAST 驼峰属性名校验） */
export const STREAMDOWN_TEXT_COLOR_TAGS: Record<string, string[]> = {
  span: ['dataColor'],
}

const OPEN_COLOR_SPAN = /^<span\s+data-color=(?:"([a-z]+)"|'([a-z]+)')\s*>$/i
const OPEN_OTHER_SPAN = /^<span(?:\s[^>]*)?>$/i
const CLOSE_SPAN = /^<\/span\s*>$/i

/** 列表摘要等纯文本预览处剥掉颜色标签，只留正文 */
export function stripTextColorTags(markdown: string): string {
  return markdown.replace(/<span\s+data-color=(?:"[a-z]+"|'[a-z]+')\s*>|<\/span\s*>/gi, '')
}

interface MdastNode {
  type: string
  value?: string
  color?: string
  children?: MdastNode[]
  [key: string]: unknown
}

function matchColorOpen(node: MdastNode): NoteTextColor | null {
  if (node.type !== 'html' || typeof node.value !== 'string') return null
  const m = OPEN_COLOR_SPAN.exec(node.value.trim())
  const color = (m?.[1] ?? m?.[2])?.toLowerCase()
  return isNoteTextColor(color) ? color : null
}

function isOtherSpanOpen(node: MdastNode): boolean {
  if (node.type !== 'html' || typeof node.value !== 'string') return false
  const raw = node.value.trim()
  return OPEN_OTHER_SPAN.test(raw) && !raw.endsWith('/>')
}

function isSpanClose(node: MdastNode): boolean {
  return node.type === 'html' && typeof node.value === 'string' && CLOSE_SPAN.test(node.value.trim())
}

/**
 * 扁平化嵌套的 textColor 节点：ProseMirror 同一 Mark 类型互斥，
 * 若源码里出现 `<span data-color="red">外<span data-color="blue">内</span>外</span>`，
 * 拆成相邻的 red / blue / red 段，防止内层 closeMark 把外层颜色一起清掉。
 */
function flattenColorChildren(color: NoteTextColor, children: MdastNode[]): MdastNode[] {
  const result: MdastNode[] = []
  let buf: MdastNode[] = []
  const flush = () => {
    if (buf.length > 0) {
      result.push({ type: 'textColor', color, children: buf })
      buf = []
    }
  }
  for (const child of children) {
    if (child.type === 'textColor') {
      flush()
      result.push(child)
    } else {
      buf.push(child)
    }
  }
  flush()
  return result
}

type Frame =
  | { kind: 'root'; items: MdastNode[] }
  | { kind: 'color'; color: NoteTextColor; openNode: MdastNode; items: MdastNode[] }
  | { kind: 'other'; openNode: MdastNode; items: MdastNode[] }

/**
 * 在 mdast 子节点序列里配对 `<span data-color="…">` 与 `</span>`，转为 `textColor` 节点。
 * 遇到其它 `<span>` 会压栈占位，避免提前闭合；未闭合的标签原样回吐，绝不丢正文。
 */
function transformChildren(children: MdastNode[]): MdastNode[] {
  const stack: Frame[] = [{ kind: 'root', items: [] }]

  for (const child of children) {
    if (Array.isArray(child.children)) {
      child.children = transformChildren(child.children)
    }

    const color = matchColorOpen(child)
    if (color) {
      stack.push({ kind: 'color', color, openNode: child, items: [] })
      continue
    }

    if (isOtherSpanOpen(child)) {
      stack.push({ kind: 'other', openNode: child, items: [] })
      continue
    }

    if (isSpanClose(child) && stack.length > 1) {
      const top = stack.pop()!
      const parent = stack[stack.length - 1]!
      if (top.kind === 'color') {
        parent.items.push(...flattenColorChildren(top.color, top.items))
      } else if (top.kind === 'other') {
        parent.items.push(top.openNode, ...top.items, child)
      }
      continue
    }

    stack[stack.length - 1]!.items.push(child)
  }

  // 未闭合的标签按原样放回父级，避免用户手写源码中途丢失文本
  while (stack.length > 1) {
    const top = stack.pop()!
    const parent = stack[stack.length - 1]!
    if (top.kind === 'color' || top.kind === 'other') {
      parent.items.push(top.openNode, ...top.items)
    }
  }

  return stack[0]!.items
}

interface ToMarkdownState {
  enter: (type: string) => () => void
  containerPhrasing: (node: MdastNode, info: { before: string; after: string }) => string
}

/**
 * Remark 插件：双向支持 `<span data-color="…">…</span>` 语义色标记。
 * 解析阶段把成对 HTML 标签转成 mdast `textColor` 节点，序列化阶段写回同样的语义标签。
 */
export function remarkTextColor(this: { data: () => { toMarkdownExtensions?: unknown[] } }) {
  const data = this.data()
  const extensions = (data.toMarkdownExtensions ??= [])
  extensions.push({
    handlers: {
      textColor(node: MdastNode, _parent: unknown, state: ToMarkdownState): string {
        const color = node.color
        if (!isNoteTextColor(color)) {
          return state.containerPhrasing(node, { before: '', after: '' })
        }
        const exit = state.enter('textColor')
        const value = state.containerPhrasing(node, { before: '>', after: '<' })
        exit()
        return value ? `<span data-color="${color}">${value}</span>` : ''
      },
    },
  })

  return (tree: unknown) => {
    const root = tree as MdastNode
    if (Array.isArray(root.children)) {
      root.children = transformChildren(root.children)
    }
  }
}

export const remarkTextColorPlugin = $remark('remarkTextColor', () => remarkTextColor)

export const textColorAttr = $markAttr('textColor')

export const textColorSchema = $markSchema('textColor', (ctx) => ({
  // 优先级低于 strong/emphasis/inlineCode（默认 50 / 100），序列化时包在最外层，
  // 产出 `<span data-color="red">**重点**</span>`，既避开 ** 边界歧义也兼容行内代码
  priority: 40,
  // 紧贴着色词末尾继续打字时自动恢复默认墨色，不把颜色拖到后面无关的句子
  inclusive: false,
  attrs: {
    color: {
      default: 'red',
      validate: 'string',
    },
  },
  parseDOM: [
    {
      tag: 'span[data-color]',
      getAttrs: (dom) => {
        if (!(dom instanceof HTMLElement)) return false
        const color = dom.getAttribute('data-color')
        return isNoteTextColor(color) ? { color } : false
      },
    },
  ],
  toDOM: (mark) => [
    'span',
    {
      ...ctx.get(textColorAttr.key)(mark),
      'data-color': isNoteTextColor(mark.attrs.color) ? mark.attrs.color : 'red',
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === 'textColor',
    runner: (state, node, markType) => {
      const color = node.color
      if (!isNoteTextColor(color)) {
        state.next(node.children)
        return
      }
      state.openMark(markType, { color })
      state.next(node.children)
      state.closeMark(markType)
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === 'textColor',
    runner: (state, mark) => {
      const color = mark.attrs.color
      if (!isNoteTextColor(color)) return
      state.withMark(mark, 'textColor', undefined, { color })
    },
  },
}))

/** 检查当前选区内的颜色状态：全部同色返回 activeColor，只要有任意文字带色则 hasAny 为 true */
export function inspectSelectionTextColor(
  state: EditorState,
  markType: MarkType,
): { activeColor: NoteTextColor | null; hasAny: boolean } {
  const { from, to, empty } = state.selection
  if (empty) {
    const marks = state.storedMarks ?? state.selection.$from.marks()
    const found = markType.isInSet(marks)
    const color = found && isNoteTextColor(found.attrs.color) ? found.attrs.color : null
    return { activeColor: color, hasAny: color !== null }
  }

  let hasInline = false
  let hasAny = false
  let consistent: NoteTextColor | null | 'mixed' = null

  state.doc.nodesBetween(from, to, (node: ProseNode) => {
    if (!node.isText) return
    hasInline = true
    const found = markType.isInSet(node.marks)
    const color = found && isNoteTextColor(found.attrs.color) ? found.attrs.color : null
    if (color !== null) hasAny = true
    if (consistent === null) {
      consistent = color ?? 'mixed'
    } else if (consistent !== color) {
      consistent = 'mixed'
    }
  })

  return {
    activeColor: hasInline && consistent !== null && consistent !== 'mixed' ? consistent : null,
    hasAny,
  }
}

export const setTextColorCommand = $command(
  'SetTextColor',
  (ctx) => (color?: NoteTextColor | null) => (state: EditorState, dispatch?: (tr: Transaction) => void) => {
    const markType = textColorSchema.type(ctx)
    const { from, to, empty } = state.selection
    const target = color ?? null

    if (empty) {
      if (!dispatch) return true
      const tr = state.tr
      if (target && isNoteTextColor(target)) {
        tr.addStoredMark(markType.create({ color: target }))
      } else {
        tr.removeStoredMark(markType)
      }
      dispatch(tr)
      return true
    }

    if (!dispatch) return true
    const tr = state.tr
    if (!target || !isNoteTextColor(target)) {
      tr.removeMark(from, to, markType)
      dispatch(tr)
      return true
    }

    const { activeColor } = inspectSelectionTextColor(state, markType)
    tr.removeMark(from, to, markType)
    if (activeColor !== target) {
      tr.addMark(from, to, markType.create({ color: target }))
    }
    dispatch(tr)
    return true
  },
)

export const noteColorPlugin = [remarkTextColorPlugin, textColorAttr, textColorSchema, setTextColorCommand].flat()
