/**
 * 题库里的横线是一串不换行空格（NBSP，偶尔夹着普通空格）。字符保住了，但渲染出来只是
 * 一段空白，看不出是空位；这里给空位包一层 .blank，由样式补下划线。
 *
 * 哪些空白串算空位：
 *   - 长度 ≥ 4 且含 NBSP。更短的是「（  ）」答题位和排版间隔，不画
 *   - 夹在正文中间（inline）。段首的空白串一般是材料的首行缩进，不画——只有题干
 *     （leading）才把整段内容最开头的空白串也当空位：首空在句首的填空题就是这种
 *   - 「（  ）」括号里的不画；已经包在 <u> 里的不重复画
 *   - 选项里的 NBSP 是分隔两个候选词的，材料里的是缩进和对齐，这两处由调用方关掉
 *
 * 净化后的 HTML 里 NBSP 被序列化成 &nbsp;，两种写法都认。
 */
export type BlankMode = 'inline' | 'leading'

/** 一个空白单位：实体 &nbsp;、字面 NBSP 或普通空格 */
const BLANK_RUN = /(?:&nbsp;|[\u00A0 ]){4,}/g
const hasNbsp = (run: string): boolean => /&nbsp;|\u00A0/.test(run)

/** 文本段里有正文或横线：标签之间的换行、缩进不算，否则会把「最开头」让给它们 */
const BLANK_TEST = /[\u00A0 ]{4,}/
const isContent = (seg: string): boolean => {
  const s = seg.replace(/&nbsp;/g, '\u00A0')
  return /[^\s]/.test(s) || (BLANK_TEST.test(s) && s.includes('\u00A0'))
}

export function markBlanks(html: string, mode: BlankMode = 'inline'): string {
  if (!hasNbsp(html)) return html
  // 净化后的属性值里 > 不转义（只有 &、"、NBSP 会），切标签时得跳过引号里的内容
  const parts = html.split(/(<(?:[^>"']+|"[^"]*"|'[^']*')+>)/g)
  let seenText = false
  let uDepth = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.startsWith('<')) {
      if (/^<u\b/i.test(part)) uDepth++
      else if (/^<\/u\b/i.test(part)) uDepth = Math.max(0, uDepth - 1)
      continue
    }
    const first = !seenText && isContent(part)
    if (isContent(part)) seenText = true
    if (uDepth > 0 || !hasNbsp(part)) continue
    parts[i] = part.replace(BLANK_RUN, (run: string, at: number) => {
      if (!hasNbsp(run)) return run
      const before = part.slice(0, at)
      const after = part.slice(at + run.length)
      const inSlot = /[（(]$/.test(before) && /^[）)]/.test(after)
      const between = before.length > 0 && after.length > 0
      const lead = mode === 'leading' && first && at === 0
      return !inSlot && (between || lead) ? `<span class="blank">${run}</span>` : run
    })
  }
  return parts.join('')
}
