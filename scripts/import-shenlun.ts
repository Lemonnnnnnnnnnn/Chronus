import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dietDir } from './image-diet'
import { parseShenlunPaper, SHENLUN_MODULES, type ShenlunModule } from './shenlun-parser'

/**
 * 把本地拉取的 gwy-zhenti 申论 Markdown 导入成只读题库：data/bank/shenlun/shenlun.db。
 *
 * 用法：
 *   npm run bank:import:shenlun -- [--src data/_src/gwy-zhenti] [--out data/bank/shenlun] [--skip-images]
 *
 * 输出：
 *   <out>/shenlun.db      —— 运行时只读题库（兼容 server/bank.ts 与 scripts/publish-bank.ts）
 *   <out>/img/*           —— 材料统计图表与答案逻辑思维导图（按内容 SHA-256 命名去重；--skip-images 可跳过；
 *                             落盘前统一瘦身，见 image-diet.ts）
 *   <out>/manifest.json   —— 版本与校验值
 *   <out>/report.json     —— 纯统计校验报告（不含任何真题正文）
 */

interface Args {
  src: string
  out: string
  skipImages: boolean
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  return {
    src: path.resolve(get('--src') ?? path.join('data', '_src', 'gwy-zhenti')),
    out: path.resolve(get('--out') ?? path.join('data', 'bank', 'shenlun')),
    skipImages: argv.includes('--skip-images'),
  }
}

/** 递归收集 国考/ 与 省考/ 下的申论 Markdown 文件（排除 资料缺失/） */
function collectMarkdownFiles(srcRoot: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.startsWith('申论') && entry.name.endsWith('.md')) out.push(full)
    }
  }
  walk(path.join(srcRoot, '国考'))
  walk(path.join(srcRoot, '省考'))
  return out.sort()
}

/** 管理申论图片的拷贝与内容去重 */
function createImageCopier(imgDir: string, skip: boolean) {
  const seen = new Map<string, string>() // source abs path -> /img/shenlun/<name>
  const hashes = new Set<string>()
  let copied = 0
  let bytes = 0
  let missing = 0
  let skipped = 0

  if (!skip) mkdirSync(imgDir, { recursive: true })

  return {
    resolve(mdFile: string, rawSrc: string): string | null {
      if (skip) {
        skipped++
        return null
      }
      // 仅接受仓库内相对路径，拒绝外链与路径穿越
      if (/^https?:\/\//i.test(rawSrc)) {
        skipped++
        return null
      }
      const abs = path.resolve(path.dirname(mdFile), rawSrc)
      const hit = seen.get(abs)
      if (hit) return hit
      if (!existsSync(abs)) {
        missing++
        return null
      }
      const buf = readFileSync(abs)
      const ext = (path.extname(abs).toLowerCase() || '.png').replace(/[^a-z0-9.]/g, '')
      const hash = createHash('sha256').update(buf).digest('hex').slice(0, 24)
      const fileName = `${hash}${ext}`
      if (!hashes.has(fileName)) {
        const dest = path.join(imgDir, fileName)
        if (!existsSync(dest)) copyFileSync(abs, dest)
        hashes.add(fileName)
        copied++
        bytes += buf.length
      }
      const url = `/img/shenlun/${fileName}`
      seen.set(abs, url)
      return url
    },
    stats() {
      return { copied, bytes, missing, skipped }
    },
  }
}

const SCHEMA = `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE papers (
    id TEXT PRIMARY KEY,
    paper TEXT NOT NULL,
    region TEXT NOT NULL,
    year INTEGER NOT NULL,
    paper_type TEXT NOT NULL,
    question_count INTEGER NOT NULL
  );
  CREATE INDEX papers_year ON papers (year DESC);
  CREATE INDEX papers_region ON papers (region, year DESC);

  CREATE TABLE materials (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    title TEXT NOT NULL,
    body_html TEXT NOT NULL
  );
  CREATE INDEX materials_paper ON materials (paper_id, seq);

  CREATE TABLE questions (
    qid TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    module TEXT NOT NULL,
    category TEXT NOT NULL,
    stem_html TEXT NOT NULL,
    requirements TEXT NOT NULL,
    score REAL,
    word_limit INTEGER,
    word_limit_text TEXT,
    ref_answer_html TEXT NOT NULL,
    analysis_html TEXT NOT NULL,
    material_refs_json TEXT NOT NULL,
    region TEXT NOT NULL,
    year INTEGER NOT NULL,
    paper TEXT NOT NULL,
    paper_type TEXT NOT NULL,
    has_image INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX questions_paper ON questions (paper_id, seq);
  CREATE INDEX questions_module ON questions (module, category);
  CREATE INDEX questions_scope ON questions (year DESC, region);

  CREATE TABLE question_materials (
    qid TEXT NOT NULL,
    material_id TEXT NOT NULL,
    PRIMARY KEY (qid, material_id)
  );
  CREATE INDEX question_materials_mid ON question_materials (material_id);
`

async function main(): Promise<void> {
  const args = parseArgs()
  const started = Date.now()
  if (!existsSync(args.src)) {
    console.error(`找不到申论源目录：${args.src}`)
    process.exit(1)
  }

  const files = collectMarkdownFiles(args.src)
  if (!files.length) {
    console.error(`在 ${args.src} 下没有找到申论 Markdown 文件`)
    process.exit(1)
  }

  mkdirSync(args.out, { recursive: true })
  const outFile = path.join(args.out, 'shenlun.db')
  const imgDir = path.join(args.out, 'img')
  if (existsSync(outFile)) rmSync(outFile, { force: true })

  const images = createImageCopier(imgDir, args.skipImages)
  const db = new DatabaseSync(outFile)
  db.exec(SCHEMA)

  const insertPaper = db.prepare(
    'INSERT INTO papers (id, paper, region, year, paper_type, question_count) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insertMaterial = db.prepare(
    'INSERT INTO materials (id, paper_id, seq, title, body_html) VALUES (?, ?, ?, ?, ?)',
  )
  const insertQuestion = db.prepare(
    `INSERT INTO questions (
      qid, paper_id, seq, module, category, stem_html, requirements, score,
      word_limit, word_limit_text, ref_answer_html, analysis_html, material_refs_json,
      region, year, paper, paper_type, has_image
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertQM = db.prepare('INSERT OR IGNORE INTO question_materials (qid, material_id) VALUES (?, ?)')

  const contentHash = createHash('sha256')
  const byModule: Record<ShenlunModule, number> = {
    归纳概括: 0,
    综合分析: 0,
    提出对策: 0,
    贯彻执行: 0,
    文章写作: 0,
  }
  const byCategory: Record<string, number> = {}
  const byYear: Record<string, number> = {}
  const byRegion: Record<string, number> = {}
  let totalPapers = 0
  let totalMaterials = 0
  let totalQuestions = 0
  let inferredModules = 0
  let withScore = 0
  let withWordLimit = 0
  let withRefAnswer = 0
  let withAnalysis = 0
  let withMaterialRefs = 0
  let emptyStems = 0
  let warningsCount = 0

  db.exec('BEGIN')
  try {
    for (const file of files) {
      const relPath = path.relative(args.src, file).replace(/\\/g, '/')
      const raw = readFileSync(file, 'utf8')
      const parsed = parseShenlunPaper(raw, {
        relPath,
        resolveImage: (src) => images.resolve(file, src),
      })

      insertPaper.run(parsed.id, parsed.paper, parsed.region, parsed.year, parsed.paperType, parsed.questions.length)
      totalPapers++
      byYear[String(parsed.year)] = (byYear[String(parsed.year)] ?? 0) + 1
      byRegion[parsed.region] = (byRegion[parsed.region] ?? 0) + 1
      warningsCount += parsed.warnings.length

      for (const m of parsed.materials) {
        insertMaterial.run(m.id, m.paperId, m.seq, m.title, m.bodyHtml)
        totalMaterials++
      }

      for (const q of parsed.questions) {
        insertQuestion.run(
          q.qid,
          q.paperId,
          q.seq,
          q.module,
          q.category,
          q.stemHtml,
          q.requirements,
          q.score,
          q.wordLimit,
          q.wordLimitText,
          q.refAnswerHtml,
          q.analysisHtml,
          JSON.stringify(q.materialRefs),
          q.region,
          q.year,
          q.paper,
          q.paperType,
          q.hasImage ? 1 : 0,
        )
        for (const mid of q.materialIds) insertQM.run(q.qid, mid)

        contentHash.update(`${q.qid}|${q.module}|${q.category}|${q.stemHtml.length}|${q.refAnswerHtml.length}\n`)
        totalQuestions++
        byModule[q.module] = (byModule[q.module] ?? 0) + 1
        byCategory[q.category] = (byCategory[q.category] ?? 0) + 1
        if (q.inferredModule) inferredModules++
        if (q.score !== null) withScore++
        if (q.wordLimit !== null) withWordLimit++
        if (q.refAnswerHtml.trim()) withRefAnswer++
        if (q.analysisHtml.trim()) withAnalysis++
        if (q.materialRefs.length) withMaterialRefs++
        if (!q.stemHtml.trim()) emptyStems++
      }
    }

    const version = `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}+${contentHash.digest('hex').slice(0, 8)}`
    const builtAt = new Date().toISOString()
    const insertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    for (const [k, v] of [
      ['subject', 'shenlun'],
      ['version', version],
      ['built_at', builtAt],
      ['source', 'ProfessorZhi/gwy-zhenti'],
    ]) {
      insertMeta.run(k, v)
    }

    db.exec('COMMIT')
    db.exec('VACUUM')
    db.close()

    const dbBytes = statSync(outFile).size
    const dbSha256 = createHash('sha256').update(readFileSync(outFile)).digest('hex')
    // 图片统一瘦身（PNG 调色板量化 / JPEG mozjpeg 重编码），manifest 记压缩后的体积；
    // 与 patch-shenlun-images 就地修补共用同一套规则，重导入与修补结果一致
    const diet = await dietDir(imgDir, { write: true })
    const imgStats = { ...images.stats(), bytes: diet.bytesAfter }

    const manifest = {
      subject: 'shenlun',
      version,
      builtAt,
      papers: totalPapers,
      materials: totalMaterials,
      questions: totalQuestions,
      db: { file: 'shenlun.db', bytes: dbBytes, sha256: dbSha256 },
      images: { count: imgStats.copied, bytes: imgStats.bytes },
    }

    const report = {
      subject: 'shenlun',
      version,
      builtAt,
      elapsedMs: Date.now() - started,
      totals: {
        papers: totalPapers,
        materials: totalMaterials,
        questions: totalQuestions,
        inferredModules,
        withScore,
        withWordLimit,
        withRefAnswer,
        withoutRefAnswer: totalQuestions - withRefAnswer,
        withAnalysis,
        withMaterialRefs,
        emptyStems,
        warningsCount,
      },
      byModule: Object.fromEntries(SHENLUN_MODULES.map((m) => [m, byModule[m]])),
      byCategory: Object.fromEntries(Object.entries(byCategory).sort((a, b) => b[1] - a[1])),
      yearsCount: Object.keys(byYear).length,
      regionsCount: Object.keys(byRegion).length,
      yearRange: {
        min: Math.min(...Object.keys(byYear).map(Number).filter(Boolean)),
        max: Math.max(...Object.keys(byYear).map(Number).filter(Boolean)),
      },
      dbBytes,
      images: {
        copied: imgStats.copied,
        megabytes: Number((imgStats.bytes / 1048576).toFixed(1)),
        missing: imgStats.missing,
        skipped: imgStats.skipped,
      },
    }

    writeFileSync(path.join(args.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    writeFileSync(path.join(args.out, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

    console.log(`申论题库导入完成：${totalPapers} 份套卷，${totalMaterials} 则材料，${totalQuestions} 道题`)
    console.log(`五大题型分布：${JSON.stringify(report.byModule)}（规则兜底 ${inferredModules} 题）`)
    console.log(`分值覆盖 ${withScore}/${totalQuestions}，字数上限覆盖 ${withWordLimit}/${totalQuestions}，参考答案覆盖 ${withRefAnswer}/${totalQuestions}，解析覆盖 ${withAnalysis}/${totalQuestions}`)
    console.log(`图片 ${imgStats.copied} 张 / ${report.images.megabytes} MB（缺失 ${imgStats.missing}，跳过 ${imgStats.skipped}）`)
    console.log(`库大小 ${(dbBytes / 1048576).toFixed(1)} MB，版本 ${version}，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)
  } catch (err) {
    db.exec('ROLLBACK')
    db.close()
    throw err
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
