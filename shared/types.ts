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
  /** 空 = 全部模块 */
  modules?: string[]
  /** 在模块范围内再按大类收窄 */
  categories?: string[]
  years?: number[]
  regions?: string[]
  preferUnseen: boolean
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
}

/** 提交之后返回的结果 */
export interface AttemptOutcome extends QuestionResult {
  attempt: AttemptView
  correct: boolean
  /** 本模块历史平均用时（毫秒），不足 3 次记录时为 null */
  moduleAvgMs: number | null
  session: Session
}

export interface CreateSessionBody {
  subject: Subject
  mode: SessionMode
  /** 不传的字段表示不限；preferUnseen 默认为 true */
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
  configured: boolean
  /** 已保存密钥的末四位，用来确认存的是哪一把 */
  hint: string | null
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
  /** 远端的版本和本地的不一样（或者本地还没装） */
  update: BankUpdate | null
}

export interface SyncStatus {
  configured: boolean
  /** 已保存令牌的末四位 */
  hint: string | null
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
