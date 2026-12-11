import { Hono } from 'hono'
import type { DatabaseSync } from 'node:sqlite'
import type { Bank } from '../bank'
import type { SecretStore } from '../secrets'
import type { SyncService } from '../sync/service'
import type { Subject } from '../../shared/types'
import { registerAi } from './ai'
import { registerAnnotations } from './annotations'
import { registerAttempts } from './attempts'
import { registerBank } from './bank'
import { registerBook } from './book'
import { registerNotes } from './notes'
import { registerQuestions } from './questions'
import { registerSessions } from './sessions'
import { registerSettings } from './settings'
import { registerShenlun } from './shenlun'
import { registerStats } from './stats'
import { registerSync } from './sync'
import { registerTags } from './tags'
import { registerUploads } from './uploads'

export interface ApiDeps {
  db: DatabaseSync
  banks: Record<Subject, Bank>
  secrets: SecretStore
  /** 默认用全局 fetch；Electron 里换成 net.fetch 以跟随系统代理 */
  fetchImpl: typeof fetch
  /** 题库图片的内容；科目或文件名不对、图片不存在时返回 null */
  readImage(subject: string, name: string): Buffer | null
  /** 笔记图片的落盘目录（data/uploads），上传接口和同步引擎共用 */
  uploadsDir: string
  /** 记录有改动时调用 notify，稍后自动同步 */
  sync: SyncService
}

/** /api 下的全部接口。鉴权中间件在外层 createApp 里统一注册。 */
export function createApi(deps: ApiDeps): Hono {
  const api = new Hono()
  registerBank(api, deps)
  registerSessions(api, deps)
  registerQuestions(api, deps)
  registerAttempts(api, deps)
  registerBook(api, deps)
  registerAnnotations(api, deps)
  registerNotes(api, deps)
  registerStats(api, deps)
  registerTags(api, deps)
  registerUploads(api, deps)
  registerSettings(api, deps)
  registerShenlun(api, deps)
  registerAi(api, deps)
  registerSync(api, deps)
  return api
}
