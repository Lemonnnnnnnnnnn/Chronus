import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * 一次性补丁：把题干开头（或句中）丢失的横线补回去。
 *
 * 背景：源库里逻辑填空、语句填空的横线是一串不换行空格（NBSP）。题干以横线开头时
 * （「____，是……」「____。在中国……」），导入脚本 normalizeHtml 的 String.trim() 把 NBSP
 * 当空白一起吃掉，首空就没了——题干直接从「，」「。」或后半句开始，看不出第一个空在哪。
 * import-xingce.ts 已改成只去普通空白、保留横线，以后重新导入不需要这个脚本。
 *
 * 映射表只记 qid 和动作，不记题干内容：
 *   prepend    在题干第一个段落开头补一条横线
 *   insertAt   在题干 HTML 第 N 个字符前补一条横线（expectLen 用来确认题干没变过）
 * 横线长度沿用该题题干里已有的横线（取最长一串），没有就按类目给默认值（语句填空的横线是一整句，更长）。
 *
 *   npx tsx scripts/patch-bank-leading-blank.ts            # 预览，不改库
 *   npx tsx scripts/patch-bank-leading-blank.ts --apply    # 备份 → 落库 → 刷版本号与 manifest.json
 */

type Patch = { prepend: true } | { insertAt: number; expectLen: number }

const PATCHES: Record<string, Patch> = {
  // 语句填空：横线在文段开头，题干直接从「。」「，」「？」开始
  '2049610': { prepend: true },
  '2144740': { prepend: true },
  '2137304': { prepend: true },
  '2184691': { prepend: true },
  '2377087': { prepend: true },
  '2444715': { prepend: true },
  '2440021': { prepend: true },
  '2732691': { prepend: true },
  '4658477': { prepend: true },
  '4004723': { prepend: true },
  '4004738': { prepend: true },
  '2776206': { prepend: true },
  '4674866': { prepend: true },
  '4639314': { prepend: true },
  '4637325': { prepend: true },
  '4639330': { prepend: true },
  '5445835': { prepend: true },
  '5445698': { prepend: true },
  '5430427': { prepend: true },
  '5495054': { prepend: true },
  '5893727': { prepend: true },
  '5893737': { prepend: true },
  '19283862': { prepend: true },
  '10297086': { prepend: true },
  '10297278': { prepend: true },
  '13029547': { prepend: true },
  '19526383': { prepend: true },
  '18643769': { prepend: true },
  // 常识：首句以横线开头
  '4652003': { prepend: true },
  // 逻辑填空：首空在句首，题干从「，」或后半句开始
  '2271309': { prepend: true },
  '2144780': { prepend: true },
  '2307793': { prepend: true },
  '2401977': { prepend: true },
  '17058756': { prepend: true },
  '18643678': { prepend: true },
  '2255880': { prepend: true },
  '2255884': { prepend: true },
  '2262728': { prepend: true },
  '2050812': { prepend: true },
  '4673221': { prepend: true },
  '19452367': { prepend: true },
  '2439996': { prepend: true },
  // 逻辑填空：首空夹在句中两个词之间，源库里就丢了（不是 trim 吃的，单独补）
  '2262717': { insertAt: 27, expectLen: 112 },
}

const NBSP = '\u00A0'
/** 横线：一串不换行空格，源库里偶尔夹着普通空格，整串原样沿用（渲染出来一样宽） */
const BLANK_RUN = /[\u00A0 ]{4,}/g
const hasNbsp = (run: string): boolean => run.includes(NBSP)
/** 没有现成横线可沿用时的默认长度 */
const DEFAULT_BLANK_LEN: Record<string, number> = { 语句表达: 20 }
const DEFAULT_BLANK_LEN_OTHER = 12

/** 沿用题干里最长的一串横线，保证同一题里几个空看起来一样 */
function blankFor(stem: string, category: string): string {
  const longest = (stem.match(BLANK_RUN) ?? [])
    .filter(hasNbsp)
    .reduce((m, s) => (s.length > m.length ? s : m), '')
  return longest || NBSP.repeat(DEFAULT_BLANK_LEN[category] ?? DEFAULT_BLANK_LEN_OTHER)
}

/** 插在第一个开头的标签之后（题干都是 <p>… 起头），没有标签就放最前面 */
function prependBlank(stem: string, blank: string): string {
  const open = /^(<[a-z][^>]*>)/i.exec(stem)?.[1] ?? ''
  return open + blank + stem.slice(open.length)
}

interface Args {
  bank: string
  apply: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--bank')
  return { bank: i >= 0 ? argv[i + 1] : path.resolve('data', 'bank', 'xingce'), apply: argv.includes('--apply') }
}

/** 写入撞上运行中应用的只读连接会 busy，稍等重试（同 patch-bank-callouts） */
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

function main() {
  const { bank, apply } = parseArgs()
  const dbPath = path.join(bank, 'xingce.db')
  const started = Date.now()
  const db = new DatabaseSync(dbPath, { readOnly: !apply })

  const select = db.prepare('SELECT category, stem FROM questions WHERE qid = ?')
  const plan: { qid: string; category: string; next: string }[] = []
  const unchanged: string[] = []
  const missing: string[] = []

  for (const [qid, patch] of Object.entries(PATCHES)) {
    const row = select.get(qid) as { category: string; stem: string } | undefined
    if (!row) {
      missing.push(qid)
      continue
    }
    const blank = blankFor(row.stem, row.category)
    let next: string
    if ('prepend' in patch) {
      const body = row.stem.replace(/^<[^>]*>/, '').replace(/ /g, '')
      if (body.startsWith(NBSP)) {
        unchanged.push(qid)
        continue
      }
      next = prependBlank(row.stem, blank)
    } else {
      // 已补过：插入点上是一串横线，且总长度正好多出这一串
      const run = /^[\u00A0 ]{4,}/.exec(row.stem.slice(patch.insertAt))?.[0] ?? ''
      if (hasNbsp(run) && row.stem.length === patch.expectLen + run.length) {
        unchanged.push(qid)
        continue
      }
      if (row.stem.length !== patch.expectLen) {
        throw new Error(`题干长度对不上（qid=${qid}，期望 ${patch.expectLen}，实际 ${row.stem.length}），题干改过，先核对插入位置`)
      }
      next = row.stem.slice(0, patch.insertAt) + blank + row.stem.slice(patch.insertAt)
    }
    plan.push({ qid, category: row.category, next })
  }

  const byCategory = new Map<string, number>()
  for (const p of plan) byCategory.set(p.category, (byCategory.get(p.category) ?? 0) + 1)

  console.log(`${apply ? '准备写入' : '预览'}：补丁总数 ${Object.keys(PATCHES).length}，待变更 ${plan.length}，已一致 ${unchanged.length}，库中缺失 ${missing.length}`)
  for (const [k, n] of [...byCategory.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(3)} 题 | ${k}`)
  }
  if (missing.length) console.warn('库中缺失的 qid:', missing.join(', '))

  if (!apply) {
    db.close()
    console.log('\n预览完成，未修改数据库。确认无误后加 --apply 执行。')
    return
  }
  if (plan.length === 0) {
    db.close()
    console.log('无需修改，退出。')
    return
  }

  // 落库前先备份一份到 data/ 下
  const oldVersion = (db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined)
    ?.value
  const backupPath = path.join(path.resolve(bank, '..', '..'), `xingce.backup.${oldVersion ?? 'unknown'}.db`)
  copyFileSync(dbPath, backupPath)
  console.log(`已备份到 ${backupPath}`)

  const update = db.prepare('UPDATE questions SET stem = ? WHERE qid = ?')
  db.exec('BEGIN')
  try {
    for (const p of plan) runWithRetry(() => update.run(p.next, p.qid))
    // 题库是 rollback journal：BEGIN 后的写只拿 RESERVED 锁，到 COMMIT 才申请 EXCLUSIVE，
    // 撞上运行中应用的只读连接是在这一步 busy，所以 COMMIT 也要重试（失败时事务还开着，重试是对的）
    runWithRetry(() => db.exec('COMMIT'))
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }

  // 收缩页面；运行中的应用占着库时可能失败，失败也不影响正确性
  try {
    db.exec('VACUUM')
  } catch {
    console.warn('VACUUM 被占用跳过（不影响数据，下次导入会收缩）')
  }

  // 版本号 = 日期 + 内容指纹前 8 位，与 import-xingce / patch-bank-taxonomy 一致
  const digest = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
  const builtAt = new Date().toISOString()
  const version = `${builtAt.slice(0, 10).replace(/-/g, '.')}+${digest.slice(0, 8)}`
  runWithRetry(() => {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('version', version)
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('built_at', builtAt)
  })
  db.close()

  // 关闭连接后再算最终文件大小和 SHA-256 写入 manifest.json（这台设备若是下载装的题库就没有本地清单，发布脚本不依赖它）
  const manifestPath = path.join(bank, 'manifest.json')
  const dbBytes = statSync(dbPath).size
  if (existsSync(manifestPath)) {
    const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      questions: number
      images: { count: number; bytes: number }
    }
    const finalSha = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    writeFileSync(
      manifestPath,
      JSON.stringify(
        { subject: 'xingce', version, builtAt, questions: old.questions, db: { file: 'xingce.db', bytes: dbBytes, sha256: finalSha }, images: old.images },
        null,
        2,
      ) + '\n',
      'utf8',
    )
  } else {
    console.warn('题库目录里没有 manifest.json，跳过刷新')
  }

  console.log(`\n已修复 ${plan.length} 题，新版本 ${version}，库 ${(dbBytes / 1048576).toFixed(1)} MB，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)
  console.log('其它设备要吃到这次修复，记得跑 npm run bank:publish 重新发布')
}

main()
