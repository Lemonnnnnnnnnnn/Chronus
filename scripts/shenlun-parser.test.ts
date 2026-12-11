import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyQuestion, extractScore, extractWordLimit, markdownToHtml, parseShenlunPaper } from './shenlun-parser'

const SAMPLE_PAPER = `---
考试: "测试考"
地区: "测试省"
年份: 2025
科目: "申论"
卷型: "通用卷"
---

# 2025年测试省申论（通用卷）

> 候选采集稿。测试提示行应被忽略。

## 给定材料

### 材料 1

甲村推进乡村治理改革，建立了网格议事机制。

![统计图](图片/chart.png)

### 材料 2

乙市打造公共文化空间，提升居民幸福感。

## 题目

### 第 1 题

**请根据给定资料1，概括甲村治理的主要做法。（15分）**

关联材料：材料 1

作答要求：全面准确，条理清晰，不超过200字。

<details><summary>第 1 题 · 答案与解析</summary>

**参考答案（测试参考）**

**参考答案一**

1. 建立网格议事机制。

**参考答案说明**：紧扣材料提炼动词短语。

![](图片/logic-1.png)

**参考答案二**

一、健全基层议事平台。

**解析**

**考点**：概括措施类

**来源**：2025年测试省申论

> 粉笔申论页面对本题只提供「解析视频」入口，该入口是会员推广位，页面无视频地址与文字解析。

</details>

### 第 2 题

**假如你是工作人员，请结合给定资料2，拟写一份社区文化节倡议书。（25分）**

关联材料：材料 2

作答要求：
（1）内容充实；
（2）格式规范，字数400-500字。

<details><summary>第 2 题 · 答案与解析</summary>

**参考答案（测试参考）**

关于举办社区文化节的倡议书

各位居民：共同参与文化建设。

**解析**

**考点**：宣传类

</details>

### 第 3 题

**结合全部给定资料，自拟题目，写一篇文章。（40分）**

关联材料：材料 1、材料 2

作答要求：立意明确，联系实际，不少于1000字。

<details><summary>第 3 题 · 答案与解析</summary>

**参考答案（测试参考）**

**共建美好家园**

文章正文示例段落。

**文章分析**

开篇点题，主体分三层论证。

</details>
`

test('parseShenlunPaper 准确解析试卷元信息、材料、题目与参考答案/解析分离', () => {
  const parsed = parseShenlunPaper(SAMPLE_PAPER, {
    relPath: '省考/测试省/2025/申论-通用卷.md',
    resolveImage: (src) => `/img/shenlun/${src.split('/').pop()}`,
  })

  assert.equal(parsed.region, '测试省')
  assert.equal(parsed.year, 2025)
  assert.equal(parsed.paperType, '通用卷')
  assert.equal(parsed.paper, '2025年测试省申论（通用卷）')
  assert.equal(parsed.materials.length, 2)
  assert.equal(parsed.questions.length, 3)

  // 材料图片正确改写
  assert.equal(parsed.materials[0]!.hasImage, true)
  assert.match(parsed.materials[0]!.bodyHtml, /\/img\/shenlun\/chart\.png/)

  // 第 1 题：参考答案一/二保留在 refAnswerHtml，答案说明与逻辑图分离到 analysisHtml，推广提示被剥离
  const q1 = parsed.questions[0]!
  assert.equal(q1.module, '归纳概括')
  assert.equal(q1.category, '概括措施类')
  assert.equal(q1.inferredModule, false)
  assert.equal(q1.score, 15)
  assert.equal(q1.wordLimit, 200)
  assert.deepEqual(q1.materialRefs, [1])
  assert.deepEqual(q1.materialIds, [parsed.materials[0]!.id])
  assert.match(q1.refAnswerHtml, /参考答案一/)
  assert.match(q1.refAnswerHtml, /参考答案二/)
  assert.doesNotMatch(q1.refAnswerHtml, /参考答案说明/)
  assert.match(q1.analysisHtml, /参考答案说明/)
  assert.match(q1.analysisHtml, /logic-1\.png/)
  assert.doesNotMatch(q1.analysisHtml, /会员推广位/)

  // 第 2 题：宣传类 -> 贯彻执行，字数区间取上限 500
  const q2 = parsed.questions[1]!
  assert.equal(q2.module, '贯彻执行')
  assert.equal(q2.category, '宣传类')
  assert.equal(q2.score, 25)
  assert.equal(q2.wordLimit, 500)
  assert.match(q2.requirements, /格式规范/)

  // 第 3 题：缺考点时按规则兜底为文章写作，关联多则材料
  const q3 = parsed.questions[2]!
  assert.equal(q3.module, '文章写作')
  assert.equal(q3.inferredModule, true)
  assert.equal(q3.score, 40)
  assert.equal(q3.wordLimit, 1000)
  assert.deepEqual(q3.materialRefs, [1, 2])
  assert.equal(q3.materialIds.length, 2)
  assert.match(q3.analysisHtml, /文章分析/)
})

test('parseShenlunPaper 支持尾部独立「## 参考答案」回挂到对应题号', () => {
  const md = `# 测试卷

## 给定材料

### 材料 1

短材料。

## 题目

### 第 1 题

请谈谈对某句话的理解。（15分）

作答要求：不超过200字。

## 参考答案

<details><summary>第 1 题参考答案</summary>

参考理解要点。

**考点**：词句解释类

</details>
`
  const parsed = parseShenlunPaper(md, { relPath: '国考/2025/申论-地市级.md' })
  assert.equal(parsed.region, '国考')
  assert.equal(parsed.year, 2025)
  assert.equal(parsed.paperType, '地市级')
  assert.equal(parsed.questions.length, 1)
  assert.equal(parsed.questions[0]!.module, '综合分析')
  assert.equal(parsed.questions[0]!.category, '词句解释类')
  assert.match(parsed.questions[0]!.refAnswerHtml, /参考理解要点/)
})

test('classifyQuestion 覆盖五大题型精准映射与无考点兜底规则', () => {
  assert.equal(
    classifyQuestion({ rawCategory: '原因类 其他 事例描述', stemText: '', requirements: '', score: 15, wordLimit: 200 }).module,
    '归纳概括',
  )
  assert.equal(
    classifyQuestion({ rawCategory: '观点现象分析类', stemText: '', requirements: '', score: 20, wordLimit: 300 }).module,
    '综合分析',
  )
  assert.equal(
    classifyQuestion({ rawCategory: '提出对策类', stemText: '', requirements: '', score: 20, wordLimit: 300 }).module,
    '提出对策',
  )
  assert.equal(
    classifyQuestion({ rawCategory: '总结类', stemText: '', requirements: '', score: 25, wordLimit: 500 }).module,
    '贯彻执行',
  )
  assert.equal(
    classifyQuestion({ rawCategory: null, stemText: '针对材料中的问题提出改进建议', requirements: '可行有效', score: 20, wordLimit: 350 }).module,
    '提出对策',
  )
  assert.equal(
    classifyQuestion({ rawCategory: null, stemText: '请谈谈你对这句话的理解', requirements: '条理清晰', score: 15, wordLimit: 250 }).module,
    '综合分析',
  )
  assert.equal(
    classifyQuestion({ rawCategory: null, stemText: '请起草一份调研报告提纲', requirements: '格式正确', score: 25, wordLimit: 500 }).module,
    '贯彻执行',
  )
  assert.equal(
    classifyQuestion({ rawCategory: null, stemText: '联系实际写一篇文章', requirements: '自拟题目', score: 40, wordLimit: 1000 }).module,
    '文章写作',
  )
})

test('extractScore、extractWordLimit 与 markdownToHtml 处理常见变体与 XSS 转义', () => {
  assert.equal(extractScore('题干（20分）'), 20)
  assert.equal(extractScore('题干(15.5分)'), 15.5)
  assert.equal(extractWordLimit('字数800—1000字').limit, 1000)
  assert.equal(extractWordLimit('不超过350字').limit, 350)

  const rendered = markdownToHtml('含 <script>alert(1)</script> 与 **加粗**\n\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |')
  assert.doesNotMatch(rendered.html, /<script>/)
  assert.match(rendered.html, /&lt;script&gt;/)
  assert.match(rendered.html, /<strong>加粗<\/strong>/)
  assert.match(rendered.html, /<table>/)
})
