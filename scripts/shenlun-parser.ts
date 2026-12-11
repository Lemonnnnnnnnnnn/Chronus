/**
 * 申论真题 Markdown 解析器（纯函数，不访问磁盘，便于单元测试）。
 *
 * 针对 gwy-zhenti 仓库的申论 Markdown 结构：
 *   - YAML frontmatter：考试 / 地区 / 年份 / 科目 / 卷型 / 源试卷ID
 *   - # 试卷标题
 *   - ## 给定材料 -> ### 材料 1..N
 *   - ## 题目     -> ### 第 1..M 题（题干、关联材料、作答要求、<details>参考答案与解析</details>）
 *   - 极少数卷把 <details> 集中放在尾部 ## 参考答案 / ## 答案与解析 下，解析器会按题号回挂。
 */

import { createHash } from 'node:crypto'

/** 申论五大题型（固定顺序，统计与筛选共用） */
export const SHENLUN_MODULES = ['归纳概括', '综合分析', '提出对策', '贯彻执行', '文章写作'] as const

export type ShenlunModule = (typeof SHENLUN_MODULES)[number]

export interface ParsedMaterial {
  id: string
  paperId: string
  seq: number
  title: string
  bodyHtml: string
  hasImage: boolean
}

export interface ParsedQuestion {
  qid: string
  paperId: string
  seq: number
  module: ShenlunModule
  category: string
  /** 是否由题干规则兜底归类（源题库缺少考点或为「其他类」） */
  inferredModule: boolean
  stemHtml: string
  requirements: string
  score: number | null
  wordLimit: number | null
  wordLimitText: string | null
  refAnswerHtml: string
  analysisHtml: string
  /** 关联材料序号（1-based）；空数组表示未标注关联材料 */
  materialRefs: number[]
  /** 关联材料 id 列表 */
  materialIds: string[]
  region: string
  year: number
  paper: string
  paperType: string
  hasImage: boolean
}

export interface ParsedPaper {
  id: string
  paper: string
  region: string
  year: number
  paperType: string
  materials: ParsedMaterial[]
  questions: ParsedQuestion[]
  warnings: string[]
}

export interface ParseOptions {
  /** 仓库内标准化相对路径（用 / 分隔），用于生成稳定主键与回退提取地区/年份/卷型 */
  relPath: string
  /**
   * 改写 Markdown 图片链接：返回可访问的站内路径（如 /img/shenlun/xxx.png），
   * 返回 null 表示丢弃该图片（例如跳过图片或源文件缺失）。
   */
  resolveImage?: (rawSrc: string) => string | null
}

/** 粉笔细分考点 -> 申论五大题型 */
const KADIAN_TO_MODULE: Record<string, ShenlunModule> = {
  // 归纳概括
  概括措施类: '归纳概括',
  原因类: '归纳概括',
  经验启示类: '归纳概括',
  多要素组合类: '归纳概括',
  影响类: '归纳概括',
  特点类: '归纳概括',
  问题类: '归纳概括',
  变化类: '归纳概括',
  概括主要内容类: '归纳概括',
  单一题: '归纳概括',
  填空类: '归纳概括',

  // 综合分析
  词句解释类: '综合分析',
  观点现象分析类: '综合分析',
  对比分析类: '综合分析',
  焦点阐释类: '综合分析',
  综合题: '综合分析',

  // 提出对策
  提出对策类: '提出对策',

  // 贯彻执行（公文/应用文写作）
  总结类: '贯彻执行',
  宣传类: '贯彻执行',
  方案类: '贯彻执行',
  评论类: '贯彻执行',
  公文写作题: '贯彻执行',

  // 文章写作
  文章写作题: '文章写作',
}

/** 规范化细分考点名（处理源数据里极少数空格拼写，如「原因类 其他 事例描述」） */
export function normalizeCategory(raw: string | null | undefined): string {
  const s = (raw ?? '').trim().replace(/\s+/g, ' ')
  if (!s) return ''
  if (KADIAN_TO_MODULE[s]) return s
  const head = s.split(' ')[0] ?? ''
  if (KADIAN_TO_MODULE[head]) return head
  if (head === '其他' || s === '其他类') return '其他类'
  return s
}

const GONGWEN_RE =
  /倡议书|公开信|通知|通告|通报|复函|复信|建议书|意见书|汇报材料|调研报告|调查报告|发言稿|演讲稿|讲话稿|宣讲稿|开幕词|闭幕词|推介词|讲解稿|讲解词|解说词|编者按|导言|短评|时评|网评|简报|工作方案|活动方案|规划纲要|实施意见|备忘录|提纲|宣传稿|宣传材料|新闻稿|新闻报道|回信|贺信|感谢信|表扬信|慰问信|说明书|指引|指南|手册|心得体会|事迹材料|推荐材料|经验交流材料|经验介绍材料|情况反映|调查问卷|推介材料|宣讲材料|演讲|发言|拟写一[份篇]|起草一[份篇]|撰写一[份篇]|代.{0,12}(?:拟写|起草|撰写|写)|写一[份篇].{0,10}(?:稿|信|书|报告|方案|简报|短评|提纲|材料|通知)/

const ESSAY_RE =
  /写一篇文章|撰写一篇文章|自拟题目|自选角度|联系实际.{0,20}写一篇|议论文|策论文|以.{1,30}为题.{0,20}写一篇/

const DUICE_RE =
  /提出.{0,12}(?:对策|建议|措施|意见|思路)|给出.{0,12}(?:对策|建议|措施)|谈谈.{0,12}(?:对策|建议)|如何(?:解决|应对|改进|破解|消除)|解决办法|改进措施|整改建议|可行性建议/

const FENXI_RE =
  /谈谈.{0,14}(?:理解|看法|认识|体会)|如何(?:理解|看待|认识)|作.{0,8}解释|加以解释|阐释|评析|评价|辨析|辩析|反驳|对比分析|比较分析|原因分析|有何深意|含义/

/** 根据细分考点 + 题干/要求/分值/字数上限归类到五大题型 */
export function classifyQuestion(input: {
  rawCategory: string | null
  stemText: string
  requirements: string
  score: number | null
  wordLimit: number | null
}): { module: ShenlunModule; category: string; inferred: boolean } {
  const category = normalizeCategory(input.rawCategory)
  const direct = KADIAN_TO_MODULE[category]
  if (direct) return { module: direct, category, inferred: false }

  const combined = `${input.stemText}\n${input.requirements}`
  const isEssay =
    (input.wordLimit !== null && input.wordLimit >= 750) ||
    (input.score !== null && input.score >= 35) ||
    (ESSAY_RE.test(combined) && !GONGWEN_RE.test(input.stemText))

  if (isEssay) {
    return { module: '文章写作', category: category || '文章写作题', inferred: true }
  }
  if (GONGWEN_RE.test(input.stemText) || /格式正确|格式规范|不考虑格式|不必拘泥于格式|格式完整/.test(input.requirements)) {
    return { module: '贯彻执行', category: category || '公文写作题', inferred: true }
  }
  if (DUICE_RE.test(input.stemText) && !/概括.{0,10}(?:措施|做法|经验)/.test(input.stemText)) {
    return { module: '提出对策', category: category || '提出对策类', inferred: true }
  }
  if (FENXI_RE.test(input.stemText)) {
    return { module: '综合分析', category: category || '综合分析', inferred: true }
  }
  return { module: '归纳概括', category: category || '归纳概括', inferred: true }
}

/** 稳定哈希（按标准化相对路径生成，确保重复导入主键不变） */
export function stableHash(input: string): string {
  return createHash('sha1').update(input.replace(/\\/g, '/')).digest('hex').slice(0, 12)
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 行内 Markdown -> 安全 HTML（加粗、斜体、图片、行内代码） */
function renderInline(line: string, resolveImage?: (rawSrc: string) => string | null, hitImage?: () => void): string {
  // 先抽出图片标记，避免图片地址中的下划线/星号被误当强调
  const tokens: string[] = []
  const withPlaceholders = line.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, rawSrc: string) => {
    const resolved = resolveImage ? resolveImage(rawSrc.trim()) : null
    if (!resolved) return ''
    hitImage?.()
    const idx = tokens.length
    const altAttr = alt.trim() ? ` alt="${escapeHtml(alt.trim())}"` : ' alt=""'
    tokens.push(`<img src="${escapeHtml(resolved)}"${altAttr} loading="lazy" />`)
    return `\u0000IMG${idx}\u0000`
  })

  let out = escapeHtml(withPlaceholders)
  // 粗体 **...**
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
  // 斜体 *...*（避免匹配乘号和孤立星号）
  out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>')
  // 还原图片占位
  out = out.replace(/\u0000IMG(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? '')
  return out
}

/** 过滤粉笔抓取脚本留下的无用站内推广提示行 */
function isPromoLine(line: string): boolean {
  const t = line.trim()
  if (/^>\s*粉笔申论页面对本题只提供「解析视频」入口/.test(t)) return true
  if (/^>\s*候选采集稿。/.test(t)) return true
  return false
}

/** 将申论 Markdown 片段转为干净 HTML（段落、列表、引用、表格、图片） */
export function markdownToHtml(
  md: string,
  resolveImage?: (rawSrc: string) => string | null,
): { html: string; hasImage: boolean } {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let hasImage = false
  const markImage = () => {
    hasImage = true
  }

  let i = 0
  while (i < lines.length) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (!trimmed || isPromoLine(trimmed)) {
      i++
      continue
    }

    // Markdown 表格（| ... | 后紧跟 | --- |）
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1]!.trim())) {
      const parseRow = (rowLine: string) =>
        rowLine
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => renderInline(c.trim(), resolveImage, markImage))
      const header = parseRow(trimmed)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        bodyRows.push(parseRow(lines[i]!))
        i++
      }
      const thead = `<thead><tr>${header.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`
        : ''
      blocks.push(`<table>${thead}${tbody}</table>`)
      continue
    }

    // 引用块 > ...
    if (trimmed.startsWith('>')) {
      const qLines: string[] = []
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        const line = lines[i]!.trim()
        if (!isPromoLine(line)) {
          const inner = line.replace(/^>\s?/, '')
          if (inner) qLines.push(renderInline(inner, resolveImage, markImage))
        }
        i++
      }
      if (qLines.length) blocks.push(`<blockquote><p>${qLines.join('<br />')}</p></blockquote>`)
      continue
    }

    // 无序列表 - / * / •
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i]!.trim())) {
        const content = renderInline(lines[i]!.trim().replace(/^[-*•]\s+/, ''), resolveImage, markImage)
        if (content) items.push(`<li>${content}</li>`)
        i++
      }
      if (items.length) blocks.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // 独立图片行
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) {
      const rendered = renderInline(trimmed, resolveImage, markImage).trim()
      if (rendered) blocks.push(`<p class="sl-figure">${rendered}</p>`)
      i++
      continue
    }

    // 普通段落：连续非空非特殊行合为一段（用 <br /> 连接）
    const pLines: string[] = []
    while (i < lines.length) {
      const t = lines[i]!.trim()
      if (!t || isPromoLine(t) || t.startsWith('>') || /^[-*•]\s+/.test(t) || /^!\[[^\]]*\]\([^)]+\)$/.test(t)) break
      if (t.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*\|/.test(lines[i + 1]!.trim())) break
      const rendered = renderInline(t, resolveImage, markImage).trim()
      if (rendered) pLines.push(rendered)
      i++
    }
    if (pLines.length) blocks.push(`<p>${pLines.join('<br />')}</p>`)
  }

  return { html: blocks.join('\n'), hasImage }
}

/** 去掉粗体/Markdown 标记后提取纯文本，供规则匹配与检索 */
function stripMarkdown(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从题干与作答要求中提取分值（优先带括号的「（N分）」） */
export function extractScore(text: string): number | null {
  const bracketed = /[（(]\s*(\d{1,3}(?:\.\d+)?)\s*分\s*[）)]/.exec(text)
  if (bracketed) return Number(bracketed[1])
  const loose = /(\d{1,3}(?:\.\d+)?)\s*分/.exec(text)
  if (loose) {
    const n = Number(loose[1])
    if (n > 0 && n <= 100) return n
  }
  return null
}

/** 从题干与作答要求中提取字数上限（范围取上限，如 800-1000字 -> 1000） */
export function extractWordLimit(text: string): { limit: number | null; text: string | null } {
  const range =
    /((?:字数(?:控制在|在)?|控制在|约)?\s*(\d{2,4})\s*[—\-～~至到]\s*(\d{2,4})\s*字(?:左右|以内|之内)?)/.exec(text)
  if (range) {
    const hi = Math.max(Number(range[2]), Number(range[3]))
    return { limit: hi, text: range[1]!.trim() }
  }
  const single =
    /((?:不超过|不少于|字数(?:不超过|不少于|控制在|在)?|控制在|限定在?|约)?\s*(\d{2,4})\s*字(?:左右|以内|以上|之内)?)/.exec(text)
  if (single) {
    const n = Number(single[2])
    if (n >= 30 && n <= 5000) return { limit: n, text: single[1]!.trim() }
  }
  return { limit: null, text: null }
}

/** 解析「关联材料：材料 1、材料 2」为去重升序序号数组 */
export function extractMaterialRefs(head: string): number[] {
  const m = /^关联材料[：:]\s*(.+)$/m.exec(head)
  if (!m) return []
  const nums = new Set<number>()
  for (const hit of m[1]!.matchAll(/材料\s*(\d+)/g)) {
    const n = Number(hit[1])
    if (n > 0) nums.add(n)
  }
  return [...nums].sort((a, b) => a - b)
}

/** 从相对路径推断元信息兜底（国考/2025/申论-副省级.md 或 省考/上海/2020/申论-A类.md） */
function fallbackMetaFromPath(relPath: string): { region: string; year: number; paperType: string } {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean)
  const file = parts[parts.length - 1] ?? ''
  const ptMatch = /^申论[-—](.+)\.md$/.exec(file)
  const paperType = ptMatch ? ptMatch[1]! : '统考'
  if (parts[0] === '国考') {
    return { region: '国考', year: parseInt(parts[1] ?? '0', 10) || 0, paperType }
  }
  if (parts[0] === '省考') {
    return { region: parts[1] ?? '', year: parseInt(parts[2] ?? '0', 10) || 0, paperType }
  }
  return { region: '', year: 0, paperType }
}

/** 解析 YAML frontmatter（简单 key: value 行） */
function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Record<string, string> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([^:]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    meta[kv[1]!.trim()] = kv[2]!.trim().replace(/^["']|["']$/g, '')
  }
  return { meta, body: text.slice(m[0].length) }
}

/** 拆分 <details> 内部为：参考答案 Markdown、解析说明 Markdown、原始考点 */
function parseDetailsBlock(detailsRaw: string): {
  refAnswerMd: string
  analysisMd: string
  rawCategory: string | null
} {
  // 去掉 <details><summary>...</summary> 与 </details>
  const inner = detailsRaw
    .replace(/<details[^>]*>\s*(?:<summary>[\s\S]*?<\/summary>)?/i, '')
    .replace(/<\/details>\s*$/i, '')
    .trim()

  const lines = inner.replace(/\r\n?/g, '\n').split('\n')
  const refLines: string[] = []
  const analysisLines: string[] = []
  let rawCategory: string | null = null

  // 模式：ref = 参考答案正文；analysis = 参考答案说明 / 文章分析 / 解析 / 赋分说明
  let mode: 'ref' | 'analysis' | 'meta' = 'ref'

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      if (mode === 'ref') refLines.push('')
      else if (mode === 'analysis') analysisLines.push('')
      continue
    }
    if (isPromoLine(trimmed)) continue

    // 顶部的「**参考答案（粉笔题库参考内容）**」标题行跳过，避免冗余
    if (/^\*\*参考答案（[^）]+）\*\*$/.test(trimmed)) {
      mode = 'ref'
      continue
    }
    // 「**参考答案一**」「**参考答案二**」「**参考范文一**」等切回参考答案模式并保留小标题
    if (/^\*\*参考(?:答案|范文)[一二三四五六七八九十\d]*[：:]?\*\*$/.test(trimmed)) {
      mode = 'ref'
      refLines.push(trimmed)
      continue
    }
    // 考点与来源元信息
    const kadian = /^\*\*考点\*\*[：:]\s*(.+)$/.exec(trimmed)
    if (kadian) {
      rawCategory = kadian[1]!.trim()
      continue
    }
    if (/^\*\*来源\*\*[：:]/.test(trimmed)) {
      continue
    }
    // 切入解析说明模式：参考答案说明 / 文章分析 / 赋分说明 / 审题解析 / 解析
    if (/^\*\*(?:参考答案说明|文章分析|赋分说明|解析|审题说明|作答思路|答题思路)[：:]?\*\*/.test(trimmed)) {
      mode = 'analysis'
      // 孤立的 **解析** 标题若后面只有考点和来源则暂不立刻加，交给后续有效内容前或保留
      if (!/^\*\*解析\*\*$/.test(trimmed)) {
        analysisLines.push(trimmed)
      }
      continue
    }

    if (mode === 'ref') {
      // 答案区若直接出现单独的「答案逻辑」思维导图，紧跟在参考答案后时归入解析更干净
      if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) {
        analysisLines.push(trimmed)
      } else {
        refLines.push(line)
      }
    } else if (mode === 'analysis') {
      analysisLines.push(line)
    }
  }

  return {
    refAnswerMd: refLines.join('\n').trim(),
    analysisMd: analysisLines.join('\n').trim(),
    rawCategory,
  }
}

/**
 * 解析一整份申论真题 Markdown。
 */
export function parseShenlunPaper(markdown: string, opts: ParseOptions): ParsedPaper {
  const warnings: string[] = []
  const { meta, body } = parseFrontmatter(markdown)
  const fb = fallbackMetaFromPath(opts.relPath)
  const region = meta['地区'] || meta['考试'] || fb.region
  const year = parseInt(meta['年份'] ?? '', 10) || fb.year
  const paperType = meta['卷型'] || fb.paperType

  const h1Match = /^#\s+(.+)$/m.exec(body)
  const paper = h1Match ? h1Match[1]!.trim() : `${year}年${region}申论（${paperType}）`
  const hash = stableHash(opts.relPath)
  const paperId = `slp:${hash}`

  // 按 ## 切分一级章节
  const sections = new Map<string, string>()
  const extraDetailsSections: string[] = []
  const h2Parts = body.split(/^##\s+/m)
  for (let i = 1; i < h2Parts.length; i++) {
    const chunk = h2Parts[i]!
    const nl = chunk.indexOf('\n')
    const title = (nl >= 0 ? chunk.slice(0, nl) : chunk).trim()
    const content = nl >= 0 ? chunk.slice(nl + 1) : ''
    if (title === '给定材料') sections.set('materials', content)
    else if (title === '题目') sections.set('questions', content)
    else if (title === '参考答案' || title === '答案与解析') extraDetailsSections.push(content)
  }

  // 解析给定材料：### 材料 N
  const materials: ParsedMaterial[] = []
  const matBySeq = new Map<number, ParsedMaterial>()
  const matSection = sections.get('materials') ?? ''
  const matChunks = matSection.split(/^###\s+/m).slice(1)
  for (let i = 0; i < matChunks.length; i++) {
    const chunk = matChunks[i]!
    const nl = chunk.indexOf('\n')
    const title = (nl >= 0 ? chunk.slice(0, nl) : chunk).trim()
    const content = nl >= 0 ? chunk.slice(nl + 1) : ''
    const seqMatch = /(\d+)/.exec(title)
    const seq = seqMatch ? Number(seqMatch[1]) : i + 1
    const rendered = markdownToHtml(content, opts.resolveImage)
    const item: ParsedMaterial = {
      id: `slm:${hash}:${seq}`,
      paperId,
      seq,
      title: title || `材料 ${seq}`,
      bodyHtml: rendered.html,
      hasImage: rendered.hasImage,
    }
    materials.push(item)
    matBySeq.set(seq, item)
  }

  // 尾部独立 ## 参考答案 / ## 答案与解析 里的 <details> 按题号索引，兜底补给对应题
  const fallbackDetailsBySeq = new Map<number, string>()
  const fallbackDetailsList: string[] = []
  for (const extra of extraDetailsSections) {
    for (const m of extra.matchAll(/<details[\s\S]*?<\/details>/gi)) {
      const block = m[0]!
      const seqM = /第\s*(\d+)\s*题/.exec(block)
      if (seqM) fallbackDetailsBySeq.set(Number(seqM[1]), block)
      fallbackDetailsList.push(block)
    }
  }

  // 解析题目：仅匹配 ### 第 N 题
  const questions: ParsedQuestion[] = []
  const qSection = sections.get('questions') ?? ''
  const qChunks = qSection.split(/^###\s+/m).slice(1)
  for (const chunk of qChunks) {
    const nl = chunk.indexOf('\n')
    const title = (nl >= 0 ? chunk.slice(0, nl) : chunk).trim()
    const seqMatch = /^第\s*(\d+)\s*题/.exec(title)
    if (!seqMatch) continue // 跳过如「### 参考答案收录情况」等说明小节
    const seq = Number(seqMatch[1])
    const content = nl >= 0 ? chunk.slice(nl + 1) : ''

    const detIdx = content.indexOf('<details')
    const headRaw = (detIdx >= 0 ? content.slice(0, detIdx) : content).trim()
    const detailsRaw =
      detIdx >= 0
        ? content.slice(detIdx)
        : (fallbackDetailsBySeq.get(seq) ?? fallbackDetailsList[seq - 1] ?? '')

    // 从 headRaw 拆分题干、关联材料、作答要求
    const headLines = headRaw.replace(/\r\n?/g, '\n').split('\n')
    const stemLines: string[] = []
    const reqLines: string[] = []
    let inReq = false

    for (const line of headLines) {
      const t = line.trim()
      if (/^关联材料[：:]/.test(t)) continue
      const reqStart = /^作答要求[：:]\s*(.*)$/.exec(t)
      if (reqStart) {
        inReq = true
        if (reqStart[1]!.trim()) reqLines.push(reqStart[1]!.trim())
        continue
      }
      if (inReq) {
        if (t) reqLines.push(t)
      } else {
        stemLines.push(line)
      }
    }

    const stemMd = stemLines.join('\n').trim()
    const stemRendered = markdownToHtml(stemMd, opts.resolveImage)
    const stemText = stripMarkdown(stemMd)
    const requirements = reqLines.join('\n').trim()
    const score = extractScore(`${stemText}\n${requirements}`)
    const word = extractWordLimit(`${stemText}\n${requirements}`)
    const materialRefs = extractMaterialRefs(headRaw)
    const materialIds = materialRefs
      .map((n) => matBySeq.get(n)?.id)
      .filter((id): id is string => Boolean(id))

    const det = detailsRaw ? parseDetailsBlock(detailsRaw) : { refAnswerMd: '', analysisMd: '', rawCategory: null }
    const refRendered = markdownToHtml(det.refAnswerMd, opts.resolveImage)
    const analysisRendered = markdownToHtml(det.analysisMd, opts.resolveImage)

    const classified = classifyQuestion({
      rawCategory: det.rawCategory,
      stemText,
      requirements,
      score,
      wordLimit: word.limit,
    })

    if (!stemRendered.html) warnings.push(`第 ${seq} 题题干为空`)

    questions.push({
      qid: `slq:${hash}:${seq}`,
      paperId,
      seq,
      module: classified.module,
      category: classified.category,
      inferredModule: classified.inferred,
      stemHtml: stemRendered.html,
      requirements,
      score,
      wordLimit: word.limit,
      wordLimitText: word.text,
      refAnswerHtml: refRendered.html,
      analysisHtml: analysisRendered.html,
      materialRefs,
      materialIds,
      region,
      year,
      paper,
      paperType,
      hasImage: stemRendered.hasImage || refRendered.hasImage || analysisRendered.hasImage,
    })
  }

  return {
    id: paperId,
    paper,
    region,
    year,
    paperType,
    materials,
    questions,
    warnings,
  }
}
