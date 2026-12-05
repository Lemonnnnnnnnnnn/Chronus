import type { SessionMode } from '../shared/types'

/**
 * 组卷：从题库里抽出一组有顺序的题目 id。
 *
 * 规则：
 *   - 资料分析这类带材料的题按「材料」成组，同组连着出现、保持原顺序；组不拆开
 *   - 先决定出几个材料组，再用单题把题量补准。材料组按题量占比分位置，
 *     混合模式下长期看各模块比例稳定；范围里几乎全是材料组时直接凑整数组
 *   - 优先出没做过的题，只有没做过的实在凑不够时才用做过的
 */
export interface PickParams extends ScopeParams {
  mode: SessionMode
  count: number
  preferUnseen: boolean
}

/** 选题范围：模块、大类直接取题目上的字段 */
export interface ScopeParams {
  modules?: string[]
  categories?: string[]
  years?: number[]
  regions?: string[]
}

export interface PickSource {
  query<T>(sql: string, ...params: (string | number | null)[]): T[]
}

interface Candidate {
  qid: string
  materialId: string | null
}

export interface Unit {
  qids: string[]
  seen: boolean
}

/** 同一份材料至少有几道题才算「一组」；零散带材料的题按单题处理 */
export const MIN_GROUP = 3

const isGroup = (u: Unit) => u.qids.length >= MIN_GROUP
const sizeOf = (units: Unit[]) => units.reduce((s, u) => s + u.qids.length, 0)

export function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

/**
 * 从候选的材料组里挑不超过 k 组，总题数不超过 need。
 * 顺序是随机的；放不下的组试着置换掉已选的最后一组，让剩下的空位尽量少。
 */
function chooseGroups(candidates: Unit[], k: number, need: number): Unit[] {
  const chosen: Unit[] = []
  let total = 0
  for (const [i, g] of candidates.entries()) {
    if (total + g.qids.length <= need) {
      if (chosen.length >= k) continue
      chosen.push(g)
      total += g.qids.length
    } else if (chosen.length) {
      const last = chosen[chosen.length - 1]!
      const after = total - last.qids.length + g.qids.length
      // 置换后仍放得下、且比原来更接近 need
      if (after <= need && after > total) {
        chosen[chosen.length - 1] = g
        total = after
      }
    }
    // 前面若干组之后的只作为置换候选，不必全部看一遍
    if (i >= k + 4) break
  }
  return chosen
}

/** 在一层候选（都是没做过的，或都是做过的）里装满 need 个位置 */
function fillTier(tier: Unit[], need: number): Unit[] {
  const groups = shuffle(tier.filter(isGroup))
  const singles = tier.filter((u) => !isGroup(u))
  const accepted: Unit[] = []
  let used = 0

  if (groups.length) {
    const groupQuestions = sizeOf(groups)
    const share = groupQuestions / (groupQuestions + singles.length)
    // 材料组按题量占比分到的位置数，换算成组数
    const x = ((need * share) / (groupQuestions / groups.length))
    // 占比高（比如只练资料分析）时直接取整，尽量凑够题量；否则按概率取整，长期比例才准
    const k = share >= 0.5 ? Math.round(x) : Math.floor(x) + (Math.random() < x - Math.floor(x) ? 1 : 0)
    const chosen = chooseGroups(groups, k, need)
    accepted.push(...chosen)
    used += sizeOf(chosen)
  }

  // 单题补位
  const take = Math.min(need - used, singles.length)
  accepted.push(...singles.slice(0, take))
  used += take

  // 还差位置（这一层几乎没有散题）：再看有没有放得下的组
  for (const g of groups) {
    if (used >= need) break
    if (!accepted.includes(g) && used + g.qids.length <= need) {
      accepted.push(g)
      used += g.qids.length
    }
  }
  return accepted
}

/** 范围条件。年份、地区按「出现在哪套卷子里」算：同一道题可能在多套卷子里出现 */
function scopeWhere(p: ScopeParams): { sql: string; args: (string | number)[] } {
  const where: string[] = ['broken = 0']
  const args: (string | number)[] = []
  const inList = (column: string, values: (string | number)[] | undefined) => {
    if (!values?.length) return
    where.push(`${column} IN (${values.map(() => '?').join(',')})`)
    args.push(...values)
  }
  inList('module', p.modules)
  inList('category', p.categories)
  if (p.years?.length) {
    where.push(`qid IN (SELECT qid FROM papers WHERE year IN (${p.years.map(() => '?').join(',')}))`)
    args.push(...p.years)
  }
  if (p.regions?.length) {
    where.push(`qid IN (SELECT qid FROM papers WHERE region IN (${p.regions.map(() => '?').join(',')}))`)
    args.push(...p.regions)
  }
  return { sql: where.join(' AND '), args }
}

/** 这个范围里可作答的题数 */
export function countCandidates(src: PickSource, p: ScopeParams): number {
  const { sql, args } = scopeWhere(p)
  return src.query<{ n: number }>(`SELECT COUNT(*) AS n FROM questions WHERE ${sql}`, ...args)[0]?.n ?? 0
}

export function pickQuestions(src: PickSource, seen: Set<string>, params: PickParams): string[] {
  const { sql, args } = scopeWhere(params)
  const candidates = src.query<Candidate>(
    `SELECT qid, material_id AS materialId FROM questions WHERE ${sql}`,
    ...args,
  )

  // 按材料归成单元
  const byMaterial = new Map<string, string[]>()
  for (const c of candidates) byMaterial.set(c.materialId ?? '', [...(byMaterial.get(c.materialId ?? '') ?? []), c.qid])
  const units: Unit[] = []
  for (const [materialId, qids] of byMaterial) {
    if (materialId && qids.length >= MIN_GROUP) units.push({ qids, seen: qids.some((q) => seen.has(q)) })
    else for (const qid of qids) units.push({ qids: [qid], seen: seen.has(qid) })
  }

  // 没做过的先装；装不满才用做过的
  const tiers = params.preferUnseen
    ? [shuffle(units.filter((u) => !u.seen)), shuffle(units.filter((u) => u.seen))]
    : [shuffle(units)]

  const accepted: Unit[] = []
  let used = 0
  for (const tier of tiers) {
    if (used >= params.count) break
    const got = fillTier(tier, params.count - used)
    accepted.push(...got)
    used += sizeOf(got)
  }

  // 呈现顺序：每层内打乱，材料组保持连续
  const ordered: Unit[] = []
  for (const tier of tiers) ordered.push(...shuffle(tier.filter((u) => accepted.includes(u))))

  // 组内恢复原来的先后顺序：按在试卷里的题号，没有记录就按题目 id
  const chosen = ordered.flatMap((u) => u.qids)
  if (!chosen.length) return chosen
  const order = new Map(
    src
      .query<{ qid: string; seq: number }>(
        `SELECT qid, MIN(seq) AS seq FROM papers WHERE qid IN (${chosen.map(() => '?').join(',')}) GROUP BY qid`,
        ...chosen,
      )
      .map((r) => [r.qid, r.seq]),
  )
  const byId = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
  const byPaperOrder = (a: string, b: string) => {
    const sa = order.get(a)
    const sb = order.get(b)
    if (sa !== undefined && sb !== undefined) return sa - sb || byId(a, b)
    if (sa !== undefined) return -1
    if (sb !== undefined) return 1
    return byId(a, b)
  }
  return ordered.flatMap((u) => (u.qids.length === 1 ? u.qids : [...u.qids].sort(byPaperOrder)))
}
