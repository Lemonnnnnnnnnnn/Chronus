import type { Bank } from './bank'
import { SHENLUN_MODULES, HIDDEN_QTYPES, type BankInfo, type PaperInfo } from '../shared/types'

/** 模块的固定展示顺序：练习里主刷的在前，数量关系刷得少垫底 */
export const MODULE_ORDER = ['言语理解与表达', '判断推理', '资料分析', '常识判断', '政治理论', '数量关系']

const rank = (m: string, subject: 'xingce' | 'shenlun') => {
  const order: readonly string[] = subject === 'shenlun' ? SHENLUN_MODULES : MODULE_ORDER
  const i = order.indexOf(m)
  return i < 0 ? order.length : i
}

/** 题库里的一套套真题：卷名、年份、地区、可作答题数。新的在前、题多的在前 */
export function papersInfo(bank: Bank): PaperInfo[] {
  return bank
    .query<{ paper: string; region: string | null; year: number | null; questions: number }>(
      // 题数按实际可练算：多选、判断全系统不练（见 HIDDEN_QTYPES），整卷列表里不计它们
      `SELECT p.paper AS paper, MAX(p.region) AS region, MAX(p.year) AS year, COUNT(DISTINCT p.qid) AS questions
         FROM papers p JOIN questions q ON q.qid = p.qid AND q.broken = 0
          AND q.qtype NOT IN (${HIDDEN_QTYPES.map((q) => `'${q}'`).join(',')})
        GROUP BY p.paper
        ORDER BY year DESC, questions DESC, paper`,
    )
    .map((p) => ({ paper: p.paper, region: p.region ?? '', year: p.year ?? 0, questions: p.questions }))
}

/** 题库概览：各模块和大类的可作答题数、可选的年份和地区（行测 / 申论各自按自身表结构查） */
export function bankInfo(bank: Bank): BankInfo {
  const subject = bank.info?.subject ?? 'xingce'
  if (subject === 'shenlun') {
    const rows = bank.query<{ module: string; category: string; n: number }>(
      'SELECT module, category, COUNT(*) AS n FROM questions GROUP BY 1, 2 ORDER BY 3 DESC',
    )
    const byModule = new Map<string, { category: string; count: number }[]>()
    for (const r of rows) byModule.set(r.module, [...(byModule.get(r.module) ?? []), { category: r.category, count: r.n }])
    const modules = [...byModule.entries()]
      .sort((a, b) => rank(a[0], 'shenlun') - rank(b[0], 'shenlun'))
      .map(([module, categories]) => ({
        module,
        count: categories.reduce((s, c) => s + c.count, 0),
        categories,
      }))
    const years = bank.query<{ value: number; count: number }>(
      'SELECT year AS value, COUNT(*) AS count FROM questions WHERE year > 0 GROUP BY year ORDER BY year DESC',
    )
    const regions = bank.query<{ value: string; count: number }>(
      "SELECT region AS value, COUNT(*) AS count FROM questions WHERE region != '' GROUP BY region ORDER BY count DESC, value",
    )
    return {
      subject: 'shenlun',
      version: bank.info?.version ?? '',
      questions: modules.reduce((s, m) => s + m.count, 0),
      modules,
      years,
      regions,
    }
  }

  const rows = bank.query<{ module: string; category: string; n: number }>(
    'SELECT module, category, COUNT(*) AS n FROM questions WHERE broken = 0 GROUP BY 1, 2 ORDER BY 3 DESC',
  )
  const byModule = new Map<string, { category: string; count: number }[]>()
  for (const r of rows) byModule.set(r.module, [...(byModule.get(r.module) ?? []), { category: r.category, count: r.n }])
  const modules = [...byModule.entries()]
    .sort((a, b) => rank(a[0], 'xingce') - rank(b[0], 'xingce'))
    .map(([module, categories]) => ({
      module,
      count: categories.reduce((s, c) => s + c.count, 0),
      categories,
    }))

  // 年份、地区按题目去重：同一道题可能出现在多套卷子里
  const years = bank.query<{ value: number; count: number }>(
    `SELECT p.year AS value, COUNT(DISTINCT p.qid) AS count
       FROM papers p JOIN questions q ON q.qid = p.qid AND q.broken = 0
      WHERE p.year IS NOT NULL
      GROUP BY p.year
      ORDER BY p.year DESC`,
  )
  const regions = bank.query<{ value: string; count: number }>(
    `SELECT p.region AS value, COUNT(DISTINCT p.qid) AS count
       FROM papers p JOIN questions q ON q.qid = p.qid AND q.broken = 0
      WHERE p.region IS NOT NULL
      GROUP BY p.region
      ORDER BY count DESC, value`,
  )

  return {
    subject: bank.info?.subject ?? 'xingce',
    version: bank.info?.version ?? '',
    questions: modules.reduce((s, m) => s + m.count, 0),
    modules,
    years,
    regions,
  }
}
