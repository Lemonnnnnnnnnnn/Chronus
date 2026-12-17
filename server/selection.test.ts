import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pickPaperQuestions, pickQuestions, poolSize, type QuestionStatus } from './selection'

// 用一个很小的假题库检验组卷规则：
//   材料组 M1：g1 g2 g3 g4 g5（资料分析，试卷题号 3 1 2 5 4）
//   材料组 M2：h1 h2 h3（判断推理——成组不分模块，只是没有卷面记录、组内按 id 排）
//   散题：s1 s2 s3（数量关系）、z1（资料分析，单独一道）、b1（broken）
function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec("CREATE TABLE questions (qid TEXT, module TEXT, category TEXT, material_id TEXT, region TEXT, broken INTEGER DEFAULT 0, qtype TEXT DEFAULT 'single')")
  db.exec('CREATE TABLE papers (qid TEXT, paper TEXT, region TEXT, year INTEGER, seq INTEGER)')
  const ins = db.prepare('INSERT INTO questions (qid, module, category, material_id, region, broken) VALUES (?, ?, ?, ?, ?, ?)')
  for (const q of ['g1', 'g2', 'g3', 'g4', 'g5']) ins.run(q, '资料分析', '增长', 'M1', '', 0)
  for (const q of ['h1', 'h2', 'h3']) ins.run(q, '判断推理', '逻辑判断', 'M2', '', 0)
  ins.run('z1', '资料分析', '综合', null, '', 0)
  for (const q of ['s1', 's2', 's3']) ins.run(q, '数量关系', '数学运算', null, '', 0)
  ins.run('b1', '数量关系', '数学运算', null, '', 1)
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
const none = (): QuestionStatus => ({ seen: new Set(), wrong: new Set(), starred: new Set(), book: new Set(), guessed: new Set(), retired: new Set(), tags: new Map() })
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
    tags: new Map(),
  }
}
const ALL = ['g1', 'g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 'z1', 's1', 's2', 's3']

test('混合练习：材料组完整连续、保持卷面顺序，散题可穿插在组间', () => {
  const src = fixture()
  // 全模块混合池：组是单元但不优先，抽到什么是什么；题量给足时全体出、组不拆开
  const full = pickQuestions(src, none(), { ...base, count: 20 })
  assert.equal(full.length, 12)
  assert.deepEqual(full.filter((q) => groupOf(q) === 'M1'), ['g3', 'g1', 'g2', 'g5', 'g4'])
  // 成组不分模块：判断推理的 h 组也要整组连续；散题仍可排在组前面（组不优先）
  let singleFirst = false
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 20 })
    const hPos = picked.map((q, i) => [q, i] as const).filter(([q]) => groupOf(q) === 'M2').map(([, i]) => i)
    const sorted = [...hPos].sort((a, b) => a - b)
    assert.ok(sorted.every((v, k) => v - sorted[0]! === k), `h 组被拆开：${picked.join(',')}`)
    if (picked.findIndex((q) => groupOf(q) === 'M1') > 0) singleFirst = true
  }
  assert.ok(singleFirst, '20 次里应出现散题排在材料组前面的情形（组不优先）')
  // count=10：组要么整组在场要么不在，题量不超
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10 })
    assert.ok(picked.length >= 7 && picked.length <= 10, `题量异常：${picked.length}`)
    const m1 = picked.filter((q) => groupOf(q) === 'M1').length
    assert.ok(m1 === 0 || m1 === 5, `M1 被拆开（${m1} 题）`)
    const m2 = picked.filter((q) => groupOf(q) === 'M2').length
    assert.ok(m2 === 0 || m2 === 3, `M2 被拆开（${m2} 题）`)
    if (m1 === 5) {
      assert.deepEqual(picked.filter((q) => groupOf(q) === 'M1'), ['g3', 'g1', 'g2', 'g5', 'g4'])
    }
    assert.ok(!picked.includes('b1'))
  }
  src.db.close()
})

test('放不下的组整组跳过，题量不会超，也不拆组', () => {
  const src = fixture()
  // 只要 6 题：组要么整组要么不出，散题正常补位；
  // 4 道散题先被抽光时两个组都装不下，宁少不超（只出 4 题）
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 6 })
    assert.ok(picked.length === 4 || picked.length === 6, `题量异常：${picked.length}`)
    const m1 = picked.filter((q) => groupOf(q) === 'M1').length
    assert.ok(m1 === 0 || m1 === 5, `M1 被拆开（${m1} 题）`)
    const m2 = picked.filter((q) => groupOf(q) === 'M2').length
    assert.ok(m2 === 0 || m2 === 3, `M2 被拆开（${m2} 题）`)
    assert.ok(!picked.includes('b1'))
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

test('做过的题只有还在习题本里才会再出，且和没做过的一起混出', () => {
  const src = fixture()
  // 做过的散题不在习题本里：没做过的只剩两个材料组。3 个位置正好装下判断推理的整组，
  // 资料分析的 5 题组装不下也不拆
  const picked = pickQuestions(src, status(['s1', 's2', 's3', 'z1']), { ...base, count: 3 })
  assert.deepEqual([...picked].sort(), ['h1', 'h2', 'h3'])

  // 2 个位置装不下任何整组：宁少不拆、一道不出
  assert.deepEqual(pickQuestions(src, status(['s1', 's2', 's3', 'z1']), { ...base, count: 2 }), [])

  // 习题本里的题会再出：没做过的单元装不进剩下的位置时，用它补
  const review = pickQuestions(src, status(['s1', 's2', 's3', 'z1', 'h1', 'h2', 'h3'], ['s2']), { ...base, count: 1 })
  assert.deepEqual(review, ['s2'])

  // 不再「新题优先」：习题本里的 s2 和没做过的两个整组混在一个池子里，
  // 题量给足（9）时一起出
  const mixed = pickQuestions(src, status(['s1', 's2', 's3', 'z1'], ['s2']), { ...base, count: 9 })
  assert.deepEqual([...mixed].sort(), ['g1', 'g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 's2'])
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
  // 蒙对的题和没做过的不分层：9 题全出（两个整组 + 蒙对的 s2）
  const guessedTogether = pickQuestions(src, status(['s1', 's2', 's3', 'z1'], [], [], ['s2']), { ...base, count: 9 })
  assert.deepEqual([...guessedTogether].sort(), ['g1', 'g2', 'g3', 'g4', 'g5', 'h1', 'h2', 'h3', 's2'])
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
  // 判断推理的整组错题现在也成组：三道都在错题本里就按组出（无卷面记录，按 id 排）
  const wrongH = pickQuestions(src, status([], ['h1', 'h2', 'h3']), { ...base, count: 50, source: 'wrong' })
  assert.deepEqual(wrongH, ['h1', 'h2', 'h3'])
  // 资料分析的整组错题仍成组：定向资料分析重做时按组出
  const wrongG = pickQuestions(src, status([], ['g1', 'g2', 'g3']), {
    ...base,
    count: 50,
    source: 'wrong',
    modules: ['资料分析'],
  })
  assert.deepEqual(wrongG, ['g3', 'g1', 'g2'])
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
  // g3 在错题本里 → M1 整组（5 题）算在内；M2（3 题）整组没做过也是 fresh；s2 是 1 题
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
  // 池内同一材料的 3 题仍成组（无卷面记录，按 id 排）
  assert.deepEqual(picked, ['h1', 'h2', 'h3'])
  src.db.close()
})

// —— 材料组优先、散题垫底 ——

/** 只有表结构的小题库，测试自己插题：put(题号列表, 材料 id, 模块, 大类, 地区)，散题材料传 null */
function bareFixture() {
  const db = new DatabaseSync(':memory:')
  db.exec("CREATE TABLE questions (qid TEXT, module TEXT, category TEXT, material_id TEXT, region TEXT, broken INTEGER DEFAULT 0, qtype TEXT DEFAULT 'single')")
  db.exec('CREATE TABLE papers (qid TEXT, paper TEXT, region TEXT, year INTEGER, seq INTEGER)')
  const ins = db.prepare('INSERT INTO questions (qid, module, category, material_id, region, broken) VALUES (?, ?, ?, ?, ?, ?)')
  const put = (qids: string[], material: string | null, module = '资料分析', category = '增长', region = '') => {
    for (const q of qids) ins.run(q, module, category, material, region, 0)
  }
  return { db, put, query: <T>(sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as T[] }
}

/** 材料组 M1：a1..a5（5 题）、M2：b1..b5（5 题）、M3：c1..c6（6 题），散题 t1..t8 */
function orderFixture() {
  const src = bareFixture()
  src.put(['a1', 'a2', 'a3', 'a4', 'a5'], 'M1')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5'], 'M2')
  src.put(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], 'M3')
  src.put(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'], null, '资料分析', '综合')
  return src
}

test('优先精确凑满题量：10 题选 5+5 两组，而不是 6 题组 + 散题', () => {
  const src = orderFixture()
  for (let run = 0; run < 10; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['资料分析'] })
    assert.equal(picked.length, 10)
    // 恰好两个 5 题组整组出现；6 题组和散题都不出现
    assert.equal(picked.filter((q) => q[0] === 'c' || q[0] === 't').length, 0)
    assert.equal(picked.filter((q) => q[0] === 'a').length, 5)
    assert.equal(picked.filter((q) => q[0] === 'b').length, 5)
  }
  src.db.close()
})

test('凑不出精确值时留最少空位：15 题 = 5+6 两组 + 4 道散题垫底', () => {
  const src = orderFixture()
  const picked = pickQuestions(src, none(), { ...base, count: 15, modules: ['资料分析'] })
  assert.equal(picked.length, 15)
  // 组的部分是 5+6=11（不超过 15 的最大组组合），剩下 4 题用散题
  assert.equal(picked.filter((q) => q[0] === 'c').length, 6)
  assert.equal(picked.filter((q) => q[0] === 'a' || q[0] === 'b').length, 5)
  assert.equal(picked.filter((q) => q[0] === 't').length, 4)
  // 散题全部排在组的后面
  const firstSingle = picked.findIndex((q) => q[0] === 't')
  assert.ok(firstSingle > 0)
  assert.ok(picked.slice(0, firstSingle).every((q) => q[0] !== 't'))
  assert.ok(picked.slice(firstSingle).every((q) => q[0] === 't'))
  src.db.close()
})

test('散题垫底：散题不得插在两个组之间', () => {
  const src = orderFixture()
  for (let run = 0; run < 30; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 13, modules: ['资料分析'] })
    assert.equal(picked.length, 13)
    // 13 = 5+6 两组 + 2 散：一旦出现散题，后面就不能再出现组题
    let seenSingle = false
    for (const q of picked) {
      if (q[0] === 't') seenSingle = true
      else assert.ok(!seenSingle, `散题后面又出现了组题：${picked.join(',')}`)
    }
    assert.ok(seenSingle, '13 题里应有散题垫底')
  }
  src.db.close()
})

test('只有一个 6 题组、其余散题：10 题 = 6 题组连续在前 + 4 道散题垫底', () => {
  const src = bareFixture()
  src.put(['d1', 'd2', 'd3', 'd4', 'd5', 'd6'], 'M9')
  src.put(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'], null, '资料分析', '综合')
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['资料分析'] })
    assert.equal(picked.length, 10)
    // 组在前且连续，散题垫底，每次垫的散题可以不同
    assert.ok(picked.slice(0, 6).every((q) => q[0] === 'd'), `组没有连续排在最前：${picked.join(',')}`)
    assert.ok(picked.slice(6).every((q) => q[0] === 't'))
    assert.equal(new Set(picked).size, 10)
  }
  src.db.close()
})

test('无组纯散题：只能出散题时正常补位', () => {
  const src = fixture()
  const picked = pickQuestions(src, none(), { ...base, count: 2, modules: ['数量关系'] })
  assert.equal(picked.length, 2)
  assert.ok(picked.every((q) => ['s1', 's2', 's3'].includes(q)))
  assert.equal(new Set(picked).size, 2)
  src.db.close()
})

test('组的总量填不满题量：组有多少装多少，散题垫底', () => {
  const src = orderFixture()
  const picked = pickQuestions(src, none(), { ...base, count: 30, modules: ['资料分析'] })
  // 池里一共 16 题在组里 + 8 道散题，全出且不重复
  assert.equal(picked.length, 24)
  const all = [
    'a1', 'a2', 'a3', 'a4', 'a5',
    'b1', 'b2', 'b3', 'b4', 'b5',
    'c1', 'c2', 'c3', 'c4', 'c5', 'c6',
    't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8',
  ]
  assert.deepEqual([...picked].sort(), [...all].sort())
  src.db.close()
})

test('不分层后组优先与散题垫底照样成立：review 的组在前，fresh 散题垫底', () => {
  const src = bareFixture()
  src.put(['r1', 'r2', 'r3', 'r4'], 'R1')
  src.put(['u1', 'u2', 'u3'], null, '资料分析', '综合')
  // R1 全做过、r1 在习题本里；u1..u3 没做过：合并成一个池子装题
  const picked = pickQuestions(src, status(['r1', 'r2', 'r3', 'r4'], ['r1']), {
    ...base,
    count: 8,
    modules: ['资料分析'],
  })
  // 池里一共 7 题：定向资料分析的组优先装不变（凑不满 8 取 R1 整组），散题垫底
  assert.equal(picked.length, 7)
  assert.deepEqual(picked.slice(0, 4), ['r1', 'r2', 'r3', 'r4'])
  assert.deepEqual([...picked.slice(4)].sort(), ['u1', 'u2', 'u3'])
  src.db.close()
})

test('随机性：凑满同一题量的等价组合会变化', () => {
  // 尺寸 3/4/5/6/7/8 各一组：11 题只能由 3+8、4+7、5+6 凑出，多次组卷应出现不同组合
  const src = bareFixture()
  const put = (prefix: string, size: number, material: string) => {
    src.put(Array.from({ length: size }, (_, i) => `${prefix}${i + 1}`), material)
  }
  put('n', 3, 'R3')
  put('o', 4, 'R4')
  put('p', 5, 'R5')
  put('q', 6, 'R6')
  put('w', 7, 'R7')
  put('x', 8, 'R8')
  src.put(['t1', 't2', 't3', 't4'], null, '资料分析', '综合')
  const shapes = new Set<string>()
  for (let run = 0; run < 40; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 11, modules: ['资料分析'] })
    // 每次都应精确凑满 11 题，不用散题；用到了哪些尺寸的组会变化
    assert.equal(picked.length, 11)
    assert.ok(picked.every((q) => q[0] !== 't'), `应全部用材料组凑满：${picked.join(',')}`)
    shapes.add([...picked].map((q) => q[0]).sort().join(''))
  }
  assert.ok(shapes.size >= 2, `多次组卷应出现不同的等价组合，实际只有：${[...shapes].join(' / ')}`)
  src.db.close()
})

// —— 选多组时按地区打散 ——

test('选多组时按地区打散：同尺寸候选跨地区时，两组应来自不同地区', () => {
  const src = bareFixture()
  // 三个 5 题组：上海两个、北京一个（模拟政治理论沪4京1的情形）
  src.put(['a1', 'a2', 'a3', 'a4', 'a5'], 'M1', '资料分析', '增长', '上海')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5'], 'M2', '资料分析', '增长', '上海')
  src.put(['c1', 'c2', 'c3', 'c4', 'c5'], 'M3', '资料分析', '增长', '北京')
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['资料分析'] })
    assert.equal(picked.length, 10)
    const sh = picked.filter((q) => q[0] === 'a' || q[0] === 'b').length
    const bj = picked.filter((q) => q[0] === 'c').length
    assert.equal(sh, 5, `应有且只有一个上海组：${picked.join(',')}`)
    assert.equal(bj, 5, `北京组应被选上以混开地区：${picked.join(',')}`)
  }
  src.db.close()
})

test('只有同一地区的组时允许同源：填满优先于地区打散', () => {
  const src = bareFixture()
  src.put(['a1', 'a2', 'a3', 'a4', 'a5'], 'M1', '资料分析', '增长', '上海')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5'], 'M2', '资料分析', '增长', '上海')
  const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['资料分析'] })
  // 池里只有上海的组：两个 5 题组都出（同源），不因打散而少出题
  assert.equal(picked.length, 10)
  assert.deepEqual(
    [...picked].sort(),
    [...['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'b3', 'b4', 'b5']].sort(),
  )
  src.db.close()
})

test('跨尺寸精确解也按地区打散：11 题 = 6+5 两组来自不同地区', () => {
  const src = bareFixture()
  // 6 题组和 5 题组各两个，沪京各半：11 = 6+5 是唯一精确组合（走子集和游走路径）
  src.put(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'], 'M1', '资料分析', '增长', '上海')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5', 'b6'], 'M2', '资料分析', '增长', '北京')
  src.put(['c1', 'c2', 'c3', 'c4', 'c5'], 'M3', '资料分析', '增长', '上海')
  src.put(['d1', 'd2', 'd3', 'd4', 'd5'], 'M4', '资料分析', '增长', '北京')
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 11, modules: ['资料分析'] })
    assert.equal(picked.length, 11)
    // 不拆组：6 题组整组 + 5 题组整组，且两个地区不重合
    const sh = picked.filter((q) => q[0] === 'a' || q[0] === 'c').length
    assert.ok(sh === 6 || sh === 5, `两组应来自不同地区（上海侧题数只能是整组的 6 或 5）：${picked.join(',')}`)
    assert.ok(picked.every((q) => q[0] !== 't'), '应全部用材料组凑满')
  }
  src.db.close()
})

test('地区数不够时重复使用：20 题选 4 组，地区尽量混、题量不缩水', () => {
  const src = bareFixture()
  // 四个 5 题组：上海三个、北京一个
  src.put(['a1', 'a2', 'a3', 'a4', 'a5'], 'M1', '资料分析', '增长', '上海')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5'], 'M2', '资料分析', '增长', '上海')
  src.put(['c1', 'c2', 'c3', 'c4', 'c5'], 'M3', '资料分析', '增长', '上海')
  src.put(['d1', 'd2', 'd3', 'd4', 'd5'], 'M4', '资料分析', '增长', '北京')
  const picked = pickQuestions(src, none(), { ...base, count: 20, modules: ['资料分析'] })
  assert.equal(picked.length, 20)
  // 4 组全出（填满优先），北京组一定被交错进来
  assert.equal(picked.filter((q) => q[0] === 'd').length, 5)
  assert.equal(picked.filter((q) => q[0] !== 'd').length, 15)
  src.db.close()
})

test('材料组跨多地区时取主体地区：多数题所在地区决定打散归属', () => {
  const src = bareFixture()
  // M1 主要在上海（4/5），算上海组；M2 全在北京
  src.put(['a1', 'a2', 'a3', 'a4'], 'M1', '资料分析', '增长', '上海')
  src.put(['a5'], 'M1', '资料分析', '增长', '江苏')
  src.put(['b1', 'b2', 'b3', 'b4', 'b5'], 'M2', '资料分析', '增长', '北京')
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['资料分析'] })
    assert.equal(picked.length, 10)
    // 两个组应被打散：M1（主体上海）+ M2（北京）都在
    assert.equal(picked.filter((q) => q[0] === 'a').length, 5)
    assert.equal(picked.filter((q) => q[0] === 'b').length, 5)
  }
  src.db.close()
})

test('定向政治理论：材料组抽到就整组进，但不优先、不凑满', () => {
  const src = bareFixture()
  // 政治理论两个材料（沪/京各 5 题）；定向该模块时组仍是单元：抽到就整组进，随机先后
  src.put(['p1', 'p2', 'p3', 'p4', 'p5'], 'P1', '政治理论', '时政', '上海')
  src.put(['p6', 'p7', 'p8', 'p9', 'p10'], 'P2', '政治理论', '时政', '北京')
  for (let run = 0; run < 20; run++) {
    const picked = pickQuestions(src, none(), { ...base, count: 10, modules: ['政治理论'] })
    assert.equal(picked.length, 10)
    const idx = picked.map((q, i) => [q, i] as const)
    const sh = idx.filter(([q]) => Number(q.slice(1)) <= 5).map(([, i]) => i)
    const bj = idx.filter(([q]) => Number(q.slice(1)) > 5).map(([, i]) => i)
    for (const arr of [sh, bj]) {
      const s = [...arr].sort((a, b) => a - b)
      assert.ok(s.every((v, k) => v - s[0]! === k), `组被拆开：${picked.join(',')}`)
    }
  }
  // 题量装不下两个组时宁少不拆：8 题只出先抽到的那一个整组
  const eight = pickQuestions(src, none(), { ...base, count: 8, modules: ['政治理论'] })
  assert.equal(eight.length, 5)
  src.db.close()
})

test('多选、判断全系统默认不出（HIDDEN_QTYPES）：不在池里、不出整卷、显式点名也压住', () => {
  const src = fixture()
  const insT = src.db.prepare('INSERT INTO questions (qid, module, category, material_id, region, broken, qtype) VALUES (?, ?, ?, ?, ?, ?, ?)')
  insT.run('m1', '数量关系', '数学运算', null, '', 0, 'multi')
  insT.run('j1', '数量关系', '数学运算', null, '', 0, 'judge')
  const paper = src.db.prepare('INSERT INTO papers (qid, paper, region, year, seq) VALUES (?, ?, ?, ?, ?)')
  paper.run('m1', 'P2', '国考', 2021, 1)
  paper.run('j1', 'P2', '国考', 2021, 2)

  // 任何范围下都不出这两类
  const picked = pickQuestions(src, none(), { ...base, count: 20 })
  assert.ok(!picked.includes('m1') && !picked.includes('j1'))
  // 显式点名要 multi 也拿不到：全局规则压过 scope 参数（不支持配置）
  assert.deepEqual(pickQuestions(src, none(), { ...base, qtypes: ['multi'], count: 20 }), [])
  // 整卷也跳过这两类（卷面会跳题号）
  assert.deepEqual(pickPaperQuestions(src, 'P2'), [])
  src.db.close()
})

test('整套真题保证整卷完整：单题停练和标签停练都不跳过', () => {
  const src = fixture()
  // P 卷包含 g3, g1, g2, g5, g4, s1, s2, z1（按 seq 排，不含 b1）
  const full = pickPaperQuestions(src, 'P')
  assert.equal(full.length, 8)
  assert.ok(full.includes('g1') && full.includes('s1') && full.includes('z1'))
  src.db.close()
})

test('停练标签只跳过首页默认练习池，不影响错题本/收藏重做', () => {
  const src = fixture()
  const st: QuestionStatus = {
    ...status([], ['s1', 's2']),
    tags: new Map([
      ['s1', new Set(['平面拼合'])],
      ['s2', new Set(['一笔画'])],
      ['z1', new Set(['平面拼合'])],
    ]),
    retiredTags: new Set(['平面拼合']),
  }
  // 首页默认组卷与 poolSize 跳过打了停练标签的 s1 和 z1
  const picked = pickQuestions(src, st, { ...base, count: 50 })
  assert.ok(!picked.includes('s1') && !picked.includes('z1'))
  assert.ok(picked.includes('s2') && picked.includes('s3'))
  const size = poolSize(src, st, {})
  assert.equal(size.fresh + size.review, 10) // 12 题去掉 s1、z1 剩 10 题

  // 错题本重做（有 source）不受停练标签拦截，仍可重做 s1
  const redoWrong = pickQuestions(src, st, { ...base, source: 'wrong', count: 10 })
  assert.deepEqual([...redoWrong].sort(), ['s1', 's2'])
  src.db.close()
})
