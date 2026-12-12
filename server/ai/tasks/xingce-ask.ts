import { z } from 'zod'
import type { QType } from '../../../shared/types'
import type { ChatContent, ChatMessage } from '../client'
import { htmlToText } from '../html'
import type { AiTask } from '../service'

/**
 * 就一道已答过的题自由提问。
 * 题目、用户的作答、官方解析和题图都给模型，它只管回答用户的这个问题——
 * 回答是纯文本，不走 JSON。
 */

export interface AskInput {
  module: string
  category: string
  qtype: QType
  stem: string
  material: string | null
  options: { key: string; html: string }[]
  answer: string
  chosen: string | null
  timedOut: boolean
  timeMs: number
  analysis: string
  /** 用户的提问（题库上下文之外唯一的新信息） */
  question: string
  images: Buffer[]
}

export const AskSchema = z.string().min(1)

const SYSTEM = `你是一位经验丰富的公务员考试行测老师。用户正在看一道题，会就这道题向你提问。

你会收到这道题的完整信息：题干、选项、正确答案、官方解析、用户的作答情况（选了什么、用了多久），有的题还附有图片，最后是用户的问题。

回答要求：
1. 只回答用户问的那一件事，与这道题相关即可；不要复做整道题，不要把题目信息复述一遍。
2. 以官方解析和题目给出的事实为准，不质疑正确答案；官方解析没讲到的可以补充推理。
3. 用简体中文，直接、具体；需要算式就写普通算式，需要指位置关系就指明白。
4. 可以使用简洁的 Markdown 列表与强调；需要分数、上下标、根号这类排版时用 LaTeX，行内公式包在 $…$ 里、独立公式包在 $$…$$ 里（不要用 \(…\) 或 \[…\] 定界符），简单算式直接写普通文本即可。
5. 只输出回答正文本身：不要 JSON、不要「好的」之类的开场白、不要「希望对你有帮助」之类的收尾。`

const QTYPE_NAME: Record<QType, string> = { single: '单选题', multi: '不定项选择', judge: '判断题' }

function outcome(input: AskInput): string {
  const time = input.timeMs < 1000 ? '不到 1 秒' : `用时 ${Math.round(input.timeMs / 1000)} 秒`
  if (input.timedOut) return `没有作答（超时），${time}`
  const chosen = input.chosen?.split('').join('、') ?? '—'
  return input.chosen === input.answer ? `答对了，选的是 ${chosen}，${time}` : `答错了，选的是 ${chosen}，正确答案是 ${input.answer}，${time}`
}

export const XINGCE_ASK: AiTask<AskInput, string> = {
  name: 'xingce:ask',
  reasoningEffort: 'high',
  version: 2,
  plain: true,
  maxTokens: 4096,

  build(input: AskInput): ChatMessage[] {
    const lines = [
      `【模块】${input.module} · ${input.category}（${QTYPE_NAME[input.qtype]}）`,
      `【作答情况】${outcome(input)}`,
    ]
    if (input.material) lines.push('', '【材料】', input.material)
    lines.push('', '【题干】', input.stem, '', '【选项】')
    for (const o of input.options) lines.push(`${o.key}. ${o.html || '（图片见下）'}`)
    lines.push('', `【正确答案】${input.answer}`, '', '【官方解析】', input.analysis || '（题库没有提供解析）')
    if (input.images.length) lines.push('', `【图片】共 ${input.images.length} 张，对应文字里的 [图N]，按编号附在本段文字之后。`)
    lines.push('', '【用户的提问】', input.question)

    const content: ChatContent = [{ type: 'text', text: lines.join('\n') }]
    input.images.forEach((data, i) => {
      content.push({ type: 'text', text: `（图${i + 1}）` })
      content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${data.toString('base64')}` } })
    })
    return [
      { role: 'system', content: SYSTEM },
      { role: 'user', content },
    ]
  },

  schema: AskSchema,
}
