import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { Bank } from './bank'
import { listBook, questionStatus, setBookMark } from './book'
import { listAttempts } from './history'
import { createApp } from './index'
import { migrate } from './migrate'
import type { SecretStore } from './secrets'
import { listActiveSessions, listDoneSessions } from './sessionStore'
import {
  activeRubricsForModule,
  computeShenlunStats,
  countShenlunWords,
  createMaterialCategory,
  createRefAnswer,
  createRubric,
  createStudyMaterial,
  deleteMaterialCategory,
  deleteRefAnswer,
  deleteRubric,
  deleteStudyMaterial,
  getShenlunPaperDetail,
  getShenlunQuestionDetail,
  listMaterialCategories,
  listRefAnswers,
  listRubrics,
  listShenlunAttempts,
  listShenlunPapers,
  listShenlunQuestions,
  listStudyMaterials,
  renameMaterialCategory,
  shenlunBankInfo,
  submitShenlunAttempt,
  updateRefAnswer,
  updateRubric,
  updateStudyMaterial,
} from './shenlun'
import { computeStats } from './stats'
import { applyLines, pendingLines } from './sync/records'
import { allTags, setTags } from './tags'
import type { ShenlunGradeResponse, ShenlunStarredPage } from '../shared/types'

/** 在临时目录构造一个极小的申论只读题库（仅自编占位文本） */
function buildTempShenlunBank(dir: string): string {
  const file = path.join(dir, 'bank', 'shenlun', 'shenlun.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE papers (
      id TEXT PRIMARY KEY, paper TEXT NOT NULL, region TEXT NOT NULL,
      year INTEGER NOT NULL, paper_type TEXT NOT NULL, question_count INTEGER NOT NULL
    );
    CREATE TABLE materials (
      id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, seq INTEGER NOT NULL,
      title TEXT NOT NULL, body_html TEXT NOT NULL
    );
    CREATE TABLE questions (
      qid TEXT PRIMARY KEY, paper_id TEXT NOT NULL, seq INTEGER NOT NULL,
      module TEXT NOT NULL, category TEXT NOT NULL, stem_html TEXT NOT NULL,
      requirements TEXT NOT NULL, score REAL, word_limit INTEGER, word_limit_text TEXT,
      ref_answer_html TEXT NOT NULL, analysis_html TEXT NOT NULL, material_refs_json TEXT NOT NULL,
      region TEXT NOT NULL, year INTEGER NOT NULL, paper TEXT NOT NULL, paper_type TEXT NOT NULL,
      has_image INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE question_materials (
      qid TEXT NOT NULL, material_id TEXT NOT NULL, PRIMARY KEY (qid, material_id)
    );
  `)
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('subject', 'shenlun')
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('version', '2026.01.01+test0001')
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('built_at', '2026-01-01T00:00:00Z')

  db.prepare('INSERT INTO papers VALUES (?, ?, ?, ?, ?, ?)').run(
    'slp:p1',
    '2025年示例卷（A类）',
    '示例省',
    2025,
    'A类',
    3,
  )
  db.prepare('INSERT INTO materials VALUES (?, ?, ?, ?, ?)').run(
    'slm:p1:1',
    'slp:p1',
    1,
    '材料 1',
    '<p>示例材料一：社区推行便民驿站。</p>',
  )
  db.prepare('INSERT INTO materials VALUES (?, ?, ?, ?, ?)').run(
    'slm:p1:2',
    'slp:p1',
    2,
    '材料 2',
    '<p>示例材料二：数字平台改善办事效率。</p>',
  )

  const insQ = db.prepare(
    'INSERT INTO questions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
  )
  insQ.run(
    'slq:p1:1',
    'slp:p1',
    1,
    '归纳概括',
    '概括措施类',
    '<p>请概括示例材料一的主要做法。（15分）</p>',
    '全面准确，不超过200字。',
    15,
    200,
    '不超过200字',
    '<p>1. 建设便民驿站，就近提供服务。</p>',
    '<p>从材料中提炼高频动词。</p>',
    '[1]',
    '示例省',
    2025,
    '2025年示例卷（A类）',
    'A类',
  )
  insQ.run(
    'slq:p1:2',
    'slp:p1',
    2,
    '提出对策',
    '提出对策类',
    '<p>针对示例材料二的问题提出建议。（20分）</p>',
    '可行有效，不超过300字。',
    20,
    300,
    '不超过300字',
    '',
    '',
    '[2]',
    '示例省',
    2025,
    '2025年示例卷（A类）',
    'A类',
  )
  insQ.run(
    'slq:p1:3',
    'slp:p1',
    3,
    '文章写作',
    '文章写作题',
    '<p>结合全部材料写一篇文章。（40分）</p>',
    '自拟题目，1000字左右。',
    40,
    1000,
    '1000字左右',
    '<p>示例范文正文。</p>',
    '<p>文章结构分析。</p>',
    '[1,2]',
    '示例省',
    2025,
    '2025年示例卷（A类）',
    'A类',
  )
  db.prepare('INSERT INTO question_materials VALUES (?, ?)').run('slq:p1:1', 'slm:p1:1')
  db.prepare('INSERT INTO question_materials VALUES (?, ?)').run('slq:p1:2', 'slm:p1:2')
  db.prepare('INSERT INTO question_materials VALUES (?, ?)').run('slq:p1:3', 'slm:p1:1')
  db.prepare('INSERT INTO question_materials VALUES (?, ?)').run('slq:p1:3', 'slm:p1:2')
  db.close()
  return file
}

function memoryAppDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  return db
}

function memorySecrets(initial: Record<string, string> = {}): SecretStore {
  const map = new Map(Object.entries(initial))
  return {
    async get(name) {
      return map.get(name) ?? null
    },
    async set(name, value) {
      map.set(name, value)
    },
    async delete(name) {
      map.delete(name)
    },
  }
}

test('申论题库查询、补充参考答案、素材库与分类、评分准则、作答统计全链路正常', () => {
  const appDir = mkdtempSync(path.join(os.tmpdir(), 'chronus-sl-bank-'))
  const db = memoryAppDb()
  mkdirSync(path.join(appDir, 'bank', 'shenlun'), { recursive: true })
  const file = buildTempShenlunBank(appDir)
  const bank = new Bank(file, 'shenlun')
  try {
    assert.ok(bank.load())

      // 题库概览与套卷查询
      const info = shenlunBankInfo(bank)
      assert.equal(info.papers, 1)
      assert.equal(info.questions, 3)
      assert.equal(info.modules.length, 3)

      const papers = listShenlunPapers(bank, db, { years: [2025], regions: ['示例省'] })
      assert.equal(papers.total, 1)
      assert.equal(papers.papers[0]!.answeredCount, 0)

      const paperDetail = getShenlunPaperDetail(bank, db, 'slp:p1')
      assert.ok(paperDetail)
      assert.equal(paperDetail.materials.length, 2)
      assert.equal(paperDetail.questions.length, 3)

      // 收藏与标签筛选
      setBookMark(db, 'slq:p1:1', 'shenlun', { starred: true }, 1000)
      setTags(db, 'slq:p1:1', 'shenlun', '归纳概括', ['高频题', '基层'], 1000)
      const starredOnly = listShenlunQuestions(bank, db, { starredOnly: true })
      assert.equal(starredOnly.total, 1)
      assert.equal(starredOnly.questions[0]!.qid, 'slq:p1:1')
      assert.deepEqual([...starredOnly.questions[0]!.tags].sort(), ['基层', '高频题'])

      const byTag = listShenlunQuestions(bank, db, { tags: ['基层'] })
      assert.equal(byTag.total, 1)

      // 单题详情含同卷导航
      const qDetail = getShenlunQuestionDetail(bank, db, 'slq:p1:1')
      assert.ok(qDetail)
      assert.equal(qDetail.paperQuestions.length, 3)
      assert.deepEqual(qDetail.materialRefs, [1])

      // 补充参考答案 CRUD
      const ref1 = createRefAnswer(db, { qid: 'slq:p1:2', source: '自整理', content: '补充要点一。' }, 2000)
      assert.equal(listRefAnswers(db, 'slq:p1:2').length, 1)
      const ref1Updated = updateRefAnswer(db, ref1.id, { content: '补充要点二。' }, 2100)
      assert.equal(ref1Updated?.content, '补充要点二。')
      assert.equal(deleteRefAnswer(db, ref1.id, 2200), true)
      assert.equal(listRefAnswers(db, 'slq:p1:2').length, 0)

      // 自定义素材分类与素材 CRUD（删分类不删素材）
      const cat = createMaterialCategory(db, '基层治理', 3000)
      const mat = createStudyMaterial(
        db,
        { category: '基层治理', title: '驿站案例', content: '正文包含**要点**。', tags: ['民生', '治理'] },
        3100,
      )
      assert.equal(listStudyMaterials(db, { category: '基层治理' }).length, 1)
      assert.equal(listStudyMaterials(db, { tag: '民生' }).length, 1)
      assert.equal(listStudyMaterials(db, { q: '驿站' }).length, 1)

      renameMaterialCategory(db, cat.id, '社会治理', 3200)
      assert.equal(listStudyMaterials(db, { category: '社会治理' }).length, 1)
      const matUpdated = updateStudyMaterial(db, mat.id, { title: '驿站新案例' }, 3300)
      assert.equal(matUpdated?.title, '驿站新案例')

      assert.equal(deleteMaterialCategory(db, cat.id, 3400), true)
      // 分类删除后素材归到空分类（未分类），正文仍在
      const afterCatDel = listStudyMaterials(db, { category: '' })
      assert.equal(afterCatDel.length, 1)
      assert.equal(afterCatDel[0]!.id, mat.id)
      assert.equal(listMaterialCategories(db).length, 0)
      assert.equal(deleteStudyMaterial(db, mat.id, 3500), true)
      assert.equal(listStudyMaterials(db).length, 0)

      // 评分准则 CRUD 与按题型生效
      const rGlobal = createRubric(db, { scope: 'global', title: '序号规范', content: '分条作答用一二三。' }, 4000)
      const rEssay = createRubric(db, { scope: '文章写作', title: '字数底线', content: '不足千字酌情降档。' }, 4100)
      assert.equal(listRubrics(db).length, 2)
      assert.equal(activeRubricsForModule(db, '归纳概括').length, 1)
      assert.equal(activeRubricsForModule(db, '文章写作').length, 2)
      updateRubric(db, rGlobal.id, { enabled: false }, 4200)
      assert.equal(activeRubricsForModule(db, '归纳概括').length, 0)
      assert.equal(deleteRubric(db, rEssay.id, 4300), true)
      assert.equal(listRubrics(db).length, 1)

      // 作答提交与统计
      const att = submitShenlunAttempt(
        db,
        bank,
        { qid: 'slq:p1:1', answerText: '一、设立便民驿站。\n二、优化服务流程。', timeMs: 120_000 },
        5000,
      )
      assert.ok(att)
      assert.equal(att.wordCount, countShenlunWords('一、设立便民驿站。二、优化服务流程。'))
      assert.equal(listShenlunAttempts(db, bank).total, 1)

      const stats = computeShenlunStats(db, bank)
      assert.equal(stats.totalAttempts, 1)
      assert.equal(stats.uniqueQuestions, 1)
      assert.equal(stats.avgMs, 120_000)
      assert.equal(stats.byModule.find((m) => m.module === '归纳概括')?.attempts, 1)

      // 行测隔离验收：申论的收藏、标签、作答、会话绝不进入行测查询
      assert.equal(listBook(db, () => new Map(), 'xingce').length, 0)
      assert.equal(listAttempts(db, { limit: 50, offset: 0 }).total, 0)
      assert.equal(listActiveSessions(db, 'xingce').length, 0)
      assert.equal(listDoneSessions(db, 10, 0).total, 0)
      assert.equal(allTags(db, undefined, 'xingce').length, 0)
      assert.equal(allTags(db, undefined, 'shenlun').length, 2)
      assert.equal(questionStatus(db, 'xingce').seen.size, 0)
      assert.equal(computeStats(db, {}, { subject: 'xingce', days: 30, now: 6000 }).answered, 0)
  } finally {
    bank.close()
    db.close()
    rmSync(appDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('申论作答记录按标签筛选：listShenlunAttempts 支持 tags（标签挂在题上）', () => {
  const appDir = mkdtempSync(path.join(os.tmpdir(), 'chronus-sl-att-tags-'))
  mkdirSync(path.join(appDir, 'bank', 'shenlun'), { recursive: true })
  const db = memoryAppDb()
  const bank = new Bank(buildTempShenlunBank(appDir), 'shenlun')
  try {
    assert.ok(bank.load())
    submitShenlunAttempt(db, bank, { qid: 'slq:p1:1', answerText: '一、设立便民驿站。', timeMs: 60_000 }, 1000)
    submitShenlunAttempt(db, bank, { qid: 'slq:p1:2', answerText: '一、建议加大投入。', timeMs: 70_000 }, 2000)
    setTags(db, 'slq:p1:1', 'shenlun', '归纳概括', ['高频题'], 3000)

    assert.equal(listShenlunAttempts(db, bank).total, 2)
    const byTag = listShenlunAttempts(db, bank, { tags: ['高频题'] })
    assert.equal(byTag.total, 1)
    assert.equal(byTag.attempts[0]!.qid, 'slq:p1:1')
    // 没人挂的标签筛不出任何作答；多选「或」：任一命中即算
    assert.equal(listShenlunAttempts(db, bank, { tags: ['没人挂'] }).total, 0)
    assert.equal(listShenlunAttempts(db, bank, { tags: ['高频题', '没人挂'] }).total, 1)
  } finally {
    bank.close()
    db.close()
    rmSync(appDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('申论新增四张同步表随 records 双向合并且按 updated_at 解决冲突', () => {
  const dbA = memoryAppDb()
  const dbB = memoryAppDb()

  const ref = createRefAnswer(dbA, { qid: 'slq:1', source: '版本A', content: '初稿' }, 1000)
  const cat = createMaterialCategory(dbA, '产业升级', 1100)
  const mat = createStudyMaterial(dbA, { category: '产业升级', title: '制造转型', content: '示例正文', tags: ['经济'] }, 1200)
  const rub = createRubric(dbA, { scope: '贯彻执行', title: '格式核查', content: '标题称谓落款完整。' }, 1300)

  const lines1 = pendingLines(dbA, 0)
  assert.ok(lines1.some((l) => l.t === 'shenlun_ref_answers' && l.id === ref.id))
  assert.ok(lines1.some((l) => l.t === 'shenlun_material_categories' && l.id === cat.id))
  assert.ok(lines1.some((l) => l.t === 'shenlun_materials' && l.id === mat.id))
  assert.ok(lines1.some((l) => l.t === 'shenlun_rubrics' && l.id === rub.id))

  const applied = applyLines(dbB, lines1)
  assert.equal(applied.added, lines1.length)
  assert.equal(listRefAnswers(dbB, 'slq:1')[0]?.content, '初稿')
  assert.equal(listStudyMaterials(dbB)[0]?.title, '制造转型')
  assert.equal(listRubrics(dbB)[0]?.title, '格式核查')

  // B 端更新补充答案并软删准则，同步回 A 端
  updateRefAnswer(dbB, ref.id, { content: '修订版' }, 2000)
  deleteRubric(dbB, rub.id, 2100)
  const lines2 = pendingLines(dbB, 1500)
  applyLines(dbA, lines2)

  assert.equal(listRefAnswers(dbA, 'slq:1')[0]?.content, '修订版')
  assert.equal(listRubrics(dbA).length, 0)
})

test('申论 AI 批改接口：缓存、修改准则后重算、无参考答案试评门槛、满分上限保护、追问流式写入', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'chronus-sl-api-'))
  mkdirSync(path.join(dir, 'bank', 'shenlun'), { recursive: true })
  buildTempShenlunBank(dir)

  let aiCalls = 0
  let lastUserPrompt = ''
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith('/chat/completions')) {
      aiCalls++
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        stream?: boolean
        messages?: { role: string; content: string }[]
      }
      lastUserPrompt = body.messages?.find((m) => m.role === 'user')?.content ?? ''
      if (body.stream) {
        const sse = [
          `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '可以这样精简：' }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '优化流程，提升效能。' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n',
        ].join('')
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      // 故意返回超过满分 15 分的 estimatedScore=99，验证服务端上限截断保护
      const gradeJson = JSON.stringify({
        scoreRange: '11–13 分（满分 15 分）',
        tier: '二类上',
        estimatedScore: 99,
        overall: '要点基本抓住，表达仍可更凝练。',
        strengths: ['准确概括便民驿站举措'],
        weaknesses: ['未体现就近服务特征'],
        suggestions: ['把第一条改写为“设立便民驿站，提供就近服务”'],
        referenceComparison: '与参考答案相比缺少就近服务维度。',
        rubricNotes: ['已分条作答，符合要求'],
      })
      return new Response(
        JSON.stringify({
          id: 'g1',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: gradeJson }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 80 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('{}', { status: 404 })
  }

  const chronus = createApp({
    dataDir: dir,
    version: '0.2.2-test',
    secrets: memorySecrets({ 'ai.key': 'test-key' }),
    fetchImpl: fakeFetch,
    autoSync: false,
  })

  try {
    const now = Date.now()
    for (const [k, v] of [
      ['ai.baseUrl', 'https://example.test/v1'],
      ['ai.model', 'gpt-4o-mini'],
      ['ai.effort', 'low'],
    ]) {
      chronus.db
        .prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at, deleted) VALUES (?, ?, ?, 0)')
        .run(k, v, now)
    }
    const req = (url: string, init?: RequestInit) =>
      chronus.app.request(url, { ...init, headers: { host: '127.0.0.1:8788', 'content-type': 'application/json', ...(init?.headers ?? {}) } })

    // 1. 提交第 1 题作答（题库自带参考答案）
    const sub1 = await req('/api/shenlun/attempts', {
      method: 'POST',
      body: JSON.stringify({ qid: 'slq:p1:1', answerText: '建立便民驿站服务群众。', timeMs: 60_000 }),
    })
    assert.equal(sub1.status, 201)
    const { attempt: att1 } = (await sub1.json()) as { attempt: { id: string } }

    // 首次批改
    const g1Res = await req('/api/shenlun/ai/grade', {
      method: 'POST',
      body: JSON.stringify({ attemptId: att1.id }),
    })
    assert.equal(g1Res.status, 200)
    const g1 = (await g1Res.json()) as ShenlunGradeResponse
    assert.equal(g1.cached, false)
    assert.equal(aiCalls, 1)
    assert.equal(g1.record.grade.estimatedScore, 15) // 99 被安全截断到本题满分 15
    assert.equal(g1.record.basis.hasBankRef, true)
    assert.equal(g1.record.basis.refMode, 'with_ref')
    assert.equal(g1.record.basis.materialScope, 'referenced') // 小题只带关联材料 1
    assert.match(lastUserPrompt, /材料 1/)
    assert.doesNotMatch(lastUserPrompt, /材料 2/)

    // 相同输入二次批改走缓存
    const g1Cached = (await (
      await req('/api/shenlun/ai/grade', { method: 'POST', body: JSON.stringify({ attemptId: att1.id }) })
    ).json()) as ShenlunGradeResponse
    assert.equal(g1Cached.cached, true)
    assert.equal(aiCalls, 1)

    // 新增一条评分准则后，input_hash 改变，自动重新调用 AI
    await req('/api/shenlun/rubrics', {
      method: 'POST',
      body: JSON.stringify({ scope: '归纳概括', title: '前置总括词', content: '每条要点前面加 4 字小标题。' }),
    })
    const g1AfterRubric = (await (
      await req('/api/shenlun/ai/grade', { method: 'POST', body: JSON.stringify({ attemptId: att1.id }) })
    ).json()) as ShenlunGradeResponse
    assert.equal(g1AfterRubric.cached, false)
    assert.equal(aiCalls, 2)
    assert.equal(g1AfterRubric.record.basis.rubricCount, 1)
    assert.match(lastUserPrompt, /前置总括词/)

    // 2. 第 2 题无题库参考答案且未补充参考答案：默认拦截返回 422
    const sub2 = await req('/api/shenlun/attempts', {
      method: 'POST',
      body: JSON.stringify({ qid: 'slq:p1:2', answerText: '推动数字平台升级。', timeMs: 90_000 }),
    })
    const { attempt: att2 } = (await sub2.json()) as { attempt: { id: string } }

    const blocked = await req('/api/shenlun/ai/grade', {
      method: 'POST',
      body: JSON.stringify({ attemptId: att2.id }),
    })
    assert.equal(blocked.status, 422)
    const blockedBody = (await blocked.json()) as { error: string }
    assert.equal(blockedBody.error, 'no_reference_answer')

    // 显式允许「仅基于材料试评」
    const trialRes = await req('/api/shenlun/ai/grade', {
      method: 'POST',
      body: JSON.stringify({ attemptId: att2.id, allowWithoutRef: true }),
    })
    assert.equal(trialRes.status, 200)
    const trial = (await trialRes.json()) as ShenlunGradeResponse
    assert.equal(trial.record.basis.refMode, 'material_only')
    assert.equal(aiCalls, 3)

    // 3. 多轮流式追问并验证落盘
    const chatRes = await req('/api/shenlun/ai/chat', {
      method: 'POST',
      body: JSON.stringify({
        attemptId: att1.id,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '怎么写得更精炼？' }] }],
      }),
    })
    assert.equal(chatRes.status, 200)
    const streamTextOut = await chatRes.text()
    assert.match(streamTextOut, /优化流程/)

    const convRes = await req(`/api/shenlun/ai/conversation?attemptId=${encodeURIComponent(att1.id)}`)
    assert.equal(convRes.status, 200)
    const conv = (await convRes.json()) as { messages: { role: string; content: string }[] }
    assert.equal(conv.messages.length, 2)
    assert.equal(conv.messages[0]!.role, 'user')
    assert.match(conv.messages[1]!.content, /优化流程/)

    // 4. 划词批注按材料 id 锚定（申论材料可挂批注）
    const annRes = await req('/api/annotations', {
      method: 'POST',
      body: JSON.stringify({
        qid: 'slm:p1:1',
        field: 'material',
        quote: '便民驿站',
        color: 'yellow',
        note: '关键做法',
      }),
    })
    assert.equal(annRes.status, 201)
  } finally {
    chronus.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('申论收藏列表接口 GET /api/shenlun/starred：五大题型汇总统计卡、侧栏筛选与行测隔离', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'chronus-sl-star-'))
  mkdirSync(path.join(dir, 'bank', 'shenlun'), { recursive: true })
  buildTempShenlunBank(dir)

  const chronus = createApp({
    dataDir: dir,
    version: '0.2.2-test',
    secrets: memorySecrets(),
    autoSync: false,
  })
  try {
    const req = (url: string, init?: RequestInit) =>
      chronus.app.request(url, { ...init, headers: { host: '127.0.0.1:8788', 'content-type': 'application/json', ...(init?.headers ?? {}) } })

    // 收藏两道申论题 + 写入一条行测收藏（验证隔离）
    setBookMark(chronus.db, 'slq:p1:1', 'shenlun', { starred: true }, 1000)
    setBookMark(chronus.db, 'slq:p1:3', 'shenlun', { starred: true }, 1100)
    setBookMark(chronus.db, 'xc-only-1', 'xingce', { starred: true }, 1200)

    // 给申论题打标签并提交一次作答，验证统计卡里的作答次数与最近作答时间
    setTags(chronus.db, 'slq:p1:1', 'shenlun', '归纳概括', ['高频', '基层'], 1300)
    setTags(chronus.db, 'slq:p1:3', 'shenlun', '文章写作', ['立意'], 1400)
    const subRes = await req('/api/shenlun/attempts', {
      method: 'POST',
      body: JSON.stringify({ qid: 'slq:p1:1', answerText: '便民驿站提升服务质量。', timeMs: 30_000 }),
    })
    assert.equal(subRes.status, 201)

    // 全量申论收藏
    const allRes = await req('/api/shenlun/starred')
    assert.equal(allRes.status, 200)
    const all = (await allRes.json()) as ShenlunStarredPage
    assert.equal(all.totalAll, 2)
    assert.equal(all.total, 2)
    // 不含行测收藏题
    assert.ok(all.questions.every((q) => q.qid.startsWith('slq:')))
    // 按五大题型顺序排：归纳概括在前，文章写作在后
    assert.deepEqual(
      all.byModule.map((m) => [m.module, m.count, m.attempts]),
      [
        ['归纳概括', 1, 1],
        ['文章写作', 1, 0],
      ],
    )
    assert.ok(all.byModule[0]!.lastAnsweredAt !== null)
    assert.equal(all.byModule[1]!.lastAnsweredAt, null)
    assert.deepEqual(all.facets.years, [{ value: 2025, count: 2 }])
    assert.deepEqual(all.facets.regions, [{ value: '示例省', count: 2 }])
    assert.equal(all.facets.tags.length, 3)

    // 按题型与标签筛选，totalAll 与 byModule 保持全量，questions 收窄
    const filteredRes = await req('/api/shenlun/starred?modules=%E5%BD%92%E7%BA%B3%E6%A6%82%E6%8B%AC&tags=%E5%9F%BA%E5%B1%82')
    assert.equal(filteredRes.status, 200)
    const filtered = (await filteredRes.json()) as ShenlunStarredPage
    assert.equal(filtered.totalAll, 2)
    assert.equal(filtered.total, 1)
    assert.equal(filtered.questions[0]!.qid, 'slq:p1:1')
    assert.equal(filtered.byModule.length, 2)

    // 行测 /api/book 绝不混入申论收藏
    const xcBook = (await (await req('/api/book')).json()) as { questions: { qid: string }[] }
    assert.deepEqual(xcBook.questions.map((q) => q.qid), ['xc-only-1'])
  } finally {
    chronus.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
