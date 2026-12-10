/**
 * 作答统计的统一口径：分桶、对错计数、平均用时。
 * 统计页（stats.ts）和作答记录页（history.ts）的汇总共用这一套，改口径只改这里。
 */

/** 算进统计的一次作答：attempts 行里参与口径的最小字段集 */
export interface AttemptLike {
  result: string
  time_ms: number
  timed_out: number
}

export interface Bucket {
  /** 作答次数（含超时） */
  answered: number
  correct: number
  /** 有效用时（不含超时）的合计和条数 */
  ms: number
  timed: number
  /** 实际花掉的时间合计，含超时；每日趋势用它 */
  spent: number
}

export const newBucket = (): Bucket => ({ answered: 0, correct: 0, ms: 0, timed: 0, spent: 0 })

export function add(b: Bucket, r: AttemptLike): void {
  b.answered++
  b.spent += r.time_ms
  if (r.result === 'correct') b.correct++
  // 超时的题用时就是限时本身，不代表做题快慢，不进平均用时
  if (!r.timed_out && r.time_ms > 0) {
    b.ms += r.time_ms
    b.timed++
  }
}

/** 桶 → 对外数字。spent 只给每日趋势，不进汇总 */
export const finish = (b: Bucket): { answered: number; correct: number; avgMs: number | null } => ({
  answered: b.answered,
  correct: b.correct,
  avgMs: b.timed ? Math.round(b.ms / b.timed) : null,
})
