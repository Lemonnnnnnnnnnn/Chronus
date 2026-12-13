import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { decideMaterial, isNoiseGroup, plainText, shouldRelabelToZiliao } from './material-noise'

/**
 * 「整节粘材料」噪音治理：按导入采用的同一套规则（scripts/material-noise.ts）
 * 对已建成的题库执行摘除。源库 kaogong.db 不在本机没法重新导入时，就地修
 * 产物（同 patch-bank-callouts 的思路）；以后重新导入时 import-xingce.ts 里
 * 的同一套规则会给出一致的结果，不需要这个脚本。
 *
 *   npx tsx scripts/audit-material-noise.ts            # 预览：输出清单和抽样，不改数据
 *   npx tsx scripts/audit-material-noise.ts --apply    # 落刀：就地摘除并刷新版本
 *
 *   --bank data/bank/xingce   题库目录
 *   --out /tmp/...            预览产物目录（仅预览模式）
 *
 * 预览产物：summary.json（数量统计 + 机读抽样）、strip.txt（非言语模块的
 * 全部「将摘除」题，按材料分组，人工逐题审计用）。
 *
 * --apply 会：清空被摘题的 material/material_id、删材料关联、清孤儿材料行、
 * 重算 has_image、VACUUM、刷新 meta 版本号和 manifest.json。改完记得
 * npm run bank:publish，其它设备才会吃到修复。
 */
interface Args {
  bank: string
  out: string
  apply: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    bank: get('--bank') ?? path.resolve('data', 'bank', 'xingce'),
    out: get('--out') ?? '/tmp/material-noise-audit',
    apply: argv.includes('--apply'),
  }
}

const trim = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n)

interface Row {
  qid: string
  module: string
  category: string
  paper: string
  stem: string
  options: string
  analysis: string
  material: string
  broken: number
}

function main() {
  const args = parseArgs()
  const dbPath = path.join(args.bank, 'xingce.db')
  const db = new DatabaseSync(dbPath, { readOnly: !args.apply })

  /** 写入被运行中应用的连接占用时稍等重试（同 patch-bank-callouts） */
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

  // 材料组大小：同一份材料（按关联表）被多少道题挂
  const groupSizeByMid = new Map<string, number>()
  for (const r of db.prepare('SELECT mid, count(DISTINCT qid) AS n FROM question_materials GROUP BY mid').all() as unknown as { mid: string; n: number }[]) {
    groupSizeByMid.set(r.mid, r.n)
  }
  const midsByQid = new Map<string, string[]>()
  for (const r of db.prepare('SELECT qid, mid FROM question_materials').all() as unknown as { qid: string; mid: string }[]) {
    const list = midsByQid.get(r.qid) ?? []
    list.push(r.mid)
    midsByQid.set(r.qid, list)
  }

  const rows = db.prepare('SELECT qid, module, category, paper, stem, options, analysis, material, broken FROM questions').all() as unknown as Row[]

  const stats = {
    total: rows.length,
    withMaterial: 0,
    oversizeGroups: 0,
    strip: {} as Record<string, number>,
    stripBroken: {} as Record<string, number>,
    keep: {} as Record<string, number>,
  }
  const stripC: (Row & { groupSize: number })[] = []
  const yanyuStrip: (Row & { groupSize: number })[] = []
  const yanyuStripSuspicious: (Row & { groupSize: number })[] = []
  const yanyuKeep: (Row & { groupSize: number; reason: string })[] = []
  const keepSignal: (Row & { groupSize: number; reason: string })[] = []
  const relabelQids: string[] = []
  const seenGroup = new Set<string>()

  // 可疑读者：摘除里题干带着「文中/这段文字」等引文措辞，或题干文段片段
  // （稠密窗口）真出现在材料正文里——这两种都可能是不该摘的文章阅读题
  const PASSAGE_WORDS = /(本文|该文|文中|文意|文段|文章|作者|自然段|划线|画线|这几段文字|这段文字|上文|原文)/
  function isSuspiciousReader(r: Row): boolean {
    const stemPlain = plainText(r.stem).replace(/\s+/g, '')
    if (PASSAGE_WORDS.test(stemPlain)) return true
    const mid = midsByQid.get(r.qid)?.[0]
    if (!mid) return false
    const body = plainText((db.prepare('SELECT body FROM materials WHERE mid=?').get(mid) as { body?: string } | undefined)?.body ?? '').replace(/\s+/g, '')
    if (body.length < 40 || stemPlain.length < 60) return false
    for (let i = 0; i + 24 <= stemPlain.length; i += 12) {
      if (body.includes(stemPlain.slice(i, i + 24))) return true
    }
    return false
  }

  for (const r of rows) {
    if (!r.material) continue
    stats.withMaterial++
    const mids = midsByQid.get(r.qid) ?? []
    const groupSize = Math.max(0, ...mids.map((m) => groupSizeByMid.get(m) ?? 0))
    for (const m of mids) {
      if (groupSizeByMid.get(m)! >= 9 && r.module !== '资料分析' && !seenGroup.has(m)) {
        seenGroup.add(m)
        stats.oversizeGroups++
      }
    }
    const d = decideMaterial({
      module: r.module,
      category: r.category,
      groupSize,
      qid: r.qid,
      stemHtml: r.stem,
      analysisHtml: r.analysis ?? '',
      optionsHtml: r.options,
      materialHtml: r.material,
    })
    if (d.keep) {
      stats.keep[d.reason] = (stats.keep[d.reason] ?? 0) + 1
      // 保留的题里若读的是资料型材料且题干有资料/表格字样或实体重合，
      // 是源库标错模块的资料题（选调/事业单位卷按题型格式猜的分类），改标
      if (shouldRelabelToZiliao({ module: r.module, stemHtml: r.stem, materialHtml: r.material })) relabelQids.push(r.qid)
      if (r.module === '言语理解与表达') {
        if (yanyuKeep.length < 400) yanyuKeep.push({ ...r, groupSize, reason: d.reason })
      } else if (d.reason !== '资料分析不动' && d.reason !== '组不大不动') {
        keepSignal.push({ ...r, groupSize, reason: d.reason })
      }
    } else {
      if (r.broken) {
        stats.stripBroken[r.module] = (stats.stripBroken[r.module] ?? 0) + 1
        continue
      }
      stats.strip[r.module] = (stats.strip[r.module] ?? 0) + 1
      const item = { ...r, groupSize }
      if (r.module === '言语理解与表达') {
        yanyuStrip.push(item)
        if (isSuspiciousReader(r)) yanyuStripSuspicious.push(item)
      } else {
        stripC.push(item)
      }
    }
  }

  // 确定性抽样：按 qid 排序后等距取
  const sample = <T extends { qid: string }>(list: T[], n: number): T[] => {
    const sorted = [...list].sort((a, b) => (a.qid < b.qid ? -1 : 1))
    const step = Math.max(1, Math.ceil(sorted.length / n))
    return sorted.filter((_, i) => i % step === 0).slice(0, n)
  }

  // ---- strip.txt：按材料分组，人工逐题审 ----
  const byMaterial = new Map<string, typeof stripC>()
  for (const r of stripC) {
    const key = midsByQid.get(r.qid)?.[0] ?? '(无关联)'
    const list = byMaterial.get(key) ?? []
    list.push(r)
    byMaterial.set(key, list)
  }
  const lines: string[] = []
  for (const [mid, list] of [...byMaterial.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const paper = trim(list[0].paper, 60)
    lines.push(`########## ${mid} | ${list[0].module} | ${list.length} 题 | 组 ${list[0].groupSize} | ${paper}`)
    lines.push(`材料: ${trim(list[0].material, 300)}`)
    for (const r of list) {
      const opts = (JSON.parse(r.options) as { html?: string }[]).map((o) => trim(o.html ?? '', 65)).join(' ‖ ')
      lines.push(`---- ${r.qid} [${r.category}]`)
      lines.push(`干: ${trim(r.stem, 150)}`)
      lines.push(`项: ${opts}`)
      lines.push(`析: ${trim(r.analysis ?? '', 90)}`)
    }
    lines.push('')
  }
  mkdirSync(args.out, { recursive: true })
  writeFileSync(path.join(args.out, 'strip.txt'), lines.join('\n'))

  // ---- summary.json ----
  writeFileSync(
    path.join(args.out, 'summary.json'),
    JSON.stringify(
      {
        stats,
        dumpC: { count: stripC.length },
        yanyu: {
          strip: yanyuStrip.length,
          stripSuspiciousCount: yanyuStripSuspicious.length,
          stripSuspicious: yanyuStripSuspicious.slice(0, 80).map((r) => ({ qid: r.qid, stem: trim(r.stem, 180), groupSize: r.groupSize })),
          stripSample: sample(yanyuStrip, 30).map((r) => ({ qid: r.qid, stem: trim(r.stem, 110), groupSize: r.groupSize })),
          keepSample: sample(yanyuKeep, 25).map((r) => ({ qid: r.qid, stem: trim(r.stem, 110) })),
        },
        keepSignalSample: sample(keepSignal, 25).map((r) => ({
          qid: r.qid,
          module: r.module,
          reason: r.reason,
          stem: trim(r.stem, 110),
        })),
      },
      null,
      2,
    ),
  )

  // ---- --apply：就地摘除（预览审过的就是这份清单）----
  const stripped = [...stripC, ...yanyuStrip]
  if (args.apply && (stripped.length > 0 || relabelQids.length > 0)) {
    db.exec('BEGIN')
    try {
      const update = db.prepare('UPDATE questions SET material = NULL, material_id = NULL, has_image = ? WHERE qid = ?')
      const unlink = db.prepare('DELETE FROM question_materials WHERE qid = ?')
      for (const r of stripped) {
        // has_image 原本把材料里的图也算进去，摘除后按同样的规则重算
        const hasImage = /<img\b/i.test(r.stem + (r.analysis ?? '') + r.options)
        runWithRetry(() => {
          update.run(hasImage ? 1 : 0, r.qid)
          unlink.run(r.qid)
        })
      }
      // 没有任何关联指向的材料行清掉，与导入产物保持一致
      db.prepare('DELETE FROM materials WHERE mid NOT IN (SELECT DISTINCT mid FROM question_materials)').run()
      // 标错模块的资料题改标（源库按题型格式猜的分类，选调/事业单位卷常见）
      const relabelStmt = db.prepare("UPDATE questions SET module = '资料分析', category = '其他' WHERE qid = ?")
      for (const qid of relabelQids) runWithRetry(() => relabelStmt.run(qid))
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

    // 版本号 = 日期 + 内容指纹前 8 位，与 import-xingce / patch-bank-callouts 保持一致
    const digest = createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    const version = `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}+${digest.slice(0, 8)}`
    runWithRetry(() => {
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('version', version)
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('built_at', new Date().toISOString())
    })

    const dbBytes = statSync(dbPath).size
    // 刷新 manifest（若在）：db 的大小和 SHA-256 变了，图片包没动原样保留。
    // 运行时读的是库内 meta 表，manifest 缺失只影响发布打包，不碰运行。
    const manifestPath = path.join(args.bank, 'manifest.json')
    if (existsSync(manifestPath)) {
      const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as { questions: number; images: { count: number; bytes: number } }
      const dbBytes2 = statSync(dbPath).size
      writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            subject: 'xingce',
            version,
            builtAt: new Date().toISOString(),
            questions: old.questions,
            db: { file: 'xingce.db', bytes: dbBytes2, sha256: createHash('sha256').update(readFileSync(dbPath)).digest('hex') },
            images: old.images,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
    } else {
      console.warn('题库目录里没有 manifest.json，跳过刷新（不影响运行时，发布时会重建）')
    }
    console.log(`已就地摘除 ${stripped.length} 题，改标资料分析 ${relabelQids.length} 题，新版本 ${version}，库 ${(dbBytes / 1048576).toFixed(1)} MB`)
    console.log('其它设备要吃到这次修复，记得 npm run bank:publish 重新发布')
  }

  console.log('总题数', stats.total, '| 带材料', stats.withMaterial, '| 超大材料组', stats.oversizeGroups)
  console.log((args.apply ? '已摘除' : '将摘除') + '(broken=0):', JSON.stringify(stats.strip))
  console.log((args.apply ? '已跳过' : '将跳过') + '——本来就 broken（不进练习）:', JSON.stringify(stats.stripBroken))
  console.log('将保留:', JSON.stringify(stats.keep))
  console.log('非言语摘除:', stripC.length, '→', path.join(args.out, 'strip.txt'))
  console.log('疑似标错模块的资料题（改标资料分析）:', relabelQids.length, relabelQids.length ? '→ ' + relabelQids.join(', ') : '')
  console.log('言语摘除可疑读者:', yanyuStripSuspicious.length, '| 言语摘要抽样 30 / 保留抽样 25 → summary.json')
}

main()
