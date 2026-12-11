import { z } from 'zod'
import type { ShenlunGrade } from '../../../shared/types'
import type { ChatMessage } from '../client'
import type { AiTask } from '../service'

/**
 * 申论 AI 批改任务。
 *
 * 严格基于给定材料、题干与作答要求、参考答案（题库 + 用户补充）、用户可选评分准则与考生作答进行点评：
 * - 不做机械的关键词拆分打勾；
 * - 严格按本题满分给出建议分档与参考分数区间，禁止虚构官方评分细则；
 * - 无参考答案且用户主动选择试评时，明确声明低置信度并仅基于材料要点点评。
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
  /** 本题单次批改附加说明（可选） */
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
  weaknesses: z.array(nonEmpty).min(1).max(10),
  suggestions: z.array(nonEmpty).min(1).max(10),
  referenceComparison: nonEmpty,
  rubricNotes: z.array(nonEmpty).max(12).default([]),
})

const SYSTEM = `你是一位严谨务实的公务员考试申论阅卷与批改老师。

你会收到一道申论真题的完整上下文：给定材料、题干与作答要求（含满分与字数要求）、参考答案（可能包含题库参考答案和/或考生补充的参考答案，或在试评模式下无参考答案）、考生可选自设的评分准则、以及考生本次的作答全文。

批改原则（务必严格遵守）：
1. 忠实于材料与参考答案：只依据提供的给定材料和参考答案点评，绝不编造材料里没有的事实，绝不虚构官方扣分细则或不存在的评分点分值。
2. 严守满分约束：建议分数区间（scoreRange）与估算参考分（estimatedScore）必须严格在「0 至本题满分」范围内；若题目未标明满分，则给出分档（如「二类上」）并将 estimatedScore 设为 null。
3. 不做机械关键词打勾：不要罗列“关键词命中几个得几分”的机械清单，而是从审题立意、要点覆盖与提炼准确度、条理结构与逻辑衔接、语言凝练度、公文格式（若为贯彻执行题）和字数控制等申论核心维度做有据点评。
4. 参考答案对比：
   - 有参考答案时，在 referenceComparison 中具体说明考生作答与参考答案相比，抓住了哪些核心层次、遗漏或偏离了哪些关键维度、哪些表述可以更凝练准确；
   - 无参考答案（仅基于材料试评模式）时，必须明确说明「无参考答案，以下仅基于给定材料要点做低置信度试评」。
5. 评分准则：如果提供了考生自设的评分准则或本题专属补充说明，必须在 rubricNotes 中逐条回应考生是否符合这些注意项；若未提供任何准则，rubricNotes 返回空数组 []。
6. 表达直接、具体、可落地：修改建议要落到具体句子或层次（比如“可以把第 2 段拆成……”“开头缺少……”），不要写空洞客套话。用简体中文纯文本（不使用 Markdown 标题或代码块）。

只输出一个 JSON 对象，不要输出任何其他文字，结构如下：
{
  "scoreRange": "建议分数区间或分档，例如：13–15 分（满分 20 分）",
  "tier": "建议分档，例如：二类上 / 中等偏上 / 一类下",
  "estimatedScore": 14,
  "overall": "2–4 句话的总体评价，点明核心优势与最影响档次的短板",
  "strengths": ["优点 1（具体到作答内容）", "优点 2"],
  "weaknesses": ["主要不足 1（结合材料/要求具体指出）", "主要不足 2"],
  "suggestions": ["具体修改建议 1（可直接照改）", "具体修改建议 2"],
  "referenceComparison": "结合参考答案的对比点评（无参考答案时声明基于材料的低置信度比对）",
  "rubricNotes": ["若提供了评分准则，逐条简评落实情况；未提供则输出 []"]
}`

export function buildShenlunContextText(input: ShenlunGradeInput): string {
  const lines: string[] = [
    `【试卷】${input.paper}`,
    `【题型】${input.module}${input.category ? ` · ${input.category}` : ''}`,
    `【满分】${input.score !== null ? `${input.score} 分` : '未标明'}`,
    `【字数要求】${input.wordLimitText ?? (input.wordLimit ? `约 ${input.wordLimit} 字` : '未标明')}`,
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

  const limitHint = input.wordLimit ? `（上限 ${input.wordLimit} 字，${input.wordCount > input.wordLimit ? `超字 ${input.wordCount - input.wordLimit} 字` : `未超字`}）` : ''
  lines.push('', `【考生作答（共 ${input.wordCount} 字${limitHint}）】`, input.answerText)
  return lines.join('\n')
}

export const SHENLUN_GRADE: AiTask<ShenlunGradeInput, ShenlunGrade> = {
  name: 'shenlun:grade',
  reasoningEffort: 'high',
  version: 1,
  maxTokens: 8192,

  build(input: ShenlunGradeInput): ChatMessage[] {
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: buildShenlunContextText(input) },
    ]
  },

  schema: ShenlunGradeSchema,
}
