/**
 * 解题时长的档位：作答记录和习题本按它筛选。区间左闭右开，单位是毫秒。
 * 服务端和界面共用这一份，筛选项和说法才对得上。
 */
export const DURATIONS = [
  { id: 'under30', label: '不到 30 秒', minMs: 0, maxMs: 30_000 },
  { id: 'to60', label: '30 秒 – 1 分钟', minMs: 30_000, maxMs: 60_000 },
  { id: 'to120', label: '1 – 2 分钟', minMs: 60_000, maxMs: 120_000 },
  { id: 'over120', label: '2 分钟以上', minMs: 120_000, maxMs: Number.MAX_SAFE_INTEGER },
] as const

export type DurationId = (typeof DURATIONS)[number]['id']

export const durationIds: readonly DurationId[] = DURATIONS.map((d) => d.id)

/** 这个用时属于哪一档 */
export function durationOf(ms: number): DurationId {
  return (DURATIONS.find((d) => ms < d.maxMs) ?? DURATIONS[DURATIONS.length - 1]).id
}
