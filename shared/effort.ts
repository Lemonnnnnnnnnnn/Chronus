/**
 * 思考深度（reasoning effort）：模型在回答前想多久。各家 OpenAI 兼容服务用的名字和档位不一样，
 * 具体哪个服务商的哪个型号认哪几档，写在服务端的 server/ai/efforts.ts 里。
 */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** 由浅到深 */
export const EFFORTS: readonly ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: '不思考',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

/** 认不出服务商或型号时，先按这三档给（也是这个应用一直以来的三档） */
export const GENERIC_EFFORTS: readonly ReasoningEffort[] = ['low', 'high', 'max']

export const isEffort = (v: unknown): v is ReasoningEffort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v)

/** 一串取值里的合法档位，去掉重复、按由浅到深排好；一个都没有时返回 null */
export function toEfforts(values: unknown): ReasoningEffort[] | null {
  if (!Array.isArray(values)) return null
  const efforts = EFFORTS.filter((e) => values.includes(e))
  return efforts.length ? efforts : null
}

/**
 * 想选的那一档不支持时，换成离它最近的一档：先往深处找，再往浅处找。
 * 没说要哪一档（或者那一档本身就不合法）时，取离「中」最近的一档。这个模型一档都不认时是 null。
 */
export function nearestEffort(wanted: ReasoningEffort | null | undefined, supported: readonly ReasoningEffort[]): ReasoningEffort | null {
  if (!supported.length) return null
  const target = wanted && isEffort(wanted) ? wanted : 'medium'
  if (supported.includes(target)) return target
  const at = EFFORTS.indexOf(target)
  for (let d = 1; d < EFFORTS.length; d++) {
    const deeper = EFFORTS[at + d]
    const lighter = EFFORTS[at - d]
    if (deeper && supported.includes(deeper)) return deeper
    if (lighter && supported.includes(lighter)) return lighter
  }
  return supported[supported.length - 1]!
}
