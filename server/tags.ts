import type { DatabaseSync } from 'node:sqlite'
import { row, rows } from './db'
import type { TagInfo } from '../shared/types'

/**
 * 自定义标签：一行 = 一道题的一个标签（question_tags 表）。
 * 它只是个筛选项：错题本、收藏、作答记录按它筛，组卷时按它收窄范围；
 * 不扩大练习池、不改变出题逻辑，和收藏、错题本那些「标记」是两回事。
 * 打标入口在答题页 / 回看页；没答过的题也能打（和收藏一样）。
 * 随做题记录同步（id = qid + ':' + tag，一行一条记录，多设备按 updated_at 新者胜）。
 */

/** 一道题最多挂几个标签、标签最长多少字。防手滑的上限，不是产品规则 */
export const MAX_TAGS_PER_QUESTION = 20
export const MAX_TAG_LENGTH = 40

/** 整理用户输入：去首尾空白、丢空串、按输入顺序去重（不做同义词归一，标签本来就给自己看） */
export function normalizeTags(tags: string[]): string[] {
  const out: string[] = []
  for (const raw of tags) {
    const tag = raw.trim().slice(0, MAX_TAG_LENGTH)
    if (tag && !out.includes(tag)) out.push(tag)
    if (out.length >= MAX_TAGS_PER_QUESTION) break
  }
  return out
}

/** 这道题的标签，按添加的时间先后（早的在前，界面按这个顺序展示） */
export function tagsOf(db: DatabaseSync, qid: string): string[] {
  return rows<{ tag: string }>(
    db,
    'SELECT tag FROM question_tags WHERE qid = ? AND deleted = 0 ORDER BY created_at, id',
    qid,
  ).map((r) => r.tag)
}

/** 一批题各自的标签。列表页一次要一整页题的，别一题一查 */
export function tagsOfMany(db: DatabaseSync, qids: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  if (!qids.length) return out
  // SQLite 一条语句绑定的参数有上限，和 history.ts 同款分批
  for (let i = 0; i < qids.length; i += 500) {
    const part = qids.slice(i, i + 500)
    for (const r of rows<{ qid: string; tag: string }>(
      db,
      `SELECT qid, tag FROM question_tags WHERE deleted = 0 AND qid IN (${part.map(() => '?').join(',')}) ORDER BY created_at, id`,
      ...part,
    )) {
      const list = out.get(r.qid)
      if (list) list.push(r.tag)
      else out.set(r.qid, [r.tag])
    }
  }
  return out
}

/** 所有在用的标签和数目：用得多的在前，同数按字典序。侧栏筛选、打标补全都用它。
 *  只在标签池里（还没挂到任何题上，见 addTag）的标签也列出，数目是 0 */
export function allTags(db: DatabaseSync): TagInfo[] {
  return rows<{ tag: string; count: number }>(
    db,
    `SELECT tag, SUM(CASE WHEN qid = '' THEN 0 ELSE 1 END) AS count
       FROM question_tags WHERE deleted = 0 GROUP BY tag ORDER BY count DESC, tag`,
  )
}

/**
 * 新增一个标签：建一条「池行」（qid = ''，还没挂到任何题上），先让它出现在补全和筛选里，
 * 之后在哪道题上打标时才生成真实的题行。已有同名标签（不管挂没挂题）就不重复建。
 */
export function addTag(
  db: DatabaseSync,
  tag: string,
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): { tag: string; existed: boolean } {
  const [name] = normalizeTags([tag])
  if (!name) throw new Error('empty tag')
  const exists = row<{ n: number }>(db, 'SELECT 1 AS n FROM question_tags WHERE tag = ? AND deleted = 0', name)
  if (exists) return { tag: name, existed: true }
  db.prepare(
    'INSERT INTO question_tags (id, qid, tag, subject, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0)',
  ).run(`:${name}`, '', name, 'xingce', now, now)
  return { tag: name, existed: false }
}

/**
 * 全局改名：每条 (qid, from) 都变成 (qid, to)。同步的记录按 id（qid:tag）走，
 * 主键不能变，所以改名写成「旧行软删 + 新行落位」两条记录，别的设备并进来才不会残留旧标签。
 * 目标标签在同一题上已存在时，旧行软删就够了——两个标签合并成一个。
 */
export function renameTag(
  db: DatabaseSync,
  from: string,
  to: string,
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): { renamed: number; merged: number } {
  const source = rows<{ id: string; qid: string; subject: string; created_at: number }>(
    db,
    'SELECT id, qid, subject, created_at FROM question_tags WHERE tag = ? AND deleted = 0',
    from,
  )
  let renamed = 0
  let merged = 0
  db.exec('BEGIN')
  try {
    const hasTarget = db.prepare('SELECT 1 AS n FROM question_tags WHERE qid = ? AND tag = ? AND deleted = 0')
    const retire = db.prepare('UPDATE question_tags SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0')
    const place = db.prepare(
      `INSERT INTO question_tags (id, qid, tag, subject, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET deleted = 0, updated_at = excluded.updated_at`,
    )
    for (const r of source) {
      retire.run(now, r.id)
      if (hasTarget.get(r.qid, to)) {
        merged++
        continue
      }
      // created_at 保留：界面按添加顺序排，改名不打乱
      place.run(`${r.qid}:${to}`, r.qid, to, r.subject, r.created_at, now)
      renamed++
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { renamed, merged }
}

/** 全局删除一个标签：所有在用的行软删，留删除记录随同步走 */
export function deleteTag(db: DatabaseSync, tag: string, now: number = Date.now()): number {
  return Number(
    db.prepare('UPDATE question_tags SET deleted = 1, updated_at = ? WHERE tag = ? AND deleted = 0').run(now, tag).changes,
  )
}

/**
 * 整体设置一道题的标签：没提到的删掉（软删，留删除记录随同步走），新来的加上。
 * 重新加回以前删过的标签：复活那行，created_at 还记第一次的时间。
 */
export function setTags(
  db: DatabaseSync,
  qid: string,
  subject: string,
  tags: string[],
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): string[] {
  const want = normalizeTags(tags)
  const have = new Map(
    rows<{ id: string; tag: string; created_at: number; deleted: number }>(
      db,
      'SELECT id, tag, created_at, deleted FROM question_tags WHERE qid = ?',
      qid,
    ).map((r) => [r.tag, r]),
  )
  db.exec('BEGIN')
  try {
    const upsert = db.prepare(
      `INSERT INTO question_tags (id, qid, tag, subject, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET deleted = 0, updated_at = excluded.updated_at`,
    )
    for (const tag of want) {
      const prev = have.get(tag)
      upsert.run(prev ? prev.id : `${qid}:${tag}`, qid, tag, subject, prev?.created_at ?? now, now)
    }
    const remove = db.prepare('UPDATE question_tags SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0')
    for (const [tag, r] of have) if (!want.includes(tag)) remove.run(now, r.id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return want
}
