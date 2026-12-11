/**
 * 决定性验证：在真实 MilkDown 编辑器里，create 前 editor.use($remark(...)) 挂的
 * remark 插件到底会不会生效（gfm 表格 = 基线；cjk-friendly = 我们要验证的）。
 * DOM 环境用 jsdom，API mock 抄 @milkdown/crepe 自带的 vitest.setup.ts。
 *
 *   npx tsx scripts/probe-editor.ts
 */
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
const g = globalThis as Record<string, unknown>
g.window = dom.window
g.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
for (const k of ['CustomEvent', 'Event', 'HTMLElement', 'Element', 'Node', 'Text', 'DOMParser', 'MutationObserver', 'KeyboardEvent', 'MouseEvent', 'InputEvent', 'Range']) {
  g[k] = (dom.window as unknown as Record<string, unknown>)[k]
}
// Timer 用全局 addEventListener/dispatchEvent 收发时钟事件，必须和 CustomEvent 同源（jsdom）
g.addEventListener = dom.window.addEventListener.bind(dom.window)
g.removeEventListener = dom.window.removeEventListener.bind(dom.window)
g.dispatchEvent = dom.window.dispatchEvent.bind(dom.window)

// ---- 以下 mock 与 @milkdown/crepe/src/__test__/vitest.setup.ts 相同 ----
if (!document.elementFromPoint) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}
Object.defineProperty(Element.prototype, 'getClientRects', {
  value: function () {
    return { length: 0, item: () => null, [Symbol.iterator]: function* () {} }
  },
})
Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
  value: function () {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) }
  },
})
Object.defineProperty(Range.prototype, 'getClientRects', {
  value: function () {
    return { length: 0, item: () => null, [Symbol.iterator]: function* () {} }
  },
})
Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
  value: function () {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) }
  },
})
Object.defineProperty(Element.prototype, 'scrollIntoView', { value: function () {} })
// ---- mock 结束 ----

const main = async (): Promise<void> => {
  const { Editor, rootCtx, defaultValueCtx, editorViewCtx } = await import('@milkdown/kit/core')
  const { commonmark } = await import('@milkdown/kit/preset/commonmark')
  const { gfm } = await import('@milkdown/kit/preset/gfm')
  const { $remark } = await import('@milkdown/kit/utils')
  const remarkCjkFriendly = (await import('remark-cjk-friendly')).default

  const md = [
    '| a | b |',
    '| - | - |',
    '| 1 | 2 |',
    '',
    '**“通达”**指通晓事理、明白透彻；**“谙练”**指对事务熟悉。',
  ].join('\n')

  const run = async (name: string, withCjk: boolean): Promise<void> => {
    const editor = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, document.getElementById('root')!)
        ctx.set(defaultValueCtx, md)
      })
      .use(commonmark)
      .use(gfm)
    if (withCjk) {
      // 和 src/components/NoteEditor.tsx 完全相同的挂法：create 前 editor.use($remark 元组)
      const remarkCjk = $remark('remarkCjkFriendly', () => remarkCjkFriendly)
      editor.use(remarkCjk)
    }
    await editor.create()
    const doc = editor.action((ctx) => ctx.get(editorViewCtx).state.doc)
    const json = doc.toJSON() as {
      content: Array<{ type: string; content?: Array<{ type: string; marks?: Array<{ type: string }>; text?: string }> }>
    }
    const table = json.content.some((n) => n.type === 'table')
    const para = json.content.find((n) => n.type === 'paragraph')
    const spans = (para?.content ?? []).map((c) => {
      const bold = (c.marks ?? []).some((m) => m.type === 'strong')
      return `${bold ? '<b>' : ''}${c.text ?? ''}${bold ? '</b>' : ''}`
    })
    console.log(`[${name}] 表格解析: ${table ? '✓' : '✗'}｜粗体分布: ${spans.join(' | ')}`)
    await editor.destroy()
  }

  await run('无 cjk（对照）', false)
  await run('有 cjk        ', true)
}

void main()
