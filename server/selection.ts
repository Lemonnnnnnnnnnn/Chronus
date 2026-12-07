import type { SessionMode } from '../shared/types'

/**
 * 组卷：从题库里抽出一组有顺序的题目 id。
 *
 * 规则：
 *   - 默认练习池是固定的：没做过的题，加上收藏、错题本和「蒙对」里的题（做对过也会再出，这是重做的本意）。
 *     做过又哪边都不在的题不再出；标了「不再练习」的题怎么都不出。
 *   - source = 'wrong' / 'starred' 时只出对应集合里的题（错题本、收藏页里按模块、大类重做）
 *   - 资料分析这类带材料的题按「材料」成组，同组连着出现、保持原顺序；组不拆开——
 *     一组里只要有一道题在练习池里，整组都出
 *   - 先决定出几个材料组，再用单题把题量补准。材料组按题量占比分位置，
 *     混合模式下长期看各模块比例稳定；范围里几乎全是材料组时直接凑整数组
 *   - 没做过的先装；装不满才用收藏/错题里做过的
 */
export interface PickParams extends ScopeParams {
  /** 只出某个集合里的题；不填是默认的练习池 */
  source?: 'book' | 'wrong' | 'starred'
  count: number
}

/** 选题范围：模块、大类直接取题目上的字段 */
export interface ScopeParams {
  modules?: string[]
  categories?: string[]
  years?: number[]
  regions?: string[]
  /** 题型；空 = 不限 */
  qtypes?: string[]
}

/**
 * 每道题的练习状态，从作答记录和收藏里读出来（见 server/book.ts 的 questionStatus）。
 * 题库和记录库是两个文件，没法联表，所以由调用方读好了传进来。
 */
export interface QuestionStatus {
  /** 做过的题 */
  seen: Set<string>
  /** 错题本里的题：做错过、没移出 */
  wrong: Set<string>
  /** 手动收藏的题 */
  starred: Set<string>
  /** 收藏 ∪ 错题本，默认练习池用的并集 */
  book: Set<string>
  /** 标了「蒙对」的题：答对过但还没真会，和习题本一起留在练习池里 */
  guessed: Set<string>
  /** 标了「不再练习」的题 */
  retired: Set<string>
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
  /** 组里有没做过的题 */
  fresh: boolean
  /** 组里有习题本里的题 */
  review: boolean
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
  inList('qtype', p.qtypes)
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

/** 模拟卷：一套真题按卷面题号顺序出，排除停练和不可作的题。真题练习整卷都出，不管做没做过 */
export function pickPaperQuestions(src: PickSource, paper: string, retired: Set<string>): string[] {
  const exclude = retired.size ? ` AND p.qid NOT IN (${[...retired].map(() => '?').join(',')})` : ''
  const picked = src.query<{ qid: string; seq: number }>(
    `SELECT p.qid, MIN(p.seq) AS seq
       FROM papers p JOIN questions q ON q.qid = p.qid AND q.broken = 0
      WHERE p.paper = ?${exclude}
      GROUP BY p.qid ORDER BY seq`,
    paper,
    ...retired,
  )
  return picked.map((r) => r.qid)
}

/**
 * 练习池里的题按材料归成的单元，由先出到后出排成几层：
 *   默认练习池：[没做过的]，[做过的、但还在习题本或蒙对里的]
 *   source = 'book'：[习题本里的全部]
 */
function poolUnits(src: PickSource, status: QuestionStatus, p: ScopeParams & { source?: 'book' | 'wrong' | 'starred' }): Unit[][] {
  const { sql, args } = scopeWhere(p)
  const all = src.query<Candidate>(`SELECT qid, material_id AS materialId FROM questions WHERE ${sql}`, ...args)
  const inPool = (qid: string): boolean => {
    if (status.retired.has(qid)) return false
    if (p.source === 'wrong') return status.wrong.has(qid)
    if (p.source === 'starred') return status.starred.has(qid)
    if (p.source === 'book') return status.book.has(qid)
    // 默认练习池：没做过的题 + 收藏和错题本里的题。做没做过的分层在下面决定
    return true
  }

  // 按材料归成单元
  const byMaterial = new Map<string, string[]>()
  for (const c of all) {
    if (!inPool(c.qid)) continue
    const key = c.materialId ?? ''
    const list = byMaterial.get(key)
    if (list) list.push(c.qid)
    else byMaterial.set(key, [c.qid])
  }
  const unit = (qids: string[]): Unit => ({
    qids,
    // 一组里有一道没做过（或者还在习题本、蒙对里），这一组就还在练习池里
    fresh: qids.some((q) => !status.seen.has(q)),
    review: qids.some((q) => status.book.has(q) || status.guessed.has(q)),
  })
  const units: Unit[] = []
  for (const [materialId, qids] of byMaterial) {
    if (materialId && qids.length >= MIN_GROUP) units.push(unit(qids))
    else for (const qid of qids) units.push(unit([qid]))
  }

  if (p.source) return [units]
  return [units.filter((u) => u.fresh), units.filter((u) => !u.fresh && u.review)]
}

export function pickQuestions(src: PickSource, status: QuestionStatus, params: PickParams): string[] {
  const tiers = poolUnits(src, status, params).map(shuffle)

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

/** 这个范围里练习池有多大：没做过的几题、收藏/错题里做过的几题 */
export function poolSize(
  src: PickSource,
  status: QuestionStatus,
  p: ScopeParams & { source?: 'book' | 'wrong' | 'starred' },
): { fresh: number; review: number } {
  const [fresh = [], review = []] = poolUnits(src, status, p)
  return { fresh: sizeOf(fresh), review: sizeOf(review) }
}
