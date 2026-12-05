import type { Bank } from './bank'
import type { DeepNotes } from '../shared/types'

interface AnswerRow {
  answer: string
  analysis: string | null
  doubt: string | null
  verified: number
  ask_model: string | null
  reasoning: string | null
  fastest: string | null
  pitfalls: string | null
  mother: string | null
}

/** 答完之后才能看到的部分 */
export interface Reveal {
  answer: string
  analysis: string
  doubt: string | null
  verified: boolean
  deep: DeepNotes | null
}

/** 从已加载的题库里取答案和解析；题库没装或版本换了导致找不到时返回 null */
export function revealQuestion(banks: Record<string, Bank>, qid: string): Reveal | null {
  for (const bank of Object.values(banks)) {
    if (!bank.ready) continue
    const r = bank.get<AnswerRow>(
      'SELECT answer, analysis, doubt, verified, ask_model, reasoning, fastest, pitfalls, mother FROM questions WHERE qid = ?',
      qid,
    )
    if (!r) continue
    const deep =
      r.ask_model || r.reasoning || r.fastest || r.pitfalls || r.mother
        ? {
            askModel: r.ask_model ?? '',
            reasoning: r.reasoning ?? '',
            fastest: r.fastest ?? '',
            pitfalls: r.pitfalls ?? '',
            mother: r.mother ?? '',
          }
        : null
    return { answer: r.answer, analysis: r.analysis ?? '', doubt: r.doubt, verified: !!r.verified, deep }
  }
  return null
}
