import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * 一次性补丁：把已建题库里材料中的「疑点」类 markdown callout（> [!warning] …）剥掉。
 *
 * 背景：源库把纠错标注混进了材料正文，做题时会提前泄露答案取向。源库 kaogong.db
 * 不在本机没法重新导入，只能直接改产物。以后重新导入不需要这个脚本——
 * import-xingce.ts 的 stripCallouts 已经在源头处理。
 *
 * 改完同步刷新题库 meta 表和 manifest.json 的版本号，这样 `npm run bank:publish`
 * 发布后，其它设备的本地版本和远端清单对不上，会自动重新下载。
 *
 *   npm run bank:patch-callouts -- [--bank data/bank/xingce]
 */

function parseArgs(): { bank: string } {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--bank')
  return { bank: i >= 0 ? argv[i + 1] : path.resolve('data', 'bank', 'xingce') }
}

/** 和 import-xingce.ts 里的 stripCallouts 保持一致：callout 是连续的引用行，从 `> [!` 开始 */
function stripCallouts(html: string): string {
  const before = html
  const stripped = html
    // 尾部的 callout 块（源库就是这么拼的）：从首个引用行一直吞到串尾
    .replace(/\n*\s*> \[!\w+\][\s\S]*$/, '')
    // 万一夹在中间：只吞连续的引用行，不碰后面的正文
    .replace(/(?:^|\n)\s*> \[!\w+\][^\n]*(?:\n\s*>[^\n]*)*/g, '')
    .replace(/\s+$/, '')
  return stripped === before ? html : stripped
}

const { bank } = parseArgs()
const dbPath = path.join(bank, 'xingce.db')
const started = Date.now()

const db = new DatabaseSync(dbPath)
const rows = db.prepare("SELECT qid, material FROM questions WHERE material LIKE '%> [!%'").all() as {
  qid: string
  material: string
}[]

if (rows.length === 0) {
  console.log('没有需要处理的材料，退出')
  process.exit(0)
}

/** 写操作撞上运行中应用的只读连接会 busy，稍等重试 */
function runWithRetry(fn: () => void): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fn()
      return
    } catch (err) {
      if (attempt >= 5) throw err
      console.warn(`第 ${attempt} 次写入被占用，1 秒后重试`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    }
  }
}

const update = db.prepare('UPDATE questions SET material = ? WHERE qid = ?')
let stripped = 0
// callout 剥掉后材料变空说明剥过了头，记下来人工看，但不中断
const emptied: string[] = []

db.exec('BEGIN')
try {
  for (const r of rows) {
    const next = stripCallouts(r.material)
    if (next === r.material) continue
    if (!next) emptied.push(r.qid)
    runWithRetry(() => update.run(next, r.qid))
    stripped++
  }
  db.exec('COMMIT')
} catch (err) {
  db.exec('ROLLBACK')
  throw err
}

// 收缩被掏空的页；运行中的应用占着库时可能失败，失败也不影响正确性
try {
  db.exec('VACUUM')
} catch {
  console.warn('VACUUM 被占用跳过（不影响数据，下次导入会收缩）')
}

// 版本号 = 日期 + 修订后内容的指纹前 8 位，格式和 import-xingce.ts 保持一致
const digest = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
const version = `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}+${digest.slice(0, 8)}`
runWithRetry(() => {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('version', version)
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('built_at', new Date().toISOString())
})
db.close()

// 刷新 manifest：db 的大小和 SHA-256 变了，图片包没动原样保留
const manifestPath = path.join(bank, 'manifest.json')
const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
  questions: number
  images: { count: number; bytes: number }
}
const dbBytes = statSync(dbPath).size
const manifest = {
  subject: 'xingce',
  version,
  builtAt: new Date().toISOString(),
  questions: old.questions,
  db: { file: 'xingce.db', bytes: dbBytes, sha256: createHash('sha256').update(readFileSync(dbPath)).digest('hex') },
  images: old.images,
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')

console.log(`清理 ${stripped} / ${rows.length} 题的材料（材料被剥空的 ${emptied.length} 题）`)
console.log(`新版本 ${version}，库 ${(dbBytes / 1048576).toFixed(1)} MB，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)
console.log('其它设备要吃到这次修复，记得跑 npm run bank:publish 重新发布')
