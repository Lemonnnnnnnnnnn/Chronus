import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pickQuestions, poolSize, type QuestionStatus } from './selection'

// 用一个很小的假题库检验组卷规则：
//   材料组 M1：g1 g2 g3 g4 g5（试卷题号 3 1 2 5 4）
//   材料组 M2：h1 h2 h3
//   散题：s1 s2 s3（数量关系）、z1（资料分析，单独一道）、b1（broken）
function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE questions (qid TEXT, module TEXT, category TEXT, material_id TEXT, broken INTEGER DEFAULT 0)')
  db.exec('CREATE TABLE papers (qid TEXT, paper TEXT, region TEXT, year INTEGER, seq INTEGER)')
  const ins = db.prepare('INSERT INTO questions (qid, module, category, material_id, broken) VALUES (?, ?, ?, ?, ?)')
  for (const q of ['g1', 'g2', 'g3', 'g4', 'g5']) ins.run(q, '资料分析', '增长', 'M1', 0)
  for (const q of ['h1', 'h2', 'h3']) ins.run(q, '判断推理', '逻辑判断', 'M2', 0)
  ins.run('z1', '资料分析', '综合', null, 0)
  for (const q of ['s1', 's2', 's3']) ins.run(q, '数量关系', '数学运算', null, 0)
  ins.run('b1', '数量关系', '数学运算', null, 1)
  const paper = db.prepare('INSERT INTO papers (qid, paper, region, year, seq) VALUES (?, ?, ?, ?, ?)')
  // 题号故意打乱，检验组内会恢复顺序
  ;['g3', 'g1', 'g2', 'g5', 'g4'].forEach((q, i) => paper.run(q, 'P', '江苏', 2020, i + 1))
  paper.run('s1', 'P', '江苏', 2020, 1)
  paper.run('s2', 'P', '国考', 2021, 1)
  paper.run('z1', 'P', '国考', 2021, 30)
  return { db, query: <T>(sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as T[] }
}

const base = { count: 10, mode: 'mixed' as const }
const groupOf = (qid: string) => (qid[0] === 'g' ? 'M1' : qid[0] === 'h' ? 'M2' : null)
/** 没有任何作答记录和标记 */
const none = (): QuestionStatus => ({ seen: new Set(), wrong: new Set(), starred: new Set(), book: new Set(), guessed: new Set(), retired: new Set() })
const status = (seen: string[], book: string[] = [], retired: string[] = [], guessed: string[] = []): QuestionStatus => {
  const wrong = new Set(book)
  const starred = new Set<string>()
  return {
    seen: new Set(seen),
    wrong,
    starred,
    book: new Set([...wrong, ...starred]),
    guessed: new Set(guessed),
    retired: new Set(retired),
  }
}
const ALL = ['g1', 'g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 'z1', 's1', 's2', 's3']

test('材料组整组出现、连在一起、保持试卷里的题号顺序', () => {
  const src = fixture()
  const picked = pickQuestions(src, none(), base)
  assert.equal(picked.length, 10)
  const pos = picked.map((q, i) => [q, i] as const)
  for (const m of ['M1', 'M2']) {
    const members = pos.filter(([q]) => groupOf(q) === m).map(([, i]) => i)
    const sorted = [...members].sort((a, b) => a - b)
    // 组内题号连续
    assert.deepEqual(sorted.map((i) => i - sorted[0]!), sorted.map((_, k) => k), `${m} 的题没有连在一起`)
  }
  // M1 按 papers.seq 排序应是 g3 g1 g2 g5 g4
  const m1 = picked.filter((q) => groupOf(q) === 'M1')
  assert.deepEqual(m1, ['g3', 'g1', 'g2', 'g5', 'g4'])
  // 不可作答的题不出现
  assert.ok(!picked.includes('b1'))
  src.db.close()
})

test('放不下的组整组跳过，题量不会超，也不拆组', () => {
  const src = fixture()
  // 只要 6 题：M1（5 题）放得下，但再放 M2（3 题）就超了；散题补位
  const picked = pickQuestions(src, none(), { ...base, count: 6 })
  assert.equal(picked.length, 6)
  const counts = { M1: 0, M2: 0, single: 0 }
  for (const q of picked) {
    const g = groupOf(q)
    if (g) counts[g]++
    else counts.single++
  }
  for (const [g, size] of [['M1', 5], ['M2', 3]] as const) {
    assert.ok(counts[g] === 0 || counts[g] === size, `${g} 被拆开了（${counts[g]} 题）`)
  }
  src.db.close()
})

test('只出资料分析、题量小于一组时，宁少不拆', () => {
  const src = fixture()
  const picked = pickQuestions(src, none(), { ...base, count: 3, modules: ['资料分析'] })
  // 资料分析可用的是 M1（5）和散题 z1；3 个位置放不下 M1，只能出 z1
  assert.deepEqual(picked, ['z1'])
  src.db.close()
})

test('没做过的先出；做过的题只有还在习题本里的才会再出', () => {
  const src = fixture()
  // 做过的散题不在习题本里：5 个位置全从没做过的材料组里出
  const picked = pickQuestions(src, status(['s1', 's2', 's3', 'z1']), { ...base, count: 5 })
  assert.equal(picked.length, 5)
  assert.ok(!picked.some((q) => ['s1', 's2', 's3', 'z1'].includes(q)))

  // 习题本里的题会再出：没做过的题放不进剩下的位置时，用它补
  const review = pickQuestions(src, status(['s1', 's2', 's3', 'z1'], ['s2']), { ...base, count: 1 })
  assert.deepEqual(review, ['s2'])

  // 没做过的够用时，不出习题本里做过的
  const enough = pickQuestions(src, status(['s1', 's2', 's3', 'z1'], ['s2']), { ...base, count: 3 })
  assert.deepEqual([...enough].sort(), ['h1', 'h2', 'h3'])
  src.db.close()
})

test('练习池是固定的：都做过又都不在习题本里，就一道也不出', () => {
  const src = fixture()
  assert.deepEqual(pickQuestions(src, status(ALL), { ...base, count: 4 }), [])
  // 题量再大也一样，不会退回去重复出做对的题
  assert.deepEqual(pickQuestions(src, status(ALL), { ...base, count: 50 }), [])
  // 收录一道，练习池里就只有它
  assert.deepEqual(pickQuestions(src, status(ALL, ['s3']), { ...base, count: 50 }), ['s3'])
  src.db.close()
})

test('蒙对的题留在练习池里：做过又不在习题本，标了蒙对就再出', () => {
  const src = fixture()
  // 全部做过又不在习题本：一道都不出
  assert.deepEqual(pickQuestions(src, status(ALL), { ...base, count: 50 }), [])
  // s1 标了蒙对：练习池里就只有它
  assert.deepEqual(pickQuestions(src, status(ALL, [], [], ['s1']), { ...base, count: 50 }), ['s1'])
  // 材料组里有一道蒙对：整组再出
  assert.deepEqual(
    [...pickQuestions(src, status(ALL, [], [], ['g2']), { ...base, count: 50 })].sort(),
    ['g1', 'g2', 'g3', 'g4', 'g5'],
  )
  // 没做过的够用时，蒙对的排在后面不出
  assert.deepEqual(pickQuestions(src, status(['s1', 's2', 's3', 'z1'], [], [], ['s2']), { ...base, count: 3 }).sort(), ['h1', 'h2', 'h3'])
  src.db.close()
})

test('不再练习的题怎么都不出，即使在习题本里', () => {
  const src = fixture()
  const picked = pickQuestions(src, status([], ['z1'], ['z1', 'g1']), { ...base, count: 50 })
  assert.ok(!picked.includes('z1') && !picked.includes('g1'))
  // g1 退出后 M1 还剩 4 题，仍然成组
  assert.deepEqual([...picked].sort(), ['g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 's1', 's2', 's3'])
  src.db.close()
})

test('一组里只要有一道题在练习池里，整组都出、不拆开', () => {
  const src = fixture()
  // 全部做过，只有 g3 收录了：M1 整组再出，别的组不出
  const picked = pickQuestions(src, status(ALL, ['g3']), { ...base, count: 50 })
  assert.deepEqual([...picked].sort(), ['g1', 'g2', 'g3', 'g4', 'g5'])
  assert.deepEqual(picked, ['g3', 'g1', 'g2', 'g5', 'g4'])

  // 材料组只做了前一半（会话中途结束）：剩下没做过的题和整组一起出
  const partial = pickQuestions(src, status(['g1', 'g2', 'g3']), { ...base, count: 50, modules: ['资料分析'] })
  assert.deepEqual([...partial].sort(), ['g1', 'g2', 'g3', 'g4', 'g5', 'z1'])
  src.db.close()
})

test('按模块重做（source = wrong / starred）：只出对应集合里的题，停练的不出', () => {
  const src = fixture()
  const st = status(['g1', 'g2', 'h1', 's1'], ['g1', 'g2', 'h1', 's1'])
  st.starred = new Set(['z1', 's1'])
  st.book = new Set([...st.wrong, ...st.starred])
  const wrongPick = pickQuestions(src, st, { ...base, count: 50, source: 'wrong' })
  assert.deepEqual([...wrongPick].sort(), ['g1', 'g2', 'h1', 's1'])
  // h1 h2 h3 原是一组，错题本里只有 h1：按单题出
  assert.ok(!wrongPick.includes('h2'))
  const starredPick = pickQuestions(src, st, { ...base, count: 50, source: 'starred' })
  assert.deepEqual([...starredPick].sort(), ['s1', 'z1'])
  // 叠加大类筛选
  const logic = pickQuestions(src, st, { ...base, count: 50, source: 'wrong', categories: ['逻辑判断'] })
  assert.deepEqual(logic, ['h1'])
  // 停练的在重做里也不出
  const retired = pickQuestions(src, { ...st, retired: new Set(['s1', 'h1']) }, { ...base, count: 50, source: 'wrong' })
  assert.deepEqual([...retired].sort(), ['g1', 'g2'])
  const retiredStar = pickQuestions(src, { ...st, retired: new Set(['s1']) }, { ...base, count: 50, source: 'starred' })
  assert.deepEqual(retiredStar, ['z1'])
  // 集合是空的：不出题
  assert.deepEqual(pickQuestions(src, status(['s1']), { ...base, count: 50, source: 'wrong' }), [])
  src.db.close()
})

test('练习池的大小：没做过的几题、收藏/错题里做过的几题', () => {
  const src = fixture()
  assert.deepEqual(poolSize(src, none(), {}), { fresh: 12, review: 0 })
  assert.deepEqual(poolSize(src, status(ALL), {}), { fresh: 0, review: 0 })
  assert.deepEqual(poolSize(src, status(ALL, ['s2', 'g3']), {}), { fresh: 0, review: 6 })
  // g3 在错题本里 → M1 整组（5 题）算在内，s2 是 1 题
  assert.deepEqual(poolSize(src, status(['s1', 's2', 's3'], ['s2'], ['z1']), {}), { fresh: 8, review: 1 })
  assert.deepEqual(poolSize(src, status([], ['z1', 's1']), { source: 'wrong' }), { fresh: 2, review: 0 })
  src.db.close()
})

test('年份和地区按试卷出现记录筛选', () => {
  const src = fixture()
  const byYear = pickQuestions(src, none(), { ...base, count: 20, modules: ['数量关系'], years: [2021] })
  assert.deepEqual(byYear, ['s2'])
  const byRegion = pickQuestions(src, none(), { ...base, count: 20, modules: ['数量关系'], regions: ['江苏'] })
  assert.deepEqual(byRegion, ['s1'])
  // 没有匹配时返回空数组
  assert.deepEqual(pickQuestions(src, none(), { ...base, count: 5, years: [1999] }), [])
  src.db.close()
})

test('按大类收窄', () => {
  const src = fixture()
  const picked = pickQuestions(src, none(), { ...base, count: 20, categories: ['逻辑判断'] })
  assert.deepEqual([...picked].sort(), ['h1', 'h2', 'h3'])
  src.db.close()
})
