import { z } from 'zod'
import type { ShenlunGrade } from '../../../shared/types'
import type { ChatMessage } from '../client'
import type { AiTask } from '../service'
import { buildShenlunContextText, type ShenlunGradeInput } from './shenlun-grade'

/**
 * 申论单题多轮追问任务（纯文本流式输出）。
 * 上下文包含给定材料、题干要求、参考答案、用户可选准则、考生作答与已有批改意见。
 */

export interface ShenlunAskInput extends ShenlunGradeInput {
  /** 本次作答最近一次 AI 批改结果（若有），避免追问时自相矛盾 */
  grade: ShenlunGrade | null
  /** 考生当前的追问 */
  question: string
}

export const ShenlunAskSchema = z.string().min(1)

const SYSTEM = `你是一位严谨务实的公务员考试申论老师。考生刚完成一道申论题的作答与批改，正在就这道题向你追问。

你会收到完整的材料、题干、作答要求、参考答案（若有）、考生自设评分准则（若有）、考生作答、已有批改结论（若有），以及考生的新问题。

回答要求：
1. 紧扣给定材料、参考答案与考生的具体问题作答，绝不编造材料中没有的内容，多份参考答案视为平行示范而非并集叠加。
2. 直接回答问题本身，不重复复述整道题，不写空洞开场白或结束语。
3. 若考生要求示范改写某一段、提炼某则材料要点或对比两种写法，示范改写必须严格遵守本题字数上限，优先保留高密度原文核心实词与规范动宾词，并说明取舍与改动理由。
4. 可以使用简洁的 Markdown 列表与加粗。只输出回答正文。`

export const SHENLUN_ASK: AiTask<ShenlunAskInput, string> = {
  name: 'shenlun:ask',
  reasoningEffort: 'high',
  version: 1,
  plain: true,

  build(input: ShenlunAskInput): ChatMessage[] {
    const parts = [buildShenlunContextText(input)]
    if (input.grade) {
      parts.push(
        '',
        '【本次已有 AI 批改结论】',
        `建议分档/区间：${input.grade.tier} · ${input.grade.scoreRange}`,
        `总体评价：${input.grade.overall}`,
        input.grade.weaknesses.length ? `主要失分项：${input.grade.weaknesses.join('；')}` : '',
        input.grade.optionalTips?.length ? `可选微调：${input.grade.optionalTips.join('；')}` : '',
        input.grade.suggestions.length ? `修改建议：${input.grade.suggestions.join('；')}` : '',
      )
    }
    parts.push('', '【考生追问】', input.question)
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: parts.filter(Boolean).join('\n') },
    ]
  },

  schema: ShenlunAskSchema,
}
