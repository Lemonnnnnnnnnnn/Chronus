import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { BANK_MANIFEST_PATH, BankManifestSchema, type BankManifest, type BankPackage } from '../server/sync/bank'
import { openPack, writePack } from '../server/sync/pack'

/**
 * 把本地题库发布到私有仓库，供其它设备下载。
 *
 *   npm run bank:publish -- [--bank data/bank/xingce] [--repo Lemonnnnnnnnnnn/chronus-data] [--pack-only] [--replace] [--full]
 *
 * 做的事：
 *   1. 把 img/ 目录里的图片打成一个图片包 <科目>.imgpack（没有 img/ 时复用现成图片包）
 *   2. 将 <科目>.db gzip 压缩为 <科目>.db.gz；若图片包 SHA-256 与远端清单一致且旧 Release 附件仍在，
 *      默认复用旧 Release 的图片包（加 --full 可强制重新上传）
 *   3. 在仓库里建一个 Release（标签 bank-<科目>-<版本>），上传本次需要的附件
 *   4. 更新仓库里的 bank/manifest.json：版本、Release 标签、各附件的大小、压缩方式和 SHA-256
 *
 * 上传用本机登录的 gh 命令行。--pack-only 只做第 1 步，不碰 GitHub。
 * 题库只允许个人使用：仓库必须是私有的，脚本会先确认。
 */

const README = `# chronus-data

Chronus 的数据仓库。**这是私有仓库**：题库仅限个人使用，不要把它改成公开，也不要把里面的文件分享给别人。

- \`records/<设备代号>/<年-月>.jsonl\`：做题记录。每台设备只写自己的文件，应用会自动同步，不用手动改。
- \`bank/manifest.json\`：题库清单（版本、附件大小和校验值）。
- Release \`bank-<科目>-<版本>\`：题库文件和图片包，各台设备从这里下载。

发布新题库用项目里的 \`npm run bank:publish\`。
`

interface Args {
  bank: string
  repo: string
  packOnly: boolean
  replace: boolean
  full: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    bank: get('--bank') ?? path.resolve('data', 'bank', 'xingce'),
    repo: get('--repo') ?? 'Lemonnnnnnnnnnn/chronus-data',
    packOnly: argv.includes('--pack-only'),
    replace: argv.includes('--replace'),
    full: argv.includes('--full'),
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`

/** 跑一条 gh 命令。探测「文件在不在」时会正常地拿到 404，所以不把 gh 的错误输出直接打到屏幕上，失败时并进错误信息里 */
const gh = (args: string[]): string => {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (err) {
    const detail = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr).trim() : ''
    throw new Error(`gh ${args.slice(0, 3).join(' ')} 失败${detail ? `：${detail}` : ''}`)
  }
}

function fail(message: string): never {
  console.error(`\n${message}`)
  process.exit(1)
}

/** 题库文件里的版本和可作答的题数 */
function readBankMeta(file: string): { version: string; questions: number } {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const version = (db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined)?.value
    if (!version) fail(`${file} 里没有版本信息（meta.version），先用导入脚本重新生成`)
    // 行测题库用 broken 标出缺材料、做不了的题；别的科目没有这一列就是全部
    const total = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n)
    let questions: number
    try {
      questions = total('SELECT COUNT(*) AS n FROM questions WHERE broken = 0')
    } catch {
      questions = total('SELECT COUNT(*) AS n FROM questions')
    }
    return { version, questions }
  } finally {
    db.close()
  }
}

async function main(): Promise<void> {
  const args = parseArgs()
  const started = Date.now()
  const dir = path.resolve(args.bank)
  const subject = path.basename(dir) as 'xingce' | 'shenlun'
  const dbFile = path.join(dir, `${subject}.db`)
  const imgDir = path.join(dir, 'img')
  const packFile = path.join(dir, `${subject}.imgpack`)
  if (!existsSync(dbFile)) fail(`找不到题库文件 ${dbFile}`)

  const meta = readBankMeta(dbFile)

  // ---------- 1. 图片包（没有图片目录的科目可以不带图片包） ----------
  let pack: { count: number; bytes: number; sha256: string } | null = null
  const imgNames = existsSync(imgDir) ? readdirSync(imgDir) : []
  if (imgNames.length > 0) {
    console.log(`题库 ${meta.version}，可作答 ${meta.questions} 题，图片 ${imgNames.length} 个`)
    process.stdout.write('正在打包图片…')
    pack = writePack(imgDir, imgNames, packFile)
    console.log(` ${mb(pack.bytes)}，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)

    // 抽查：从包里读一批，和目录里的文件逐字节比对
    const reader = openPack(packFile)
    try {
      for (let i = 0; i < imgNames.length; i += Math.max(1, Math.floor(imgNames.length / 300))) {
        const name = imgNames[i]!
        const fromPack = reader.read(name)
        if (!fromPack || !fromPack.equals(readFileSync(path.join(imgDir, name)))) fail(`抽查失败：图片包里的 ${name} 和原文件不一样`)
      }
      if (reader.size !== imgNames.length) fail(`图片包里有 ${reader.size} 个文件，目录里有 ${imgNames.length} 个`)
    } finally {
      reader.close()
    }
    console.log('抽查通过。')
  } else if (existsSync(packFile)) {
    // 就地修补题库后图片未变（补丁只动材料文本）：没有 img/ 目录，直接复用现成图片包
    const reader = openPack(packFile)
    const count = reader.size
    reader.close()
    pack = { count, bytes: statSync(packFile).size, sha256: sha256(readFileSync(packFile)) }
    console.log(`题库 ${meta.version}，可作答 ${meta.questions} 题；没有 img/ 目录，复用现成图片包（${count} 张，${mb(pack.bytes)}）`)
  } else if (subject === 'xingce') {
    fail(`找不到图片目录 ${imgDir}，也没有现成的图片包 ${packFile}`)
  } else {
    console.log(`题库 ${meta.version}，可作答 ${meta.questions} 题；无图片附件`)
  }

  if (args.packOnly) return

  // ---------- 2. 仓库 ----------
  const [owner, repo] = args.repo.split('/')
  if (!owner || !repo || args.repo.includes(' ')) fail('--repo 要写成 owner/repo 的形式')
  const api = (args: string[]): string => gh(['api', ...args])
  const info = JSON.parse(api([`repos/${owner}/${repo}`])) as { private: boolean; full_name: string }
  if (!info.private) fail(`${info.full_name} 是公开仓库。题库只允许个人使用，不能放在公开仓库里，请先把它改成私有`)
  console.log(`仓库 ${info.full_name}（私有）`)

  /** 仓库里有没有某个路径 */
  const exists = (path: string): boolean => {
    try {
      api([`repos/${owner}/${repo}/contents/${path}`])
      return true
    } catch {
      return false
    }
  }
  /** 新建或者覆盖仓库里的一个文本文件。
 *  各台设备的记录同步也在往这个仓库提交，读 sha 和 PUT 之间夹进一次 sync 提交就会 409，重读再试 */
  const putFile = (path: string, content: string, message: string): void => {
    const file = `repos/${owner}/${repo}/contents/${path}`
    const body = ['-f', `message=${message}`, '-f', `content=${Buffer.from(content, 'utf8').toString('base64')}`]
    for (let attempt = 1; ; attempt++) {
      const put = ['-X', 'PUT', file, ...body]
      try {
        const sha = (JSON.parse(api([file])) as { sha?: string }).sha
        if (sha) put.push('-f', `sha=${sha}`)
      } catch {
        /* 文件还不存在 */
      }
      try {
        api(put)
        return
      } catch (err) {
        if (attempt >= 5 || !/HTTP 409/.test(String(err))) throw err
        console.warn(`写入 ${path} 撞上了记录同步的提交，第 ${attempt} 次重试`)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)
      }
    }
  }

  // Release 必须挂在某个提交上，空仓库建不了：先放一份说明文件当作首个提交
  if (!exists('README.md')) {
    putFile('README.md', README, 'init')
    console.log('写入了 README.md（仓库的首个提交）')
  }

  // 先读远端清单，判断图片包能否复用旧 Release，避免每次修题都重传几十 MB 未变图片
  let manifest: BankManifest = { subjects: {} }
  if (exists(BANK_MANIFEST_PATH)) {
    const raw = api(['-H', 'Accept: application/vnd.github.raw+json', `repos/${owner}/${repo}/contents/${BANK_MANIFEST_PATH}`])
    try {
      manifest = BankManifestSchema.parse(JSON.parse(raw))
    } catch {
      fail(`仓库里的 ${BANK_MANIFEST_PATH} 读不懂，请先检查它再发布`)
    }
  }

  /** 查指定标签对应的 Release（含中断残留的 Draft，/releases/tags/ 查不到 Draft） */
  const findRelease = (releaseTag: string): { id: number; draft: boolean } | null => {
    try {
      const list = JSON.parse(api([`repos/${owner}/${repo}/releases?per_page=30`])) as Array<{
        id: number
        tag_name: string
        draft: boolean
      }>
      const hit = list.find((r) => r.tag_name === releaseTag)
      return hit ? { id: hit.id, draft: hit.draft } : null
    } catch {
      return null
    }
  }

  /** 确认某个已发布 Release 里确实还挂着指定附件（防止旧 Release 被手工删掉导致断链） */
  const hasReleaseAsset = (releaseTag: string, assetName: string): boolean => {
    try {
      const rel = JSON.parse(api([`repos/${owner}/${repo}/releases/tags/${releaseTag}`])) as {
        draft?: boolean
        assets?: Array<{ name?: string }>
      }
      return !rel.draft && Boolean(rel.assets?.some((a) => a.name === assetName))
    } catch {
      return false
    }
  }

  /** 按当前与历史 manifest 寻找可复用的同校验图片包 Release（排除即将覆盖的 currentTag） */
  const findReusableImagesTag = (currentTag: string, target: { sha256: string; bytes: number }): string | null => {
    const check = (pkg: BankPackage | undefined): string | null => {
      const img = pkg?.files.images
      if (!img || img.sha256 !== target.sha256 || img.bytes !== target.bytes) return null
      const candidate = img.releaseTag ?? pkg.releaseTag
      if (candidate === currentTag) return null
      return hasReleaseAsset(candidate, img.asset) ? candidate : null
    }
    const direct = check(manifest.subjects[subject])
    if (direct) return direct
    // --replace 覆盖同标签时，当前清单指向自己，回溯最近几版历史清单即可找到更早的同校验图片包
    try {
      const commits = JSON.parse(api([`repos/${owner}/${repo}/commits?path=${BANK_MANIFEST_PATH}&per_page=5`])) as Array<{ sha: string }>
      for (const c of commits.slice(1)) {
        try {
          const raw = api(['-H', 'Accept: application/vnd.github.raw+json', `repos/${owner}/${repo}/contents/${BANK_MANIFEST_PATH}?ref=${c.sha}`])
          const parsed = BankManifestSchema.parse(JSON.parse(raw))
          const hit = check(parsed.subjects[subject])
          if (hit) return hit
        } catch {
          /* 历史清单格式不同或读不到，继续往前找 */
        }
      }
    } catch {
      /* 忽略历史查询失败，回退为本次上传 */
    }
    return null
  }

  // ---------- 3. Release ----------
  const tag = `bank-${subject}-${meta.version.replace(/\+/g, '-')}`
  let reusedImagesTag: string | null = null
  if (pack && !args.full) {
    reusedImagesTag = findReusableImagesTag(tag, pack)
    if (reusedImagesTag) {
      console.log(`图片包未变（SHA-256 一致），复用 Release ${reusedImagesTag} 的附件，跳过 ${mb(pack.bytes)} 上传`)
    }
  }

  const dbRaw = readFileSync(dbFile)
  const gzStart = Date.now()
  const dbGz = gzipSync(dbRaw, { level: 6 })
  console.log(`题库压缩：${mb(dbRaw.length)} → ${mb(dbGz.length)}（用时 ${((Date.now() - gzStart) / 1000).toFixed(1)} 秒）`)

  const pkg: BankPackage = {
    version: meta.version,
    builtAt: new Date().toISOString(),
    questions: meta.questions,
    releaseTag: tag,
    files: {
      db: {
        asset: `${subject}.db.gz`,
        bytes: dbGz.length,
        sha256: sha256(dbGz),
        encoding: 'gzip',
      },
      ...(pack
        ? {
            images: {
              asset: `${subject}.imgpack`,
              bytes: statSync(packFile).size,
              sha256: pack.sha256,
              count: pack.count,
              ...(reusedImagesTag ? { releaseTag: reusedImagesTag } : {}),
            },
          }
        : {}),
    },
  }
  const existingRel = findRelease(tag)
  if (existingRel) {
    if (!args.replace && !existingRel.draft) {
      fail(`Release ${tag} 已经存在。同样的版本号不要重复发布；确实要覆盖请加 --replace`)
    }
    console.log(`删除已有的${existingRel.draft ? '草稿 ' : ''}Release ${tag}`)
    api(['-X', 'DELETE', `repos/${owner}/${repo}/releases/${existingRel.id}`])
    try {
      api(['-X', 'DELETE', `repos/${owner}/${repo}/git/refs/tags/${tag}`])
    } catch {
      /* Draft 可能还没创建对应 git tag */
    }
  }

  const workDir = mkdtempSync(path.join(tmpdir(), 'chronus-publish-'))
  const gzFile = path.join(workDir, `${subject}.db.gz`)
  try {
    writeFileSync(gzFile, dbGz)
    const uploadImages = Boolean(pack && !reusedImagesTag)
    const assets = uploadImages ? [gzFile, packFile] : [gzFile]
    console.log(`正在上传 ${mb(dbGz.length)}${uploadImages ? ` + ${mb(pack!.bytes)}` : ''}…（要看网速，可能要几分钟）`)
    gh([
      'release',
      'create',
      tag,
      ...assets,
      '--repo',
      args.repo,
      '--title',
      `${subject === 'xingce' ? '行测' : '申论'}题库 ${meta.version}`,
      '--notes',
      `题库文件${uploadImages ? '和图片包' : reusedImagesTag ? `（图片包复用 ${reusedImagesTag}）` : ''}，供 Chronus 下载。${meta.questions} 题${pack ? `，图片 ${pack.count} 个` : ''}。`,
    ])
    console.log(`Release ${tag} 建好了`)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  // ---------- 4. 清单 ----------
  // 最后才写清单：附件没传完的话，各台设备不会知道有新版本
  manifest.subjects[subject] = pkg
  putFile(BANK_MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, `${subject} ${meta.version}`)
  console.log(`清单 ${BANK_MANIFEST_PATH} 已更新`)

  console.log(`\n完成，用时 ${((Date.now() - started) / 1000).toFixed(0)} 秒`)
  console.log(`  版本   ${pkg.version}`)
  console.log(`  Release ${tag}`)
  console.log(`  题库   ${mb(pkg.files.db.bytes)} (gzip, 原始 ${mb(dbRaw.length)})  ${pkg.files.db.sha256}`)
  if (pkg.files.images) {
    console.log(
      `  图片包 ${mb(pkg.files.images.bytes)}${reusedImagesTag ? ` (复用 ${reusedImagesTag})` : ''}  ${pkg.files.images.sha256}`,
    )
  }
}

main().catch((err: unknown) => {
  fail(`出错了：${err instanceof Error ? err.message : String(err)}`)
})
