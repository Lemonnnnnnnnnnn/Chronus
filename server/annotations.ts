import type { DatabaseSync } from 'node:sqlite'
import { newId } from './ids'
import { row, rows } from './db'
import type { Annotation, AnnotationColor, AnnotationField } from '../shared/types'

/** 划词批注：锚定数据（原文 + 前后文）和批注文字、颜色都在这一张表里，随做题记录同步。 */

interface AnnotationRow {
  id: string
  qid: string
  field: string
  quote: string
  prefix: string
  suffix: string
  color: string
  note: string
  updated_at: number
}

const toAnnotation = (r: AnnotationRow): Annotation => ({
  id: r.id,
  qid: r.qid,
  field: r.field as AnnotationField,
  quote: r.quote,
  prefix: r.prefix,
  suffix: r.suffix,
  color: r.color as AnnotationColor,
  note: r.note,
  updatedAt: r.updated_at,
})

export function listAnnotations(db: DatabaseSync, qid: string): Annotation[] {
  return rows<AnnotationRow>(
    db,
    'SELECT * FROM annotations WHERE qid = ? AND deleted = 0 ORDER BY created_at',
    qid,
  ).map(toAnnotation)
}

export interface NewAnnotationInput {
  qid: string
  subject: string
  field: AnnotationField
  quote: string
  prefix?: string
  suffix?: string
  color: AnnotationColor
  note?: string
}

export function createAnnotation(db: DatabaseSync, input: NewAnnotationInput): Annotation {
  const id = newId()
  const now = Date.now()
  db.prepare(
    `INSERT INTO annotations (id, qid, subject, field, quote, prefix, suffix, color, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.qid, input.subject, input.field, input.quote, input.prefix ?? '', input.suffix ?? '', input.color, input.note ?? '', now, now)
  return { id, qid: input.qid, field: input.field, quote: input.quote, prefix: input.prefix ?? '', suffix: input.suffix ?? '', color: input.color, note: input.note ?? '', updatedAt: now }
}

export function updateAnnotation(
  db: DatabaseSync,
  id: string,
  patch: { color?: AnnotationColor; note?: string },
): Annotation | null {
  const now = Date.now()
  const sets: string[] = ['updated_at = ?']
  const args: (string | number)[] = [now]
  if (patch.color !== undefined) {
    sets.push('color = ?')
    args.push(patch.color)
  }
  if (patch.note !== undefined) {
    sets.push('note = ?')
    args.push(patch.note)
  }
  const changes = db.prepare(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ? AND deleted = 0`).run(...args, id).changes
  if (!changes) return null
  const r = row<AnnotationRow>(db, 'SELECT * FROM annotations WHERE id = ?', id)
  return r ? toAnnotation(r) : null
}

/** 批注删除是软删（留一条删除记录，同步用） */
export function removeAnnotation(db: DatabaseSync, id: string): boolean {
  const changes = db.prepare('UPDATE annotations SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0').run(Date.now(), id).changes
  return changes > 0
}
