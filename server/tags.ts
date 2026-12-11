import type { DatabaseSync } from 'node:sqlite'
import { row, rows } from './db'
import type { TagInfo } from '../shared/types'

/**
 * 自定义标签：一行 = 一道题的一个标签（question_tags 表）。
 * 它只是个筛选项：错题本、收藏、作答记录按它筛，组卷时按它收窄范围；
 * 不扩大练习池、不改变出题逻辑，和收藏、错题本那些「标记」是两回事。
 * 打标入口在答题页 / 回看页；没答过的题也能打（和收藏一样）。
 * 随做题记录同步（id = qid + ':' + tag，一行一条记录，多设备按 updated_at 新者胜）。
 *
 * 标签按「大类」（题库一级模块：判断推理、资料分析……）隔离：给一道题打标时，
 * 补全只列同一大类的标签，别的题看不到不相干的技术词；二级模块（图形推理这种）暂不隔离。
 * 标签所属大类记在 module 列上：附着行打标时盖题目的 module，之后只能靠标签管理里的
 * 「归类」整体搬家（见 classifyTag）；module = '' 是未归类，只出现在标签管理里，
 * 不进任何打标补全。侧栏按标签名筛选不分大类（一个名字筛所有挂着它的题）。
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

/**
 * 标签条目：一行 = 一个（大类, 名字）组合的使用数。同名标签可以分属不同大类（各自独立），
 * 所以同一名字可能出现多行。不带 module：全部条目（标签管理按大类分组展示）；
 * 带 module：只列这个大类的（打标补全的选项池）。
 * 只在标签池里（还没挂到任何题上，见 addTag）的条目也列出，数目是 0。
 */
export function allTags(db: DatabaseSync, module?: string): TagInfo[] {
  if (module !== undefined) {
    return rows<TagInfo>(
      db,
      `SELECT tag, module, SUM(CASE WHEN qid = '' THEN 0 ELSE 1 END) AS count
         FROM question_tags WHERE deleted = 0 AND module = ? GROUP BY tag
        ORDER BY count DESC, tag`,
      module,
    )
  }
  return rows<TagInfo>(
    db,
    `SELECT tag, module, SUM(CASE WHEN qid = '' THEN 0 ELSE 1 END) AS count
       FROM question_tags WHERE deleted = 0 GROUP BY tag, module
      ORDER BY count DESC, tag`,
  )
}

/**
 * 新增一个标签条目：建一条「池行」（qid = ''，还没挂到任何题上），先让它出现在
 * 对应大类的补全和标签管理里，之后在哪道题上打标时才生成真实的题行。
 * 池行全局一行一名（id = ':' + 名字）：别的.module 里已有同名池行时，把它挪到这次要的大类——
 * 池行只是「打算用」的占位（数目恒为 0），最新一次的归属意图说了算；附着行不受影响。
 */
export function addTag(
  db: DatabaseSync,
  tag: string,
  module = '',
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): { tag: string; existed: boolean } {
  const [name] = normalizeTags([tag])
  if (!name) throw new Error('empty tag')
  const exists = row<{ n: number }>(
    db,
    'SELECT 1 AS n FROM question_tags WHERE tag = ? AND module = ? AND deleted = 0',
    name,
    module,
  )
  if (exists) return { tag: name, existed: true }
  // 科目目前只有行测有题库，池行先都记行测；申论标签池到时候按科目拆
  db.prepare(
    `INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at, deleted)
     VALUES (?, '', ?, 'xingce', ?, ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET deleted = 0, module = excluded.module, updated_at = excluded.updated_at`,
  ).run(`:${name}`, name, module, now, now)
  return { tag: name, existed: false }
}

/**
 * 大类内全局改名：这个大类里每条 (qid, from) 都变成 (qid, to)。同步的记录按 id（qid:tag）走，
 * 主键不能变，所以改名写成「旧行软删 + 新行落位」两条记录，别的设备并进来才不会残留旧标签。
 * 目标标签在同一题上已存在时（不管它属于哪个大类——同题同名单行），旧行软删就够了，两个标签合并成一个。
 * 池行撞上别的.module 的同名池行时，落位语句原地征用（挪到本大类），和 addTag 同一条规矩。
 */
export function renameTag(
  db: DatabaseSync,
  from: string,
  to: string,
  module = '',
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): { renamed: number; merged: number } {
  const source = rows<{ id: string; qid: string; subject: string; created_at: number }>(
    db,
    'SELECT id, qid, subject, created_at FROM question_tags WHERE tag = ? AND module = ? AND deleted = 0',
    from,
    module,
  )
  let renamed = 0
  let merged = 0
  db.exec('BEGIN')
  try {
    const hasTarget = db.prepare('SELECT 1 AS n FROM question_tags WHERE qid = ? AND tag = ? AND deleted = 0')
    const retire = db.prepare('UPDATE question_tags SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0')
    const place = db.prepare(
      `INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET deleted = 0, module = excluded.module, updated_at = excluded.updated_at`,
    )
    for (const r of source) {
      retire.run(now, r.id)
      if (hasTarget.get(r.qid, to)) {
        merged++
        continue
      }
      // created_at 保留：界面按添加顺序排，改名不打乱
      place.run(`${r.qid}:${to}`, r.qid, to, r.subject, module, r.created_at, now)
      renamed++
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { renamed, merged }
}

/**
 * 全局删除一个标签条目：这个大类里所有在用的行软删，留删除记录随同步走。
 * 别的大类里的同名标签是独立条目，不受影响。
 */
export function deleteTag(db: DatabaseSync, tag: string, module = '', now: number = Date.now()): number {
  return Number(
    db.prepare('UPDATE question_tags SET deleted = 1, updated_at = ? WHERE tag = ? AND module = ? AND deleted = 0')
      .run(now, tag, module)
      .changes,
  )
}

/**
 * 归类：把一个标签条目（某大类下的同名标签，含池行）整体挪到另一个大类。
 * 原地改 module：id（qid:tag）不变，同步层按同一行覆盖，别的设备收到的是普通更新；
 * 挪过去撞上目标大类的同名条目时自动合并成一条（同题同名单行，行之间不打架）。
 * 未归类（module = ''）的存量标签和放错大类的标签都靠它归队。
 */
export function classifyTag(
  db: DatabaseSync,
  tag: string,
  from: string,
  to: string,
  /** 测试里注入，好构造先后 */
  now: number = Date.now(),
): number {
  if (from === to) return 0
  return Number(
    db.prepare('UPDATE question_tags SET module = ?, updated_at = ? WHERE tag = ? AND module = ? AND deleted = 0')
      .run(to, now, tag, from)
      .changes,
  )
}

/**
 * 整体设置一道题的标签：没提到的删掉（软删，留删除记录随同步走），新来的加上。
 * module 是这道题的大类（服务端从题库解析），新行和复活的行都盖它。
 * 重新加回以前删过的标签：复活那行，created_at 还记第一次的时间；
 * 还挂着的行不动 module——归类过的标签不能被一次普通的保存改回去。
 */
export function setTags(
  db: DatabaseSync,
  qid: string,
  subject: string,
  module: string,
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
      `INSERT INTO question_tags (id, qid, tag, subject, module, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET
         deleted = 0,
         updated_at = excluded.updated_at,
         module = CASE WHEN question_tags.deleted = 1 THEN excluded.module ELSE question_tags.module END`,
    )
    for (const tag of want) {
      const prev = have.get(tag)
      upsert.run(prev ? prev.id : `${qid}:${tag}`, qid, tag, subject, module, prev?.created_at ?? now, now)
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
