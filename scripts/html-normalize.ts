/**
 * 去掉首尾的换行和普通空白，但保留不换行空格：逻辑填空的横线在源库里就是一串 NBSP，
 * 题干以横线开头（「____，是……」）或某一行以横线结尾时，String.trim() 会把横线当空白一起吃掉。
 * 只剥最外层的普通空白——横线串里夹着的普通空格要留着，不然横线会缩水甚至短到画不出来；
 * 纯空格串照样去干净，免得留下空段落。全角空格也是有的源库用来做横线的，一并保留。
 */
export const trimEdge = (s: string): string => s.replace(/^[^\S\u00A0\u3000]+|[^\S\u00A0\u3000]+$/g, '')

/**
 * 纯文本里的换行在 HTML 里会折叠成空格。
 * 已经有块级标签的原样返回；纯文本（可能带 <br>）按换行拆成一段一个 <p>——
 * 题干末尾的设问句、解析里逐项的说明，原来都是靠 <br> 隔开的。
 */
export function normalizeHtml(html: string): string {
  let h = trimEdge(html)
  if (!h) return ''
  h = h.replace(/\r\n?/g, '\n')
  if (/<(p|div|table|ul|ol)\b/i.test(h)) return h
  return h
    .split(/<br\s*\/?>|\n/i)
    .map(trimEdge)
    .filter(Boolean)
    .map((s) => `<p>${s}</p>`)
    .join('')
}
