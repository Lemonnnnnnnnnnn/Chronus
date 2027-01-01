import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import type { Health, Subject, SyncStatus } from '../../shared/types'
import { createApp, type ChronusApp } from '../index'
import { createFileSecretStore } from '../secrets'
import { BANK_MANIFEST_PATH, compareBank, packageBytes, type BankManifest } from './bank'
import { createFakeGitHub, fetchFromFake, type FakeAsset, type FakeGitHub } from './fakeGitHub'
import { writePack } from './pack'

/**
 * 整条链路：保存令牌 → 同步 → 发现本地没有题库 → 从 Release 附件下载、核对 → 装上 → 图片从图片包里读。
 * 用仿制的 GitHub 接口，不碰真的。
 */

const REPO = 'someone/data'
const TOKEN = 'github_pat_' + 'A'.repeat(82)
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** 一个最小的题库文件：Bank 打开时只要求有 meta 表和 questions 表 */
function makeBank(dir: string, version: string, questions: number): Buffer {
  const file = path.join(dir, 'xingce.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE questions (qid TEXT PRIMARY KEY, module TEXT NOT NULL, category TEXT NOT NULL, qtype TEXT NOT NULL, has_image INTEGER NOT NULL DEFAULT 0);
  `)
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('version', version)
  db.prepare("INSERT INTO meta VALUES ('built_at', '2026-12-05T00:00:00.000Z')").run()
  for (let i = 0; i < questions; i++) {
    db.prepare('INSERT INTO questions VALUES (?, ?, ?, ?, 0)').run(`q${i}`, '判断推理', '逻辑判断', 'single')
  }
  db.close()
  const bytes = readFileSync(file)
  rmSync(file)
  return bytes
}

interface Bundle {
  dir: string
  tag: string
  db: Buffer
  images: Buffer
  imageNames: string[]
  manifest: BankManifest
}

/** 做一套题库包：题库文件 + 几张图的图片包 + 清单 */
async function makeBundle(dir: string, version: string, imageSalt = ''): Promise<Bundle> {
  mkdirSync(dir, { recursive: true })
  const db = makeBank(dir, version, 3)
  const img = path.join(dir, 'img')
  mkdirSync(img)
  const imageNames = ['a1b2c3d4.webp', 'formula-00000000000000ff.webp', 'x-y_z.webp']
  imageNames.forEach((name, i) => writeFileSync(path.join(img, name), `image ${i} ${name}${imageSalt}`))
  const packFile = path.join(dir, 'xingce.imgpack')
  const info = writePack(img, imageNames, packFile)
  const images = readFileSync(packFile)
  const tag = `bank-xingce-${version.replace(/[.+]/g, '-')}`
  return {
    dir,
    tag,
    db,
    images,
    imageNames,
    manifest: {
      subjects: {
        xingce: {
          version,
          questions: 3,
          releaseTag: tag,
          files: {
            db: { asset: 'xingce.db', bytes: db.length, sha256: sha256(db) },
            images: { asset: 'xingce.imgpack', bytes: images.length, sha256: sha256(images), count: info.count },
          },
        },
      },
    },
  }
}

const publish = (gh: FakeGitHub, bundle: Bundle): void => {
  gh.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(bundle.manifest))
  gh.addRelease(REPO, bundle.tag, [
    { name: 'xingce.db', bytes: bundle.db },
    { name: 'xingce.imgpack', bytes: bundle.images },
  ])
}

function harness(opts: { publicRepo?: boolean } = {}) {
  const gh = createFakeGitHub({
    repos: [REPO],
    tokens: { [TOKEN]: { repos: [REPO], contents: 'write' } },
    ...(opts.publicRepo ? { publicRepos: [REPO] } : {}),
  })
  const dataDir = mkdtempSync(path.join(tmpdir(), 'chronus-app-'))
  const create = (): ChronusApp =>
    createApp({
    dataDir,
    version: '0.0.0-test',
    token: null,
    secrets: createFileSecretStore(path.join(dataDir, 'secrets.json')),
    fetchImpl: fetchFromFake(gh.app),
    githubEndpoint: 'http://fake-github.local',
    githubRepo: { owner: 'someone', repo: 'data' },
    autoSync: false,
  })
  let app: ChronusApp | null = create()
  /** 关掉应用、用同一个数据目录重开 */
  const restart = (): void => {
    app?.close()
    app = create()
  }

  const raw = async (method: string, url: string, body?: unknown): Promise<Response> =>
    app!.app.request(url, {
      method,
      // 直接调 app.request 时 Host 不会自己带上，这里补上（真实服务里由网络层填）
      headers: { host: '127.0.0.1:8787', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const call = async (method: string, url: string, body?: unknown): Promise<{ status: number; body: SyncStatus & Health & Record<string, unknown> }> => {
    const res = await raw(method, url, body)
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : {}) }
  }
  const status = async (): Promise<SyncStatus> => (await call('GET', '/api/sync/status')).body
  const bankFiles = (): string[] => {
    const dir = path.join(dataDir, 'bank', 'xingce')
    return readdirSync(dir).sort()
  }
  const close = async (): Promise<void> => {
    app?.close()
    app = null
    rmSync(dataDir, { recursive: true, force: true })
  }
  return { gh, dataDir, raw, call, status, bankFiles, restart, close }
}

type Harness = ReturnType<typeof harness>

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 等后台的题库安装任务结束 */
async function waitJob(status: () => Promise<SyncStatus>): Promise<NonNullable<SyncStatus['job']>> {
  for (let i = 0; i < 400; i++) {
    const job = (await status()).job
    if (job && (job.state === 'done' || job.state === 'error')) return job
    await sleep(25)
  }
  throw new Error('bank install did not finish')
}

const image = async (h: Harness, name: string): Promise<{ status: number; type: string; cache: string; text: string }> => {
  const res = await h.raw('GET', `/img/xingce/${encodeURIComponent(name)}`)
  return { status: res.status, type: res.headers.get('content-type') ?? '', cache: res.headers.get('cache-control') ?? '', text: await res.text() }
}

test('保存令牌后同步，发现没有题库就自动下载安装；图片从图片包里读', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const h = harness()
  try {
    const bundle = await makeBundle(path.join(work, 'v1'), '2026.12.05+test')
    publish(h.gh, bundle)

    // 没配置令牌：不同步，也不知道远端有题库
    let s = await h.status()
    assert.equal(s.configured, false)
    assert.equal(s.hint, null)
    assert.deepEqual(s.bank, [])
    assert.equal((await h.call('POST', '/api/sync/run')).status, 403)
    assert.equal((await image(h, bundle.imageNames[0]!)).status, 404)

    const saved = await h.call('PUT', '/api/sync/token', { token: TOKEN })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    s = saved.body
    assert.equal(s.configured, true)
    assert.equal(s.hint, `····${TOKEN.slice(-4)}`)
    assert.equal(s.repo, REPO)
    assert.equal(s.device.length, 8)
    assert.notEqual(s.lastSyncAt, null)
    assert.equal(s.pending, 0)
    // 清单里的版本和本地（没装）不一样；安装任务已经自动开始
    const pkg = bundle.manifest.subjects.xingce!
    assert.deepEqual(s.bank[0]!.update, { version: pkg.version, questions: 3, bytes: packageBytes(pkg) })
    assert.ok(s.job && s.job.total === packageBytes(pkg))

    const job = await waitJob(h.status)
    assert.equal(job.state, 'done', job.message)
    s = await h.status()
    assert.equal(s.job?.state, 'done')
    assert.equal(s.bank[0]!.update, null)
    assert.equal(s.bank[0]!.installed?.version, pkg.version)
    assert.equal(s.bank[0]!.installed?.questions, 3)

    const health = (await h.call('GET', '/api/health')).body as Health
    assert.equal(health.bank.xingce?.questions, 3)
    for (const [i, name] of bundle.imageNames.entries()) {
      const res = await image(h, name)
      assert.equal(res.status, 200, name)
      assert.equal(res.type, 'image/webp')
      assert.equal(res.cache, 'public, max-age=31536000, immutable')
      assert.equal(res.text, `image ${i} ${name}`)
    }
    assert.equal((await image(h, 'missing.webp')).status, 404)
    // 路径穿越、不带扩展名、别的科目：都读不到东西
    assert.equal((await image(h, '..%2Fxingce.db')).status, 404)
    assert.equal((await image(h, 'xingce.db')).status, 404)
    assert.equal((await raw(h, '/img/shenlun/a1b2c3d4.webp')).status, 404)
    // 装完不留半截文件
    assert.deepEqual(h.bankFiles(), ['xingce.db', 'xingce.imgpack'])
  } finally {
    await h.close()
    rmSync(work, { recursive: true, force: true })
  }
})

async function raw(h: Harness, url: string): Promise<Response> {
  return h.raw('GET', url)
}

test('下载的内容和清单对不上就不安装；仓库是公开的、令牌形态不对的都不收', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const bad = harness()
  try {
    const bundle = await makeBundle(path.join(work, 'v1'), '2026.12.05+test')
    // 清单里的校验值是错的
    bundle.manifest.subjects.xingce!.files.images!.sha256 = '0'.repeat(64)
    publish(bad.gh, bundle)
    assert.equal((await bad.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    const job = await waitJob(bad.status)
    assert.equal(job.state, 'error')
    assert.match(job.message, /对不上/)
    assert.equal((await bad.status()).bank[0]!.installed, null)
    // 题库文件已经下载好了，但图片包不对：两个都不装，半截文件都清掉
    assert.deepEqual(bad.bankFiles(), [])

    // 可以再点一次重试
    assert.equal((await bad.call('POST', '/api/sync/bank/install', { subject: 'xingce' })).status, 200)
    assert.equal((await waitJob(bad.status)).state, 'error')
    // 清单里没有的科目装不了
    assert.equal((await bad.call('POST', '/api/sync/bank/install', { subject: 'shenlun' as Subject })).status, 409)
  } finally {
    await bad.close()
    rmSync(work, { recursive: true, force: true })
  }

  const pub = harness({ publicRepo: true })
  try {
    const rejected = await pub.call('PUT', '/api/sync/token', { token: TOKEN })
    assert.equal(rejected.status, 502)
    assert.equal(rejected.body.error, 'github_rejected')
    assert.match(String(rejected.body.message), /公开仓库/)
    assert.equal((await pub.status()).configured, false)
    // 令牌的形态不对：不用去问 GitHub
    assert.equal((await pub.call('PUT', '/api/sync/token', { token: 'has space in it' })).status, 400)
  } finally {
    await pub.close()
  }
})

test('本地已经有题库：版本一样就不动；远端换了新版本只标出来，点了才更新；清除令牌后题库留着', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const h = harness()
  try {
    const v1 = await makeBundle(path.join(work, 'v1'), '2026.11.01+old')
    const v2 = await makeBundle(path.join(work, 'v2'), '2026.12.05+new')
    publish(h.gh, v1)

    // 本地已经装了 v1（比如是从导入脚本来的）：要在应用启动之前放好
    const bankDir = path.join(h.dataDir, 'bank', 'xingce')
    mkdirSync(bankDir, { recursive: true })
    writeFileSync(path.join(bankDir, 'xingce.db'), v1.db)
    h.restart()
    assert.equal((await h.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    let s = await h.status()
    assert.equal(s.bank[0]!.installed?.version, '2026.11.01+old')
    assert.equal(s.bank[0]!.update, null)
    assert.equal(s.job, null)

    // 远端发布了新版本：下一次同步之后标出来，但不会自己下载
    publish(h.gh, v2)
    const run = await h.call('POST', '/api/sync/run')
    assert.equal(run.status, 200, JSON.stringify(run.body))
    s = await h.status()
    assert.equal(s.bank[0]!.installed?.version, '2026.11.01+old')
    assert.deepEqual(s.bank[0]!.update, { version: '2026.12.05+new', questions: 3, bytes: packageBytes(v2.manifest.subjects.xingce!) })
    assert.equal(s.job, null)
    assert.equal((await image(h, v2.imageNames[0]!)).status, 404)

    assert.equal((await h.call('POST', '/api/sync/bank/install', { subject: 'xingce' })).status, 200)
    const job = await waitJob(h.status)
    assert.equal(job.state, 'done', job.message)
    s = await h.status()
    assert.equal(s.bank[0]!.installed?.version, '2026.12.05+new')
    assert.equal(s.bank[0]!.update, null)
    assert.equal((await image(h, v2.imageNames[0]!)).status, 200)

    const cleared = await h.call('DELETE', '/api/sync/token')
    assert.equal(cleared.status, 200)
    s = cleared.body
    assert.equal(s.configured, false)
    assert.equal(s.hint, null)
    assert.equal(s.bank[0]!.installed?.version, '2026.12.05+new')
  } finally {
    await h.close()
    rmSync(work, { recursive: true, force: true })
  }
})

test('Release 里缺附件、清单写坏了：都说得清，不影响已有的题库', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const h = harness()
  try {
    const bundle = await makeBundle(path.join(work, 'v1'), '2026.12.05+test')
    publish(h.gh, bundle)
    assert.equal((await h.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    assert.equal((await waitJob(h.status)).state, 'done')
    const installed = (await h.status()).bank[0]!.installed?.version

    // 新版本的图片包变了，但 Release 少传了图片包附件
    const v2 = await makeBundle(path.join(work, 'v2'), '2026.12.06+new', '-v2')
    h.gh.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(v2.manifest))
    h.gh.addRelease(REPO, v2.tag, [{ name: 'xingce.db', bytes: v2.db }] satisfies FakeAsset[])
    await h.call('POST', '/api/sync/run')
    assert.equal((await h.call('POST', '/api/sync/bank/install', { subject: 'xingce' })).status, 200)
    const job = await waitJob(h.status)
    assert.equal(job.state, 'error')
    assert.match(job.message, /没有附件 xingce\.imgpack/)
    assert.equal((await h.status()).bank[0]!.installed?.version, installed)

    // 清单不是合法的 JSON：记录同步照常，题库信息当成没有
    h.gh.putFile(REPO, BANK_MANIFEST_PATH, '{ not json')
    const run = await h.call('POST', '/api/sync/run')
    assert.equal(run.status, 200, JSON.stringify(run.body))
    assert.equal((await h.status()).bank[0]!.installed?.version, installed)
  } finally {
    await h.close()
    rmSync(work, { recursive: true, force: true })
  }
})

test('gzip 压缩题库与跨 Release 复用图片包：已有同校验图片包跳过下载，全新设备跨 Release 拉齐', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const existing = harness()
  const fresh = harness()
  try {
    const v1 = await makeBundle(path.join(work, 'v1'), '2026.12.14+old')
    const v2Db = makeBank(work, '2026.12.15+gz', 5)
    const v2Gz = gzipSync(v2Db, { level: 6 })
    const v2Tag = 'bank-xingce-2026-12-15-gz'
    const v2Manifest: BankManifest = {
      subjects: {
        xingce: {
          version: '2026.12.15+gz',
          questions: 5,
          releaseTag: v2Tag,
          files: {
            db: { asset: 'xingce.db.gz', bytes: v2Gz.length, sha256: sha256(v2Gz), encoding: 'gzip' },
            images: {
              ...v1.manifest.subjects.xingce!.files.images!,
              releaseTag: v1.tag,
            },
          },
        },
      },
    }

    // 1. 已有 v1 的设备升级到 v2：v2 Release 里只上传了 xingce.db.gz，没有重复传图片包
    publish(existing.gh, v1)
    assert.equal((await existing.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    assert.equal((await waitJob(existing.status)).state, 'done')

    existing.gh.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(v2Manifest))
    existing.gh.addRelease(REPO, v2Tag, [{ name: 'xingce.db.gz', bytes: v2Gz }] satisfies FakeAsset[])
    assert.equal((await existing.call('POST', '/api/sync/run')).status, 200)

    // 本地图片包已命中 SHA-256，更新体积仅算压缩后的 db
    let s = await existing.status()
    assert.deepEqual(s.bank[0]!.update, { version: '2026.12.15+gz', questions: 5, bytes: v2Gz.length })
    assert.equal((await existing.call('POST', '/api/sync/bank/install', { subject: 'xingce' })).status, 200)
    const job1 = await waitJob(existing.status)
    assert.equal(job1.state, 'done', job1.message)
    assert.equal(job1.total, v2Gz.length)
    s = await existing.status()
    assert.equal(s.bank[0]!.installed?.version, '2026.12.15+gz')
    assert.equal(s.bank[0]!.installed?.questions, 5)
    assert.equal((await image(existing, v1.imageNames[0]!)).status, 200)
    assert.deepEqual(existing.bankFiles(), ['xingce.db', 'xingce.imgpack'])

    // 2. 全新设备直接装 v2：db 来自 v2Tag（gzip 解压），images 跨 Release 从 v1.tag 下载
    fresh.gh.addRelease(REPO, v1.tag, [{ name: 'xingce.imgpack', bytes: v1.images }])
    fresh.gh.addRelease(REPO, v2Tag, [{ name: 'xingce.db.gz', bytes: v2Gz }])
    fresh.gh.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(v2Manifest))
    assert.equal((await fresh.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    const job2 = await waitJob(fresh.status)
    assert.equal(job2.state, 'done', job2.message)
    assert.equal(job2.total, v2Gz.length + v1.images.length)
    assert.equal((await fresh.status()).bank[0]!.installed?.version, '2026.12.15+gz')
    assert.equal((await image(fresh, v1.imageNames[1]!)).status, 200)

    // 3. 损坏的 gzip 附件：即使大小和 SHA-256 与清单一致，解压失败也会中止且保留旧库
    const corrupt = Buffer.from('not-a-valid-gzip-stream')
    const badTag = 'bank-xingce-2026-12-16-bad'
    const badManifest: BankManifest = {
      subjects: {
        xingce: {
          version: '2026.12.16+bad',
          questions: 5,
          releaseTag: badTag,
          files: {
            db: { asset: 'xingce.db.gz', bytes: corrupt.length, sha256: sha256(corrupt), encoding: 'gzip' },
            images: { ...v1.manifest.subjects.xingce!.files.images!, releaseTag: v1.tag },
          },
        },
      },
    }
    existing.gh.putFile(REPO, BANK_MANIFEST_PATH, JSON.stringify(badManifest))
    existing.gh.addRelease(REPO, badTag, [{ name: 'xingce.db.gz', bytes: corrupt }])
    assert.equal((await existing.call('POST', '/api/sync/run')).status, 200)
    assert.equal((await existing.call('POST', '/api/sync/bank/install', { subject: 'xingce' })).status, 200)
    const badJob = await waitJob(existing.status)
    assert.equal(badJob.state, 'error')
    assert.equal((await existing.status()).bank[0]!.installed?.version, '2026.12.15+gz')
    assert.deepEqual(existing.bankFiles(), ['xingce.db', 'xingce.imgpack'])
  } finally {
    await existing.close()
    await fresh.close()
    rmSync(work, { recursive: true, force: true })
  }
})

test('compareBank：版本相同算一样；不同时比构建时间，比不出先后按远端新', () => {
  assert.equal(compareBank({ version: 'a', builtAt: '2026-12-05T00:00:00.000Z' }, { version: 'a' }), 'same')
  // 远端发布时间晚于本地构建时间：有新版本
  assert.equal(compareBank({ version: 'a', builtAt: '2026-12-05T00:00:00.000Z' }, { version: 'b', builtAt: '2026-12-06T00:00:00.000Z' }), 'remote')
  // 本地构建时间晚于远端发布时间：本地改过还没发布
  assert.equal(compareBank({ version: 'b', builtAt: '2026-12-07T00:00:00.000Z' }, { version: 'a', builtAt: '2026-12-06T00:00:00.000Z' }), 'local')
  // 清单没带时间、本地时间读不出、恰好相同：分不出先后，按远端新
  assert.equal(compareBank({ version: 'a', builtAt: '2026-12-05T00:00:00.000Z' }, { version: 'b' }), 'remote')
  assert.equal(compareBank({ version: 'a', builtAt: '' }, { version: 'b', builtAt: '2026-12-06T00:00:00.000Z' }), 'remote')
  assert.equal(compareBank({ version: 'a', builtAt: '2026-12-05T00:00:00.000Z' }, { version: 'b', builtAt: '2026-12-05T00:00:00.000Z' }), 'remote')
})

test('本地题库比远端新（在这台机器上改过没发布）：不提示更新、标成未发布；远端再发布后又恢复提示', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'chronus-bundle-'))
  const h = harness()
  try {
    const remote = await makeBundle(path.join(work, 'v1'), '2026.11.01+remote')
    // 远端是 11 月发布的；makeBank 给本地库写的 built_at 是 12-05，比远端新
    remote.manifest.subjects.xingce!.builtAt = '2026-11-01T00:00:00.000Z'
    publish(h.gh, remote)
    // 本地是就地修补过的另一个版本，要在应用启动之前放好
    const bankDir = path.join(h.dataDir, 'bank', 'xingce')
    mkdirSync(bankDir, { recursive: true })
    writeFileSync(path.join(bankDir, 'xingce.db'), makeBank(work, '2026.12.05+local', 3))
    h.restart()
    assert.equal((await h.call('PUT', '/api/sync/token', { token: TOKEN })).status, 200)
    assert.equal((await h.call('POST', '/api/sync/run')).status, 200)
    let s = await h.status()
    assert.equal(s.bank[0]!.installed?.version, '2026.12.05+local')
    assert.equal(s.bank[0]!.update, null)
    assert.deepEqual(s.bank[0]!.unpublished, { version: '2026.11.01+remote' })

    // 远端发布了更新的版本（发布时间晚于本地构建时间）：恢复成有新版本
    const next = await makeBundle(path.join(work, 'v2'), '2026.12.06+next')
    next.manifest.subjects.xingce!.builtAt = '2026-12-06T00:00:00.000Z'
    publish(h.gh, next)
    assert.equal((await h.call('POST', '/api/sync/run')).status, 200)
    const after = await h.status()
    assert.equal(after.bank[0]!.update?.version, '2026.12.06+next')
    assert.equal(after.bank[0]!.unpublished, null)
  } finally {
    await h.close()
    rmSync(work, { recursive: true, force: true })
  }
})
