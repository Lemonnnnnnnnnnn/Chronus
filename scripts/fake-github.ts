import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listen } from '../server/listen'
import { BANK_MANIFEST_PATH, type BankManifest } from '../server/sync/bank'
import { createFakeGitHub } from '../server/sync/fakeGitHub'
import { writePack } from '../server/sync/pack'

/**
 * 开发用：在本机起一个仿 GitHub 接口的服务，在浏览器里验收同步和题库下载，不碰真的 GitHub。
 *
 *   npm run fake:github -- [--port 8799] [--publish data/bank/xingce]
 *
 * 仓库固定是 Lemonnnnnnnnnnn/chronus-data（私有）；任何以 github_pat_fake 开头的令牌都算有效，
 * 对这个仓库有读写权限。--publish 会把一个本地题库目录发布成 Release 附件，应用就能从这里「下载」题库。
 * 仓库内容只在内存里，服务重启就清空。
 */

const REPO = 'Lemonnnnnnnnnnn/chronus-data'
const TOKEN_PREFIX = 'github_pat_fake'
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

const argv = process.argv.slice(2)
const get = (flag: string): string | undefined => {
  const i = argv.indexOf(flag)
  return i >= 0 ? argv[i + 1] : undefined
}
const port = Number(get('--port') ?? 8799)
const publishDir = get('--publish')

// 不枚举令牌：只要前缀对就算一枚有效的读写令牌
const tokens = new Proxy<Record<string, { repos: string[]; contents: 'write' }>>({}, {
  get: (_target, key) => (typeof key === 'string' && key.startsWith(TOKEN_PREFIX) ? { repos: [REPO], contents: 'write' } : undefined),
})
const fake = createFakeGitHub({ repos: [REPO], tokens })

if (publishDir) {
  const dir = path.resolve(publishDir)
  const subject = path.basename(dir)
  const db = readFileSync(path.join(dir, `${subject}.db`))
  const bank = new DatabaseSync(path.join(dir, `${subject}.db`), { readOnly: true })
  const version = (bank.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string }).value
  bank.close()

  const work = mkdtempSync(path.join(tmpdir(), 'chronus-fake-publish-'))
  const names = readdirSync(path.join(dir, 'img'))
  const pack = writePack(path.join(dir, 'img'), names, path.join(work, 'pack'))
  const images = readFileSync(path.join(work, 'pack'))
  rmSync(work, { recursive: true, force: true })

  const manifest: BankManifest = {
    subjects: {
      [subject]: {
        version,
        questions: 0,
        releaseTag: `bank-${subject}-fake`,
        files: {
          db: { asset: `${subject}.db`, bytes: db.length, sha256: sha256(db) },
          images: { asset: `${subject}.imgpack`, bytes: images.length, sha256: sha256(images), count: pack.count },
        },
      },
    },
  }
  fake.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(manifest))
  fake.addRelease(REPO, `bank-${subject}-fake`, [
    { name: `${subject}.db`, bytes: db },
    { name: `${subject}.imgpack`, bytes: images },
  ])
  console.log(`已发布 ${subject} ${version}：题库 ${(db.length / 1048576).toFixed(1)} MB，图片包 ${(images.length / 1048576).toFixed(1)} MB`)
}

const server = await listen(fake.app.fetch, { port })
console.log(`[fake-github] http://127.0.0.1:${server.port}`)
console.log(`  仓库  ${REPO}（私有）`)
console.log(`  令牌  ${TOKEN_PREFIX}…（随便往后接什么）`)
console.log(`  启动应用：CHRONUS_GITHUB_API=http://127.0.0.1:${server.port} npx tsx server/standalone.ts`)

const shutdown = async () => {
  await server.close().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
