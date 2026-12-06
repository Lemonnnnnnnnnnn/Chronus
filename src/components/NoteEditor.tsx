import { useEffect, useRef } from 'react'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import styles from './NoteEditor.module.css'

interface NoteEditorProps {
  /** 初始内容（markdown 源）。编辑器只在挂载时创建一次，后续内容变化不回写 */
  value: string
  placeholder?: string
  /** 文档变成新 markdown 源时（打字、输入规则转换） */
  onChange: (markdown: string) => void
  /** 焦点离开编辑器（失焦即存） */
  onBlur: () => void
}

/**
 * Milkdown Crepe 即时渲染编辑器（Typora 式）：写的是 markdown 源，看到的是排版结果，
 * 数学公式（$…$ / $$…$$）当场渲染成 KaTeX。回调放 ref 里避免闭包过期。
 */
export default function NoteEditor({ value, placeholder, onChange, onBlur }: NoteEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onBlurRef = useRef(onBlur)
  onChangeRef.current = onChange
  onBlurRef.current = onBlur

  useEffect(() => {
    const crepe = new Crepe({
      root: rootRef.current!,
      defaultValue: value,
      features: {
        // 笔记框要的是干净的写作面：图片块、拖拽块手柄、AI 块、顶栏都不要。
        // CodeMirror 必须留着——LaTeX 行内编辑建立在它之上（关掉会 create 失败）
        [CrepeFeature.ImageBlock]: false,
        [CrepeFeature.BlockEdit]: false,
        [CrepeFeature.AI]: false,
        [CrepeFeature.TopBar]: false,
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
    void crepe.create().catch((err: unknown) => console.error('[NoteEditor] 创建失败', err))
    return () => { void crepe.destroy().catch(() => {}) }
    // 只随挂载创建一次；初始值变化由父组件换 key 重建
  }, [])

  return <div ref={rootRef} className={styles.editor} />
}
