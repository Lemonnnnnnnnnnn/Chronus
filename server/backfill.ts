import type { DatabaseSync } from 'node:sqlite'
import { rows } from './db'
import type { Subject } from '../shared/types'

/**
 * 迁移 11 给 attempts 加了 region/year（作答时从题库冗余过来，module/category 同款）。
 * 历史作答没有这两列，靠这里的回填补上；「已做过的题在哪个地区、哪一年」才筛得动。
 */

/** 只用到 Bank 的这两个成员；测试里可以用假题库替代 */
export interface ScopeBank {
  ready: boolean
  query<T>(sql: string, ...params: (string | number | null)[]): T[]
}

/** SQLite 一条语句里绑定的参数有上限，一次最多查这么多道题 */
const CHUNK = 500

/**
 * 按 qid 把作答记录里缺的地区、年份从题库补上。幂等：只碰 region 还是 NULL 的行。
 *
 * 回填会更新 updated_at，补全的记录因此作为新版本随同步扩散到别的设备——
 * 两台设备各自回填的内容一致（region/year 是题目的确定属性），合并不冲突；
 * 同步分月文件按 answered_at 归档，bump updated_at 不影响记录所在的月份文件。
 *
 * 题库没装时跳过，装好后会再调（service.ts 装完题库触发）；题库里也没有的 qid 留 NULL，
 * 统计里归「未分类」，下次启动还会再试。
 */
export function backfillAttemptScope(db: DatabaseSync, banks: Partial<Record<Subject, ScopeBank>>): number {
  const missing = rows<{ qid: string; subject: string }>(
    db,
    'SELECT DISTINCT qid, subject FROM attempts WHERE region IS NULL AND deleted = 0',
  )
  if (!missing.length) return 0
  const now = Date.now()
  const update = db.prepare('UPDATE attempts SET region = ?, year = ?, updated_at = ? WHERE qid = ? AND region IS NULL')
  let n = 0
  for (const subject of ['xingce', 'shenlun'] as Subject[]) {
    const bank = banks[subject]
    if (!bank?.ready) continue
    const qids = missing.filter((m) => m.subject === subject).map((m) => m.qid)
    for (let i = 0; i < qids.length; i += CHUNK) {
      const part = qids.slice(i, i + CHUNK)
      const found = bank.query<{ qid: string; region: string | null; year: number | null }>(
        `SELECT qid, region, year FROM questions WHERE qid IN (${part.map(() => '?').join(',')})`,
        ...part,
      )
      db.exec('BEGIN')
      try {
        for (const q of found) {
          // 题库里本来就没有地区年份的题：补不上，下次启动还会查到它，但不能再写——
          // 每次启动都 bump updated_at 会把同一条记录反复推给同步
          if (q.region === null && q.year === null) continue
          n += Number(update.run(q.region, q.year, now, q.qid).changes)
        }
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  }
  return n
}
