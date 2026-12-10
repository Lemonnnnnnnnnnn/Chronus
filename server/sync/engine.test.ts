import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAppDb } from '../db'
import { createFileSecretStore } from '../secrets'
import { getAiConfig } from '../settings'
import { getDeviceId, getSyncError, pendingCount, runSync, SyncNotConfiguredError, type SyncEngineDeps } from './engine'
import { createFakeGitHub, fetchFromFake, type FakeGitHub } from './fakeGitHub'
import { GITHUB_TOKEN_NAME, GitHubError } from './github'

const REPO = 'someone/data'
const TOKEN_A = 'github_pat_' + 'A'.repeat(82)
const TOKEN_READ = 'github_pat_' + 'B'.repeat(82)

/** 记录里的时间都在 12 月上旬；同步的时刻固定在 12 月 20 日之后，每一步往后走 */
const at = (day: number, hour = 10) => new Date(2026, 11, day, hour).getTime()

function fake(tokens: Record<string, { repos: string[]; contents: 'read' | 'write' }> = {
  [TOKEN_A]: { repos: [REPO], contents: 'write' },
  [TOKEN_READ]: { repos: [REPO], contents: 'read' },
}) {
  return createFakeGitHub({ repos: [REPO], tokens })
}

/** 一台设备：自己的数据目录、记录库和钥匙串 */
function device(gh: FakeGitHub, token = TOKEN_A) {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-sync-'))
  const secrets = createFileSecretStore(path.join(dir, 'secrets.json'))
  let clock = at(20)
  const deps = (): SyncEngineDeps => ({
    db: openAppDb(path.join(dir, 'app.db')),
    secrets,
    fetchImpl: fetchFromFake(gh.app),
    uploadsDir: path.join(dir, 'uploads'),
    repo: { owner: 'someone', repo: 'data' },
    now: () => clock,
  })
  let ctx = deps()
  return {
    dir,
    secrets,
    get db() {
      return ctx.db
    },
    /** 往后拨钟：下一次同步发生在这一刻 */
    tick(day: number, hour = 10) {
      clock = at(day, hour)
    },
    async configure() {
      await secrets.set(GITHUB_TOKEN_NAME, token)
    },
    sync: () => runSync(ctx),
    /** 关掉再开（应用重启）；wipe 为 true 时换成全新的记录库 */
    restart(wipe = false) {
      ctx.db.close()
      if (wipe) {
        rmSync(path.join(dir, 'app.db'))
        rmSync(path.join(dir, 'app.db-wal'), { force: true })
        rmSync(path.join(dir, 'app.db-shm'), { force: true })
      }
      ctx = deps()
    },
    close() {
      ctx.db.close()
    },
  }
}

function addSession(db: SyncEngineDeps['db'], id: string, startedAt: number, updatedAt = startedAt) {
  db.prepare(
    "INSERT INTO sessions (id, subject, mode, scope_json, total, started_at, updated_at) VALUES (?, 'xingce', 'mixed', '{}', 10, ?, ?)",
  ).run(id, startedAt, updatedAt)
}

function addAttempt(db: SyncEngineDeps['db'], id: string, sessionId: string, seq: number, answeredAt: number) {
  db.prepare(
    `INSERT INTO attempts (id, session_id, qid, seq, subject, module, category, result, time_ms, answered_at, updated_at)
     VALUES (?, ?, ?, ?, 'xingce', '判断推理', '逻辑判断', 'correct', 30000, ?, ?)`,
  ).run(id, sessionId, `q-${id}`, seq, answeredAt, answeredAt)
}

const count = (db: SyncEngineDeps['db'], table: 'sessions' | 'attempts'): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

const remoteFiles = (gh: FakeGitHub): string[] => gh.files(REPO).filter((p) => p.startsWith('records/')).sort()

const sessionLine = (id: string, u: number) =>
  `${JSON.stringify({
    t: 'sessions',
    id,
    u,
    d: 0,
    c: { subject: 'xingce', mode: 'mixed', scope_json: '{}', total: 5, limit_kind: 'none', status: 'done', started_at: 1 },
  })}\n`

test('两台设备来回同步：记录取并集，重复同步不再产生改动', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  await a.configure()
  await b.configure()

  addSession(a.db, 's1', at(3))
  addAttempt(a.db, 'a1', 's1', 0, at(3))
  addAttempt(a.db, 'a2', 's1', 1, at(3))
  assert.equal(pendingCount(a.db), 3)

  const first = await a.sync()
  assert.deepEqual([first.pushed, first.pulled], [3, 0])
  assert.equal(pendingCount(a.db), 0)
  const fileA = `records/${getDeviceId(a.db)}/2026-12.jsonl`
  assert.deepEqual(remoteFiles(gh), [fileA])

  // 新设备第一次同步：只拉不推，不把拉下来的记录再传一遍
  const bFirst = await b.sync()
  assert.deepEqual([bFirst.pulled, bFirst.pushed, bFirst.files], [3, 0, 1])
  assert.equal(count(b.db, 'attempts'), 2)
  assert.equal(count(b.db, 'sessions'), 1)
  assert.equal(pendingCount(b.db), 0)
  assert.deepEqual(remoteFiles(gh), [fileA])

  // B 上继续做题，回到 A
  addAttempt(b.db, 'a3', 's1', 2, at(21))
  b.tick(22)
  assert.equal((await b.sync()).pushed, 1)
  a.tick(22)
  assert.equal((await a.sync()).pulled, 1)
  assert.equal(count(a.db, 'attempts'), 3)
  assert.equal(pendingCount(a.db), 0)
  assert.equal(pendingCount(b.db), 0)

  // 再同步：没有任何改动，远端文件也不变
  const fileB = `records/${getDeviceId(b.db)}/2026-12.jsonl`
  const before = [fileA, fileB].map((f) => gh.getFile(REPO, f)?.toString())
  const commits = gh.commits.length
  for (const d of [a, b]) {
    d.tick(23)
    const r = await d.sync()
    assert.deepEqual([r.pulled, r.pushed, r.files], [0, 0, 0])
  }
  assert.deepEqual([fileA, fileB].map((f) => gh.getFile(REPO, f)?.toString()), before)
  assert.equal(gh.commits.length, commits)

  // 本地库清空后（换了硬盘、重装），同一台设备能把自己和别人的记录都拉回来
  a.restart(true)
  await a.configure()
  a.tick(24)
  assert.equal(count(a.db, 'attempts'), 0)
  const restored = await a.sync()
  assert.deepEqual([restored.pulled, restored.pushed], [4, 0])
  assert.equal(count(a.db, 'attempts'), 3)
  assert.equal(count(a.db, 'sessions'), 1)
  a.close()
  b.close()
})

test('笔记和习题本的标记（一题一条）也在设备之间同步，推完再读回自己的文件不会出错', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  await a.configure()
  await b.configure()
  const mark = (db: SyncEngineDeps['db'], qid: string, state: string, retired: number, at: number) =>
    db.prepare("INSERT OR REPLACE INTO favorites (qid, subject, created_at, updated_at, state, retired) VALUES (?, 'xingce', ?, ?, ?, ?)").run(qid, at, at, state, retired)

  a.db.prepare("INSERT INTO notes (qid, subject, text, updated_at) VALUES ('q1', 'xingce', 'A 上的笔记', ?)").run(at(3))
  mark(a.db, 'q1', 'on', 0, at(3))
  mark(a.db, 'q2', 'off', 1, at(3))
  const first = await a.sync()
  assert.equal(first.pushed, 3)

  const bFirst = await b.sync()
  assert.equal(bFirst.pulled, 3)
  assert.equal((b.db.prepare("SELECT text FROM notes WHERE qid = 'q1'").get() as { text: string }).text, 'A 上的笔记')
  assert.deepEqual({ ...b.db.prepare("SELECT state, retired FROM favorites WHERE qid = 'q2'").get() }, { state: 'off', retired: 1 })

  // B 上改了这道题的笔记和标记，再回到 A
  b.db.prepare("UPDATE notes SET text = 'B 改过的', updated_at = ? WHERE qid = 'q1'").run(at(21))
  mark(b.db, 'q1', 'off', 0, at(21))
  b.tick(22)
  await b.sync()
  a.tick(23)
  assert.equal((await a.sync()).pulled, 2)
  assert.equal((a.db.prepare("SELECT text FROM notes WHERE qid = 'q1'").get() as { text: string }).text, 'B 改过的')
  assert.deepEqual({ ...a.db.prepare("SELECT state FROM favorites WHERE qid = 'q1'").get() }, { state: 'off' })

  // 各自都没有要推的了
  b.tick(23)
  assert.deepEqual([(await a.sync()).pushed, (await b.sync()).pushed], [0, 0])
  a.close()
  b.close()
})

test('AI 配置、追问对话、会话题单也同步：新设备接着就能答题、改配置', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  await a.configure()
  await b.configure()

  addSession(a.db, 's1', at(3))
  a.db
    .prepare("INSERT INTO session_questions (id, session_id, qid, seq, module, qtype, updated_at) VALUES ('s1:q1', 's1', 'q1', 0, '判断推理', 'single', ?)")
    .run(at(3))
  a.db
    .prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('ai.baseUrl', 'https://api.deepseek.com/v1', ?), ('ai.model', 'deepseek-chat', ?)")
    .run(at(3), at(3))
  a.db
    .prepare("INSERT INTO ai_sessions (id, practice_session_id, qid, created_at, updated_at) VALUES ('ai1', 's1', 'q1', ?, ?)")
    .run(at(3), at(3))
  a.db
    .prepare("INSERT INTO ai_messages (id, ai_session_id, seq, role, content, created_at, updated_at) VALUES ('m1', 'ai1', 0, 'user', '为什么选 C', ?, ?)")
    .run(at(3), at(3))

  const first = await a.sync()
  assert.equal(first.pushed, 6)

  // B 第一次同步：配置、题单、对话都齐了，能接着这个会话答题，也能改配置
  const bFirst = await b.sync()
  assert.equal(bFirst.pulled, 6)
  const cfg = getAiConfig(b.db)
  assert.deepEqual({ baseUrl: cfg.baseUrl, model: cfg.model }, { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' })
  assert.ok(b.db.prepare("SELECT qid FROM session_questions WHERE session_id = 's1' AND qid = 'q1'").get())
  assert.equal(
    (b.db.prepare('SELECT content FROM ai_messages WHERE ai_session_id = ?').get('ai1') as { content: string }).content,
    '为什么选 C',
  )
  addAttempt(b.db, 'a1', 's1', 0, at(21))
  b.db.prepare("UPDATE app_settings SET value = 'glm-5.3', updated_at = ? WHERE key = 'ai.model'").run(at(21))
  b.tick(22)
  assert.equal((await b.sync()).pushed, 2)

  // 回到 A：B 的作答和模型都在
  a.tick(23)
  assert.equal((await a.sync()).pulled, 2)
  assert.equal(count(a.db, 'attempts'), 1)
  assert.equal(getAiConfig(a.db).model, 'glm-5.3')

  for (const d of [a, b]) {
    d.tick(24)
    assert.equal((await d.sync()).pushed, 0)
  }
  a.close()
  b.close()
})

test('两台设备各自改了同一条记录：以更新时间新的为准，两边最终一致', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  await a.configure()
  await b.configure()
  addSession(a.db, 's1', at(3))
  await a.sync()
  await b.sync()

  // 离线各改各的：B 改得晚
  a.db.prepare("UPDATE sessions SET status = 'done', updated_at = ? WHERE id = 's1'").run(at(21, 9))
  b.db.prepare("UPDATE sessions SET status = 'abandoned', updated_at = ? WHERE id = 's1'").run(at(21, 15))
  a.tick(22)
  b.tick(22, 12)
  await a.sync()
  await b.sync()
  await a.sync()
  await b.sync()

  const status = (db: SyncEngineDeps['db']) => (db.prepare("SELECT status FROM sessions WHERE id = 's1'").get() as { status: string }).status
  assert.equal(status(a.db), 'abandoned')
  assert.equal(status(b.db), 'abandoned')
  a.close()
  b.close()
})

test('推送只改本机自己的文件，按月份分开', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  await a.configure()
  await b.configure()
  addSession(b.db, 's-b', at(3))
  await b.sync()
  const bFile = remoteFiles(gh)[0]!
  const bContent = gh.getFile(REPO, bFile)?.toString()

  addAttempt(a.db, 'nov', 's-x', 0, new Date(2026, 10, 20).getTime())
  addAttempt(a.db, 'dec', 's-x', 1, at(3))
  await a.sync()

  const deviceA = getDeviceId(a.db)
  const aFiles = [`records/${deviceA}/2026-11.jsonl`, `records/${deviceA}/2026-12.jsonl`]
  assert.deepEqual(remoteFiles(gh), [...aFiles, bFile].sort())
  assert.equal(gh.getFile(REPO, bFile)?.toString(), bContent)
  assert.deepEqual(
    gh.commits.map((c) => c.path),
    [bFile, ...aFiles],
  )
  a.close()
  b.close()
})

test('令牌不对时给出说得清的原因，并记在同步状态里', async () => {
  const gh = fake()
  const missing = device(gh)
  await assert.rejects(missing.sync(), SyncNotConfiguredError)
  missing.close()

  const wrong = device(gh, 'github_pat_' + 'C'.repeat(82))
  await wrong.configure()
  await assert.rejects(wrong.sync(), (err: unknown) => err instanceof GitHubError && err.status === 401 && /令牌/.test(err.message))
  assert.match(getSyncError(wrong.db)?.message ?? '', /GitHub 不认这枚令牌/)
  wrong.close()

  // 只读令牌：能拉不能推
  const readOnly = device(gh, TOKEN_READ)
  await readOnly.configure()
  gh.putFile(REPO, 'records/other/2026-12.jsonl', sessionLine('s-other', 1))
  const pulled = await readOnly.sync()
  assert.deepEqual([pulled.pulled, pulled.pushed], [1, 0])
  addSession(readOnly.db, 's-own', at(21))
  readOnly.tick(22)
  await assert.rejects(readOnly.sync(), (err: unknown) => err instanceof GitHubError && err.status === 403 && /读写/.test(err.message))
  readOnly.close()
})

test('令牌管不到数据仓库（或者仓库不存在）', async () => {
  const gh = createFakeGitHub({ repos: ['someone/other'], tokens: { [TOKEN_A]: { repos: ['someone/other'], contents: 'write' } } })
  const a = device(gh)
  await a.configure()
  await assert.rejects(a.sync(), (err: unknown) => err instanceof GitHubError && err.status === 404 && /找不到数据仓库/.test(err.message))
  a.close()
})

test('列完文件清单之后文件被别处改了：推送撞上冲突，重新读一遍再写', async () => {
  let armed = false
  const gh = createFakeGitHub({
    repos: [REPO],
    tokens: { [TOKEN_A]: { repos: [REPO], contents: 'write' } },
    beforeRequest(method, path) {
      // 清单已经列完，读文件的时候文件已经变了
      if (!armed || method !== 'GET' || !path.includes('/contents/')) return
      armed = false
      const file = remoteFiles(gh)[0]!
      gh.putFile(REPO, file, gh.getFile(REPO, file)!.toString() + sessionLine('s-elsewhere', 2))
    },
  })
  const a = device(gh)
  await a.configure()
  addSession(a.db, 's1', at(3))
  await a.sync()
  armed = true

  addSession(a.db, 's2', at(21))
  a.tick(22)
  const report = await a.sync()
  assert.equal(report.pushed, 1)
  const file = remoteFiles(gh)[0]!
  const content = gh.getFile(REPO, file)!.toString()
  assert.ok(content.includes('"s1"') && content.includes('"s2"') && content.includes('"s-elsewhere"'))
  // 别处加的那条记录也进了本地库
  assert.equal(count(a.db, 'sessions'), 3)
  a.close()
})

test('笔记图片跟着同步走：A 推上去，B 拉下来内容一致，指纹对上后不再重传', async () => {
  const gh = fake()
  const a = device(gh)
  const b = device(gh)
  try {
    await a.configure()
    // 上传接口落盘的产物：一张本地图，还没有对应的笔记记录
    const bytes = Buffer.from('fake-webp-' + 'x'.repeat(64))
    mkdirSync(path.join(a.dir, 'uploads'), { recursive: true })
    writeFileSync(path.join(a.dir, 'uploads', 'img-1.webp'), bytes)

    const r1 = await a.sync()
    assert.deepEqual([r1.uploads.pushed, r1.uploads.pulled], [1, 0])
    assert.ok(gh.files(REPO).includes('uploads/img-1.webp'))
    assert.deepEqual(gh.getFile(REPO, 'uploads/img-1.webp'), bytes)

    await b.configure()
    const r2 = await b.sync()
    assert.deepEqual([r2.uploads.pushed, r2.uploads.pulled], [0, 1])
    assert.deepEqual(readFileSync(path.join(b.dir, 'uploads', 'img-1.webp')), bytes)

    // 双方再同步：指纹都已对上，不推不拉，远端也没有新提交
    a.tick(21)
    b.tick(21)
    const r3 = await a.sync()
    const r4 = await b.sync()
    assert.equal(r3.uploads.pushed, 0)
    assert.equal(r4.uploads.pulled, 0)
    assert.equal(gh.commits.filter((c) => c.path.startsWith('uploads/')).length, 1)
  } finally {
    a.close()
    b.close()
  }
})

test('远端 uploads 里的路径穿越名字不落盘；本地目录还不存在时推送是空操作', async () => {
  const gh = fake()
  const a = device(gh)
  try {
    await a.configure()
    gh.putFile(REPO, 'uploads/../evil.webp', 'boom')
    // 形状合法的名字照常拉下来（扩展名只在上传时把关，拉取只防穿越）
    gh.putFile(REPO, 'uploads/stray.txt', 'boom')
    const report = await a.sync()
    assert.equal(report.uploads.pulled, 1)
    assert.ok(!existsSync(path.join(a.dir, 'evil.webp')))
    assert.ok(existsSync(path.join(a.dir, 'uploads', 'stray.txt')))
    // 没有本地图片目录（一张图都没传过）也不碍事推送：目录是拉取/上传时才建的，推送前不需要它
    assert.equal(getSyncError(a.db), null)
  } finally {
    a.close()
  }
})
