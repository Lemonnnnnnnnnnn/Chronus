/**
 * 非资料分析的「整节粘材料」噪音治理。
 *
 * 源库里部分试卷（选调/事业单位的综合知识节、部分言语卷）会把一份材料挂到
 * 整节几十道题上，而真正读材料的只有个别案例题/文章阅读题。材料组大小呈现
 * 两种明显不同的分布：正常案例材料 1-6 题一组；粘整节的组 9 题起步、几十题
 * 常见。据此做判定，导入（import-xingce）和审计（audit-material-noise）共用：
 *
 *   - 组门槛：只有材料组 >= NOISE_GROUP_MIN 题才介入，小组一律不动。
 *   - 自含题摘除：题干自带完整文段（内联句号）、与材料零实体重合、题干无
 *     依赖说法、选项无材料专名的，无论组大小都摘——源库常把同卷另一篇
 *     文章/案例错挂到独立散题上（2025-12 上海/江苏多卷逐题审计验证），
 *     小组门槛管不到这类散题。解析里的依赖词不查：真题库 17 例全是误报
 *     （「材料可知/文段」指题干自己的文字，「上图」指解析配图）。
 *   - 语句判断题摘除：语病/歧义/修辞/用词判断题做的是选项句子本身，材料
 *     纯属错挂（2026-01 审计验证：吉林乙级文章阅读组里混着挂着同组文章的
 *     语病题、天津选调语病节粘着另一篇文章）。这类题无论组大小都摘，解析
 *     的依赖词要查——文章阅读的句中填空解析必提「文段」，是保留信号。
 *   - 言语：材料是一篇完整文章，组内混着「真读文章的题」和自带文段的胶水题。
 *     真读者的题干必然短（文段在材料里）、无填空空位；长题干是内联文段的
 *     片段阅读、带空是逻辑填空，两者都自含，材料是多余的。
 *   - 其他模块：题干/解析有「对材料」的依赖说法（材料中/案例中/表中……），
 *     或题干/选项出现材料里的专名（X某、机构名、《文件名》）→ 保留。
 *   - AUDIT_KEEP_QIDS：人工逐题审计后确认要保留的例外，只记 qid 不含内容。
 *
 * 所有判定 fail-safe：拿不准一律保留——宁留几处无关材料的噪音（即现状），
 * 不冒「摘掉真依赖的材料让题变盲答」的险。
 */

/** 材料组达到这个题数视为「整节粘材料」；正常案例组 1-6 题，9 题起步全是异常 */
export const NOISE_GROUP_MIN = 9

/** 言语题干短于这个长度视为「文段在材料里」的文章阅读；内联文段的片段阅读普遍更长 */
export const YANYU_SHORT_STEM = 120

/**
 * 语句判断式题干：判断的是选项句子本身的正误/歧义/修辞/用词，不读材料。
 * 故意不含「填入横线处最恰当的句子」这类填空设问——它们的空位可能在
 * 材料文章里，是真读者（保留信号靠解析的「文段」等措辞和实体重合）。
 */
export const SENTENCE_JUDGEMENT_STEM =
  /(语句表达(有误|无误)|语病|歧义|语气.*委婉|语意明确|表达最连贯|语序|结构与其他三句|主题思想不同于|标点符号|修辞|(拟人|比喻|夸张|排比|借代|对偶)|用词不当|用语(正确|得体)|(关联词语|引用诗文|古诗词|名言)(使用)?不?(恰当|正确))/

/**
 * 题干或解析里出现这些说法，说明这道题要对着材料/表格/公文才能做。
 * 兼作导入时「缺材料」救援判定的依据，因此是宽松超集：多保不误伤。
 * 「分析材料/材料可知/材料2」这类说法是逐题审计中发现的漏网引材料方式，
 * 已补入；裸的「材料」不入表——「建筑材料/原材料」会大量误保。
 */
export const MATERIAL_DEPENDS =
  /上述资料|上述材料|上述数据|所给资料|给定资料|从上述|从材料|根据材料|结合材料|材料中|资料中|根据表|结合表|表中所|表中数|该表|表格|图中|下图|上图|图所示|公文|定位|由表|数据来源|如资料|案例中|案列中|上述案例|本案例|该案例|这一案例|该市|该省|该县|该区|该单位|该公司|该校|该部门|该局|文中|本文|文意|文段|这几段文字|这段文字|根据上述|结合上述|由上述|所给数据|如下表|下表|上表|见表|分析材料|材料可知|材料表明|材料显示|材料中提到|材料\d|材料[一二三四五六七八九十]/

/**
 * 人工审计确认「规则会摘、但不能摘」的题目。只有 qid，不含任何题目内容。
 * 来源：2025-12 对现有题库 626 道待摘题的逐题审计。误摘模式集中在
 * 「材料里定义的概念被题干直接引用」（最多跑一次、四张清单、城市大脑、
 * 城市更新、班彦、垃圾分类措施等），这类语义引用没有稳定字面特征，
 * 靠这份清单兕底；练习中再撞到漏网之鱼，把 qid 加进来重导即可。
 */
export const AUDIT_KEEP_QIDS: ReadonlySet<string> = new Set([
  '2742124', // 垃圾分类「桶前值守」措施，指向材料所述举措
  '2731596', // 班彦感恩纪念日，材料里的班彦村故事
  '11348602', // 全面节约战略，答案出自《意见》原文
  '4652168', // 城市更新行动范围，答案出自材料引用的指导意见
  '4652173', // 城市更新「微空间」改造，材料语境
  '4652177', // 城市更新立法意义，材料语境
  '4652023', // 城市大脑关键功能，答案在材料里
  '4652024', // 城市大脑依托主体，解析引用材料第四段
  '2453142', // 「接诉即办」工作流程细节在材料里
  '11348576', // 市场准入改革意义，材料主题题
  '11348588', // 「意见强调的」服务业准入，指材料《意见》
  '11348591', // 市场准入负面清单新闻采编规定，材料内容
  '2295631', // 四张清单一张网，概念在材料里定义
  '2295632', // 行政权力清单，概念在材料里定义
  '2295633', // 最多跑一次改革经验，材料内容
  '2657331', // 选区推荐候选人名额，名额分配在材料里
])

const text = (v: unknown): string => (v == null ? '' : String(v))

/** HTML 转纯文本：剥标签、不换行空格折成普通空格（填空空位常由它们排出来） */
export function plainText(html: string): string {
  return text(html).replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' ')
}

/** 题干自带填空空位（连续空格/下划线）：通常为逻辑填空，文段在题干里，材料多余。例外见 decideMaterial */
function hasBlanks(stemPlain: string): boolean {
  return /(?: {3,}|_{2,}|\u3000{2,})/.test(stemPlain)
}

/** 引用文章结构的说法：短题干带空但有这些词，是「文章阅读的句中填空」而非逻辑填空 */
export const PASSAGE_WORDS = /(本文|该文|文中|文意|文段|文章|这几段文字|这段文字|原文|自然段|划线|画线)/

/** 判断题的选项就是这两个词（源库常把常识判断题标成言语，材料全属错挂） */
function isJudgeOptions(optionsHtml: string): boolean {
  // 审计侧传原始 JSON 列，导入侧传拼接 HTML，两种形态都认
  try {
    const parsed = JSON.parse(optionsHtml) as { html?: string }[]
    if (Array.isArray(parsed)) {
      const texts = parsed.map((o) => plainText(o?.html ?? '').trim())
      return texts.length === 2 && texts[0] === '正确' && texts[1] === '错误'
    }
  } catch {
    // 不是 JSON，走下面的拼接文本判定
  }
  return plainText(optionsHtml).replace(/\s+/g, '') === '正确错误'
}

/**
 * 逻辑填空的空位可见性：空位括号（（ ）里只有空白）或长空白段就在题干里。
 * 真题的空位常用不换行空格排（（NBSP×2）），plainText 折成普通空格后
 * hasBlanks 的 3+ 门槛够不到，这里单独认空位括号。
 */
function blankVisible(stemPlain: string): boolean {
  return hasBlanks(stemPlain) || /[（(]\s{0,8}[）)]/.test(stemPlain)
}

/** 资料型材料的特征：整段是数据表/多份资料，读它是在查数，不是读文章 */
const DATA_MATERIAL = /请阅读以下资料|阅读以下资料|根据以下资料|根据下列资料|资料\d|资料[一二三四五六七八九十]/

/** 题干提到资料/表格本身，说明它主动在读材料（无论材料是不是资料型） */
const MENTIONS_DATA = /(资料|材料|表格|图表|图中|表中|如表|见图)/

/**
 * 题干与材料正文有实体重合：题干里出现材料的连续四字片段，且窗口里至少两
 * 个汉字——「2017年」这种窗口只有 1 个汉字，资料题的年份到处都是，不算。
 * stride 取 2 是为了不错过奇偶对齐的片段。
 */
function stemMentionsMaterial(stemPlain: string, materialPlain: string): boolean {
  if (stemPlain.length < 4 || materialPlain.length < 40) return false
  for (let i = 0; i + 4 <= stemPlain.length; i += 2) {
    const w = stemPlain.slice(i, i + 4)
    if ((w.match(/[一-龥]/g) ?? []).length < 2) continue
    if (materialPlain.includes(w)) return true
  }
  return false
}

/** 资料型材料的特征：整段是数据表/多份资料，读它是在查数，不是读文章 */
export function isDataMaterial(materialHtml: string): boolean {
  return DATA_MATERIAL.test(plainText(materialHtml))
}

/** 资料分析外的超大材料组才是治理对象 */
export function isNoiseGroup(module: string, groupSize: number): boolean {
  return module !== '资料分析' && groupSize >= NOISE_GROUP_MIN
}

/**
 * 题干内联了一段可独立阅读的文段：去掉结尾设问句后仍有句号、且剩余部分
 * 足够长。真文章阅读的设问不含句内句号（文段在材料里），内联句号的题干
 * 说明文段就在题干里，材料多半是错挂的另一篇文章。
 */
export function hasInlinePassage(stemPlain: string): boolean {
  const body = stemPlain.replace(/。[^。]*$/, '')
  return (body.match(/。/g) ?? []).length >= 1 && body.length >= 15
}

/**
 * 非资料分析的题但读的是资料型材料（题干引资料/表格字样，或与材料实体重合）
 * ——源库对选调/事业单位卷不按行测五大模块分节，分类按题型格式猜的，
 * 数据题常被标成言语（题干带空位→「逻辑填空」）或数量。这类应改标为
 * 资料分析，练习范围才对得上。
 */
export function shouldRelabelToZiliao(input: { module: string; stemHtml: string; materialHtml: string }): boolean {
  const { module } = input
  if (module === '资料分析') return false
  const material = plainText(input.materialHtml)
  if (!isDataMaterial(material)) return false
  const stem = plainText(input.stemHtml)
  // 不收裸的「材料」字样：「材料袋」这种生活用语会误判
  if (/(资料|表格|图表|表中|根据材料|结合材料|材料中|材料可知)/.test(stem)) return true
  return stemMentionsMaterial(stem, material)
}

/**
 * 从材料正文提取「专名锚点」：人名（黄某）、机构名（市水利局）、文件名（《xx法》）。
 * 真案例题哪怕题干没说「案例中」，也几乎总会在题干/选项里提到案例里的专名；
 * 提不到的按噪音摘除。锚点宽松只造成多保留（噪音=现状），不会误摘。
 */
export function materialAnchors(materialHtml: string): string[] {
  const body = plainText(materialHtml)
  const anchors = new Set<string>()
  for (const m of body.matchAll(/[\u4e00-\u9fa5]某/g)) anchors.add(m[0])
  // 机构名：后缀向前抓连续汉字（标点截断），再补一个去掉首字的短变体，
  // 避免「面前，市水利局」被贪婪匹配成「面市水利局」
  const suffix = /(?:局|厅|府|委|公司|银行|集团|大学|学院|学校|医院|法院|检察院)/g
  for (const m of body.matchAll(suffix)) {
    const end = m.index ?? 0
    let run = ''
    for (let i = end - 1; i >= 0 && i >= end - 4; i--) {
      const c = body[i]
      if (!/[\u4e00-\u9fa5]/.test(c)) break
      run = c + run
    }
    if (run.length >= 2) anchors.add(run + m[0])
    if (run.length >= 3) anchors.add(run.slice(1) + m[0])
  }
  for (const m of body.matchAll(/《[^《》]{2,20}》/g)) anchors.add(m[0])
  return [...anchors].slice(0, 60)
}

export type MaterialKeepReason =
  | '资料分析不动'
  | '组不大不动'
  | '人工审计保留'
  | '自含题摘除'
  | '语句判断题摘除'
  | '言语短题干保留'
  | '资料组无关联摘除'
  | '有依赖说法'
  | '出现材料专名'
  | '言语长题干或带空'
  | '无依赖迹象摘除'

export interface MaterialKeepInput {
  module: string
  /** 言语各分类（语句表达/逻辑填空/片段阅读）有专门的语句判断题规则；不传则不介入 */
  category?: string
  /** 这道题挂的材料里最大的一组有多少题 */
  groupSize: number
  qid: string
  stemHtml: string
  analysisHtml: string
  /** 各选项正文拼在一起的 HTML */
  optionsHtml: string
  materialHtml: string
}

/** 判定这道题要不要保留材料。返回原因便于审计和导入报告。 */
export function decideMaterial(input: MaterialKeepInput): { keep: boolean; reason: MaterialKeepReason } {
  const { module, groupSize, qid } = input
  if (module === '资料分析') return { keep: true, reason: '资料分析不动' }
  if (AUDIT_KEEP_QIDS.has(qid)) return { keep: true, reason: '人工审计保留' }

  const stem = plainText(input.stemHtml)
  // 自含题摘除先于组门槛：错挂材料的散题挂在 1-8 题的小组里（正常案例组
  // 的区间），组门槛够不到；任一信号存疑就不摘，落回原有分支 fail-safe。
  if (hasInlinePassage(stem) && !MATERIAL_DEPENDS.test(stem)) {
    const material = plainText(input.materialHtml)
    const stemAndOptions = stem + plainText(input.optionsHtml)
    if (
      !stemMentionsMaterial(stemAndOptions, material) &&
      !materialAnchors(input.materialHtml).some((a) => stemAndOptions.includes(a))
    ) {
      return { keep: false, reason: '自含题摘除' }
    }
  }
  // 语句判断题摘除也先于组门槛：错挂多发生在文章阅读小组（吉林乙级组 5 题）
  // 和粘整节的语句表达节里。逻辑填空的两类自含形态分别判定：填词题的空位
  // 必须就在题干里、且题干不提横线/划线（提了空位可能在文章里，是句中填空，
  // 不能摘），判断题的选项就是正确/错误。语病判断题的解析也可能引用文段
  // 措辞，要一并查（同上 fail-safe）。
  const sentenceStem = SENTENCE_JUDGEMENT_STEM.test(stem)
  if (
    (input.category === '语句表达' && sentenceStem) ||
    (input.category === '逻辑填空' &&
      (blankVisible(stem) && !/(横线|划线|画线)/.test(stem) || isJudgeOptions(input.optionsHtml))) ||
    (input.category === '片段阅读' && sentenceStem)
  ) {
    const material = plainText(input.materialHtml)
    const analysis = plainText(input.analysisHtml)
    const stemAndOptions = stem + plainText(input.optionsHtml)
    const refersPassage =
      PASSAGE_WORDS.test(stem) ||
      PASSAGE_WORDS.test(analysis) ||
      MATERIAL_DEPENDS.test(stem) ||
      MATERIAL_DEPENDS.test(analysis)
    const anchored =
      stemMentionsMaterial(stemAndOptions, material) ||
      materialAnchors(input.materialHtml).some((a) => stemAndOptions.includes(a))
    if (!refersPassage && !anchored) return { keep: false, reason: '语句判断题摘除' }
  }
  if (!isNoiseGroup(module, groupSize)) return { keep: true, reason: '组不大不动' }
  if (module === '言语理解与表达') {
    const ref = PASSAGE_WORDS.test(stem)
    const material = plainText(input.materialHtml)
    // 资料型材料（数据表/多份资料）的组里常粘进独立的常识题：题干短、无空位、
    // 无文章引用，恰好落在下面的短题干保留里。资料组读的是数据不是文章，题干
    // 与材料有实体重合（含汉字的连续四字，如「美国对中国服务贸易」）才算真读
    // 者；零重合且不提资料/表格的当噪音摘除（广西 2019 定向选调组逐题验证）。
    if (DATA_MATERIAL.test(material) && !ref && !MENTIONS_DATA.test(stem)) {
      if (!stemMentionsMaterial(stem, material)) return { keep: false, reason: '资料组无关联摘除' }
    }
    // 文章阅读：文段在材料里，题干只剩设问，必然短；短题干带空但引用文章
    // 结构的（「根据文意…指的是 __」）是句中填空式阅读题，也要保
    if (stem.length >= YANYU_SHORT_STEM) return { keep: false, reason: '言语长题干或带空' }
    if (!hasBlanks(stem) || ref) return { keep: true, reason: '言语短题干保留' }
    return { keep: false, reason: '言语长题干或带空' }
  }

  const analysis = plainText(input.analysisHtml)
  if (MATERIAL_DEPENDS.test(stem) || MATERIAL_DEPENDS.test(analysis)) return { keep: true, reason: '有依赖说法' }
  const anchors = materialAnchors(input.materialHtml)
  const stemAndOptions = stem + plainText(input.optionsHtml)
  if (anchors.some((a) => stemAndOptions.includes(a))) return { keep: true, reason: '出现材料专名' }
  return { keep: false, reason: '无依赖迹象摘除' }
}
