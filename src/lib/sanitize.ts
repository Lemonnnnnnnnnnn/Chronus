import DOMPurify from 'dompurify'
import { imgUrl } from './api'

/** 题库里的图片地址在净化之后仍然以 /img/ 开头，这里再补上接口地址和令牌 */
const IMG_SRC = /(<img\b[^>]*\bsrc=["'])(\/img\/[^"']+)(["'])/gi

/**
 * 题库内容是外部数据，一律净化后再交给 dangerouslySetInnerHTML。
 * 只允许 HTML（不含 SVG、MathML），地址只允许站内的 /img/。
 */
export function renderHtml(html: string): string {
  if (!html) return ''
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ALLOWED_URI_REGEXP: /^\/img\//,
  })
  return clean.replace(IMG_SRC, (_m, before: string, path: string, after: string) => `${before}${imgUrl(path)}${after}`)
}
