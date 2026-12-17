import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * 一次性补丁：修正行测题库中跨模块错标与错挂「幽灵材料」的题目。
 *
 * 背景：
 *   2018–2019 年部分选调生/综合测试卷不按行测五大模块分节，源库自动归类时
 *   出现批量串模块（例如思维能力测验中的数推、图推、数学运算、逻辑判断被标进
 *   言语理解与表达；基本素质测试中的常识/政治/判断题被标进言语或资料分析），
 *   另有少量题目被错挂了一张无关的 2008–2012 年统计图表或本卷末尾材料。
 *
 * 约定：
 *   - 仓库严禁出现任何题目内容，此表仅记录 qid 与目标分类动作。
 *   - 默认预览模式，不改数据库；加 `--apply` 才会落库并刷新版本与 manifest.json。
 *   - 改完后若需同步到其它设备，运行 `npm run bank:publish`。
 *
 * 用法：
 *   npx tsx scripts/patch-bank-taxonomy.ts                  # 预览将要修改的条目
 *   npx tsx scripts/patch-bank-taxonomy.ts --apply          # 就地落库并刷新版本
 *   npx tsx scripts/patch-bank-taxonomy.ts --apply --bank data/bank/xingce
 */

interface PatchItem {
  module?: string
  category?: string
  /** 摘除错挂的材料（清空 material / material_id、删 question_materials 并重算 has_image） */
  stripMaterial?: boolean
  /** 补挂同库已有材料（填回 material / material_id、写 question_materials 并重算 has_image） */
  attachMaterialId?: string
  /** 原材料已丢失、无法作答，标记 broken = 1 移出练习池 */
  markBroken?: boolean
}

const PATCHES: Record<string, PatchItem> = {
  // === 1. 2019 广东选调《思维能力测验》（原卷仅含数量关系 + 判断推理） ===
  // 误标言语 -> 判断推理 / 图形推理（7 题）
  '2261983': { module: '判断推理', category: '图形推理' },
  '2261990': { module: '判断推理', category: '图形推理' },
  '2261997': { module: '判断推理', category: '图形推理' },
  '2262011': { module: '判断推理', category: '图形推理' },
  '2262025': { module: '判断推理', category: '图形推理' },
  '2262029': { module: '判断推理', category: '图形推理' },
  '2262034': { module: '判断推理', category: '图形推理' },
  // 误标言语 -> 数量关系 / 数学运算（11 题，含数推）
  '2261988': { module: '数量关系', category: '数学运算' },
  '2261991': { module: '数量关系', category: '数学运算' },
  '2261992': { module: '数量关系', category: '数学运算' },
  '2261993': { module: '数量关系', category: '数学运算' },
  '2261996': { module: '数量关系', category: '数学运算' },
  '2261998': { module: '数量关系', category: '数学运算' },
  '2262002': { module: '数量关系', category: '数学运算' },
  '2262003': { module: '数量关系', category: '数学运算' },
  '2262007': { module: '数量关系', category: '数学运算' },
  '2262008': { module: '数量关系', category: '数学运算' },
  '2262010': { module: '数量关系', category: '数学运算' },
  // 误标言语 -> 判断推理 / 逻辑判断（11 题）
  '2262019': { module: '判断推理', category: '逻辑判断' },
  '2262026': { module: '判断推理', category: '逻辑判断' },
  '2262030': { module: '判断推理', category: '逻辑判断' },
  '2262031': { module: '判断推理', category: '逻辑判断' },
  '2262032': { module: '判断推理', category: '逻辑判断' },
  '2262040': { module: '判断推理', category: '逻辑判断' },
  '2262044': { module: '判断推理', category: '逻辑判断' },
  '2262045': { module: '判断推理', category: '逻辑判断' },
  '2262046': { module: '判断推理', category: '逻辑判断' },
  '2262051': { module: '判断推理', category: '逻辑判断' },
  '2262053': { module: '判断推理', category: '逻辑判断' },
  // 误标数量关系 -> 判断推理 / 逻辑判断（9 题）
  '2261984': { module: '判断推理', category: '逻辑判断' },
  '2261994': { module: '判断推理', category: '逻辑判断' },
  '2262009': { module: '判断推理', category: '逻辑判断' },
  '2262028': { module: '判断推理', category: '逻辑判断' },
  '2262035': { module: '判断推理', category: '逻辑判断' },
  '2262042': { module: '判断推理', category: '逻辑判断' },
  '2262049': { module: '判断推理', category: '逻辑判断' },
  '2262050': { module: '判断推理', category: '逻辑判断' },
  '2262056': { module: '判断推理', category: '逻辑判断' },
  // 误标资料分析且错挂无关图表 -> 判断推理 / 逻辑判断（2 题）
  '2261989': { module: '判断推理', category: '逻辑判断', stripMaterial: true },
  '2262039': { module: '判断推理', category: '逻辑判断', stripMaterial: true },
  // 误标政治理论 -> 判断推理 / 逻辑判断（1 题）
  '2262022': { module: '判断推理', category: '逻辑判断' },

  // === 2. 2019 河北定向选调《基本素质和能力测试》 ===
  // 误标数量关系 -> 常识判断（1 题）
  '2343329': { module: '常识判断', category: '经济常识' },
  // 误标言语 -> 政治理论 / 常识判断 / 判断推理（20 题）
  '2343330': { module: '政治理论', category: '新思想' },
  '2343337': { module: '政治理论', category: '新思想' },
  '2343338': { module: '常识判断', category: '科技常识' },
  '2343342': { module: '政治理论', category: '新思想' },
  '2343344': { module: '常识判断', category: '法律常识' },
  '2343346': { module: '常识判断', category: '法律常识' },
  '2343369': { module: '常识判断', category: '经济常识' },
  '2343371': { module: '政治理论', category: '新思想' },
  '2343388': { module: '政治理论', category: '毛中特' },
  '2343397': { module: '常识判断', category: '法律常识' },
  '2343403': { module: '常识判断', category: '人文常识' },
  '2343407': { module: '判断推理', category: '逻辑判断' },
  '2343408': { module: '政治理论', category: '新思想' },
  '2343410': { module: '常识判断', category: '科技常识' },
  '2343424': { module: '政治理论', category: '新思想' },
  '2343437': { module: '常识判断', category: '科技常识' },
  '2343443': { module: '常识判断', category: '人文常识' },
  '2343471': { module: '常识判断', category: '法律常识' },
  '2343476': { module: '常识判断', category: '地理国情' },
  '2343481': { module: '常识判断', category: '科技常识' },
  // 误标资料分析且错挂无关图表（9 题；其中 2 题题干自带统计数据，仅摘除错材料）
  '2343358': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2343374': { stripMaterial: true },
  '2343379': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2343395': { module: '常识判断', category: '法律常识', stripMaterial: true },
  '2343422': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2343426': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2343453': { stripMaterial: true },
  '2343466': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2343475': { module: '常识判断', category: '科技常识', stripMaterial: true },

  // === 3. 2019 广西定向选调生笔试 ===
  // 误标资料分析且错挂卷末材料（4 题）
  '2271285': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2271286': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2271287': { module: '政治理论', category: '时事政治', stripMaterial: true },
  '2271350': { module: '言语理解与表达', category: '片段阅读', stripMaterial: true },
  // 误标言语 -> 政治理论 / 常识判断 / 判断推理（14 题）
  '2271290': { module: '政治理论', category: '毛中特' },
  '2271298': { module: '常识判断', category: '地理国情' },
  '2271304': { module: '常识判断', category: '人文常识' },
  '2271314': { module: '常识判断', category: '人文常识' },
  '2271318': { module: '常识判断', category: '法律常识' },
  '2271319': { module: '常识判断', category: '法律常识' },
  '2271320': { module: '政治理论', category: '新思想' },
  '2271324': { module: '政治理论', category: '新思想' },
  '2271343': { module: '常识判断', category: '法律常识' },
  '2271348': { module: '判断推理', category: '逻辑判断' },
  '2271354': { module: '判断推理', category: '逻辑判断' },
  '2271363': { module: '常识判断', category: '人文常识' },
  '2271365': { module: '常识判断', category: '人文常识' },
  '2271366': { module: '常识判断', category: '人文常识' },
  // 误标常识/政治/判断 -> 言语理解与表达（10 题）
  '2271302': { module: '言语理解与表达', category: '语句表达' },
  '2271303': { module: '言语理解与表达', category: '语句表达' },
  '2271309': { module: '言语理解与表达', category: '逻辑填空' },
  '2271311': { module: '言语理解与表达', category: '逻辑填空' },
  '2271325': { module: '言语理解与表达', category: '片段阅读' },
  '2271326': { module: '言语理解与表达', category: '片段阅读' },
  '2271327': { module: '言语理解与表达', category: '片段阅读' },
  '2271352': { module: '言语理解与表达', category: '片段阅读' },
  '2271359': { module: '言语理解与表达', category: '片段阅读' },
  '2271360': { module: '言语理解与表达', category: '片段阅读' },

  // === 4. 2018 天津选调（判断题误标进言语） ===
  '2166125': { module: '政治理论', category: '马克思主义' },
  '2166126': { module: '常识判断', category: '法律常识' },
  '2166127': { module: '常识判断', category: '法律常识' },

  // === 5. 零星跨模块与幽灵材料坏题 ===
  // 无材料数学运算误标资料分析（3 题）
  '2776065': { module: '数量关系', category: '数学运算' },
  '4769864': { module: '数量关系', category: '数学运算' },
  '4769878': { module: '数量关系', category: '数学运算' },
  // 类比推理错挂幽灵图表并误标资料分析（1 题）
  '464887': { module: '判断推理', category: '类比推理', stripMaterial: true },
  // 原统计图表缺失、被错挂无关能源图表的资料分析题（6 题）：清空错材料并标 broken
  '2175': { stripMaterial: true, markBroken: true },
  '49475': { stripMaterial: true, markBroken: true },
  '250219': { stripMaterial: true, markBroken: true },
  '1689212': { stripMaterial: true, markBroken: true },
  '2042008': { stripMaterial: true, markBroken: true },
  '2379900': { stripMaterial: true, markBroken: true },

  // === 6. 判断推理内部错标与错挂同卷逻辑材料 ===
  // 图形推理误标 -> 类比推理（4 题，其中 2 题同步摘除错挂材料）
  '2136646': { module: '判断推理', category: '类比推理' },
  '2719360': { module: '判断推理', category: '类比推理', stripMaterial: true },
  '19181455': { module: '判断推理', category: '类比推理', stripMaterial: true },
  '10297112': { module: '判断推理', category: '类比推理' },
  // 图形推理误标 -> 逻辑判断（7 题）
  '2139584': { module: '判断推理', category: '逻辑判断' },
  '2274493': { module: '判断推理', category: '逻辑判断' },
  '2444754': { module: '判断推理', category: '逻辑判断' },
  '2453043': { module: '判断推理', category: '逻辑判断' },
  '5430364': { module: '判断推理', category: '逻辑判断' },
  '16070201': { module: '判断推理', category: '逻辑判断' },
  '14143246': { module: '判断推理', category: '逻辑判断' },
  // 逻辑判断误标 -> 类比推理（3 题，其中 1 题同步摘除错挂材料）
  '2033822': { module: '判断推理', category: '类比推理', stripMaterial: true },
  '2042716': { module: '判断推理', category: '类比推理' },
  '2184718': { module: '判断推理', category: '类比推理' },
  // 分类正确但错挂同卷逻辑材料（3 题）
  '2172468': { stripMaterial: true },
  '2050480': { stripMaterial: true },
  '2452767': { stripMaterial: true },

  // === 7. 2024 吉林省考同卷言语篇章材料错位 ===
  // 独立语用题错挂同卷篇章材料（1 题）
  '19181358': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  // 同卷篇章阅读小题漏挂对应材料（1 题）
  '19181431': { attachMaterialId: 'Mcd99a4182b12f9' },

  // === 8. 2022 北京市考常识「一料多题」材料多挂 ===
  // 同卷常识材料标注只覆盖 4 题，源库却把另 3 道独立常识题也挂到了它上面；
  // 属于该组的 4 题保留不动，这 3 题摘除材料（题目本身完好：不改分类、不标 broken）
  '4652189': { stripMaterial: true },
  '4652215': { stripMaterial: true },
  '4652220': { stripMaterial: true },

  // === 9. 全库数量关系带材料清零（133 题：31 题摘错挂材料 + 102 题真资料分析归位） ===
  // 数学运算/数推错挂同卷资料分析材料（31 题）
  '2137342': { stripMaterial: true },
  '2137390': { stripMaterial: true },
  '2187567': { stripMaterial: true },
  '2295301': { stripMaterial: true },
  '2295302': { stripMaterial: true },
  '2295313': { stripMaterial: true },
  '2295319': { stripMaterial: true },
  '2295336': { stripMaterial: true },
  '2395223': { stripMaterial: true },
  '2395227': { stripMaterial: true },
  '2395229': { stripMaterial: true },
  '2452913': { stripMaterial: true },
  '2452915': { stripMaterial: true },
  '2452921': { stripMaterial: true },
  '2452936': { stripMaterial: true },
  '2452938': { stripMaterial: true },
  '2452943': { stripMaterial: true },
  '2453070': { stripMaterial: true },
  '2453092': { stripMaterial: true },
  '2731334': { stripMaterial: true },
  '2731346': { stripMaterial: true },
  '2732722': { stripMaterial: true },
  '2732724': { stripMaterial: true },
  '2732726': { stripMaterial: true },
  '2732730': { stripMaterial: true },
  '2732731': { stripMaterial: true },
  '4651969': { stripMaterial: true },
  '4652012': { stripMaterial: true },
  '5423799': { stripMaterial: true },
  '11226595': { stripMaterial: true },
  '11226607': { stripMaterial: true },
  // 上海/吉林卷数理能力中的资料分析题误标数量关系 -> 资料分析（102 题，保留材料）
  '2137404': { module: '资料分析', category: '综合' },
  '2137408': { module: '资料分析', category: '综合' },
  '2137410': { module: '资料分析', category: '综合' },
  '2137414': { module: '资料分析', category: '增长' },
  '2137442': { module: '资料分析', category: '增长' },
  '2137446': { module: '资料分析', category: '综合' },
  '2137458': { module: '资料分析', category: '综合' },
  '2137468': { module: '资料分析', category: '增长' },
  '2137472': { module: '资料分析', category: '综合' },
  '2137496': { module: '资料分析', category: '平均数' },
  '2137500': { module: '资料分析', category: '倍数' },
  '2137506': { module: '资料分析', category: '综合' },
  '2137510': { module: '资料分析', category: '比重' },
  '2137512': { module: '资料分析', category: '综合' },
  '2188098': { module: '资料分析', category: '增长' },
  '2188099': { module: '资料分析', category: '综合' },
  '2188100': { module: '资料分析', category: '平均数' },
  '2188102': { module: '资料分析', category: '综合' },
  '2295353': { module: '资料分析', category: '增长' },
  '2295354': { module: '资料分析', category: '综合' },
  '2295356': { module: '资料分析', category: '综合' },
  '2295358': { module: '资料分析', category: '比重' },
  '2295361': { module: '资料分析', category: '综合' },
  '2295387': { module: '资料分析', category: '综合' },
  '2295391': { module: '资料分析', category: '平均数' },
  '2295397': { module: '资料分析', category: '平均数' },
  '2295403': { module: '资料分析', category: '综合' },
  '2376736': { module: '资料分析', category: '综合' },
  '2376749': { module: '资料分析', category: '综合' },
  '2376757': { module: '资料分析', category: '综合' },
  '2395235': { module: '资料分析', category: '综合' },
  '2395236': { module: '资料分析', category: '综合' },
  '2395238': { module: '资料分析', category: '增长' },
  '2452954': { module: '资料分析', category: '综合' },
  '2452957': { module: '资料分析', category: '平均数' },
  '2452962': { module: '资料分析', category: '比重' },
  '2452985': { module: '资料分析', category: '倍数' },
  '2452986': { module: '资料分析', category: '综合' },
  '2452987': { module: '资料分析', category: '综合' },
  '2452989': { module: '资料分析', category: '比重' },
  '2452992': { module: '资料分析', category: '倍数' },
  '2453000': { module: '资料分析', category: '综合' },
  '2731481': { module: '资料分析', category: '倍数' },
  '2731516': { module: '资料分析', category: '综合' },
  '2731518': { module: '资料分析', category: '增长' },
  '2731530': { module: '资料分析', category: '综合' },
  '2731602': { module: '资料分析', category: '综合' },
  '2731611': { module: '资料分析', category: '综合' },
  '2731621': { module: '资料分析', category: '综合' },
  '2732735': { module: '资料分析', category: '综合' },
  '2732736': { module: '资料分析', category: '增长' },
  '2732738': { module: '资料分析', category: '综合' },
  '4651977': { module: '资料分析', category: '综合' },
  '4651985': { module: '资料分析', category: '比重' },
  '4651993': { module: '资料分析', category: '平均数' },
  '4651996': { module: '资料分析', category: '增长' },
  '4651999': { module: '资料分析', category: '综合' },
  '4652007': { module: '资料分析', category: '综合' },
  '4652010': { module: '资料分析', category: '平均数' },
  '4652011': { module: '资料分析', category: '综合' },
  '4652014': { module: '资料分析', category: '综合' },
  '4652018': { module: '资料分析', category: '综合' },
  '5423830': { module: '资料分析', category: '增长' },
  '5423833': { module: '资料分析', category: '综合' },
  '5423836': { module: '资料分析', category: '综合' },
  '5423838': { module: '资料分析', category: '增长' },
  '5423857': { module: '资料分析', category: '比重' },
  '5423864': { module: '资料分析', category: '比重' },
  '5423868': { module: '资料分析', category: '比重' },
  '5423873': { module: '资料分析', category: '综合' },
  '5658280': { module: '资料分析', category: '增长' },
  '5658295': { module: '资料分析', category: '综合' },
  '5676443': { module: '资料分析', category: '增长' },
  '5676448': { module: '资料分析', category: '综合' },
  '5676456': { module: '资料分析', category: '综合' },
  '5676473': { module: '资料分析', category: '综合' },
  '5676476': { module: '资料分析', category: '倍数' },
  '5676479': { module: '资料分析', category: '增长' },
  '5676484': { module: '资料分析', category: '综合' },
  '5692301': { module: '资料分析', category: '综合' },
  '5692302': { module: '资料分析', category: '综合' },
  '5692303': { module: '资料分析', category: '综合' },
  '5692305': { module: '资料分析', category: '综合' },
  '5692309': { module: '资料分析', category: '比重' },
  '5692310': { module: '资料分析', category: '综合' },
  '5692312': { module: '资料分析', category: '综合' },
  '5703433': { module: '资料分析', category: '倍数' },
  '5703437': { module: '资料分析', category: '平均数' },
  '5703441': { module: '资料分析', category: '综合' },
  '5703446': { module: '资料分析', category: '综合' },
  '11226619': { module: '资料分析', category: '平均数' },
  '11226621': { module: '资料分析', category: '综合' },
  '11226622': { module: '资料分析', category: '比重' },
  '11226623': { module: '资料分析', category: '比重' },
  '12118309': { module: '资料分析', category: '综合' },
  '12118333': { module: '资料分析', category: '综合' },
  '12118336': { module: '资料分析', category: '综合' },
  '12118343': { module: '资料分析', category: '增长' },
  '16540247': { module: '资料分析', category: '增长' },
  '16540248': { module: '资料分析', category: '综合' },
  '16540249': { module: '资料分析', category: '综合' },
  '16540254': { module: '资料分析', category: '综合' },

  // === 10. 资料分析中误标的纯数学运算且错挂统计材料（11 题） ===
  '1752502': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '1797434': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '2049638': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '4737645': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '4808272': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '5102410': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '5445878': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '5518365': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '5893530': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '11542802': { module: '数量关系', category: '数学运算', stripMaterial: true },
  '17467573': { module: '数量关系', category: '数学运算', stripMaterial: true },

  // === 11. 全库言语理解与表达错挂同卷篇章材料清零（61 题） ===
  // 片段阅读组内独立单题/语用题/逻辑题错挂材料（39 题）
  '2042824': { stripMaterial: true },
  '2050186': { stripMaterial: true },
  '2137248': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2137276': { stripMaterial: true },
  '2137294': { stripMaterial: true },
  '2166005': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2166008': { stripMaterial: true },
  '2172731': { stripMaterial: true },
  '2187444': { stripMaterial: true },
  '2187451': { stripMaterial: true },
  '2262719': { module: '判断推理', category: '逻辑判断', stripMaterial: true },
  '2262725': { stripMaterial: true },
  '2295278': { stripMaterial: true },
  '2367913': { stripMaterial: true },
  '2376650': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2376667': { stripMaterial: true },
  '2388270': { stripMaterial: true },
  '2395193': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2395194': { stripMaterial: true },
  '2453014': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2453021': { stripMaterial: true },
  '2732692': { stripMaterial: true },
  '4651508': { stripMaterial: true },
  '4651928': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '4678603': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '5658550': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '5658571': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '5833542': { stripMaterial: true },
  '5919287': { stripMaterial: true },
  '5919295': { stripMaterial: true },
  '5919296': { stripMaterial: true },
  '11226562': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '12100969': { stripMaterial: true },
  '12100975': { stripMaterial: true },
  '12100985': { stripMaterial: true },
  '12882009': { stripMaterial: true },
  '13504549': { stripMaterial: true },
  '13504558': { stripMaterial: true },
  '19452375': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  // 语句表达独立病句/成语/修辞/排序题错挂材料（16 题）
  '1758804': { stripMaterial: true },
  '2166001': { stripMaterial: true },
  '2261512': { stripMaterial: true },
  '2261514': { stripMaterial: true },
  '2262715': { stripMaterial: true },
  '2295294': { stripMaterial: true },
  '2376647': { stripMaterial: true },
  '2668992': { stripMaterial: true },
  '4674872': { stripMaterial: true },
  '4695968': { stripMaterial: true },
  '4695979': { stripMaterial: true },
  '5423768': { stripMaterial: true },
  '5423793': { stripMaterial: true },
  '11226534': { stripMaterial: true },
  '11226544': { stripMaterial: true },
  '11226565': { stripMaterial: true },
  // 逻辑填空独立单题错挂材料（6 题）
  '2137244': { stripMaterial: true },
  '2137270': { module: '言语理解与表达', category: '语句表达', stripMaterial: true },
  '2261506': { stripMaterial: true },
  '2453063': { stripMaterial: true },
  '11226560': { stripMaterial: true },
  '13504622': { stripMaterial: true },

  // === 12. 全库常识判断/政治理论独立单题错挂同卷综合材料清零（49 题） ===
  '1805088': { stripMaterial: true },
  '2137176': { stripMaterial: true },
  '2295400': { stripMaterial: true },
  '2295408': { stripMaterial: true },
  '2295591': { stripMaterial: true },
  '2395243': { stripMaterial: true },
  '2452896': { stripMaterial: true },
  '2452902': { stripMaterial: true },
  '2452906': { stripMaterial: true },
  '2452919': { stripMaterial: true },
  '2452942': { stripMaterial: true },
  '2452948': { stripMaterial: true },
  '2453081': { stripMaterial: true },
  '2453104': { stripMaterial: true },
  '2453106': { stripMaterial: true },
  '2453112': { stripMaterial: true },
  '2453114': { stripMaterial: true },
  '2453116': { stripMaterial: true },
  '2453122': { stripMaterial: true },
  '2453128': { stripMaterial: true },
  '2453269': { stripMaterial: true },
  '2731393': { stripMaterial: true },
  '2731398': { stripMaterial: true },
  '2741931': { stripMaterial: true },
  '2741932': { stripMaterial: true },
  '2741935': { stripMaterial: true },
  '2741936': { stripMaterial: true },
  '2741937': { stripMaterial: true },
  '2741939': { stripMaterial: true },
  '2741940': { stripMaterial: true },
  '2741941': { stripMaterial: true },
  '2741942': { stripMaterial: true },
  '2742099': { stripMaterial: true },
  '2742104': { stripMaterial: true },
  '2742105': { stripMaterial: true },
  '2742129': { stripMaterial: true },
  '2742360': { stripMaterial: true },
  '2742361': { stripMaterial: true },
  '2742362': { stripMaterial: true },
  '2742363': { stripMaterial: true },
  '4651951': { stripMaterial: true },
  '4651965': { stripMaterial: true },
  '4651966': { stripMaterial: true },
  '5672722': { stripMaterial: true },
  '5679942': { stripMaterial: true },
  '5679961': { stripMaterial: true },
  '5703694': { stripMaterial: true },
  '19452514': { stripMaterial: true },
  '19452517': { stripMaterial: true },
}

interface Args {
  bank: string
  apply: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--bank')
  return {
    bank: i >= 0 ? argv[i + 1] : path.resolve('data', 'bank', 'xingce'),
    apply: argv.includes('--apply'),
  }
}

interface QuestionRow {
  qid: string
  module: string
  category: string
  kadian: string | null
  material: string | null
  material_id: string | null
  stem: string
  options: string
  analysis: string | null
  has_image: number
  broken: number
}

/** 写入撞上运行中应用的只读连接会 busy，稍等重试（同 patch-bank-callouts） */
function runWithRetry(fn: () => void): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fn()
      return
    } catch (err) {
      if (attempt >= 5) throw err
      console.warn(`第 ${attempt} 次写入被占用，1 秒后重试`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    }
  }
}

function main() {
  const { bank, apply } = parseArgs()
  const dbPath = path.join(bank, 'xingce.db')
  const started = Date.now()
  const db = new DatabaseSync(dbPath, { readOnly: !apply })

  const qids = Object.keys(PATCHES)
  const select = db.prepare(
    'SELECT qid, module, category, kadian, material, material_id, stem, options, analysis, has_image, broken FROM questions WHERE qid = ?',
  )
  const selectMat = db.prepare('SELECT body FROM materials WHERE mid = ?')

  const plan: Array<{
    row: QuestionRow
    patch: PatchItem
    nextModule: string
    nextCategory: string
    nextKadian: string | null
    nextBroken: number
    clearMat: boolean
    attachMat: { mid: string; body: string } | null
  }> = []
  const missing: string[] = []
  const unchanged: string[] = []

  for (const qid of qids) {
    const row = select.get(qid) as QuestionRow | undefined
    if (!row) {
      missing.push(qid)
      continue
    }
    const patch = PATCHES[qid]
    const nextModule = patch.module ?? row.module
    const nextCategory = patch.category ?? row.category
    // 若 kadian 只是旧 category 的镜像且本次改了 category，一并同步避免残留旧类目
    const nextKadian =
      nextCategory !== row.category && row.kadian === row.category ? nextCategory : row.kadian
    const nextBroken = patch.markBroken ? 1 : row.broken
    const clearMat = Boolean(patch.stripMaterial && (row.material || row.material_id))
    let attachMat: { mid: string; body: string } | null = null
    if (patch.attachMaterialId && (row.material_id !== patch.attachMaterialId || !row.material)) {
      const m = selectMat.get(patch.attachMaterialId) as { body?: string } | undefined
      if (!m?.body) {
        throw new Error(`补挂材料失败：materials 表不存在 ${patch.attachMaterialId}（qid=${qid}）`)
      }
      attachMat = { mid: patch.attachMaterialId, body: m.body }
    }
    const changed =
      nextModule !== row.module ||
      nextCategory !== row.category ||
      nextBroken !== row.broken ||
      clearMat ||
      attachMat !== null
    if (!changed) {
      unchanged.push(qid)
      continue
    }
    plan.push({ row, patch, nextModule, nextCategory, nextKadian, nextBroken, clearMat, attachMat })
  }

  // 按「旧模块 → 新模块」汇总
  const transitions = new Map<string, number>()
  let stripCount = 0
  let attachCount = 0
  let brokenCount = 0
  for (const p of plan) {
    const key =
      p.nextModule !== p.row.module || p.nextCategory !== p.row.category
        ? `${p.row.module}/${p.row.category} → ${p.nextModule}/${p.nextCategory}`
        : p.attachMat
          ? `${p.row.module}/${p.row.category}（补挂材料）`
          : `${p.row.module}/${p.row.category}（仅清材料/标缺图）`
    transitions.set(key, (transitions.get(key) ?? 0) + 1)
    if (p.clearMat) stripCount++
    if (p.attachMat) attachCount++
    if (p.nextBroken !== p.row.broken) brokenCount++
  }

  console.log(`${apply ? '准备写入' : '预览'}：补丁总数 ${qids.length}，待变更 ${plan.length}，已一致 ${unchanged.length}，库中缺失 ${missing.length}`)
  console.log(`  其中摘除错挂材料 ${stripCount} 题，补挂材料 ${attachCount} 题，标记 broken ${brokenCount} 题`)
  for (const [k, n] of [...transitions.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(3)} 题 | ${k}`)
  }
  if (missing.length) console.warn('库中缺失的 qid:', missing.join(', '))

  if (!apply) {
    db.close()
    console.log('\n预览完成，未修改数据库。确认无误后加 --apply 执行。')
    return
  }

  if (plan.length === 0) {
    db.close()
    console.log('无需修改，退出。')
    return
  }

  const updateFull = db.prepare(
    'UPDATE questions SET module = ?, category = ?, kadian = ?, material = NULL, material_id = NULL, has_image = ?, broken = ? WHERE qid = ?',
  )
  const updateAttach = db.prepare(
    'UPDATE questions SET module = ?, category = ?, kadian = ?, material = ?, material_id = ?, has_image = ?, broken = ? WHERE qid = ?',
  )
  const updateTaxonomy = db.prepare(
    'UPDATE questions SET module = ?, category = ?, kadian = ?, broken = ? WHERE qid = ?',
  )
  const unlinkMat = db.prepare('DELETE FROM question_materials WHERE qid = ?')
  const linkMat = db.prepare('INSERT OR REPLACE INTO question_materials (qid, mid, seq) VALUES (?, ?, 0)')

  db.exec('BEGIN')
  try {
    for (const p of plan) {
      if (p.clearMat) {
        const hasImage = /<img\b/i.test(p.row.stem + (p.row.analysis ?? '') + p.row.options) ? 1 : 0
        runWithRetry(() => {
          updateFull.run(p.nextModule, p.nextCategory, p.nextKadian, hasImage, p.nextBroken, p.row.qid)
          unlinkMat.run(p.row.qid)
        })
      } else if (p.attachMat) {
        const hasImage = /<img\b/i.test(p.attachMat.body + p.row.stem + (p.row.analysis ?? '') + p.row.options) ? 1 : 0
        runWithRetry(() => {
          updateAttach.run(
            p.nextModule,
            p.nextCategory,
            p.nextKadian,
            p.attachMat!.body,
            p.attachMat!.mid,
            hasImage,
            p.nextBroken,
            p.row.qid,
          )
          linkMat.run(p.row.qid, p.attachMat!.mid)
        })
      } else {
        runWithRetry(() => {
          updateTaxonomy.run(p.nextModule, p.nextCategory, p.nextKadian, p.nextBroken, p.row.qid)
        })
      }
    }
    // 清理没有任何题目引用的孤儿材料行
    runWithRetry(() => {
      db.prepare('DELETE FROM materials WHERE mid NOT IN (SELECT DISTINCT mid FROM question_materials)').run()
    })
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  try {
    db.exec('VACUUM')
  } catch {
    console.warn('VACUUM 被占用跳过（不影响数据，下次导入会收缩）')
  }

  // 版本号 = 日期 + 内容指纹前 8 位，与 import-xingce / patch-bank-callouts 一致
  const digest = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
  const builtAt = new Date().toISOString()
  const version = `${builtAt.slice(0, 10).replace(/-/g, '.')}+${digest.slice(0, 8)}`
  runWithRetry(() => {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('version', version)
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('built_at', builtAt)
  })
  db.close()

  // 关闭连接后再算最终文件大小和 SHA-256 写入 manifest.json
  const manifestPath = path.join(bank, 'manifest.json')
  const dbBytes = statSync(dbPath).size
  if (existsSync(manifestPath)) {
    const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      questions: number
      images: { count: number; bytes: number }
    }
    const finalSha = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          subject: 'xingce',
          version,
          builtAt,
          questions: old.questions,
          db: { file: 'xingce.db', bytes: dbBytes, sha256: finalSha },
          images: old.images,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
  } else {
    console.warn('题库目录里没有 manifest.json，跳过刷新')
  }

  console.log(`\n已修复 ${plan.length} 题，新版本 ${version}，库 ${(dbBytes / 1048576).toFixed(1)} MB，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)
  console.log('其它设备要吃到这次修复，记得跑 npm run bank:publish 重新发布')
}

main()
