import { useEffect, useRef, useState } from 'react'
import { insert } from '@milkdown/kit/utils'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import { resolveUploadPath, uploadNoteImage } from '../lib/uploads'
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
  const [zoom, setZoom] = useState<string | null>(null)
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
          root.addEventListener('mousedown', onMouseDown, true)
          root.addEventListener('click', onClick)
          if (autoFocus) root.querySelector<HTMLElement>('.ProseMirror')?.focus({ preventScroll: true })
        })
      })
      .catch((err: unknown) => console.error('[NoteEditor] 创建失败', err))

    return () => {
      cancelled = true
      root.removeEventListener('paste', onTransfer, true)
      root.removeEventListener('drop', onTransfer, true)
      root.removeEventListener('mousedown', onMouseDown, true)
      root.removeEventListener('click', onClick)
      // 销毁接在前一个实例的销毁链后面，谁都不会和别人的 DOM 打架
      teardowns.set(root, previous.then(() => crepe?.destroy?.()).then(() => {}))
    }
    // 只随挂载创建一次；初始值变化由父组件换 key 重建
  }, [])

  return (
    <>
      <div ref={rootRef} className={[styles.editor, className].filter(Boolean).join(' ')} />
      {zoom && <ImageLightbox src={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}
