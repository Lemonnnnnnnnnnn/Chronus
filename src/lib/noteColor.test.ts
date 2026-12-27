import test from 'node:test'
import assert from 'node:assert/strict'
import { Editor, commandsCtx, parserCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { commonmark, toggleStrongCommand } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { $remark } from '@milkdown/kit/utils'
import remarkCjkFriendly from 'remark-cjk-friendly'
import {
  inspectSelectionTextColor,
  noteColorPlugin,
  setTextColorCommand,
  stripTextColorTags,
  textColorSchema,
} from './noteColor'

const remarkCjkFriendlyPlugin = $remark('remarkCjkFriendly', () => remarkCjkFriendly)

// 无头模式用 jsdom 补齐 Milkdown Timer 和 ProseMirror 所需的最小全局对象
async function withHeadlessEditor(fn: (editor: Editor) => void): Promise<void> {
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
  const keys = [
    'window',
    'document',
    'Node',
    'HTMLElement',
    'CustomEvent',
    'addEventListener',
    'removeEventListener',
    'dispatchEvent',
    'getComputedStyle',
  ] as const
  const prev = new Map<string, unknown>()
  const g = globalThis as Record<string, unknown>
  for (const k of keys) prev.set(k, g[k])
  g.window = dom.window
  g.document = dom.window.document
  g.Node = dom.window.Node
  g.HTMLElement = dom.window.HTMLElement
  g.CustomEvent = dom.window.CustomEvent
  g.addEventListener = dom.window.addEventListener.bind(dom.window)
  g.removeEventListener = dom.window.removeEventListener.bind(dom.window)
  g.dispatchEvent = dom.window.dispatchEvent.bind(dom.window)
  g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
  const editor = await Editor.make()
    .use(commonmark)
    .use(gfm)
    .use(remarkCjkFriendlyPlugin)
    .use(noteColorPlugin)
    .create()
  try {
    fn(editor)
  } finally {
    await editor.destroy()
    dom.window.close()
    for (const k of keys) {
      if (prev.get(k) === undefined) delete g[k]
      else g[k] = prev.get(k)
    }
  }
}

test('stripTextColorTags 剥离语义色标签并保留正文', () => {
  assert.equal(
    stripTextColorTags('先看<span data-color="red">核心结论</span>，再看<span data-color=\'blue\'>条件</span>'),
    '先看核心结论，再看条件',
  )
  assert.equal(stripTextColorTags('普通文本不含标签'), '普通文本不含标签')
})

test('Milkdown 解析与序列化保留文字颜色和嵌套行内格式', async () => {
  const cases = [
    '普通 <span data-color="red">重点</span> 文字',
    '<span data-color="blue">**“通达”**</span>指什么',
    '<span data-color="green">~~删掉~~</span> 和 <span data-color="purple">`code`</span>',
    '* <span data-color="amber">列表要点</span>\n* 第二条',
    '<span data-color="muted">备注说明</span>',
    '前缀<span data-color="red">紧密相连</span>后缀',
  ]

  await withHeadlessEditor((editor) => {
    editor.action((ctx) => {
      const parser = ctx.get(parserCtx)
      const serializer = ctx.get(serializerCtx)
      for (const input of cases) {
        const doc = parser(input)
        assert.ok(doc, `解析失败: ${input}`)
        assert.equal(serializer(doc).trim(), input)
      }

      // 嵌套颜色 span 拆成相邻色段且不丢外层文字
      const nested = parser('<span data-color="red">外<span data-color="blue">内</span>外</span>')
      assert.ok(nested)
      assert.equal(
        serializer(nested).trim(),
        '<span data-color="red">外</span><span data-color="blue">内</span><span data-color="red">外</span>',
      )

      // 未知颜色值不转成 textColor，原样保留
      const unknown = parser('a <span data-color="neon">x</span> b')
      assert.ok(unknown)
      assert.equal(serializer(unknown).trim(), 'a <span data-color="neon">x</span> b')

      // 未闭合标签不丢正文
      const unclosed = parser('前面 <span data-color="red">未闭合')
      assert.ok(unclosed)
      assert.ok(serializer(unclosed).includes('未闭合'))
    })
  })
})

test('setTextColorCommand 上色、换色、同色再点取消与显式清除', async () => {
  await withHeadlessEditor((editor) => {
    editor.action((ctx) => {
      const parser = ctx.get(parserCtx)
      const serializer = ctx.get(serializerCtx)
      const schema = ctx.get(schemaCtx)
      const markType = textColorSchema.type(ctx)
      const commands = ctx.get(commandsCtx)
      const run = (state: EditorState, color: 'red' | 'blue' | 'green' | null): EditorState => {
        let next = state
        commands.get(setTextColorCommand.key)(color)(state, (tr) => {
          next = state.apply(tr)
        })
        return next
      }

      const doc = parser('核心结论在这里')!
      // 段落从 pos 1 开始，选中「核心结论」（pos 1..5）
      let state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, 1, 5) })
      assert.deepEqual(inspectSelectionTextColor(state, markType), { activeColor: null, hasAny: false })

      // 上红色
      state = run(state, 'red')
      assert.equal(serializer(state.doc).trim(), '<span data-color="red">核心结论</span>在这里')
      assert.deepEqual(inspectSelectionTextColor(state, markType), { activeColor: 'red', hasAny: true })

      // 换成蓝色
      state = run(state, 'blue')
      assert.equal(serializer(state.doc).trim(), '<span data-color="blue">核心结论</span>在这里')
      assert.deepEqual(inspectSelectionTextColor(state, markType), { activeColor: 'blue', hasAny: true })

      // 再点同色（蓝色）→ 取消着色
      state = run(state, 'blue')
      assert.equal(serializer(state.doc).trim(), '核心结论在这里')
      assert.deepEqual(inspectSelectionTextColor(state, markType), { activeColor: null, hasAny: false })

      // 部分带色选区：activeColor 为 null 但 hasAny 为 true；显式传 null 清除全部
      state = run(state, 'green')
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 8)))
      assert.deepEqual(inspectSelectionTextColor(state, markType), { activeColor: null, hasAny: true })
      state = run(state, null)
      assert.equal(serializer(state.doc).trim(), '核心结论在这里')

      // 同时加粗 + 上色（先加粗后上色、先上色后加粗）都把 span 包在 ** 外层，避免边界歧义
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 5)))
      commands.get(toggleStrongCommand.key)()(state, (tr) => {
        state = state.apply(tr)
      })
      state = run(state, 'red')
      assert.equal(serializer(state.doc).trim(), '<span data-color="red">**核心结论**</span>在这里')
    })
  })
})
