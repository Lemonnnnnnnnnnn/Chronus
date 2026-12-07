import { useEffect, useRef } from 'react'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import styles from './NoteEditor.module.css'

interface NoteEditorProps {
  /** 初始内容（markdown 源）。编辑器只在挂载时创建一次，后续内容变化不回写 */
  value: string
  placeholder?: string
  /** 附加在根元素上：外层调高度、圆角等（比如批注弹层里调大编辑区） */
  className?: string
  /** 挂载后自动聚焦（批注弹层打开就要写） */
  autoFocus?: boolean
  /** 文档变成新 markdown 源时（打字、输入规则转换） */
  onChange: (markdown: string) => void
  /** 焦点离开编辑器（失焦即存） */
  onBlur: () => void
}

/**
 * Milkdown Crepe 即时渲染编辑器（Typora 式）：写的是 markdown 源，看到的是排版结果，
 * 数学公式（$…$ / $$…$$）当场渲染成 KaTeX。回调放 ref 里避免闭包过期。
 *
 * 创建/销毁按容器串行（teardowns）：StrictMode 开发态会挂载→卸载→再挂载一轮，
 * 废弃的那轮在创建前就被 cancelled 拦下，一个 DOM 都不产生——不闪、不抢焦点。
 */
const teardowns = new WeakMap<HTMLElement, Promise<void>>()

export default function NoteEditor({ value, placeholder, className, autoFocus, onChange, onBlur }: NoteEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onBlurRef = useRef(onBlur)
  onChangeRef.current = onChange
  onBlurRef.current = onBlur

  useEffect(() => {
    let cancelled = false
    let crepe: Crepe | undefined
    const root = rootRef.current!
    const previous = (teardowns.get(root) ?? Promise.resolve()).catch(() => {})

    void previous
      .then(() => {
        if (cancelled) return
        crepe = new Crepe({
          root,
          defaultValue: value,
          features: {
            // 笔记框要的是干净的写作面：图片块、拖拽块手柄、AI 块、顶栏、划词工具条都不要。
            // markdown 语法直接敲（**粗体**、$x^2$），浮出来的按钮只会挡住正文。
            // CodeMirror 必须留着——LaTeX 行内编辑建立在它之上（关掉会 create 失败）
            [CrepeFeature.ImageBlock]: false,
            [CrepeFeature.BlockEdit]: false,
            [CrepeFeature.AI]: false,
            [CrepeFeature.TopBar]: false,
            [CrepeFeature.Toolbar]: false,
          },
          featureConfigs: {
            [CrepeFeature.Placeholder]: { text: placeholder ?? '', mode: 'doc' },
            [CrepeFeature.Latex]: { katexOptions: { throwOnError: false } },
          },
        })
        crepe.on((api) => {
          api.markdownUpdated((_ctx, markdown) => onChangeRef.current(markdown))
          api.blur(() => onBlurRef.current())
        })
        return crepe.create().then(() => {
          if (cancelled) return
          if (autoFocus) root.querySelector<HTMLElement>('.ProseMirror')?.focus({ preventScroll: true })
        })
      })
      .catch((err: unknown) => console.error('[NoteEditor] 创建失败', err))

    return () => {
      cancelled = true
      // 销毁接在前一个实例的销毁链后面，谁都不会和别人的 DOM 打架
      teardowns.set(root, previous.then(() => crepe?.destroy?.()).then(() => {}))
    }
    // 只随挂载创建一次；初始值变化由父组件换 key 重建
  }, [])

  return <div ref={rootRef} className={[styles.editor, className].filter(Boolean).join(' ')} />
}
