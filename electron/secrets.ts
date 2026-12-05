import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { SecretStore } from '../server/secrets'

type Entry = { enc: string } | { v: string }

/**
 * 密钥存系统钥匙串（Windows DPAPI / macOS Keychain），密文落在数据目录的 secrets.json。
 * 钥匙串不可用时退回明文并在控制台告警——这种情况下绝不能悄悄把密钥当密文存。
 */
export function createKeychainSecretStore(file: string): SecretStore {
  const secure = safeStorage.isAsyncEncryptionAvailable().then((ok) => {
    if (!ok) console.warn('[chronus] system keychain unavailable, secrets will be stored in plaintext')
    return ok
  })

  const read = (): Record<string, Entry> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Entry>
    } catch {
      return {}
    }
  }
  const write = (data: Record<string, Entry>) => {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, file)
  }

  return {
    async get(name) {
      const entry = read()[name]
      if (!entry) return null
      if ('v' in entry) return entry.v
      try {
        return safeStorage.decryptString(Buffer.from(entry.enc, 'base64'))
      } catch (err) {
        console.error(`[chronus] cannot decrypt secret "${name}":`, err)
        return null
      }
    },
    async set(name, value) {
      const data = read()
      data[name] = (await secure)
        ? { enc: safeStorage.encryptString(value).toString('base64') }
        : { v: value }
      write(data)
    },
    async delete(name) {
      const data = read()
      delete data[name]
      write(data)
    },
  }
}
