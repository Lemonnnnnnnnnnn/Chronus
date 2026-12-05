import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pickQuestions } from './selection'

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

const base = { count: 10, preferUnseen: true, mode: 'mixed' as const }
const groupOf = (qid: string) => (qid[0] === 'g' ? 'M1' : qid[0] === 'h' ? 'M2' : null)

test('材料组整组出现、连在一起、保持试卷里的题号顺序', () => {
  const src = fixture()
  const picked = pickQuestions(src, new Set(), base)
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
  const picked = pickQuestions(src, new Set(), { ...base, count: 6 })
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
  const picked = pickQuestions(src, new Set(), { ...base, count: 3, modules: ['资料分析'] })
  // 资料分析可用的是 M1（5）和散题 z1；3 个位置放不下 M1，只能出 z1
  assert.deepEqual(picked, ['z1'])
  src.db.close()
})

test('优先没做过的题，不够时才重复做过的', () => {
  const src = fixture()
  const picked = pickQuestions(src, new Set(['s1', 's2', 's3', 'z1']), { ...base, count: 5 })
  // 没做过的只剩两个材料组（8 题）；5 个位置里做过的散题不应出现
  assert.equal(picked.length, 5)
  assert.ok(!picked.some((q) => ['s1', 's2', 's3', 'z1'].includes(q)))
  src.db.close()
})

test('做过的题全部做完过，才允许重复', () => {
  const src = fixture()
  const all = ['g1', 'g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 'z1', 's1', 's2', 's3']
  const picked = pickQuestions(src, new Set(all), { ...base, count: 4 })
  assert.equal(picked.length, 4)
  assert.ok(picked.every((q) => all.includes(q)))
  src.db.close()
})

test('年份和地区按试卷出现记录筛选', () => {
  const src = fixture()
  const byYear = pickQuestions(src, new Set(), { ...base, count: 20, modules: ['数量关系'], years: [2021] })
  assert.deepEqual(byYear, ['s2'])
  const byRegion = pickQuestions(src, new Set(), { ...base, count: 20, modules: ['数量关系'], regions: ['江苏'] })
  assert.deepEqual(byRegion, ['s1'])
  // 没有匹配时返回空数组
  assert.deepEqual(pickQuestions(src, new Set(), { ...base, count: 5, years: [1999] }), [])
  src.db.close()
})

test('按大类收窄', () => {
  const src = fixture()
  const picked = pickQuestions(src, new Set(), { ...base, count: 20, categories: ['逻辑判断'] })
  assert.deepEqual([...picked].sort(), ['h1', 'h2', 'h3'])
  src.db.close()
})
