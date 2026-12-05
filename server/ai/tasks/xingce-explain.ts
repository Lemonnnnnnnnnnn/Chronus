import { z } from 'zod'
import type { QType, XingceExplanation } from '../../../shared/types'
import type { ChatContent, ChatMessage } from '../client'
import { htmlToText } from '../html'
import type { AiTask } from '../service'

/**
 * 行测题的 AI 解析。
 *
 * 不让模型自己重新做题：正确答案和官方解析都给它，让它针对「这一次作答」把官方解析讲透。
 * 这样不会出现 AI 自己把答案算错的情况；它的价值在讲法——你选的为什么不对、考场上有没有更快的路子、这类题怎么认。
 * 题目里的图片（图形推理的图形、资料分析的图表、截图形式的题干）一并附上，模型看得见。
 */

export interface ExplainInput {
  module: string
  category: string
  qtype: QType
  /** 题干、材料、选项、解析：题库里的 HTML */
  stem: string
  material: string | null
  options: { key: string; html: string }[]
  answer: string
  /** 考生的选择；超时没作答是 null */
  chosen: string | null
  timedOut: boolean
  timeMs: number
  analysis: string
  /** 材料、题干、选项里出现的图片，按出现顺序，已经转成 PNG */
  images: Buffer[]
}

const nonEmpty = z.string().trim().min(1)

export const ExplainSchema = z.object({
  approach: nonEmpty,
  steps: z.array(nonEmpty).min(1).max(12),
  // 模型偶尔用空字符串代替 null
  shortcut: z
    .string()
    .trim()
    .nullable()
    .transform((s) => s || null),
  pitfall: nonEmpty,
  takeaway: nonEmpty,
})

const SYSTEM = `你是一位经验丰富的公务员考试行测老师，擅长把一道题讲到让做错的人真正听懂。

你会收到一道行测题：题干、选项、正确答案、官方解析，以及考生这一次的作答情况（选了什么、用了多久），有的题还附有图片。正确答案以题目给出的为准，官方解析是讲解的依据；官方解析有缺漏时可以补全推理，但不要质疑或改变正确答案。

讲解要求：
1. 用简体中文，直接、具体，不说套话，不照抄题干和官方解析的原句。
2. 考生答错：重点讲正确答案为什么对，以及考生选的那个选项错在哪一步、混淆了什么。
3. 考生没有作答（超时）：重点讲从哪里入手能最快找到突破口。
4. 考生答对：重点讲这道题在考场上怎样做得更快，以及容易在哪里栽跟头。
5. 步骤要能跟着走：每一步写清依据——题干里的哪句话、哪个数字、哪条规则。数量关系和资料分析要写出算式和得数，判断推理和言语要指出关键的位置关系、词语或句子之间的联系。
6. 只用纯文本，不要用 Markdown 标记、LaTeX 或代码块；算式用普通写法，比如 (1200-960)÷960≈25%。

只输出一个 JSON 对象，不要输出任何其它文字。结构如下：
{
  "approach": "一两句话：这道题考什么、从哪里入手",
  "steps": ["第一步……", "第二步……"],
  "shortcut": "考场上更快的做法；没有明显更快的做法就写 null",
  "pitfall": "针对这一次作答：错在哪，或者答对时容易错在哪",
  "takeaway": "举一反三：以后遇到什么样的题可以用同样的思路"
}
steps 是 3 到 6 个字符串，按推理顺序排列；shortcut 可以是 null；其余四项都是非空字符串。`

const QTYPE_NAME: Record<QType, string> = { single: '单选题', multi: '不定项选择', judge: '判断题' }

function outcome(input: ExplainInput): string {
  const time = input.timeMs < 1000 ? '不到 1 秒' : `用时 ${Math.round(input.timeMs / 1000)} 秒`
  if (input.timedOut) return `没有作答（超时），${time}`
  const chosen = input.chosen?.split('').join('、') ?? '—'
  return input.chosen === input.answer ? `答对了，选的是 ${chosen}，${time}` : `答错了，选的是 ${chosen}，正确答案是 ${input.answer}，${time}`
}

export const XINGCE_EXPLAIN: AiTask<ExplainInput, XingceExplanation> = {
  name: 'xingce:explain',
  model: 'glm-5.3-flash',
  reasoningEffort: 'high',
  version: 1,
  // 思考过程也算在输出长度里，留宽一点，免得正文还没写完就被截断
  maxTokens: 8192,

  build(input: ExplainInput): ChatMessage[] {
    const lines = [
      `【模块】${input.module} · ${input.category}（${QTYPE_NAME[input.qtype]}）`,
      `【作答情况】${outcome(input)}`,
    ]
    if (input.material) lines.push('', '【材料】', input.material)
    lines.push('', '【题干】', input.stem, '', '【选项】')
    for (const o of input.options) lines.push(`${o.key}. ${o.html || '（图片见下）'}`)
    lines.push('', `【正确答案】${input.answer}`, '', '【官方解析】', input.analysis || '（题库没有提供解析）')
    if (input.images.length) lines.push('', `【图片】共 ${input.images.length} 张，对应文字里的 [图N]，按编号附在本段文字之后。`)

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

  schema: ExplainSchema,
}
