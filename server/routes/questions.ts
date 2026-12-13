import type { Hono } from 'hono'
import { row, rows } from '../db'
import { htmlToText } from '../ai/html'
import { revealQuestion } from '../reveal'
import { tagsOf } from '../tags'
import type { SimilarQuestion } from '../../shared/types'
import type { ApiDeps } from './index'

interface PublicRow {
  qid: string
  module: string
  category: string
  kadian: string | null
  region: string | null
  year: number | null
  paper: string | null
  qtype: string
  stem: string
  options: string
  material: string | null
  has_image: number
  verified: number
}

/** 在行测题库里按 id 找题（申论题表结构不同，走 /api/shenlun/* 接口） */
export function findQuestion(deps: ApiDeps, qid: string): PublicRow | null {
  const bank = deps.banks.xingce
  if (!bank?.ready) return null
  return bank.get<PublicRow>(
    `SELECT qid, module, category, kadian, region, year, paper, qtype, stem, options, material, has_image, verified
       FROM questions WHERE qid = ?`,
    qid,
  )
}

/** 题目内容：提交之前能看到的，不含答案和解析 */
export function registerQuestions(api: Hono, deps: ApiDeps): void {
  api.get('/questions/stems', (c) => {
    // 要放在 /questions/:qid 前面注册
    const qids = [...new Set((c.req.queries('qids') ?? []).filter(Boolean))].slice(0, 100)
    const stems: Record<string, string> = {}
    for (const qid of qids) {
      const r = findQuestion(deps, qid)
      if (r) stems[qid] = htmlToText(r.stem).text
    }
    return c.json({ stems })
  })

  api.get('/questions/:qid', (c) => {
    const r = findQuestion(deps, c.req.param('qid'))
    if (!r) return c.json({ error: 'not_found' }, 404)
    return c.json({
      qid: r.qid,
      module: r.module,
      category: r.category,
      kadian: r.kadian,
      region: r.region,
      year: r.year,
      paper: r.paper,
      qtype: r.qtype,
      stem: r.stem,
      options: JSON.parse(r.options),
      material: r.material,
      hasImage: !!r.has_image,
      verified: !!r.verified,
    })
  })

  /** 题库行里同类题用得到的列（比 PublicRow 尖一些） */
  interface SimilarMetaRow {
    qid: string
    module: string
    category: string
    region: string | null
    year: number | null
    qtype: string
    stem: string
    has_image: number
  }

  // 题目栏的「同类题」：挂着相同自定义标签的其他题。标签全在本机应用库里，题面摘要从题库取。
  // 没打标签、题库没装时静默给空数组：这个入口是锦上添花，不值得报错打断回看
  api.get('/questions/:qid/similar', (c) => {
    const qid = c.req.param('qid')
    const bank = deps.banks.xingce
    if (!bank?.ready) return c.json({ items: [] as SimilarQuestion[] })
    const mine = tagsOf(deps.db, qid)
    if (!mine.length) return c.json({ items: [] as SimilarQuestion[] })

    // 共享标签数多的在前。候选先粗取一批，题库里找不到的（下架、换版本）在下一步滤掉
    const candidates = rows<{ qid: string; shared: number }>(
      deps.db,
      `SELECT qid, COUNT(DISTINCT tag) AS shared
         FROM question_tags
        WHERE deleted = 0 AND subject = 'xingce' AND qid != '' AND qid != ?
          AND tag IN (${mine.map(() => '?').join(',')})
        GROUP BY qid ORDER BY shared DESC LIMIT 24`,
      qid,
      ...mine,
    )
    const qids = candidates.map((r) => r.qid)
    if (!qids.length) return c.json({ items: [] as SimilarQuestion[] })

    // 共有的标签列表单独取一遍：标签名里可能出现任何字，不能用 GROUP_CONCAT 拼了再拆
    const shared = new Map<string, string[]>()
    for (const r of rows<{ qid: string; tag: string }>(
      deps.db,
      `SELECT qid, tag FROM question_tags
        WHERE deleted = 0 AND subject = 'xingce'
          AND tag IN (${mine.map(() => '?').join(',')}) AND qid IN (${qids.map(() => '?').join(',')})
        ORDER BY created_at, id`,
      ...mine,
      ...qids,
    )) {
      const list = shared.get(r.qid)
      if (list) list.push(r.tag)
      else shared.set(r.qid, [r.tag])
    }

    const metas = new Map(
      bank
        .query<SimilarMetaRow>(
          `SELECT qid, module, category, region, year, qtype, stem, has_image
             FROM questions WHERE qid IN (${qids.map(() => '?').join(',')})`,
          ...qids,
        )
        .map((r) => [r.qid, r]),
    )

    // 本机最近一次正式作答（排除临时重练，与作答记录口径一致）：给「做对/做错」标记，
    // 也给「解析」跳转的落点——会话 + 第几题，回看地址要用；没做过的题没有解析可看，前端只给做题
    const last = new Map<
      string,
      { session_id: string; result: string; position: number }
    >()
    for (const r of rows<{ qid: string; session_id: string; result: string; position: number }>(
      deps.db,
      // position 和 history.ts 同款：有题目清单按清单数，没有的按作答先后数
      `SELECT a.qid, a.session_id, a.result,
         CASE WHEN EXISTS (SELECT 1 FROM session_questions q WHERE q.session_id = a.session_id AND q.qid = a.qid)
              THEN (SELECT COUNT(*) FROM session_questions q WHERE q.session_id = a.session_id AND q.seq <= a.seq)
              ELSE (SELECT COUNT(*) FROM attempts b WHERE b.session_id = a.session_id AND b.deleted = 0 AND b.seq <= a.seq)
         END AS position
       FROM attempts a
       WHERE a.deleted = 0 AND a.ephemeral = 0 AND a.qid IN (${qids.map(() => '?').join(',')})
       ORDER BY a.answered_at`,
      ...qids,
    )) {
      last.set(r.qid, r)
    }

    const items: SimilarQuestion[] = []
    for (const cd of candidates) {
      const m = metas.get(cd.qid)
      if (!m || items.length >= 8) continue
      const text = htmlToText(m.stem).text
      const l = last.get(cd.qid)
      items.push({
        qid: cd.qid,
        module: m.module,
        category: m.category,
        year: m.year,
        region: m.region,
        qtype: m.qtype as SimilarQuestion['qtype'],
        stem: text.length > 80 ? `${text.slice(0, 80)}…` : text,
        hasImage: !!m.has_image,
        lastResult: (l?.result as SimilarQuestion['lastResult']) ?? null,
        review: l ? { sessionId: l.session_id, seq: l.position } : null,
        sharedTags: shared.get(cd.qid) ?? [],
      })
    }
    return c.json({ items })
  })

  // 回看已答过的题时用：这台设备上答过才给
  api.get('/questions/:qid/result', (c) => {
    const qid = c.req.param('qid')
    const answered = row<{ n: number }>(
      deps.db,
      'SELECT 1 AS n FROM attempts WHERE qid = ? AND deleted = 0 LIMIT 1',
      qid,
    )
    if (!answered) return c.json({ error: 'not_answered' }, 403)
    const reveal = revealQuestion(deps.banks, qid)
    if (!reveal) return c.json({ error: 'question_missing' }, 409)
    // 练习次数和错题本/收藏聚合同一口径：软删的、临时重练的不算
    const attemptCount =
      row<{ n: number }>(deps.db, 'SELECT COUNT(*) AS n FROM attempts WHERE qid = ? AND deleted = 0 AND ephemeral = 0', qid)?.n ?? 0
    return c.json({ ...reveal, attemptCount })
  })
}
