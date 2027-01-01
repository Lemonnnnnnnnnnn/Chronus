import type { ReasoningEffort } from './effort'

/** 思考深度：模型回答前想多久，各档的名字见 shared/effort.ts */
export type { ReasoningEffort }

export type Subject = 'xingce' | 'shenlun'

/** 作答方式：选择后确认（默认）/ 点击即提交 */
export type AnswerMode = 'confirm' | 'instant'

export type Theme = 'light' | 'dark' | 'system'

/** 限时：不限 / 单题限时 / 整组限时 */
export type LimitKind = 'none' | 'per_question' | 'session'

export type SessionMode = 'mixed' | 'targeted'

export type SessionStatus = 'active' | 'done' | 'abandoned'

export type AttemptResult = 'correct' | 'wrong' | 'timeout' | 'subjective'

/** single 单选；multi 不定项（可多选）；judge 正确/错误二选一 */
export type QType = 'single' | 'multi' | 'judge'

/** 全系统默认排除的题型：多选、判断不出题也不展示（业务规则，无配置项）。
 *  出题、错题本、收藏、作答记录、统计都在查询层过滤；历史作答数据保留在库里，只是界面不再出现 */
export const HIDDEN_QTYPES: readonly QType[] = ['multi', 'judge']

export interface BankStatus {
  subject: Subject
  version: string
  builtAt: string
  questions: number
}

export interface Health {
  ok: true
  version: string
  dataDir: string
  bank: Record<Subject, BankStatus | null>
}

/** 题库里的一套真题（卷名 + 年份 + 地区 + 可作答题数） */
export interface PaperInfo {
  paper: string
  region: string
  year: number
  questions: number
}

/** 首页选题要用的题库概览 */
export interface BankCategory {
  category: string
  count: number
}

export interface BankModule {
  module: string
  count: number
  categories: BankCategory[]
}

/** 题库里某个取值（年份、地区）对应的可作答题数 */
export interface BankFacet<T extends string | number = string | number> {
  value: T
  count: number
}

export interface BankInfo {
  subject: Subject
  version: string
  /** 可作答的题数（不含源库里缺材料、缺表格的题） */
  questions: number
  modules: BankModule[]
  /** 有题的年份，新的在前 */
  years: BankFacet<number>[]
  /** 有题的地区，题多的在前 */
  regions: BankFacet<string>[]
}

export interface SessionScope {
  /** 空 = 全部模块（单选） */
  modules?: string[]
  /** 在模块范围内再按大类收窄（单选） */
  categories?: string[]
  years?: number[]
  regions?: string[]
  /** 出哪些题型；空/不填 = 不限（旧会话都没有这个字段）。默认练习从界面带「单选」进来 */
  qtypes?: QType[]
  /**
   * 模拟卷：一套真题按卷面顺序整卷练习。设了它，模块/大类/年份/地区都不参与。
   */
  paper?: string
  /**
   * book = 收藏 ∪ 错题本（默认练习池里的旧题）；wrong = 错题本；starred = 收藏。
   * 不填是默认的练习池：没做过的题 + 这些收录的题；标了「不再练习」的题怎么都不出。
   */
  source?: 'book' | 'wrong' | 'starred'
  /** 只出打了这些标签（任一）的题；空/不填 = 不按标签筛。标签是筛选项，不扩大练习池 */
  tags?: string[]
  /**
   * 旧版本存的「优先没做过的题 / 完全随机」开关。练习池现在是固定的，这个字段不再生效，
   * 留着只是为了能读旧会话的记录。
   */
  preferUnseen?: boolean
}

export interface SessionLimit {
  kind: LimitKind
  seconds: number | null
}

export interface Session {
  id: string
  subject: Subject
  mode: SessionMode
  scope: SessionScope
  total: number
  limit: SessionLimit
  status: SessionStatus
  startedAt: number
  endedAt: number | null
  answered: number
  correct: number
  /** 临时重练的单题会话：不进作答记录、题组列表和练习池调度 */
  ephemeral: boolean
}

/** 已结束的练习会话（题组），列表展示用：带上这组涉及的模块（按卷面顺序去重）和实际答题用时 */
export interface SessionGroup {
  session: Session
  modules: string[]
  /** 题组耗时：组内各题作答 timeMs 之和（毫秒），与整组限时的计时口径一致 */
  spentMs: number
}

export interface SessionPage {
  groups: SessionGroup[]
  total: number
}

export interface SessionQuestionMeta {
  qid: string
  seq: number
  module: string
  category: string
  qtype: QType
  hasImage: boolean
}

export interface AttemptView {
  qid: string
  seq: number
  module: string
  category: string
  qtype: QType
  chosen: string | null
  answer: string
  result: AttemptResult
  timeMs: number
  timedOut: boolean
  answeredAt: number
}

/** 作答记录列表里的一条：哪次会话里的哪道题、答得怎么样 */
export interface AttemptRecord {
  id: string
  qid: string
  sessionId: string
  /** 这道题在会话里排第几（从 1 数），回看时放进地址 */
  position: number
  seq: number
  module: string
  category: string
  qtype: QType
  result: AttemptResult
  timeMs: number
  timedOut: boolean
  answeredAt: number
}

/** 一个标签在某个大类下的使用数。标签管理按大类分组展示，打标补全只列同大类的选项 */
export interface TagInfo {
  tag: string
  /** 标签所属大类（题库一级模块：判断推理、资料分析……）；'' = 未归类，只出现在标签管理里 */
  module: string
  count: number
  /** 该标签是否已设为「不再练习」（按科目生效）。停练标签全站隐藏：只有题库管理页的
   *  /api/bank/manage 带这个标记（要看到并恢复它），/api/tags 一律不返回停练条目 */
  retired?: boolean
}

/** 题库管理页数据：题库概况 + 按标签停练规则 */
export interface BankManageInfo {
  subject: Subject
  bank: {
    version: string
    questions: number
    modules: string[]
  } | null
  /** 首页默认练习池当前可用题数（已排除单题停练和停练标签） */
  pool: { fresh: number; review: number } | null
  /** 单独标了「不再练习」的题数 */
  retiredQuestions: number
  /** 因停练标签被排除的去重题数（仅计题库内可作答单选） */
  retiredByTagsCount: number
  /** 已设为「不再练习」的标签名列表 */
  retiredTags: string[]
  /** 当前科目全部标签条目（带 retired 状态） */
  tags: TagInfo[]
}

/** 范围内某次作答的查询条件。modules / categories / durations 是「或」的关系（多选），几组之间是「且」 */
export interface AttemptFilter {
  /** 科目，默认行测；防止申论作答混入行测记录 */
  subject?: Subject
  modules?: string[]
  categories?: string[]
  /** 只看打了这些标签（任一）的题；空 = 不限 */
  tags?: string[]
  /** 题型；空 = 不限 */
  qtypes?: string[]
  /** 解题时长的档位，见 shared/duration.ts */
  durations?: string[]
  results?: AttemptResult[]
  /** 题目出处（冗余在作答里）的年份；空 = 不限 */
  years?: number[]
  /** 题目出处的地区；空 = 不限 */
  regions?: string[]
  limit: number
  offset: number
}

/** 作答记录统计里的一行：某个模块（或大类）的作答情况 */
export interface AttemptStat {
  module: string
  category: string
  answered: number
  correct: number
  /** 平均每题用时（毫秒），不含超时的；没有有效记录时为 null */
  avgMs: number | null
}

/** 一个模块（含其下大类）的作答统计，给作答记录页第一层卡片。和统计页的 StatsModule 同构 */
export interface AttemptStatGroup {
  module: string
  answered: number
  correct: number
  /** 平均每题用时（毫秒），不含超时的；没有有效记录时为 null */
  avgMs: number | null
  /** 作答过的大类，作答多的在前 */
  categories: AttemptStat[]
}

export interface AttemptPage {
  attempts: AttemptRecord[]
  /** 同样的条件下总共多少条 */
  total: number
  /** 同样的条件下按模块、大类汇总，进页面的第一层统计用 */
  byModule: AttemptStatGroup[]
}

/** 作答记录里出现过的年份、地区（题目的出处），统计页和侧栏筛选的选项 */
export interface AttemptFacets {
  /** 有作答的年份，新的在前 */
  years: BankFacet<number>[]
  /** 有作答的地区，作答多的在前 */
  regions: BankFacet<string>[]
}

/** 一组作答的汇总桶：周对比、会话前后半对比共用同一口径（含超时的次数、不含超时的平均用时） */
export interface AttemptBucket {
  answered: number
  correct: number
  /** 平均每题用时（毫秒），不含超时的；没有有效记录时为 null */
  avgMs: number | null
}

/** 对比维度：按时间（任意两段日期区间）或按体量（最近 N 题 vs 之前 N 题） */
export type AttemptCompareMode = 'range' | 'volume'

/** 同一筛选下的纵向对比：periods 是两个口径（旧的/左边的在前，各恰好两列） */
export interface AttemptCompare {
  periods: [AttemptBucket, AttemptBucket]
}

/** 同一筛选下，某次作答的前一条和后一条（列表页进入题目后沿列表浏览用） */
export interface AttemptNeighbors {
  prev: AttemptRecord | null
  next: AttemptRecord | null
}

/** 一道题的标记：收藏、在错题本里、不再练习。收藏是手动点的；错题本是做错过、且没被移出 */
export interface BookMark {
  qid: string
  starred: boolean
  inWrongBook: boolean
  /** 不再练习：怎么组卷都不出 */
  retired: boolean
  /** 蒙对：答对了但其实是猜的，留在练习池里继续出，手动取消才离开 */
  guessed: boolean
}

/** 列表里的一道题：收藏页和错题本共用，标记都在，页面按需取 */
export interface BookQuestion {
  qid: string
  module: string
  category: string
  qtype: QType
  starred: boolean
  inWrongBook: boolean
  retired: boolean
  /** 手动打的标签（纯筛选维度，见 server/tags.ts）；没打过是空数组 */
  tags: string[]
  /** 一共作答几次、其中答对几次、答错几次 */
  attempts: number
  correct: number
  wrongs: number
  /** 有效用时（不含超时）的合计和条数；按模块、大类汇总时用它们算平均 */
  timeMs: number
  timed: number
  /** 最近一次作答；收藏了但还没答过的是 null */
  last: AttemptRecord | null
}

export interface SessionDetail {
  session: Session
  questions: SessionQuestionMeta[]
  /** 按题目 id 索引的作答记录 */
  attempts: Record<string, AttemptView>
}

export interface QuestionOption {
  key: string
  html: string
}

/** 提交之前能看到的题目内容：没有答案和解析 */
export interface QuestionPublic {
  qid: string
  subject: Subject
  module: string
  category: string
  kadian: string | null
  region: string | null
  year: number | null
  paper: string | null
  qtype: QType
  stem: string
  options: QuestionOption[]
  material: string | null
  hasImage: boolean
  verified: boolean
}

export interface AttemptSubmission {
  sessionId: string
  qid: string
  /** 单选一个字母；多选按字母序，如 "ABD"；超时未选为 null */
  chosen: string | null
  timeMs: number
  timedOut: boolean
}

/** 题库自带的解题思路（蒸馏库的题才有） */
export interface DeepNotes {
  askModel: string
  reasoning: string
  fastest: string
  pitfalls: string
  mother: string
}

/** 答完之后才能看到的部分（回看已答的题时单独取） */
export interface QuestionResult {
  answer: string
  analysis: string
  doubt: string | null
  verified: boolean
  deep: DeepNotes | null
  /** 这道题正式练过的次数（含本次；临时重练不计，与错题本/收藏聚合同口径） */
  attemptCount: number
}

/** 提交之后返回的结果 */
export interface AttemptOutcome extends QuestionResult {
  attempt: AttemptView
  correct: boolean
  /** 本模块历史平均用时（毫秒），不足 3 次记录时为 null */
  moduleAvgMs: number | null
  session: Session
}

/** 题目栏的「同类题」：挂着相同自定义标签的其他题（server/routes/questions.ts） */
export interface SimilarQuestion {
  qid: string
  module: string
  category: string
  year: number | null
  region: string | null
  qtype: QType
  /** 题干纯文本（去 HTML、图片换成 [图N]，截断），列表一行展示用 */
  stem: string
  hasImage: boolean
  /** 这台设备上最近一次作答的结果；没做过是 null */
  lastResult: AttemptResult | null
  /** 最近一次正式作答的回看定位（会话 + 第几题，从 1 数）：有才能跳过去看解析；没做过是 null */
  review: { sessionId: string; seq: number } | null
  /** 和当前题共有的标签，按打标时间先后 */
  sharedTags: string[]
}

export interface CreateSessionBody {
  subject: Subject
  mode: SessionMode
  /** 不传的字段表示不限 */
  scope?: Partial<SessionScope>
  count: number
  limit?: Partial<SessionLimit>
}

// ---------- 统计 ----------

export interface StatBucket {
  /** 作答次数（含超时） */
  answered: number
  correct: number
  /** 平均每题用时（毫秒），不含超时的题；没有有效记录时为 null */
  avgMs: number | null
}

export interface StatsCategory extends StatBucket {
  category: string
}

export interface StatsModule extends StatBucket {
  module: string
  /** 题库里这个模块的题数、其中做过的题数（按题目去重） */
  total: number
  seen: number
  categories: StatsCategory[]
}

export interface StatsDay {
  /** 本地日期 YYYY-MM-DD */
  date: string
  answered: number
  correct: number
  timeMs: number
}

export interface SlowAttempt {
  qid: string
  sessionId: string
  seq: number
  module: string
  category: string
  result: AttemptResult
  timeMs: number
  answeredAt: number
}

export interface Stats {
  /** 统计范围的天数；0 表示全部 */
  days: number
  answered: number
  correct: number
  avgMs: number | null
  /** 连续做题的天数；今天还没做题时算到昨天为止 */
  streak: number
  /** 范围内每一天的题数，没有做题的日子补 0 */
  series: StatsDay[]
  /** 题库里有的模块都会列出，范围内没做过的题数为 0 */
  modules: StatsModule[]
  /** 范围内用时最长的作答（不含超时） */
  slow: SlowAttempt[]
}

/** 首页顶上的概况 */
export interface Overview {
  today: { answered: number; correct: number }
  total: { answered: number; correct: number }
  streak: number
}

export interface AiSettings {
  effort: ReasoningEffort
  configured: boolean
  /** 已保存密钥的末四位，用来确认存的是哪一把 */
  hint: string | null
  /** OpenAI 兼容接口的基地址（不含 /chat/completions） */
  baseUrl: string
  /** 手动指定的通用模型（行测及未单独配置的模块使用） */
  model: string | null
  /** 申论专用模型；null 表示跟随上方通用模型 */
  shenlunModel: string | null
  /** 申论专用思考深度（仅在配置了申论专用模型时生效） */
  shenlunEffort: ReasoningEffort
}

/** 一个模型认哪几档思考深度 */
export interface ModelEfforts {
  model: string
  /** 由浅到深。空数组表示这个模型不能调思考深度 */
  efforts: ReasoningEffort[]
  /**
   * known：内置的服务商规则里查到了
   * provider：服务商的模型列表里自带的说明
   * unknown：都没查到，按通用的三档给
   */
  source: 'known' | 'provider' | 'unknown'
}

export interface AiConversationMessage {
  id: string
  /** 在会话里的顺序，从小到大；前端不展示，服务端判断「重发 = 重新生成」要用 */
  seq: number
  role: 'user' | 'assistant'
  content: string
  createdAt: number
}

export interface AiConversation {
  id: string
  practiceSessionId: string
  qid: string
  messages: AiConversationMessage[]
}

export interface QuestionNote {
  qid: string
  text: string
  updatedAt: number
}

// ---------- 划词批注 ----------

/** 批注可用的颜色（浅色/深色两套底色见 tokens.css 的 --hl-*） */
export const ANNOTATION_COLORS = ['yellow', 'green', 'blue', 'rose', 'purple'] as const

export type AnnotationColor = (typeof ANNOTATION_COLORS)[number]

/** 批注挂在题库内容的哪一段：解析、题干、材料、申论参考答案（选项是作答按钮，不做） */
export type AnnotationField = 'analysis' | 'stem' | 'material' | 'notes' | 'ref'

/**
 * 一条批注。锚定用「原文 + 前后文」：重新渲染时在正文里找 quote（prefix/suffix 用来消歧义），
 * 不依赖 DOM 结构，题库内容变了找不到就当失效。
 */
export interface Annotation {
  id: string
  qid: string
  field: AnnotationField
  quote: string
  prefix: string
  suffix: string
  color: AnnotationColor
  note: string
  updatedAt: number
}

export interface SettingsInfo {
  ai: AiSettings
}

// ---------- 应用更新 ----------

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  /** 有新版本，但要到发布页自己下载安装包（macOS 没有开发者证书时） */
  | { status: 'available'; version: string }
  | { status: 'downloading'; version: string; percent: number }
  /** 新版本已经下载好，重启应用就生效 */
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }

export interface UpdateInfo {
  /** 打包后的应用才有更新来源；开发模式是 false */
  supported: boolean
  /** 要用户自己下载安装包 */
  manual: boolean
  state: UpdateState
  /** 检查过至少一次 */
  checked: boolean
}

// ---------- 同步与题库分发 ----------

/** 题库下载安装的进度 */
export type BankJobState = 'connecting' | 'downloading' | 'verifying' | 'installing' | 'done' | 'error'

export interface BankJob {
  subject: Subject
  state: BankJobState
  /** 整个题库包已下载的字节数 */
  received: number
  total: number
  /** 失败原因 */
  message: string
  startedAt: number
  finishedAt: number | null
}

export interface BankUpdate {
  version: string
  questions: number
  /** 要下载的字节数 */
  bytes: number
}

export interface BankState {
  subject: Subject
  installed: BankStatus | null
  /** 远端比本地新（或者本地还没装、或者分不出先后）：可以下载 */
  update: BankUpdate | null
  /** 本地比远端新：在这台机器上改过题库还没发布。不提示更新，一下载就把本地改动覆盖了 */
  unpublished: { version: string } | null
}

export interface SyncStatus {
  configured: boolean
  /** 已保存令牌的末四位 */
  hint: string | null
  /** GitHub 的 HTTP 代理地址，没配为 null */
  proxy: string | null
  /** 本机在数据仓库里的目录名 */
  device: string
  /** owner/repo */
  repo: string
  busy: boolean
  /** 还没推送的本地记录数 */
  pending: number
  lastSyncAt: number | null
  lastError: string | null
  bank: BankState[]
  job: BankJob | null
}

export interface SyncReport {
  /** 并进本地的远端记录数 */
  pulled: number
  /** 写到远端的本地记录数 */
  pushed: number
  /** 下载的远端文件数 */
  files: number
  /** 笔记图片：拉取/推送的文件数 */
  uploads: { pulled: number; pushed: number }
  ms: number
}

// ---------- AI ----------

/** 行测题的 AI 解析：针对某一次作答讲的 */
export interface XingceExplanation {
  /** 这题考什么、从哪里入手 */
  approach: string
  /** 推导过程，一步一条 */
  steps: string[]
  /** 考场上更快的做法；没有明显更快的就是 null */
  shortcut: string | null
  /** 这次作答：错在哪；答对时是容易踩的坑 */
  pitfall: string
  /** 举一反三：什么样的题可以用同样的思路 */
  takeaway: string
}

export interface ExplainResponse {
  explanation: XingceExplanation
  model: string
  /** true 表示是以前生成过、直接取出来的 */
  cached: boolean
}

// ---------- 申论 ----------

/** 申论五大题型（固定展示顺序） */
export const SHENLUN_MODULES = ['归纳概括', '综合分析', '提出对策', '贯彻执行', '文章写作'] as const

export type ShenlunModule = (typeof SHENLUN_MODULES)[number]

export interface ShenlunBankInfo {
  version: string
  papers: number
  questions: number
  modules: BankModule[]
  years: BankFacet<number>[]
  regions: BankFacet<string>[]
  paperTypes: BankFacet<string>[]
}

export interface ShenlunPaperSummary {
  id: string
  paper: string
  region: string
  year: number
  paperType: string
  questionCount: number
  /** 已作答过的不同题数 */
  answeredCount: number
}

export interface ShenlunMaterial {
  id: string
  paperId: string
  seq: number
  title: string
  bodyHtml: string
}

export interface ShenlunQuestionSummary {
  qid: string
  paperId: string
  seq: number
  module: ShenlunModule | string
  category: string
  stemPreview: string
  requirements: string
  score: number | null
  wordLimit: number | null
  wordLimitText: string | null
  materialRefs: number[]
  region: string
  year: number
  paper: string
  paperType: string
  hasRefAnswer: boolean
  attemptCount: number
  lastAnsweredAt: number | null
  lastScoreRange: string | null
  lastEstimatedScore: number | null
  starred: boolean
  tags: string[]
}

export interface ShenlunPaperDetail {
  paper: ShenlunPaperSummary
  materials: ShenlunMaterial[]
  questions: ShenlunQuestionSummary[]
}

export interface ShenlunPaperQuestionNav {
  qid: string
  seq: number
  module: string
  category: string
  score: number | null
  answered: boolean
}

export interface ShenlunQuestionDetail {
  qid: string
  paperId: string
  seq: number
  module: ShenlunModule | string
  category: string
  stemHtml: string
  requirements: string
  score: number | null
  wordLimit: number | null
  wordLimitText: string | null
  refAnswerHtml: string
  analysisHtml: string
  materialRefs: number[]
  region: string
  year: number
  paper: string
  paperType: string
  materials: ShenlunMaterial[]
  paperQuestions: ShenlunPaperQuestionNav[]
}

/** 单题补充参考答案（用户自填，存 app.db 并同步，绝不改只读题库） */
export interface ShenlunRefAnswer {
  id: string
  qid: string
  source: string
  content: string
  createdAt: number
  updatedAt: number
}

/** 个人自定义素材分类 */
export interface ShenlunMaterialCategory {
  id: string
  name: string
  sortOrder: number
  count: number
  updatedAt: number
}

/** 个人自定义 Markdown 素材 */
export interface ShenlunStudyMaterial {
  id: string
  category: string
  title: string
  content: string
  tags: string[]
  createdAt: number
  updatedAt: number
}

/** 评分准则适用范围：global（通用）或申论五大题型之一 */
export type ShenlunRubricScope = 'global' | ShenlunModule

export interface ShenlunRubric {
  id: string
  scope: ShenlunRubricScope
  title: string
  content: string
  enabled: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
}

/** 本次 AI 批改用到的依据说明，前端明示给用户 */
export interface ShenlunGradeBasis {
  hasBankRef: boolean
  userRefCount: number
  refMode: 'with_ref' | 'material_only'
  rubricCount: number
  hasQuestionNote: boolean
  materialScope: 'referenced' | 'all'
}

/** 申论 AI 批改结果（结构清晰，区分主要失分项与可选微调，不做机械关键词打勾） */
export interface ShenlunGrade {
  /** 建议分数区间或分档（严格按本题满分，不虚构官方细则） */
  scoreRange: string
  /** 分档评价，如「一类上」「二类中」「待提升」 */
  tier: string
  /** 估算参考分（便于统计得分率，无法量化时为 null） */
  estimatedScore: number | null
  /** 总体评价 */
  overall: string
  /** 优点 */
  strengths: string[]
  /** 主要失分项（影响分档的硬伤；高分卷可为空） */
  weaknesses: string[]
  /** 可选微调（不确定是否设采分点，或字数充裕时的锦上添花；旧历史记录可能缺省） */
  optionalTips?: string[]
  /** 具体修改建议（严格遵守本题字数上限，接近上限时成对给出删补） */
  suggestions: string[]
  /** 结合参考答案（或给定材料）的对比点评 */
  referenceComparison: string
  /** 针对用户自设评分准则的逐条对照点评（无准则时为空） */
  rubricNotes: string[]
}

/** 存在 attempts.score_json 里的批改快照 */
export interface ShenlunGradeRecord {
  grade: ShenlunGrade
  model: string
  basis: ShenlunGradeBasis
  gradedAt: number
  questionNote?: string
}

/** 申论一次作答记录 */
export interface ShenlunAttempt {
  id: string
  sessionId: string
  qid: string
  paperId: string
  paper: string
  seq: number
  module: string
  category: string
  region: string | null
  year: number | null
  score: number | null
  wordLimit: number | null
  stemPreview: string
  answerText: string
  wordCount: number
  timeMs: number
  answeredAt: number
  grade: ShenlunGradeRecord | null
}

export interface ShenlunGradeResponse {
  record: ShenlunGradeRecord
  cached: boolean
  attempt: ShenlunAttempt
}

export interface ShenlunStatsModule {
  module: string
  attempts: number
  uniqueQuestions: number
  avgMs: number | null
  avgWords: number | null
  gradedCount: number
  /** 已批改作答的平均估算得分率（0–1）；无有效分值时为 null */
  avgScoreRate: number | null
}

export interface ShenlunStats {
  totalAttempts: number
  uniqueQuestions: number
  totalTimeMs: number
  avgMs: number | null
  avgWords: number | null
  gradedCount: number
  avgScoreRate: number | null
  byModule: ShenlunStatsModule[]
}

/** 申论收藏页第一层统计卡：按五大题型汇总的收藏题数、作答次数与最近作答时间 */
export interface ShenlunStarredCategoryStat {
  category: string
  count: number
}

export interface ShenlunStarredModuleStat {
  module: string
  count: number
  attempts: number
  lastAnsweredAt: number | null
  categories: ShenlunStarredCategoryStat[]
}

export interface ShenlunStarredPage {
  /** 全部收藏题数（不受当前筛选收窄） */
  totalAll: number
  /** 当前筛选条件下的收藏题数 */
  total: number
  byModule: ShenlunStarredModuleStat[]
  questions: ShenlunQuestionSummary[]
  /** 全部收藏题里出现过的筛选选项（不随筛选收窄，便于切换） */
  facets: {
    years: BankFacet<number>[]
    regions: BankFacet<string>[]
    tags: BankFacet<string>[]
  }
}
