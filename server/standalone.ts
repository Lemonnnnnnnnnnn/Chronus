import { readFileSync } from 'node:fs'
import path from 'node:path'
import { listen } from './listen'
import { createApp } from './index'
import { createFileSecretStore } from './secrets'

// 开发用：不依赖 Electron，单独跑接口服务。只监听本机，不校验令牌。
// 用法：tsx watch server/standalone.ts
//   CHRONUS_PORT      端口，默认 8787
//   CHRONUS_DATA_DIR  数据目录，默认项目下的 data/
//   CHRONUS_GITHUB_API  开发时把 GitHub 接口指到别处（仿制服务），不填就是真的 GitHub

const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }

const port = Number(process.env.CHRONUS_PORT ?? 8787)
const dataDir = process.env.CHRONUS_DATA_DIR ?? path.resolve('data')

const { app, close, sync } = createApp({
  dataDir,
  version: pkg.version,
  token: null,
  staticDir: path.resolve('dist'),
  secrets: createFileSecretStore(path.join(dataDir, 'secrets.json')),
  // 开发时可以把 GitHub 接口指到本机的仿制服务：scripts/fake-github.ts
  githubEndpoint: process.env.CHRONUS_GITHUB_API,
})

const server = await listen(app.fetch, { port })
console.log(`[chronus] api listening on http://127.0.0.1:${server.port} (data: ${dataDir})`)

let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  await server.close().catch(() => {})
  await sync.flush(3000)
  close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
