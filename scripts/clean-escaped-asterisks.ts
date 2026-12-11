import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'

/**
 * 清洗历史数据里被序列化转义的字面星号（\*\* → **）。
 *
 * 背景：解析端挂上 cjk-friendly 之前，CommonMark 的 flanking 规则把 **"xxx"**中文
 * 这类紧贴中文标点的粗体判成字面文本；MilkDown 序列化时又把字面星号转义成 \* 写回
 * 库，每编辑一轮再转义一次，\ 越积越多。现在解析端修好了，把 \*\* 还原成 ** 就能
 * 重新解析成粗体（修复前的转义污染从此可以自愈）。
 *
 * 用法：
 *   npx tsx scripts/clean-escaped-asterisks.ts           # dry-run，只打印将改动的行
 *   npx tsx scripts/clean-escaped-asterisks.ts --apply   # 备份后写库
 *
 * 规矩：
 * - 只动 notes.text / annotations.note，且跳过已删除的行（墓碑内容无意义）。
 * - 代码围栏（``` / ~~~）里的内容不动：那可能是刻意写的字面 \*。
 * - 单个 \* 不动，只处理成对出现的 \*\*（污染形态）；改了什么 dry-run 全列出来人工过目。
 * - 改动行 updated_at 拨到当前时间：同步按 updated_at 全行合并（谁新听谁的），
 *   不拨的话清洗结果推不出去，还会被其它设备的旧内容盖回来。
 * - --apply 写库前先 VACUUM INTO 备份一份完整快照到 data/ 下。
 */

const dataDir = process.env.CHRONUS_DATA_DIR ?? path.resolve('data')
const dbFile = path.join(dataDir, 'app.db')
const apply = process.argv.includes('--apply')

interface Target {
  table: string
  key: string
  column: string
}

const TARGETS: Target[] = [
  { table: 'notes', key: 'qid', column: 'text' },
  { table: 'annotations', key: 'id', column: 'note' },
]

/** 把 \*\* 还原成 **。逐行扫，跨过代码围栏（``` / ~~~）里的行 */
function unescapeAsterisks(text: string): { text: string; count: number } {
  const fence = { char: '', len: 0 }
  let inFence = false
  let count = 0
  const lines = text.split('\n').map((line) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (m) {
      const char = m[1][0]
      const len = m[1].length
      if (!inFence) {
        Object.assign(fence, { char, len })
        inFence = true
      } else if (char === fence.char && len >= fence.len) {
        inFence = false
      }
      return line
    }
    if (inFence) return line
    const next = line.replace(/\\\*\\\*/g, '**')
    count += (line.match(/\\\*\\\*/g) ?? []).length
    return next
  })
  return { text: lines.join('\n'), count }
}

/** 摘出第一处变化的行做对照展示；行太长时以第一处差异为中心截取，让改动看得见 */
function firstChangedLine(before: string, after: string): { from: string; to: string } | null {
  const a = before.split('\n')
  const b = after.split('\n')
  const clip = (s: string, at: number) => {
    const start = Math.max(0, at - 40)
    const body = s.slice(start, start + 80)
    return `${start > 0 ? '…' : ''}${body}${start + 80 < s.length ? '…' : ''}`
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      let at = 0
      while (at < Math.min(a[i].length, b[i].length) && a[i][at] === b[i][at]) at++
      return { from: clip(a[i], at), to: clip(b[i], at) }
    }
  }
  return null
}

function main(): void {
  const db = new DatabaseSync(dbFile, { readOnly: !apply })
  db.exec('PRAGMA busy_timeout = 5000')

  if (apply) {
    const backup = path.join(dataDir, `app.db.backup-clean-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.db`)
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
    console.log(`[备份] ${backup}`)
  }

  const now = Date.now()
  let scanned = 0
  let changedRows = 0
  let changedCells = 0

  for (const { table, key, column } of TARGETS) {
    const rows = db
      .prepare(`SELECT ${key} AS k, ${column} AS v FROM ${table} WHERE deleted = 0`)
      .all() as { k: string; v: string }[]
    const update = db.prepare(`UPDATE ${table} SET ${column} = ?, updated_at = ? WHERE ${key} = ?`)
    for (const { k, v } of rows) {
      scanned++
      const { text, count } = unescapeAsterisks(v)
      if (count === 0) continue
      changedRows++
      changedCells += count
      const diff = firstChangedLine(v, text)
      console.log(`\n[${table}] ${key}=${k}（${count} 处）`)
      if (diff) {
        console.log(`  - ${diff.from}`)
        console.log(`  + ${diff.to}`)
      }
      if (apply) update.run(text, now, k)
    }
  }

  console.log(`\n共扫描 ${scanned} 行，${changedRows} 行含转义星号（合计 ${changedCells} 处）`)
  if (!apply) {
    console.log(changedRows > 0 ? '（dry-run，未写库。确认无误后加 --apply 执行）' : '没有需要清洗的内容')
  } else {
    console.log(changedRows > 0 ? `已写回 ${changedRows} 行，updated_at 拨到当前时间（同步会推给其它设备）` : '没有需要清洗的内容')
  }
}

main()
