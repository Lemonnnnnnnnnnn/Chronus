import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname } from 'node:path'
import { migrate } from './migrate'

/** 作答记录库，可写 */
export function openAppDb(file: string): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  migrate(db)
  return db
}

/** 题库文件，只读打开；题库只能由导入脚本或同步下载替换 */
export function openBankDb(file: string): DatabaseSync {
  return new DatabaseSync(file, { readOnly: true })
}

/** 行值统一成普通对象，方便调用方断言类型 */
export function rows<T>(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}

export function row<T>(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): T | null {
  return (db.prepare(sql).get(...params) as T | undefined) ?? null
}
