import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { dietDir } from './image-diet'

/**
 * 申论图片包瘦身：就地压缩 img/（PNG 调色板量化 / JPEG 重编码，见
 * image-diet.ts），文件名不变、db 不动，压缩后刷新版本号和 manifest，
 * 发布后其它设备才会重新下载。源库不在本机没法重新导入时，就地修产物
 * （同 patch-bank-callouts / audit-material-noise 的思路）；import-shenlun
 * 已接入同一压缩，将来重导入结果一致。
 *
 *   npx tsx scripts/patch-shenlun-images.ts            # 预览：算账不改文件
 *   npx tsx scripts/patch-shenlun-images.ts --apply    # 落刀：压缩并刷版本
 *
 *   --bank data/bank/shenlun   题库目录
 */

interface Args {
  bank: string
  apply: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    bank: path.resolve(get('--bank') ?? path.join('data', 'bank', 'shenlun')),
    apply: argv.includes('--apply'),
  }
}

const mb = (n: number): string => (n / 1048576).toFixed(1) + ' MB'

async function main(): Promise<void> {
  const args = parseArgs()
  const imgDir = path.join(args.bank, 'img')
  const dbPath = path.join(args.bank, 'shenlun.db')
  const manifestPath = path.join(args.bank, 'manifest.json')

  const stats = await dietDir(imgDir, { write: args.apply })
  const saved = stats.bytesBefore - stats.bytesAfter
  console.log(`图片 ${stats.count} 张，${mb(stats.bytesBefore)} → ${mb(stats.bytesAfter)}（重编码 ${stats.changed} 张，省 ${mb(saved)}）`)

  if (!args.apply) {
    console.log('预览完成，未改动任何文件。确认后加 --apply 落刀。')
    return
  }

  // 刷版本：日期 + db 指纹前 8 位，与 audit-material-noise / import-xingce 保持一致
  const db = new DatabaseSync(dbPath)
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
  try {
    try {
      db.exec('VACUUM')
    } catch {
      console.warn('VACUUM 被占用跳过（不影响数据，下次导入会收缩）')
    }
    const digest = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    const version = `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}+${digest.slice(0, 8)}`
    runWithRetry(() => {
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('version', version)
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('built_at', new Date().toISOString())
    })
    db.close()

    // 刷新 manifest：db 和图片包的大小/校验值都变了
    if (!existsSync(manifestPath)) {
      console.warn('题库目录里没有 manifest.json，跳过刷新（发布时会重建）')
      return
    }
    const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      papers: number
      materials: number
      questions: number
      db: { file: string }
    }
    const imgCount = readdirSync(imgDir).length
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          subject: 'shenlun',
          version,
          builtAt: new Date().toISOString(),
          papers: old.papers,
          materials: old.materials,
          questions: old.questions,
          db: {
            file: old.db.file,
            bytes: statSync(dbPath).size,
            sha256: createHash('sha256').update(readFileSync(dbPath)).digest('hex'),
          },
          images: { count: imgCount, bytes: stats.bytesAfter },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
    console.log(`新版本 ${version}，库 ${mb(statSync(dbPath).size)}，图片包 ${mb(stats.bytesAfter)}`)
    console.log('其它设备要吃到这次瘦身，记得 npm run bank:publish -- --bank data/bank/shenlun 重新发布')
  } catch (err) {
    db.close()
    throw err
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
