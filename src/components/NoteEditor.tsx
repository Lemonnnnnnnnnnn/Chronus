import { useEffect, useRef } from 'react'
import { insert } from '@milkdown/kit/utils'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import { resolveUploadPath, uploadNoteImage } from '../lib/uploads'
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
      if (!file) return
      // 捕获阶段拦下来，别让浏览器把图当正文粘进编辑器
      e.preventDefault()
      e.stopPropagation()
      uploadThenInsert(file)
    }

    void previous
      .then(() => {
        if (cancelled) return
        crepe = new Crepe({
          root,
          defaultValue: value,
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
        crepe.on((api) => {
          api.markdownUpdated((_ctx, markdown) => onChangeRef.current(markdown))
          api.blur(() => onBlurRef.current())
        })
        return crepe.create().then(() => {
          if (cancelled) return
          root.addEventListener('paste', onTransfer, true)
          root.addEventListener('drop', onTransfer, true)
          if (autoFocus) root.querySelector<HTMLElement>('.ProseMirror')?.focus({ preventScroll: true })
        })
      })
      .catch((err: unknown) => console.error('[NoteEditor] 创建失败', err))

    return () => {
      cancelled = true
      root.removeEventListener('paste', onTransfer, true)
      root.removeEventListener('drop', onTransfer, true)
      // 销毁接在前一个实例的销毁链后面，谁都不会和别人的 DOM 打架
      teardowns.set(root, previous.then(() => crepe?.destroy?.()).then(() => {}))
    }
    // 只随挂载创建一次；初始值变化由父组件换 key 重建
  }, [])

  return <div ref={rootRef} className={[styles.editor, className].filter(Boolean).join(' ')} />
}
