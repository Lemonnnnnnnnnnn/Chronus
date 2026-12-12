import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUDIT_KEEP_QIDS, decideMaterial, materialAnchors, NOISE_GROUP_MIN, plainText, shouldRelabelToZiliao } from './material-noise'

// 用合成内容造输入，避免真实题目内容进仓库
const synth = (stem: string, analysis = '', options = '', material = '') => ({
  module: '常识判断',
  groupSize: NOISE_GROUP_MIN,
  qid: 'q1',
  stemHtml: stem,
  analysisHtml: analysis,
  optionsHtml: options,
  materialHtml: material,
})

test('资料分析永远不动，小组不动', () => {
  const q = synth('<p>某题干</p>', '', '', '<p>某材料正文很长很长</p>')
  assert.equal(decideMaterial({ ...q, module: '资料分析' }).keep, true)
  assert.equal(decideMaterial({ ...q, groupSize: NOISE_GROUP_MIN - 1 }).keep, true)
})

test('审计豁免清单优先于一切规则', () => {
  const q = synth('<p>某个普通题干</p>', '', '', '<p>某案例材料正文</p>')
  assert.equal(decideMaterial(q).keep, false)
  assert.equal(decideMaterial({ ...q, qid: AUDIT_KEEP_QIDS.values().next().value ?? '' }).keep, true)
})

test('常识：有依赖说法或出现材料专名的保留', () => {
  const m = '<p>2018年6月，某市水利局局长张某带队抢险。市水利局统筹调度，圆满完成任务。</p>'
  // 真案例题：题干直接说案例中
  assert.equal(
    decideMaterial(synth('<p>案例中张某采取的做法属于：</p>', '', '', m)).keep,
    true,
  )
  // 题干不提案例，但提到材料里的专名
  assert.equal(
    decideMaterial(synth('<p>市政府对市水利局的授权属于：</p>', '', '', m)).keep,
    true,
  )
  // 解析里引用材料
  assert.equal(
    decideMaterial(synth('<p>下列说法正确的是：</p>', '<p>由材料可知，调度属于协调职能。</p>', '', m)).keep,
    true,
  )
})

test('常识：无依赖迹象的散题摘除', () => {
  const m = '<p>2018年6月，某市水利局局长张某带队抢险救灾。</p>'
  assert.equal(decideMaterial(synth('<p>下列说法正确的是：</p>', '', '<p>选项甲</p><p>选项乙</p>', m)).keep, false)
})

test('言语：短题干保留，长题干与逻辑填空摘除', () => {
  const m = `<p>${'甲'.repeat(200)}</p>`
  assert.equal(
    decideMaterial({ ...synth('<p>填入文中画横线处最恰当的是：</p>', '', '', m), module: '言语理解与表达' }).keep,
    true,
  )
  // 文章阅读的句中填空：短题干带空，但引用文章结构
  assert.equal(
    decideMaterial({ ...synth('<p>根据文意，第一段划线处指的是        。</p>', '', '', m), module: '言语理解与表达' }).keep,
    true,
  )
  // 逻辑填空：短题干带空，无文章引用
  assert.equal(
    decideMaterial({ ...synth('<p>把成语填到        处最恰当：</p>', '', '', m), module: '言语理解与表达' }).keep,
    false,
  )
  // 片段阅读：文段内联在题干里，自含
  assert.equal(
    decideMaterial({ ...synth(`<p>${'乙'.repeat(150)}。这段文字意在说明：</p>`, '', '', m), module: '言语理解与表达' }).keep,
    false,
  )
})

test('言语：资料型材料组里粘进来的独立常识题摘除，真读者保留', () => {
  const data = '<p>请阅读以下资料，回答第46至50题。资料1：2017年中国对美国主要进出口商品（亿美元）</p>'
  // 粘进资料组的独立常识题：与材料零重合 → 摘
  assert.equal(
    decideMaterial({ ...synth('<p>关于抗日战争，下列认识不正确的是（ ）。</p>', '', '', data), module: '言语理解与表达' }).keep,
    false,
  )
  // 真读者：题干引用了材料里的实体 → 保留
  assert.equal(
    decideMaterial({ ...synth('<p>2017年中国对美国服务贸易年度顺差扩大了（ ）倍。</p>', '', '', data), module: '言语理解与表达' }).keep,
    true,
  )
  // 题干主动提到资料 → 保留（fail-safe）
  assert.equal(
    decideMaterial({ ...synth('<p>能够从上述资料中推出的是：</p>', '', '', data), module: '言语理解与表达' }).keep,
    true,
  )
})

test('言语：资料组的年份不算实体重合', () => {
  const data = '<p>请阅读以下资料，回答第46至50题。资料1：2017年中国对美国主要进出口商品（亿美元）</p>'
  // 纯年份窗口不算实体重合：「2017年10月」这种资料题年份到处都是
  const q = synth('<p>某法自2017年10月1日起施行。根据该法有关规定，下列做法正确的是：</p>', '', '', data)
  assert.equal(decideMaterial({ ...q, module: '言语理解与表达' }).keep, false)
})

test('言语：文章（非资料型）材料的组不受资料规则影响', () => {
  const prose = `<p>${'丙'.repeat(200)}</p>`
  assert.equal(
    decideMaterial({ ...synth('<p>填入文中画横线处最恰当的是：</p>', '', '', prose), module: '言语理解与表达' }).keep,
    true,
  )
})

test('改标：资料型材料的真读者改标为资料分析，误判源排除', () => {
  const data = '<p>请阅读以下资料，回答第46至50题。资料1：2017年中国对美国主要进出口商品（亿美元）</p>'
  // 题干引用材料实体 → 改标
  assert.equal(
    shouldRelabelToZiliao({ module: '言语理解与表达', stemHtml: '<p>2017年中国对美国服务贸易年度顺差扩大了（ ）倍。</p>', materialHtml: data }),
    true,
  )
  // 题干提「上述资料」 → 改标
  assert.equal(
    shouldRelabelToZiliao({ module: '数量关系', stemHtml: '<p>能够从上述资料中推出的是：</p>', materialHtml: data }),
    true,
  )
  // 已是资料分析 → 不改
  assert.equal(
    shouldRelabelToZiliao({ module: '资料分析', stemHtml: '<p>2017年中国对美国服务贸易年度顺差扩大了（ ）倍。</p>', materialHtml: data }),
    false,
  )
  // 非资料型材料 → 不改
  assert.equal(
    shouldRelabelToZiliao({ module: '言语理解与表达', stemHtml: '<p>填入文中画横线处最恰当的是：</p>', materialHtml: `<p>${'丁'.repeat(200)}</p>` }),
    false,
  )
  // 「材料袋」生活用语 + 无实体重合 → 不改
  assert.equal(
    shouldRelabelToZiliao({ module: '数量关系', stemHtml: '<p>甲参加团建做手工风车，要将材料袋中的七个头像贴在圆点处。</p>', materialHtml: data }),
    false,
  )
})

test('锚点提取：人名、机构名（含去首字变体）、书名号', () => {
  const anchors = materialAnchors('<p>面前，市水利局局长黄某依据《某市防汛条例》组织抢险。</p>')
  assert.ok(anchors.includes('黄某'))
  assert.ok(anchors.includes('市水利局'))
  assert.ok(anchors.includes('水利局'))
  assert.ok(anchors.some((a) => a.startsWith('《') && a.endsWith('》')))
})

test('plainText 折叠不换行空格，供空位检测', () => {
  assert.equal(plainText('<p>指的是\u00a0\u00a0\u00a0\u00a0。</p>'), '指的是    。')
})

test('自含题摘除：题干自带完整文段且与材料无关，小组也摘', () => {
  const m = `<p>${'辰'.repeat(300)}</p>`
  // 片段阅读：内联文段 + 设问；材料是另一篇文章，零重合
  const q = synth('<p>春天到了，公园里的花都开了。孩子们在草地上奔跑嬉戏。这段话的主要含义是：</p>', '', '<p>选项甲</p>', m)
  assert.equal(decideMaterial({ ...q, module: '言语理解与表达', groupSize: 2 }).reason, '自含题摘除')
  // 同样的题挂在大组里（原「言语短题干保留」区）也摘
  assert.equal(decideMaterial({ ...q, module: '言语理解与表达', groupSize: NOISE_GROUP_MIN + 7 }).keep, false)
  // 常识/数量的内联长题干散题同样摘
  assert.equal(decideMaterial({ ...q, module: '常识判断', groupSize: 3 }).keep, false)
})

test('自含题摘除的保留例外：重合、依赖词、专名、设问短题干', () => {
  const m = '<p>某市为治理交通拥堵出台了限行方案，研究中心主任王某介绍了政策评估过程。</p>'
  // 真读者：题干引用材料原文（四字窗口重合），自含判定被重合拦住，走言语分支保留
  assert.equal(
    decideMaterial({ ...synth('<p>某市治理交通拥堵的方案依据是：</p>', '', '', m), module: '言语理解与表达', groupSize: NOISE_GROUP_MIN }).keep,
    true,
  )
  // 常识真读者：题干说「案例中」 → 依赖词保留
  assert.equal(
    decideMaterial(synth('<p>案例中某市治理交通拥堵的做法属于哪类政策？</p>', '', '', m)).keep,
    true,
  )
  // 题干含依赖说法：文意/材料中 → 保留
  assert.equal(
    decideMaterial(synth('<p>春天到了，公园里的花都开了。这段文字意在说明：</p>', '', '', m)).keep,
    true,
  )
  // 选项出现材料专名 → 保留
  assert.equal(
    decideMaterial(synth('<p>春天到了，公园里的花都开了。上述做法的主要推动者是：</p>', '', '<p>研究中心主任王某</p>', m)).keep,
    true,
  )
  // 短设问（文段在材料里的真文章阅读）不触发自含判定，走原有分支
  assert.equal(
    decideMaterial({ ...synth('<p>文中第三段运用的说明方法是：</p>', '', '', `<p>${'巳'.repeat(300)}</p>`), module: '言语理解与表达', groupSize: NOISE_GROUP_MIN }).keep,
    true,
  )
  // 资料分析带内联长题干也不动
  assert.equal(
    decideMaterial({ ...synth('<p>春天到了，公园里的花都开了。孩子们在草地上奔跑嬉戏。这段话的主要含义是：</p>', '', '', m), module: '资料分析', groupSize: 1 }).reason,
    '资料分析不动',
  )
})
