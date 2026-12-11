import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUDIT_KEEP_QIDS, decideMaterial, materialAnchors, NOISE_GROUP_MIN, plainText } from './material-noise'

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
