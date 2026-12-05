import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { openBankDb, row } from './db'
import type { BankStatus, Subject } from '../shared/types'

interface MetaRow {
  value: string | null
}

/**
 * 一个科目的题库文件（data/bank/<subject>/<subject>.db），只读。
 * 题库结构由 scripts/import-*.ts 生成：
 *   meta(key, value)             —— version / built_at / subject
 *   questions(...)               —— 题目
 *   materials(...)               —— 申论给定材料
 *   question_materials(...)      —— 题目与材料的关联
 */
export class Bank {
  private db: DatabaseSync | null = null
  private status: BankStatus | null = null

  constructor(
    private readonly file: string,
    private readonly subject: Subject,
  ) {}

  /** 文件存在则打开；返回当前状态。可在下载新题库后再次调用以重新加载。 */
  load(): BankStatus | null {
    this.db?.close()
    this.db = null
    this.status = null
    if (!existsSync(this.file)) return null
    try {
      const db = openBankDb(this.file)
      const meta = (key: string) => row<MetaRow>(db, 'SELECT value FROM meta WHERE key = ?', key)?.value ?? null
      // 可作答的题数：行测题库用 broken 标出缺材料、做不了的题；别的科目没有这一列就是全部
      const usable = (sql: string) => Number(row<{ n: number }>(db, sql)?.n ?? 0)
      let count: number
      try {
        count = usable('SELECT COUNT(*) AS n FROM questions WHERE broken = 0')
      } catch {
        count = usable('SELECT COUNT(*) AS n FROM questions')
      }
      this.db = db
      this.status = {
        subject: this.subject,
        version: meta('version') ?? 'unknown',
        builtAt: meta('built_at') ?? '',
        questions: count,
      }
      return this.status
    } catch (err) {
      console.error(`[bank] failed to open ${this.file}:`, err)
      return null
    }
  }

  get ready(): boolean {
    return this.db !== null
  }

  get info(): BankStatus | null {
    return this.status
  }

  query<T>(sql: string, ...params: (string | number | null)[]): T[] {
    if (!this.db) throw new Error(`bank ${this.subject} is not loaded`)
    return this.db.prepare(sql).all(...params) as T[]
  }

  get<T>(sql: string, ...params: (string | number | null)[]): T | null {
    if (!this.db) throw new Error(`bank ${this.subject} is not loaded`)
    return (this.db.prepare(sql).get(...params) as T | undefined) ?? null
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
