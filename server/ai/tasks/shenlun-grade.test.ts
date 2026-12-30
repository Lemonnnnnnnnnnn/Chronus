import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  SHENLUN_GRADE,
  ShenlunGradeSchema,
  buildShenlunContextText,
  rubricGuideForModule,
  type ShenlunGradeInput,
} from './shenlun-grade'

function sampleInput(overrides: Partial<ShenlunGradeInput> = {}): ShenlunGradeInput {
  return {
    paper: '示例试卷',
    module: '归纳概括',
    category: '概括措施类',
    score: 10,
    wordLimit: 250,
    wordLimitText: '不超过250字',
    stem: '请概括甲市推进公共服务优化的主要措施。',
    requirements: '全面准确，有条理，不超过250字。',
    materials: [{ title: '材料 1', text: '甲市建立跨部门联动机制，优化窗口审批流程。' }],
    bankRefAnswer: '1. 建立联动机制。\n参考答案二\n1. 优化审批流程。',
    bankAnalysis: '',
    userRefAnswers: [],
    materialOnly: false,
    rubrics: [],
    questionNote: '',
    answerText: '1. 建立跨部门联动机制，优化窗口审批流程。',
    wordCount: 225,
    ...overrides,
  }
}

describe('shenlun-grade v2 标尺与校验', () => {
  it('五大题型各自注入对应阅卷标尺', () => {
    assert.match(rubricGuideForModule('归纳概括', '概括措施类'), /措施\/做法类专属防误判/)
    assert.match(rubricGuideForModule('综合分析', '阐释类'), /逻辑闭环/)
    assert.match(rubricGuideForModule('提出对策', '单一对策'), /针对性与可行性/)
    assert.match(rubricGuideForModule('贯彻执行', '倡议书'), /格式按需给分/)
    assert.match(rubricGuideForModule('文章写作', '议论文'), /四档参考比例/)
  })

  it('接近字数上限与多份参考答案时自动带入预算守恒和平行示范提示', () => {
    const ctx = buildShenlunContextText(sampleInput({ wordCount: 240, wordLimit: 250 }))
    assert.match(ctx, /已接近上限.*成对说明删减\/压缩何处/)
    assert.match(ctx, /平行参考答案.*严禁取并集叠加扣分/)

    const overCtx = buildShenlunContextText(sampleInput({ wordCount: 268, wordLimit: 250 }))
    assert.match(overCtx, /已超字 18 字/)
  })

  it('Schema 允许高分卷 weaknesses/optionalTips/suggestions 为空数组', () => {
    const parsed = ShenlunGradeSchema.parse({
      scoreRange: '8.5–9.5 分（满分 10 分）',
      tier: '一类上',
      estimatedScore: '9分',
      overall: '要点全面准确，表达精炼。',
      strengths: ['核心要点无遗漏'],
      weaknesses: [],
      optionalTips: ['开头可酌情补简短总括词（不确定是否设采分点）'],
      suggestions: [],
      referenceComparison: '与参考答案核心层次高度一致。',
      rubricNotes: [],
    })
    assert.equal(parsed.estimatedScore, 9)
    assert.deepEqual(parsed.weaknesses, [])
    assert.equal(parsed.optionalTips.length, 1)
    assert.equal(SHENLUN_GRADE.version, 2)
  })
})
