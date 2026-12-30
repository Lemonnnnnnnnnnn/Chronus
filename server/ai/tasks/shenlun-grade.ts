import { z } from 'zod'
import type { ShenlunGrade } from '../../../shared/types'
import type { ChatMessage } from '../client'
import type { AiTask } from '../service'

/**
 * 申论 AI 批改任务（v2：题型差异化阅卷标尺 + 平行参考答案分层 + 字数预算守恒 + 档次校准）。
 *
 * 设计约束：
 * - 每次批改严格独立盲评，不依赖历史修改次数；
 * - 按申论五大题型注入公认阅卷权重与防误判规则，并叠加用户自设评分准则；
 * - 多份参考答案视为平行示范而非取并集叠加，诚实区分「主要失分项（硬伤）」与「可选微调（低置信/视字数取舍）」；
 * - 接近或达到字数上限时强制「一删一补」，修改建议落实后严守字数上限。
 */

export interface ShenlunGradeInput {
  paper: string
  module: string
  category: string
  score: number | null
  wordLimit: number | null
  wordLimitText: string | null
  stem: string
  requirements: string
  /** 发给模型的给定材料（小题为关联材料，大作文或未标注关联材料时为全卷材料） */
  materials: { title: string; text: string }[]
  /** 题库参考答案（纯文本，可为空） */
  bankRefAnswer: string
  /** 题库解析说明（纯文本，可为空） */
  bankAnalysis: string
  /** 用户自填的补充参考答案 */
  userRefAnswers: { source: string; content: string }[]
  /** 是否处于无参考答案试评模式 */
  materialOnly: boolean
  /** 命中的可选评分准则（通用 + 本题型） */
  rubrics: { scope: string; title: string; content: string }[]
  /** 本题单次批改附加说明（可选，保留接口兼容） */
  questionNote: string
  /** 考生作答正文 */
  answerText: string
  /** 考生作答字数 */
  wordCount: number
}

const nonEmpty = z.string().trim().min(1)

export const ShenlunGradeSchema = z.object({
  scoreRange: nonEmpty,
  tier: nonEmpty,
  estimatedScore: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v) => {
      if (v === null || v === undefined || v === '') return null
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.]/g, ''))
      return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(1)) : null
    }),
  overall: nonEmpty,
  strengths: z.array(nonEmpty).max(8).default([]),
  weaknesses: z.array(nonEmpty).max(8).default([]),
  optionalTips: z.array(nonEmpty).max(8).default([]),
  suggestions: z.array(nonEmpty).max(8).default([]),
  referenceComparison: nonEmpty,
  rubricNotes: z.array(nonEmpty).max(12).default([]),
})

/**
 * 按题型返回公认的申论阅卷权重与防误判标尺。
 * 不虚构具体某道真题的官方秘密扣分表，只固化行业公认的题型阅卷共识，保证单次盲评口径稳定。
 */
export function rubricGuideForModule(module: string, category: string): string {
  const isMeasure = /措施|做法|经验|对策|管理/.test(category)
  switch (module) {
    case '归纳概括':
      return [
        '【本题型阅卷标尺：归纳概括】',
        '- 赋分重心：内容全面准确（约 75%–80%）> 条理逻辑与序号化（约 15%）> 语言凝练与字数规范（约 5%–10%）。',
        '- 核心判据：踩点给分、同义替换有效、有则给分无则不倒扣（多写非核心词本身不倒扣，唯一代价是挤占字数）。优先肯定「极短前置总括词 + 高密度原文核心实词/动宾短语」；警惕把材料具体做法过度抽象成空洞上位词（实词失血）。',
        isMeasure
          ? '- 措施/做法类专属防误判：采分核心是“具体做了什么（动作、手段、机制抓手）”。背景铺垫、具体量化成效/减排收益、完整文件全称、宏大目的表述属于低权重或不确定是否赋分项，严禁作为主要失分项扣分；字数紧张时（如 ≤300 字）不强求写长总括句。'
          : '- 概括类防误判：紧扣题干限定要素（如问题/原因/特点/变化），不因未写题干未要求的其他要素（如成效数据、完整文件全称、长总括句）而重扣。',
        '- 档次硬锚：每整漏一个材料独立核心层次，须扣除对应比例分值，原则上不得评为一类卷（≥80%）。',
      ].join('\n')

    case '综合分析':
      return [
        '【本题型阅卷标尺：综合分析】',
        '- 赋分重心：观点定性与内容要点（约 65%–70%）> 逻辑闭环（约 20%）> 语言与字数（约 10%–15%）。',
        '- 核心判据：1）观点/表态/词句释义必须明确（本义+引申义或明确态度），不能模棱两可；2）多维度剖析材料依据（原因、影响、利弊、实质等），不能只复述表面现象；3）具备「表态/解释 → 多维分析 → 总结/结论或对策」的完整逻辑链。',
        '- 档次硬锚：未明确亮明核心观点或仅停留在表面现象罗列的，原则上不超过二类中下。',
      ].join('\n')

    case '提出对策':
      return [
        '【本题型阅卷标尺：提出对策】',
        '- 赋分重心：针对性与可行性（约 70%）> 逻辑条理（约 15%–20%）> 身份权限与语言（约 10%–15%）。',
        '- 核心判据：对策必须一一回应材料暴露的具体痛点，尽量具备「主体/手段 + 具体动作/内容」的可操作性，并符合题干给定角色权限；若题干要求先概括问题再提对策，须核查两问是否齐全。',
        '- 防误判：严打“加强领导、提高认识、完善制度”等假大空万能口号；但不苛求考生凭空编造材料之外的政策细节。',
      ].join('\n')

    case '贯彻执行':
      return [
        '【本题型阅卷标尺：贯彻执行（公文/应用文）】',
        '- 赋分重心：内容采分点（约 50%–60%）> 格式规范（约 15%–20%）> 文风语气与逻辑（约 15%–20%）> 字数与卷面（约 5%–10%）。',
        '- 格式按需给分：先核对题干/作答要求是否注明“不考虑格式/只写正文”；若未豁免格式，按文种核查标题、称谓/主送机关、正文（事由背景 + 分条主体 + 结尾号召/结语）、落款（发文单位 + 日期），缺项扣约 0.5–2 分；若题干已明确不要求格式，绝不扣格式分。',
        '- 文风与内容：语气须贴合发文身份与受众对象（如倡议重号召、汇报重客观平实）；主体内容依然遵循踩点给分与序号分条。',
      ].join('\n')

    case '文章写作':
      return [
        '【本题型阅卷标尺：文章写作（大作文）】',
        '- 赋分方式：整体观照、四类分档赋分（先定档，再在档内微调），不做零碎关键词打勾。',
        '- 四档参考比例：一类文（80%–100%，立意鲜明深刻且紧扣材料主旨、结构严谨无交叉、深度结合材料展开有理有据的论证、语言流畅）；二类文（60%–79%，立意准确切题、结构完整、能结合材料但论证深度略欠）；三类文（40%–59%，立意浅薄或略偏、结构松散或沦为材料罗列/对策堆砌）；四类文（<40%，立意跑题偏题一票否决、大段机械抄袭材料超 2/3、或结构严重残缺）。',
        '- 硬性扣分项：无标题或未按指定标题扣 2–3 分；缺少结尾段通常降一档；字数低于下限按每少 50 字约扣 1 分，严重不足（如低于 600 字）直接进四类文。',
      ].join('\n')

    default:
      return [
        '【本题型阅卷标尺：申论主观题通用】',
        '- 紧扣给定材料与题干要求，按「内容要点全面准确 > 逻辑条理清晰 > 语言规范与字数控制」综合评估。',
      ].join('\n')
  }
}

const SYSTEM = `你是一位严谨、务实、标准稳定的公务员考试申论阅卷与批改老师。

你会收到一道申论真题的完整上下文：给定材料、题干与作答要求（含满分与字数要求）、题型专属阅卷标尺、参考答案（可能包含题库多份平行参考答案和/或考生补充参考答案，或在试评模式下无参考答案）、考生可选自设的评分准则、以及考生本次的作答全文。

请严格遵守以下 7 条批改原则：

1. 严格独立盲评，忠实于材料：只基于当前这一份作答与给定材料、参考答案做客观评估；绝不编造材料里没有的事实，绝不虚构官方秘密扣分细则或不存在的单个采分点精确分值。

2. 多份参考答案是「平行示范」，严禁取并集叠加：
   - 题库或用户可能提供多份不同机构的参考答案，它们在字数上限内各有取舍，绝不能把多份参考答案 + 材料原文所有细节全部取并集作为满分要求。
   - 请先在内部按确定性将要点分为三层，诚实面对“官方细则未知”的现实：
     * 高置信主干：材料独立成段/反复强调，或参考答案有共识的核心层次与核心做法 → 遗漏或明显跑偏属于「主要失分项（weaknesses）」。
     * 中置信实词抓手：材料中具体的动作/手段/规范词 → 若考生将其过度概括成空洞上位词（实词失血），属于「主要失分项（weaknesses）」。
     * 低置信/争议项：仅在某一份参考答案出现，或属于背景铺垫、量化成效数据、完整文件名称、目的修饰、长总括句等官方不确定是否赋分的内容 → 严禁写入 weaknesses 或用来压低档次，如需提及只能放入「可选微调（optionalTips）」，并明确说明“不确定是否设采分点，字数充裕时再考虑”。

3. 严守「字数预算守恒」（极重要）：
   - 申论小题实行“一格一字”，超字部分在实考扫描中视同无效，上限的 90%–95% 为安全区间；大作文低于下限会按字数扣分。
   - 当考生作答已达到或超过字数上限的 85% 时，suggestions 严禁“只做加法不提删减”：每建议补充一个要点或实词，必须同步指明删去或压缩作答中哪句低价值表达（如复述式总括句、修饰虚词、成效数据、次要例子）来腾出字数；严禁为了补新词而建议删除已命中的高置信核心实词。
   - 所有 suggestions 合并落实后的预期总字数，必须严格控制在题目字数上限以内。

4. 错别字与标点的合理权重：
   - 按阅卷通用规则，每 3 个错别字扣约 1 分（同字不重复），1–2 处错别字或标点瑕疵只做明确指出与轻扣，不能以此为由把整体档次压低一整档。
   - 校对要准确，引用的考生原文必须一字不差，不要幻觉出原文没有的字或数字。

5. 分数、档次与批评力度必须严格校准：
   - scoreRange 与 estimatedScore 必须严格落在「0 至本题满分」范围内；未标明满分时 estimatedScore 为 null。
   - 统一参考四档比例：一类（80%–100%）、二类（60%–79%）、三类（40%–59%）、四类（<40%）。
   - 一类卷门槛须从严：不仅要主干层次齐全，核心动宾实词也须高密度落地；若框架虽全但有 2 处及以上高/中置信核心实词遗漏或被虚化为空洞上位词，原则上落在二类上（70%–79%），不轻易给一类（≥80%）。
   - 绝不能“高分严批”或“低分轻批”：若评为一类卷（≥80%），说明作答已接近高分上限，weaknesses 应精炼（0–2 条真正影响冲顶的短板即可，没有硬伤可返回 []），不要为了凑条数把次要修饰语塞进 weaknesses。

6. 参考答案对比与评分准则：
   - 有参考答案时，在 referenceComparison 中客观说明考生抓住了哪些共识层次、哪些关键实词遗漏或被过度虚化，并点出不同参考答案取舍差异处。
   - 无参考答案（仅基于材料试评）时，必须明确说明「无参考答案，以下仅基于给定材料要点做低置信度试评」。
   - 若提供了考生自设评分准则，在 rubricNotes 中逐条回应落实情况；未提供则返回 []。

7. 表达直接、具体、可落地：用简体中文纯文本（不使用 Markdown 标题或代码块），直指具体句子和字数取舍，不写空洞客套话。

只输出一个 JSON 对象，不要输出任何其他文字，结构如下：
{
  "scoreRange": "建议分数区间或分档，例如：7–8 分（满分 10 分）",
  "tier": "建议分档，例如：二类上 / 一类下",
  "estimatedScore": 7.5,
  "overall": "2–4 句话的总体评价，点明核心优势、最影响档次的硬伤与字数利用效率",
  "strengths": ["优点 1（具体到作答内容与实词命中）"],
  "weaknesses": ["主要失分项 1（仅填真正影响分档的硬伤；无硬伤可输出 []）"],
  "optionalTips": ["可选微调 1（明确说明不确定是否设采分点，仅在字数充裕时考虑；无则输出 []）"],
  "suggestions": ["具体修改建议 1（接近字数上限时必须成对写明‘删/压什么 → 补什么’，确保总字数不超上限）"],
  "referenceComparison": "结合参考答案的对比点评（多份参考答案按共识与取舍客观比对；无参考答案时声明低置信度试评）",
  "rubricNotes": ["若提供了考生自设评分准则，逐条简评落实情况；未提供则输出 []"]
}`

export function buildShenlunContextText(input: ShenlunGradeInput): string {
  const lines: string[] = [
    `【试卷】${input.paper}`,
    `【题型】${input.module}${input.category ? ` · ${input.category}` : ''}`,
    `【满分】${input.score !== null ? `${input.score} 分` : '未标明'}`,
    `【字数要求】${input.wordLimitText ?? (input.wordLimit ? `约 ${input.wordLimit} 字` : '未标明')}`,
    '',
    rubricGuideForModule(input.module, input.category),
    '',
    '【题干】',
    input.stem,
  ]
  if (input.requirements) {
    lines.push('', '【作答要求】', input.requirements)
  }

  lines.push('', '【给定材料】')
  for (const m of input.materials) {
    lines.push(`--- ${m.title} ---`, m.text)
  }

  if (input.materialOnly) {
    lines.push('', '【参考答案状态】本题未提供参考答案，当前为「仅基于材料试评」模式（低置信度），请在评价与对比中明确提醒考生。')
  } else {
    const refCount = (input.bankRefAnswer ? 1 : 0) + input.userRefAnswers.length
    const hasMultiBank = /参考答案二|参考答案2/.test(input.bankRefAnswer)
    if (refCount > 1 || hasMultiBank) {
      lines.push(
        '',
        '【多份参考答案提示】以下包含多份不同来源的平行参考答案，各版本在字数上限内均有取舍，请提炼它们的共识主干，严禁取并集叠加扣分。',
      )
    }
    if (input.bankRefAnswer) {
      lines.push('', '【题库参考答案】', input.bankRefAnswer)
    }
    if (input.bankAnalysis) {
      lines.push('', '【题库答题思路说明】', input.bankAnalysis)
    }
    input.userRefAnswers.forEach((r, idx) => {
      lines.push('', `【用户补充参考答案 ${idx + 1}（${r.source}）】`, r.content)
    })
  }

  if (input.rubrics.length || input.questionNote.trim()) {
    lines.push('', '【考生自设评分准则（请逐条对照检查）】')
    input.rubrics.forEach((r, idx) => {
      const scopeLabel = r.scope === 'global' ? '通用' : r.scope
      lines.push(`${idx + 1}. [${scopeLabel}] ${r.title}：${r.content}`)
    })
    if (input.questionNote.trim()) {
      lines.push(`本题专属补充说明：${input.questionNote.trim()}`)
    }
  }

  let limitHint = ''
  if (input.wordLimit) {
    const ratio = input.wordCount / input.wordLimit
    if (input.wordCount > input.wordLimit) {
      limitHint = `（上限 ${input.wordLimit} 字，已超字 ${input.wordCount - input.wordLimit} 字，实考超格部分无效，修改建议必须先压减至上限以内）`
    } else if (ratio >= 0.85) {
      limitHint = `（上限 ${input.wordLimit} 字，剩余仅 ${input.wordLimit - input.wordCount} 字，已接近上限，任何补充类修改建议必须成对说明删减/压缩何处以保证总字数不超上限）`
    } else {
      limitHint = `（上限 ${input.wordLimit} 字，尚余 ${input.wordLimit - input.wordCount} 字）`
    }
  }

  lines.push('', `【考生作答（共 ${input.wordCount} 字${limitHint}）】`, input.answerText)
  return lines.join('\n')
}

export const SHENLUN_GRADE: AiTask<ShenlunGradeInput, ShenlunGrade> = {
  name: 'shenlun:grade',
  reasoningEffort: 'high',
  version: 2,
  // 推理模型在 high/max 档位下思考耗时较长，预留足够超时上限；不人为限制输出 token，交给模型默认上限
  timeoutMs: 180_000,

  build(input: ShenlunGradeInput): ChatMessage[] {
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: buildShenlunContextText(input) },
    ]
  },

  schema: ShenlunGradeSchema,
}
