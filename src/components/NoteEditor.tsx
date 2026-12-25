import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react'
import { $remark, insert } from '@milkdown/kit/utils'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import remarkCjkFriendly from 'remark-cjk-friendly'
import '@milkdown/crepe/theme/common/style.css'
import { resolveUploadPath, uploadNoteImage } from '../lib/uploads'
import { normalizeMathDelimiters } from '../lib/markdown'
import ImageLightbox from './ImageLightbox'
import styles from './NoteEditor.module.css'

interface NoteEditorProps {
  /** 初始内容（markdown 源）。编辑器只在挂载时创建一次，后续内容变化不回写 */
  value: string
  placeholder?: string
  /** 附加在根元素上：外层调高度、圆角等（比如批注弹层里调大编辑区） */
  className?: string
  /** 挂载后自动聚焦（批注弹层打开就要写） */
  autoFocus?: boolean
  /** 文档变成新 markdown 源时（打字、输入规则转换、源码模式里编辑） */
  onChange: (markdown: string) => void
  /** 焦点离开编辑器（失焦即存） */
  onBlur: () => void
}

/**
 * Milkdown Crepe 即时渲染编辑器（Typora 式）：写的是 markdown 源，看到的是排版结果，
 * 数学公式（$…$ / $$…$$）当场渲染成 KaTeX。回调放 ref 里避免闭包过期。
 *
 * 解析端挂 cjk-friendly：CommonMark 的强调边界（flanking）规则按西文「空格分词」设计，
 * ** 紧贴全角标点、另一侧是汉字时（**“通达”**指… 正是 LLM 的惯用写法）开不了也合不上，
 * 被判成字面星号后序列化还会转义成 \*\* 写回库，越积越多。该扩展把 CJK 字符当词字符
 * 参与判定，这类粗体才能成立；预览端（Streamdown）挂同一扩展，两侧判读一致。
 * 必须在 create 前挂（gfm 同款时序，首次解析 defaultValue 时就要生效）。
 *
 * 右上角「源码」切换：所见⇄源码双向。源码是 textarea 直改 markdown 原文——所见即所存，
 * 转义污染想手动清就清；切回所见时按当前源码重建编辑器。
 *
 * 创建/销毁按容器串行（teardowns）：StrictMode 开发态会挂载→卸载→再挂载一轮，
 * 废弃的那轮在创建前就被 cancelled 拦下，一个 DOM 都不产生——不闪、不抢焦点。
 */
const teardowns = new WeakMap<HTMLElement, Promise<void>>()

// 右上角「源码 / 所见」按钮的显现热区（px）：平时隐藏且不拦点击，鼠标移到右上角附近才显示
const TOGGLE_HOTZONE_W = 80
const TOGGLE_HOTZONE_H = 44

const remarkCjkFriendlyPlugin = $remark('remarkCjkFriendly', () => remarkCjkFriendly)

export default function NoteEditor({ value, placeholder, className, autoFocus, onChange, onBlur }: NoteEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const [zoom, setZoom] = useState<string | null>(null)
  const [showToggle, setShowToggle] = useState(false)
  // 源码模式：编辑器卸下，换 textarea 直改 markdown 原文；切回所见时按最新源码重建
  const [sourceMode, setSourceMode] = useState(false)
  const [sourceText, setSourceText] = useState('')
  // 下一次创建编辑器用的 markdown 源：首挂载用 value，进过源码模式后由 textarea 同步
  const docRef = useRef(value)
  // 从源码模式切回所见时，重建完要把焦点还给编辑器（autoFocus 之外的一次性聚焦）
  const refocusRef = useRef(false)
  const crepeRef = useRef<Crepe | undefined>(undefined)
  const onChangeRef = useRef(onChange)
  const onBlurRef = useRef(onBlur)
  onChangeRef.current = onChange
  onBlurRef.current = onBlur

  const toggleSource = (): void => {
    if (!sourceMode) {
      // 进源码模式：以编辑器当前内容为准序列化成原文（含没保存的改动）；
      // 编辑器还没建好等异常时退回上次已知的源
      let md = docRef.current
      try {
        md = crepeRef.current?.getMarkdown() ?? md
      } catch (err) {
        console.error('[NoteEditor] 读取 markdown 失败', err)
      }
      docRef.current = md
      setSourceText(md)
      setSourceMode(true)
      return
    }
    refocusRef.current = true
    setSourceMode(false)
  }

  const onSourceChange = (e: ChangeEvent<HTMLTextAreaElement>): void => {
    const text = e.target.value
    docRef.current = text
    setSourceText(text)
    onChangeRef.current(text)
  }

  // 用坐标判定右上角热区而非透明遮罩 div：热区空白处保持穿透，不挡文字点击、滚动条和滚轮
  const updateToggleHotzone = (e: PointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const hit =
      e.clientX >= rect.right - TOGGLE_HOTZONE_W &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.top + TOGGLE_HOTZONE_H
    setShowToggle(hit)
  }

  // 源码框自适应内容高：所见模式的框是内容撑高的（min/max 之间），textarea 不跟内容长的话
  // 切过来会缩水成固定矮框。这里每次内容变化把高度涨到 scrollHeight，超过 max-height 后
  // 由 CSS 顶住上限转内部滚动。border-box 下 scrollHeight 不含上下边框，补上否则会闪滚动条
  useLayoutEffect(() => {
    const ta = taRef.current
    if (!sourceMode || !ta) return
    ta.style.height = 'auto'
    const cs = getComputedStyle(ta)
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
    ta.style.height = `${ta.scrollHeight + border}px`
  }, [sourceMode, sourceText])

  useEffect(() => {
    // 源码模式下编辑器不存在，无事可做；切回所见时本 effect 会重新跑
    if (sourceMode) return
    let cancelled = false
    let crepe: Crepe | undefined
    const root = rootRef.current!
    const previous = (teardowns.get(root) ?? Promise.resolve()).catch(() => {})

    // Crepe 的图片块只管文件选择器和链接粘贴；剪贴板里的图片文件、拖进来的图片文件得自己接。
    // 上传是异步的，完成后插在当前选区——用户多半还在框里打字，光标挪走也可接受
    const uploadThenInsert = (file: File): void => {
      void uploadNoteImage(file)
        .then((path) => {
          if (cancelled) return
          // 行内插入：图作为行内节点并进光标所在的段落，不会把段落套段落
          crepe?.editor.action(insert(`![](${path})`, true))
        })
        .catch((err: unknown) => console.error('[NoteEditor] 图片上传失败', err))
    }
    const onTransfer = (e: ClipboardEvent | DragEvent): void => {
      const transfer = e instanceof DragEvent ? e.dataTransfer : e.clipboardData
      const file = [...(transfer?.files ?? [])].find((f) => f.type.startsWith('image/'))
      if (!file) {
        // 文本粘贴：AI 回答惯用的 \(…\) 定界符 MilkDown 的 remark 管道不认，\( 的反斜杠
        // 会被 CommonMark 转义规则吃掉，公式退化成字面括号残骸。归一化成 $…$ 再插进去；
        // 没变化就不拦，让编辑器按原逻辑处理（拖拽文本不拦，只管粘贴）
        if (e instanceof DragEvent) return
        const text = transfer?.getData('text/plain') ?? ''
        const normalized = normalizeMathDelimiters(text)
        if (!text || normalized === text) return
        e.preventDefault()
        e.stopPropagation()
        crepe?.editor.action(insert(normalized, true))
        return
      }
      // 捕获阶段拦下来，别让浏览器把图当正文粘进编辑器
      e.preventDefault()
      e.stopPropagation()
      uploadThenInsert(file)
    }
    // 两段式：第一下点击交给编辑器选中图片（替换/说明按钮可用），图片已被选中时再点才放大。
    // 选中与否要在 mousedown 捕获阶段快照：等 click 时 PM 已经把这次点击的目标选中了。
    let downOnSelected = false
    const onMouseDown = (e: MouseEvent): void => {
      const host = (e.target as HTMLElement).closest<HTMLElement>('img, .milkdown-image-block, .milkdown-image-inline')
      if (!host) {
        downOnSelected = false
        return
      }
      downOnSelected =
        !!host.closest('.ProseMirror-selectednode') ||
        !!host.closest('.milkdown-image-block.selected') ||
        !!host.closest('.milkdown-image-inline.selected')
    }
    // 单击放大。注意不能只认 img：鼠标按下/抬起若跨过图片的小数坐标边缘，click 会派发到
    // 包裹层（milkdown-image-block / image-wrapper）而非 img，所以向上找包裹层、再向下定位 img。
    // 点击坐标不在图片矩形内的（操作按钮、说明文字、空白边缘）不放大。
    const onClick = (e: MouseEvent): void => {
      if (!downOnSelected) return
      const target = e.target as HTMLElement
      const host = target.closest<HTMLElement>('img, .milkdown-image-block, .milkdown-image-inline')
      if (!host) return
      if (target.closest('.operation, .image-edit, button, input, label')) return
      const img = host.tagName === 'IMG' ? host : host.querySelector('img')
      if (!img) return
      const src = img.getAttribute('src')
      if (!src) return
      const r = img.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return
      setZoom(src)
    }

    void previous
      .then(() => {
        if (cancelled) return
        // 重建（挂载、进出源码模式）前把文档源里的 \(…\)/\[…\] 归一化成 $…$/$$…$$：
        // 旧笔记和「记入笔记」追加的内容可能还带着 LaTeX 圆括号定界符，直接解析会被吃成字面括号。
        // 变化时回写 onChange，让外层把修正后的文本存下来（幂等，不会反复触发保存）
        const prepared = normalizeMathDelimiters(docRef.current)
        if (prepared !== docRef.current) {
          docRef.current = prepared
          onChangeRef.current(prepared)
        }
        crepe = new Crepe({
          root,
          defaultValue: docRef.current,
          features: {
            // 笔记框要的是干净的写作面：拖拽块手柄、AI 块、顶栏、划词工具条都不要。
            // markdown 语法直接敲（**粗体**、$x^2$），浮出来的按钮只会挡住正文。
            // 图片块要留着：markdown 里的 ![]() 靠它渲染，文件选择器/链接粘贴的上传入口也在它。
            // CodeMirror 必须留着——LaTeX 行内编辑建立在它之上（关掉会 create 失败）
            [CrepeFeature.BlockEdit]: false,
            [CrepeFeature.AI]: false,
            [CrepeFeature.TopBar]: false,
            [CrepeFeature.Toolbar]: false,
          },
          featureConfigs: {
            [CrepeFeature.Placeholder]: { text: placeholder ?? '', mode: 'doc' },
            [CrepeFeature.Latex]: { katexOptions: { throwOnError: false } },
            [CrepeFeature.ImageBlock]: {
              // 上传完写回 markdown 的是站内相对路径（不带令牌，跟着笔记同步到哪台设备都能解析），
              // 显示时经 proxyDomURL 补成带令牌的绝对地址
              onUpload: uploadNoteImage,
              inlineOnUpload: uploadNoteImage,
              blockOnUpload: uploadNoteImage,
              proxyDomURL: resolveUploadPath,
              inlineUploadPlaceholderText: '或粘贴图片链接',
              blockUploadPlaceholderText: '或粘贴图片链接',
            },
          },
        })
        // 解析端挂 cjk-friendly：必须用整个 $remark 元组（含 options 切片）——只挂 .plugin
        // 会让加载器抛 contextNotFound，create() 整体 reject（editorView 已建好所以界面看着正常，
        // 但插件从未进入解析管道，编辑器静默回退到标准 CommonMark）
        crepe.editor.use(remarkCjkFriendlyPlugin)
        crepe.on((api) => {
          api.markdownUpdated((_ctx, markdown) => onChangeRef.current(markdown))
          api.blur(() => onBlurRef.current())
        })
        return crepe.create().then(() => {
          if (cancelled) return
          crepeRef.current = crepe
          root.addEventListener('paste', onTransfer, true)
          root.addEventListener('drop', onTransfer, true)
          root.addEventListener('mousedown', onMouseDown, true)
          root.addEventListener('click', onClick)
          if (autoFocus || refocusRef.current) root.querySelector<HTMLElement>('.ProseMirror')?.focus({ preventScroll: true })
          refocusRef.current = false
        })
      })
      .catch((err: unknown) => console.error('[NoteEditor] 创建失败', err))

    return () => {
      cancelled = true
      root.removeEventListener('paste', onTransfer, true)
      root.removeEventListener('drop', onTransfer, true)
      root.removeEventListener('mousedown', onMouseDown, true)
      root.removeEventListener('click', onClick)
      crepeRef.current = undefined
      // 销毁接在前一个实例的销毁链后面，谁都不会和别人的 DOM 打架
      teardowns.set(root, previous.then(() => crepe?.destroy?.()).then(() => {}))
    }
    // 随挂载创建；进出源码模式会销毁/重建。初始值变化仍由父组件换 key 重建
  }, [sourceMode])

  return (
    <div
      className={styles.frame}
      onPointerEnter={updateToggleHotzone}
      onPointerMove={updateToggleHotzone}
      onPointerLeave={() => setShowToggle(false)}
    >
      {!sourceMode && <div ref={rootRef} className={[styles.editor, className].filter(Boolean).join(' ')} />}
      {sourceMode && (
        <textarea
          ref={taRef}
          className={[styles.editor, styles.source, className].filter(Boolean).join(' ')}
          value={sourceText}
          onChange={onSourceChange}
          onBlur={() => onBlurRef.current()}
          placeholder={placeholder}
          spellCheck={false}
          // textarea 每次进源码模式都是新挂载，autoFocus 恰好只聚焦这一次
          autoFocus
          aria-label="笔记 markdown 源码"
        />
      )}
      <button
        type="button"
        className={[styles.modeToggle, showToggle && styles.modeToggleVisible].filter(Boolean).join(' ')}
        onClick={toggleSource}
        aria-pressed={sourceMode}
        title={sourceMode ? '回到所见即所得' : '编辑 markdown 源码'}
      >
        {sourceMode ? '所见' : '源码'}
      </button>
      {zoom && <ImageLightbox src={zoom} onClose={() => setZoom(null)} />}
    </div>
  )
}
