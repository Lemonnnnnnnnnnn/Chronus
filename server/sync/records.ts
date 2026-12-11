import type { DatabaseSync } from 'node:sqlite'

/**
 * 做题记录怎么同步。
 *
 * 仓库里每个设备一个目录，按月一个文件，一行一条记录：
 *   records/<设备>/<年-月>.jsonl
 *   {"t":"attempts","id":"…","u":1796000000000,"d":0,"c":{…其余各列…}}
 *
 * 每台设备只写自己的文件，所以推送不会互相冲突；拉取时把所有文件按记录取并集，
 * 同一条记录以 u（updated_at）新的为准。删除也是一条记录（d = 1），这样删除也能同步过去。
 */

/** 参与同步的表，以及每张表按哪个时间列分到月份文件里（列不在记录 c 里时按 u，即 updated_at） */
export const SYNC_TABLES = {
  sessions: 'started_at',
  attempts: 'answered_at',
  ai_cache: 'created_at',
  favorites: 'created_at',
  notes: 'updated_at',
  annotations: 'updated_at',
  question_tags: 'created_at',
  session_questions: 'updated_at',
  ai_sessions: 'created_at',
  ai_messages: 'created_at',
  app_settings: 'updated_at',
  shenlun_ref_answers: 'created_at',
  shenlun_material_categories: 'created_at',
  shenlun_materials: 'created_at',
  shenlun_rubrics: 'created_at',
} as const

export type SyncTable = keyof typeof SYNC_TABLES

/**
 * 每张表的主键列，记录里的 id 就是它。
 * 多数表是 id；favorites、notes 一题一条，主键是 qid；app_settings 的主键是 key。
 */
const SYNC_KEYS: Record<SyncTable, string> = {
  sessions: 'id',
  attempts: 'id',
  ai_cache: 'id',
  favorites: 'qid',
  notes: 'qid',
  annotations: 'id',
  question_tags: 'id',
  session_questions: 'id',
  ai_sessions: 'id',
  ai_messages: 'id',
  app_settings: 'key',
  shenlun_ref_answers: 'id',
  shenlun_material_categories: 'id',
  shenlun_materials: 'id',
  shenlun_rubrics: 'id',
}

/** 每条记录都带着的三个列：主键、更新时间、是否删除 */
const BASE_COLUMNS = new Set(['updated_at', 'deleted'])

export interface RecordLine {
  t: SyncTable
  id: string
  /** updated_at（毫秒）。合并时谁新听谁的 */
  u: number
  /** deleted */
  d: 0 | 1
  /** 这张表里除主键 / updated_at / deleted 之外的列 */
  c: Record<string, unknown>
}

type SqlValue = string | number | bigint | Uint8Array | null

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const isTable = (v: unknown): v is SyncTable => typeof v === 'string' && Object.hasOwn(SYNC_TABLES, v)

/**
 * 一条记录的主键。主键不是 id 的表，旧记录的键可能在 c 的主键列里：
 * 早期版本把每张表的主键都当成 id，favorites、notes 写出去的 id 是字符串 "undefined"，真正的键只在 c.qid 里。
 */
const keyOf = (table: SyncTable, line: Record<string, unknown>): unknown => {
  const key = SYNC_KEYS[table]
  if (key === 'id') return line.id
  const column = isRecord(line.c) ? line.c[key] : undefined
  if (typeof column === 'string' && column) return column
  return line.id === 'undefined' ? undefined : line.id
}

/** 一行文本也不超过几百字节，坏行直接跳过，不让一条坏记录拖垮整次同步 */
export function parseLines(text: string): RecordLine[] {
  const out: RecordLine[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    let v: unknown
    try {
      v = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isRecord(v) || !isTable(v.t) || typeof v.u !== 'number' || !Number.isFinite(v.u)) continue
    const id = keyOf(v.t, v)
    if (typeof id !== 'string' || !id) continue
    out.push({ t: v.t, id, u: v.u, d: v.d === 1 ? 1 : 0, c: isRecord(v.c) ? v.c : {} })
  }
  return out
}

export function encodeLines(lines: RecordLine[]): string {
  return lines.length ? lines.map((l) => JSON.stringify(l)).join('\n') + '\n' : ''
}

/** 记录所在的月份文件名（本机时区的年月） */
export function monthOf(line: RecordLine): string {
  const time = line.c[SYNC_TABLES[line.t]]
  const ms = typeof time === 'number' && Number.isFinite(time) ? time : line.u
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 把本地新增或改动过的记录整理成待推送的行。since 取上次推送的时刻 */
export function pendingLines(db: DatabaseSync, since: number): RecordLine[] {
  const out: RecordLine[] = []
  for (const table of Object.keys(SYNC_TABLES) as SyncTable[]) {
    const columns = tableColumns(db, table)
    if (!columns) continue
    const key = SYNC_KEYS[table]
    const rows = db.prepare(`SELECT * FROM "${table}" WHERE updated_at > ?`).all(since) as Record<string, unknown>[]
    for (const row of rows) {
      const c: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row)) if (k !== key && !BASE_COLUMNS.has(k)) c[k] = v
      out.push({ t: table, id: String(row[key]), u: Number(row.updated_at), d: row.deleted === 1 ? 1 : 0, c })
    }
  }
  return out
}

export function countPending(db: DatabaseSync, since: number): number {
  let n = 0
  for (const table of Object.keys(SYNC_TABLES) as SyncTable[]) {
    if (!tableColumns(db, table)) continue
    const r = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE updated_at > ?`).get(since) as { n: number }
    n += Number(r.n)
  }
  return n
}

/**
 * 把远端文件里的记录并进本地库。
 * 本地没有的插入；本地有的，远端更新才覆盖；本地一样新或更新的不动。
 * applied 是这次真正写进本地库的记录（调用方据此不把它们再推回去）。
 */
export function applyLines(
  db: DatabaseSync,
  lines: RecordLine[],
): { added: number; updated: number; skipped: number; applied: RecordLine[] } {
  const result = { added: 0, updated: 0, skipped: 0, applied: [] as RecordLine[] }
  db.exec('BEGIN')
  try {
    for (const line of lines) {
      const columns = tableColumns(db, line.t)
      if (!columns) continue
      const key = SYNC_KEYS[line.t]
      const local = db.prepare(`SELECT * FROM "${line.t}" WHERE "${key}" = ?`).get(line.id) as Record<string, unknown> | undefined
      // u 相等时也保留本地：同一条记录两边一样，没必要来回覆盖
      if (local && Number(local.updated_at) >= line.u) continue

      const c: Record<string, unknown> = { ...line.c }
      // 本地表新增了不带默认值的列，而这条记录比它早：沿用本地已有的值，没有就只能跳过
      const missing = columns.required.filter((name) => !(name in c))
      if (missing.length) {
        if (!local) {
          result.skipped++
          continue
        }
        for (const name of missing) c[name] = local[name]
      }

      const names = [key, ...BASE_COLUMNS, ...columns.all.filter((name) => name !== key && name in c)]
      const value = (name: string): SqlValue =>
        name === key ? line.id : name === 'updated_at' ? line.u : name === 'deleted' ? line.d : toParam(c[name])
      try {
        db.prepare(
          `INSERT OR REPLACE INTO "${line.t}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
        ).run(...names.map(value))
        if (local) result.updated++
        else result.added++
        result.applied.push(line)
      } catch (err) {
        // 一条记录写不进去（比如违反唯一约束）不影响其余的
        console.warn(`[sync] cannot apply ${line.t}/${line.id}:`, err)
        result.skipped++
      }
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return result
}

/** 把要推送的记录并进远端文件原有的内容：同一条记录留新的，其余保持原样、新记录排在后面 */
export function mergeFile(existing: string, lines: RecordLine[]): string {
  const merged = new Map<string, RecordLine>()
  for (const line of parseLines(existing)) merged.set(`${line.t}\u0000${line.id}`, line)
  for (const line of lines) {
    const key = `${line.t}\u0000${line.id}`
    const prev = merged.get(key)
    if (!prev || line.u >= prev.u) merged.set(key, line)
  }
  return encodeLines([...merged.values()])
}

function toParam(v: unknown): SqlValue {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  return null
}

interface ColumnInfo {
  all: string[]
  /** 不允许为空、又没有默认值的列（主键 / updated_at / deleted 除外，它们总是带着） */
  required: string[]
}

const columnCache = new WeakMap<DatabaseSync, Map<SyncTable, ColumnInfo | null>>()

/** 表的列。表不存在（将来的表、旧版本的库）返回 null */
export function tableColumns(db: DatabaseSync, table: SyncTable): ColumnInfo | null {
  let cache = columnCache.get(db)
  if (!cache) columnCache.set(db, (cache = new Map()))
  const hit = cache.get(table)
  if (hit !== undefined) return hit

  const info = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string; notnull: number; dflt_value: unknown }[]
  const result: ColumnInfo | null = info.length
    ? {
        all: info.map((c) => c.name),
        required: info
          .filter((c) => c.notnull && c.dflt_value === null && c.name !== SYNC_KEYS[table] && !BASE_COLUMNS.has(c.name))
          .map((c) => c.name),
      }
    : null
  cache.set(table, result)
  return result
}
