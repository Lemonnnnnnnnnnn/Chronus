import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** 密钥存取接口。正式环境用系统钥匙串（见 electron/secrets.ts），这里只提供开发用的明文文件实现。 */
export interface SecretStore {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
}

export function createFileSecretStore(file: string): SecretStore {
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
    } catch {
      return {}
    }
  }
  const write = (data: Record<string, string>) => {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, file)
  }
  return {
    async get(name) {
      return read()[name] ?? null
    },
    async set(name, value) {
      const data = read()
      data[name] = value
      write(data)
    },
    async delete(name) {
      const data = read()
      delete data[name]
      write(data)
    },
  }
}
