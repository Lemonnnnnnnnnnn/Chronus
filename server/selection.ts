import { HIDDEN_QTYPES, type SessionMode } from '../shared/types'

/**
 * 组卷：从题库里抽出一组有顺序的题目 id。
 *
 * 规则：
 *   - 默认练习池是固定的：没做过的题，加上收藏、错题本和「蒙对」里的题（做对过也会再出，这是重做的本意）。
 *     做过又哪边都不在的题不再出；标了「不再练习」的题怎么都不出。
 *   - source = 'wrong' / 'starred' 时只出对应集合里的题（错题本、收藏页里按模块、大类重做）
 *   - 材料成组不分模块：同一材料的池内题 >= MIN_GROUP 就归成一个单元，整组进出、不拆开；
 *     池内不足 MIN_GROUP 的材料题按散题处理
 *   - 定向资料分析（scope.modules 非空且全为资料分析，如首页单选模块、错题本/收藏按块重做）
 *     才启用组优先逻辑：组优先装（优先找题数之和恰好凑满题量的组合，凑不出再装到最接近），
 *     剩下的空位最后才用散题补，同一层里散题排在所有组的后面；选多组时按地区轮转，
 *     避免「能混却全同地区」（材料组横跨多地区时取主体地区）
 *   - 其他范围（混合练习、定向其他模块）：所有单元随机抽、按题量贪心装满——材料组
 *     抽到就整组进（「随机到组题则做组题」），但不优先、不凑满、不轮转地区、散题不垫底，
 *     抽到什么是什么，各模块比例大致随池子构成
 *   - 没做过的和收藏/错题/蒙对里的题混在一个池子里随机抽，不分先后：错题回顾
 *     不必等到新题刷完才开始（池子构成本身不变，见 poolUnits）
 */
export interface PickParams extends ScopeParams {
  /** 只出某个集合里的题；不填是默认的练习池 */
  source?: 'book' | 'wrong' | 'starred'
  count: number
}

/** 选题范围：模块、大类直接取题目上的字段；标签在记录库里，随 status 传进来 */
export interface ScopeParams {
  modules?: string[]
  categories?: string[]
  years?: number[]
  regions?: string[]
  /** 题型；空 = 不限 */
  qtypes?: string[]
  /** 只出打了这些标签（任一）的题；空 = 不按标签筛 */
  tags?: string[]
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
  /** 每道题的标签（qid → 标签集）：组卷带 tags 范围时用来筛候选 */
  tags: Map<string, Set<string>>
  /** 标了「不再练习」的标签：仅在首页默认练习池（无 source）中跳过命中的题，不影响整套真题 */
  retiredTags?: Set<string>
}

export interface PickSource {
  query<T>(sql: string, ...params: (string | number | null)[]): T[]
}

interface Candidate {
  qid: string
  module: string
  materialId: string | null
  region: string | null
}

export interface Unit {
  qids: string[]
  /** 组的主体地区：组内题数最多的地区，选多组时用它打散；散题就是自己所在的地区 */
  region: string
  /** 组里有没做过的题；决定该单元是否在默认练习池里（fresh 或 review 才在） */
  fresh: boolean
  /** 组里有习题本/蒙对里的题；供 poolSize 汇报池子构成用 */
  review: boolean
}

/** 同一份材料至少有几道题才算「一组」；零散带材料的题按单题处理 */
export const MIN_GROUP = 3

/** 组优先装题只属于定向资料分析；其他范围里材料组与散题一起随机抽，不被优待 */
const GROUP_MODULE = '资料分析'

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
 * 每个尺寸该用几组已经定下后，按地区把具体的组挑出来：
 * 全局轮流用「当前选得最少的地区」，候选里有多个地区时选出的组尽量不同地区，
 * 地区不够了才重复（填满优先）；同地区内具体挑哪组随机，多次组卷有变化。
 */
function pickUnitsSpread(bySizeCount: Array<[size: number, count: number]>, bySize: Map<number, Unit[]>): Unit[] {
  // 每个尺寸的候选按地区分桶，桶内与桶间都打乱（桶序同时充当并列地区间的随机次序）
  const pools = new Map<number, Map<string, Unit[]>>()
  for (const [size] of bySizeCount) {
    const buckets = new Map<string, Unit[]>()
    for (const u of shuffle([...bySize.get(size)!])) {
      const list = buckets.get(u.region)
      if (list) list.push(u)
      else buckets.set(u.region, [u])
    }
    pools.set(size, buckets)
  }
  const usage = new Map<string, number>()
  const out: Unit[] = []
  // 一轮一轮地取：每轮里每个还有余量的尺寸各取一组，取全局用得最少的地区
  let left = bySizeCount.reduce((s, [, c]) => s + c, 0)
  for (let round = 0; left > 0; round++) {
    for (const [size, count] of bySizeCount) {
      if (round >= count) continue
      const buckets = pools.get(size)!
      let bestRegion: string | null = null
      let bestN = Number.POSITIVE_INFINITY
      for (const [r, list] of buckets) {
        if (list.length === 0) continue
        const n = usage.get(r) ?? 0
        if (n < bestN) {
          bestN = n
          bestRegion = r
        }
      }
      // 每个尺寸的选取数不超过其候选数（两个入口都保证），余量未满时必有存货
      const region = bestRegion!
      const u = buckets.get(region)!.pop()!
      usage.set(region, (usage.get(region) ?? 0) + 1)
      out.push(u)
      left--
    }
  }
  return out
}

/**
 * 从候选的材料组里挑组装进 need 个位置：
 *   - 优先找题数之和恰好等于 need 的组合，把 10/15/20 这类整题量精确对上；
 *     凑不出精确值时取「不超过 need 的最大可达和」，空位留给散题补（最优适配）。
 *   - 同尺寸均匀组合（10 = 5+5、15 = 5+5+5、20 = 4×5……）最可预期，优先尝试：
 *     只要某个尺寸能整除 need 且组数够，就用该尺寸凑满，具体挑哪几组随机。
 *   - 选多组时按地区打散（pickUnitsSpread）：均匀组合和子集和游走两条路都经过它，
 *     候选里有多个地区时选出的组不会全是同一个地区。
 *   - 均匀组合凑不出时，打乱候选、沿子集和可行性表走（能放就放）定下每个尺寸用几组，
 *     走到哪种组合由打乱顺序决定，同一层多次组卷结果有变化。
 *
 * 候选最多几百组、need 一般不超过几十：可行性表是 O(组数 × need)，开销可忽略。
 */
function chooseGroups(candidates: Unit[], need: number): Unit[] {
  if (need <= 0 || candidates.length === 0) return []

  const bySize = new Map<number, Unit[]>()
  for (const g of candidates) {
    const list = bySize.get(g.qids.length)
    if (list) list.push(g)
    else bySize.set(g.qids.length, [g])
  }
  // 组数多的尺寸优先：题目池里最常见的材料长度最该被用上
  const sizes = [...bySize.keys()].sort((a, b) => bySize.get(b)!.length - bySize.get(a)!.length)
  for (const s of sizes) {
    const available = bySize.get(s)!.length
    if (need % s === 0 && need / s <= available) {
      // 同尺寸均匀组合：按地区轮流挑，地区够时各不相同，不够时重复得尽量少
      return pickUnitsSpread([[s, need / s]], bySize)
    }
  }

  // 均匀组合凑不出：后缀可行性表 can[i][s] 表示 order[i..] 能否恰好凑出 s
  const order = shuffle([...candidates])
  const n = order.length
  const can: boolean[][] = Array.from({ length: n + 1 }, () => new Array<boolean>(need + 1).fill(false))
  can[n]![0] = true
  for (let i = n - 1; i >= 0; i--) {
    const s = order[i]!.qids.length
    const prev = can[i + 1]!
    const cur = can[i]!
    for (let sum = 0; sum <= need; sum++) {
      cur[sum] = s <= sum ? prev[sum]! || prev[sum - s]! : prev[sum]!
    }
  }
  // 目标和：能精确凑出 need 最好，否则取最接近的（空位最少）
  let target = need
  while (target > 0 && !can[0]![target]) target--
  if (target === 0) return []

  // 沿表走：能放就放（可行性表保证放完仍凑得出来）；先遇到哪组由打乱顺序决定
  const chosen: Unit[] = []
  let rest = target
  for (let i = 0; i < n && rest > 0; i++) {
    const s = order[i]!.qids.length
    if (s <= rest && can[i + 1]![rest - s]) {
      chosen.push(order[i]!)
      rest -= s
    }
  }

  // 游走只定「每个尺寸用几组」；具体的组按地区重新挑一遍：
  // 同尺寸等量置换不改变总题数，但能把地区混开
  const countBySize = new Map<number, number>()
  for (const g of chosen) countBySize.set(g.qids.length, (countBySize.get(g.qids.length) ?? 0) + 1)
  return pickUnitsSpread([...countBySize], bySize)
}

/**
 * 定向资料分析的一层装题（scope.modules 非空且全为资料分析）：
 * 材料组优先装（尽量精确凑满），剩下的空位才用散题垫底；
 * 返回的顺序就是这一层的呈现顺序：[组（随机顺序）…, 散题（随机顺序）…]。
 */
function fillTier(tier: Unit[], need: number): Unit[] {
  if (need <= 0) return []
  const chosen = chooseGroups(tier.filter(isGroup), need)
  const used = sizeOf(chosen)
  // 散题只补组装完剩下的空位；chooseGroups 已把组覆盖到最大，后面不可能再塞进组
  const singles = shuffle(tier.filter((u) => !isGroup(u)))
  const take = Math.min(need - used, singles.length)
  return [...chosen, ...singles.slice(0, take)]
}

/**
 * 其他范围（混合练习、定向其他模块）的一层装题：所有单元随机抽、按题量贪心装满。
 * 材料组（任何模块）抽到就整组进、不拆开，但不优先、不凑满、不轮转地区——
 * 「随机到组题则做组题」；装不下整组的组整组跳过，题量不超。返回顺序就是抽取顺序
 * （呈现顺序），散题可以穿插在组间。
 */
function fillMixed(tier: Unit[], need: number): Unit[] {
  const picked: Unit[] = []
  let used = 0
  for (const u of shuffle(tier)) {
    if (used >= need) break
    if (used + u.qids.length <= need) {
      picked.push(u)
      used += u.qids.length
    }
  }
  return picked
}

/** 范围条件。年份、地区按「出现在哪套卷子里」算：同一道题可能在多套卷子里出现 */
function scopeWhere(p: ScopeParams): { sql: string; args: (string | number)[] } {
  // 多选、判断全系统默认不出（见 HIDDEN_QTYPES）：范围怎么选都压着，显式传 qtypes 也压不住
  const where: string[] = ['broken = 0', `qtype NOT IN (${HIDDEN_QTYPES.map(() => '?').join(',')})`]
  const args: (string | number)[] = [...HIDDEN_QTYPES]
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

/** 模拟卷：一套真题按卷面题号顺序整卷出，只排除坏题和多选/判断（见 HIDDEN_QTYPES），不受单题或标签停练影响以保证整卷完整 */
export function pickPaperQuestions(src: PickSource, paper: string): string[] {
  const hidden = HIDDEN_QTYPES.map(() => '?').join(',')
  const picked = src.query<{ qid: string; seq: number }>(
    `SELECT p.qid, MIN(p.seq) AS seq
       FROM papers p JOIN questions q ON q.qid = p.qid AND q.broken = 0 AND q.qtype NOT IN (${hidden})
      WHERE p.paper = ?
      GROUP BY p.qid ORDER BY seq`,
    ...HIDDEN_QTYPES,
    paper,
  )
  return picked.map((r) => r.qid)
}

/**
 * 练习池里的题归成的单元（不排先后层次，做没做过只体现在 fresh/review 标记上）：
 *   默认练习池：没做过的单元 + 还在习题本或蒙对里的单元；做过又两边都不在的不在池里
 *   source = 'book' / 'wrong' / 'starred'：只返回对应集合里的单元
 * 所有模块的题都按材料归成单元（>= MIN_GROUP）；池内不足 MIN_GROUP 的材料题按散题处理。
 */
function poolUnits(src: PickSource, status: QuestionStatus, p: ScopeParams & { source?: 'book' | 'wrong' | 'starred' }): Unit[] {
  const { sql, args } = scopeWhere(p)
  const all = src.query<Candidate>(
    `SELECT qid, module, material_id AS materialId, region FROM questions WHERE ${sql}`,
    ...args,
  )
  const inPool = (qid: string): boolean => {
    if (status.retired.has(qid)) return false
    // 标签停练仅作用于首页默认练习池（无 source），不影响错题本/收藏重做和整套真题
    if (!p.source && status.retiredTags?.size) {
      const mine = status.tags.get(qid)
      if (mine) {
        for (const t of status.retiredTags) if (mine.has(t)) return false
      }
    }
    // 标签是「或」：任一命中就算。没打标签的题在任何标签筛选下都不出
    if (p.tags?.length) {
      const mine = status.tags.get(qid)
      if (!mine || !p.tags.some((t) => mine.has(t))) return false
    }
    if (p.source === 'wrong') return status.wrong.has(qid)
    if (p.source === 'starred') return status.starred.has(qid)
    if (p.source === 'book') return status.book.has(qid)
    // 默认练习池：没做过的题 + 收藏和错题本/蒙对里的题。做没做过的只用来打 fresh/review 标记
    return true
  }

  // 所有模块的题都按材料归桶；没带 material_id 的题一题一单元。
  // 顺带记住每道题的地区，主体地区用于定向资料分析时选多组打散
  const regionOf = new Map<string, string>()
  const byMaterial = new Map<string, string[]>()
  const standalone: string[] = []
  for (const c of all) {
    if (!inPool(c.qid)) continue
    regionOf.set(c.qid, c.region ?? '')
    if (c.materialId != null) {
      const list = byMaterial.get(c.materialId)
      if (list) list.push(c.qid)
      else byMaterial.set(c.materialId, [c.qid])
    } else {
      standalone.push(c.qid)
    }
  }
  // 主体地区：材料组里题数最多的地区；并列时取字典序最小的，保持稳定
  const mainRegion = (qids: string[]): string => {
    const counts = new Map<string, number>()
    for (const q of qids) {
      const r = regionOf.get(q) ?? ''
      counts.set(r, (counts.get(r) ?? 0) + 1)
    }
    let best = ''
    let bestN = -1
    for (const [r, n] of counts) {
      if (n > bestN || (n === bestN && r < best)) {
        best = r
        bestN = n
      }
    }
    return best
  }
  const unit = (qids: string[], region: string): Unit => ({
    qids,
    region,
    // 一组里有一道没做过（或者还在习题本、蒙对里），这一组就还在练习池里
    fresh: qids.some((q) => !status.seen.has(q)),
    review: qids.some((q) => status.book.has(q) || status.guessed.has(q)),
  })
  const units: Unit[] = []
  for (const [, qids] of byMaterial) {
    if (qids.length >= MIN_GROUP) units.push(unit(qids, mainRegion(qids)))
    else for (const qid of qids) units.push(unit([qid], regionOf.get(qid) ?? ''))
  }
  for (const qid of standalone) units.push(unit([qid], regionOf.get(qid) ?? ''))

  if (p.source) return units
  // 做过又两边都不在（没进习题本、没标蒙对）的单元从池里去掉
  return units.filter((u) => u.fresh || u.review)
}

export function pickQuestions(src: PickSource, status: QuestionStatus, params: PickParams): string[] {
  const units = poolUnits(src, status, params)

  // 组优先逻辑（组优先装、精确凑满、地区轮转、散题垫底）只在定向资料分析时启用：
  // scope.modules 非空且全为资料分析。其他范围混合随机抽（fillMixed），
  // 材料组抽到就整组进但不优先
  const targeted =
    params.modules !== undefined && params.modules.length > 0 && params.modules.every((m) => m === GROUP_MODULE)

  // 一个池子整体装题：没做过的和习题本/蒙对里做过的随机混出，不再「新题优先」
  const ordered = targeted ? fillTier(units, params.count) : fillMixed(units, params.count)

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
  const units = poolUnits(src, status, p)
  let fresh = 0
  let review = 0
  for (const u of units) {
    if (u.fresh) fresh += u.qids.length
    else if (u.review) review += u.qids.length
  }
  return { fresh, review }
}
