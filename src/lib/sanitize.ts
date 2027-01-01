import DOMPurify from 'dompurify'
import { imgUrl } from './api'
import { markBlanks, type BlankMode } from './blanks'

/** 题库里的图片地址在净化之后仍然以 /img/ 开头，这里再补上接口地址和令牌 */
const IMG_SRC = /(<img\b[^>]*\bsrc=["'])(\/img\/[^"']+)(["'])/gi

export interface RenderHtmlOptions {
  /** 画横线的范围（见 blanks.ts）。选项里的 NBSP 是分隔候选词的、材料里的是缩进，传 undefined 不画 */
  blanks?: BlankMode
}

/**
 * 题库内容是外部数据，一律净化后再交给 dangerouslySetInnerHTML。
 * 只允许 HTML（不含 SVG、MathML），地址只允许站内的 /img/。
 * 净化完再把横线标出来。
 */
export function renderHtml(html: string, opts: RenderHtmlOptions = {}): string {
  if (!html) return ''
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ALLOWED_URI_REGEXP: /^\/img\//,
  })
  const withImages = clean.replace(IMG_SRC, (_m, before: string, path: string, after: string) => `${before}${imgUrl(path)}${after}`)
  return opts.blanks ? markBlanks(withImages, opts.blanks) : withImages
}
