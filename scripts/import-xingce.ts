import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { decideMaterial, MATERIAL_DEPENDS, shouldRelabelToZiliao } from './material-noise'

/**
 * 行测题库导入：kaogong.db（考公脑库）→ data/bank/xingce/
 *
 *   npm run bank:import -- --src <kaogong.db> --img <90-图片 目录> [--out data/bank/xingce]
 *
 * 产物（都不进 git）：
 *   xingce.db      题库，运行时只读
 *   img/           被引用到的图片，平铺；HTML 里的路径已改写成 /img/xingce/<文件名>
 *   manifest.json  版本、题量、文件校验值
 *   report.json    校验报告
 *
 * 源库要点（见字段画像）：
 *   - qtype：single / multi（不定项，答案多个字母）/ judge（正确、错误二选一）/ blank（无答案无选项，不导入）
 *   - 选项内容在 html 字段（图片选项也在里面），label 只是纯文本或字母
 *   - answer 列是答案的唯一依据，选项上的 is_answer 标记有缺失
 *   - material_ref 形如 "<mid> 标题"，多材料用「、」分隔；题目自带的 material 可能为空，要从 materials 表补
 *   - 蒸馏库的题带有 ask_model / reasoning / fastest / pitfalls / mother
 */

interface Args {
  src: string
  img: string
  out: string
}

function parseArgs(): Args {
  const argv = process.argv.slice(2)
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const src = get('--src')
  const img = get('--img')
  if (!src || !img) {
    console.error('用法：npm run bank:import -- --src <kaogong.db> --img <90-图片 目录> [--out data/bank/xingce]')
    process.exit(2)
  }
  return { src, img, out: get('--out') ?? path.resolve('data', 'bank', 'xingce') }
}

interface SrcOption {
  key: string
  label: string
  html: string
}

interface SrcRow {
  qid: string
  module: string
  category: string
  kadian: string
  region: string
  year: string
  paper: string
  ask_model: string | null
  reasoning: string | null
  fastest: string | null
  pitfalls: string | null
  mother: string | null
  stem: string
  options: string
  answer: string
  analysis: string
  material: string
  material_ref: string
  doubt: string
  related: string
  qtype: string
  freq: number
}

interface MaterialRow {
  id: number
  mid: string
  title: string
  body: string
}

interface MatRef {
  /** 引用键：materials 表的主键，或粉笔的材料 id */
  key: string
  /** 在 materials 表里找到的正文；蒸馏库的引用为 null */
  material: MaterialRow | null
}

const text = (v: unknown): string => (v == null ? '' : String(v))

const plainText = (html: string): string => text(html).replace(/<[^>]+>/g, '')

/** 「年份 + 统计指标」的问法是在查表，即使题干和解析都没提材料 */
const ASKS_TABLE_DATA =
  /(19|20)\d{2}\s*年?\s*[-—~–至到]?\s*(?:(19|20)?\d{2}\s*年?)?[^。？?]{0,24}(GDP|进出口|总额|增量|占比|比重|收入|人数|数量|消费|票房|存量|增速|出货量|投资额)/

/** 源库把「疑点/纠错」类 markdown callout（> [!warning] …）混进了材料正文，会提前泄露答案取向，全部剥掉 */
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

/**
 * 纯文本里的换行在 HTML 里会折叠成空格。
 * 已经有块级标签的原样返回；纯文本（可能带 <br>）按换行拆成一段一个 <p>——
 * 题干末尾的设问句、解析里逐项的说明，原来都是靠 <br> 隔开的。
 */
function normalizeHtml(html: string): string {
  let h = html.trim()
  if (!h) return ''
  h = h.replace(/\r\n?/g, '\n')
  if (/<(p|div|table|ul|ol)\b/i.test(h)) return h
  return h
    .split(/<br\s*\/?>|\n/i)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => `<p>${s}</p>`)
    .join('')
}

/** 把 HTML 里的题库图片地址改成应用内的地址，并把用到的图片复制过来；找不到的图片换成占位文字 */
class ImageRewriter {
  private resolvable = new Map<string, boolean>()
  /** 文件名 → 相对路径。两类图片的文件名不重复，所以输出目录可以平铺 */
  private byName = new Map<string, string>()
  /** 主文件名（不含扩展名）→ 相对路径。有些图片转成了 webp，但 HTML 里还写着 .gif */
  private byStem = new Map<string, string>()
  private done = new Set<string>()
  readonly missing: { rel: string; uses: number }[] = []
  copied = 0
  bytes = 0

  constructor(
    private readonly imgDir: string,
    private readonly outDir: string,
  ) {
    for (const dir of readdirSync(imgDir, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      for (const name of readdirSync(path.join(imgDir, dir.name))) {
        if (name.startsWith('__')) continue
        this.byName.set(name, `${dir.name}/${name}`)
        this.byStem.set(path.parse(name).name, `${dir.name}/${name}`)
      }
    }
  }

  rewrite(html: string): string {
    if (!html || !/<img\b/i.test(html)) return html
    return html.replace(/<img\b([^>]*)>/gi, (_match, attrs: string) => {
      const src = /\bsrc=["']\/90-图片\/([^"'>]+)["']/i.exec(attrs)?.[1]
      if (!src) return _match
      const found = this.resolve(decodeURIComponent(src).trim())
      if (!found) {
        this.noteMissing(src)
        return '<span class="img-missing">〔图片缺失〕</span>'
      }
      this.copy(found)
      // 公式是嵌在文字里的小图，题图是整块的插图：界面上的排法不同，这里标出来
      const kind = /flag=["']tex["']/i.test(attrs) || found.startsWith('公式图') ? 'formula' : 'figure'
      const width = /\bwidth=["'](\d+)px?["']/i.exec(attrs)?.[1]
      const height = /\bheight=["'](\d+)px?["']/i.exec(attrs)?.[1]
      const size = width && height ? ` width="${width}" height="${height}"` : ''
      return `<img src="/img/xingce/${path.posix.basename(found)}" data-kind="${kind}"${size} />`
    })
  }

  private resolve(rel: string): string | null {
    const known = this.resolvable.get(rel)
    if (known !== undefined) return known ? rel : null
    const name = path.posix.basename(rel)
    const found = existsSync(path.join(this.imgDir, ...rel.split('/')))
      ? rel
      : this.byName.get(name) ?? this.byStem.get(path.parse(name).name) ?? null
    this.resolvable.set(rel, !!found)
    return found
  }

  private noteMissing(rel: string) {
    const hit = this.missing.find((m) => m.rel === rel)
    if (hit) hit.uses++
    else this.missing.push({ rel, uses: 1 })
  }

  private copy(rel: string) {
    if (this.done.has(rel)) return
    this.done.add(rel)
    const from = path.join(this.imgDir, ...rel.split('/'))
    copyFileSync(from, path.join(this.outDir, path.posix.basename(rel)))
    this.copied++
    this.bytes += statSync(from).size
  }
}

function main() {
  const args = parseArgs()
  const started = Date.now()
  const src = new DatabaseSync(args.src, { readOnly: true })

  rmSync(args.out, { recursive: true, force: true })
  const outImgDir = path.join(args.out, 'img')
  mkdirSync(outImgDir, { recursive: true })
  const images = new ImageRewriter(args.img, outImgDir)

  // ---------- 材料 ----------
  const materials = src.prepare('SELECT id, mid, title, body FROM materials ORDER BY id').all() as unknown as MaterialRow[]
  const materialByKey = new Map<string, MaterialRow>()
  for (const m of materials) {
    materialByKey.set(m.mid, m)
    materialByKey.set(String(m.id), m)
  }
  const refCache = new Map<string, MatRef[]>()
  let refUnmatched = 0
  // 引用有两种写法：原始库用 materials 表的主键（M+十六进制），蒸馏库用粉笔的材料 id（表里没有对应行，
  // 但题目自己内联了材料正文）。没对上的也要保留引用键，同一份材料的题照样能成组。
  const parseRefs = (ref: string): MatRef[] => {
    const cached = refCache.get(ref)
    if (cached) return cached
    const list: MatRef[] = []
    for (const part of ref.split(/[、；]/)) {
      const key = /^\s*([A-Za-z]?\w+)/.exec(part)?.[1] ?? ''
      const material = materialByKey.get(key)
      if (!material) refUnmatched++
      list.push({ key, material: material ?? null })
    }
    refCache.set(ref, list)
    return list
  }
  const verified = new Set(
    ((src.prepare("SELECT qid FROM review_verified WHERE status = 'confirmed'").all() as unknown) as { qid: string }[]).map(
      (r) => r.qid,
    ),
  )

  // ---------- 输出库 ----------
  const outFile = path.join(args.out, 'xingce.db')
  const out = new DatabaseSync(outFile)
  out.exec(`
    PRAGMA page_size = 8192;
    PRAGMA journal_mode = DELETE;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE questions (
      qid TEXT PRIMARY KEY,
      subject TEXT NOT NULL DEFAULT 'xingce',
      kind TEXT NOT NULL DEFAULT 'choice',
      qtype TEXT NOT NULL,
      module TEXT NOT NULL,
      category TEXT NOT NULL,
      kadian TEXT,
      region TEXT,
      year INTEGER,
      paper TEXT,
      stem TEXT NOT NULL,
      options TEXT NOT NULL,
      answer TEXT NOT NULL,
      analysis TEXT,
      material TEXT,
      material_id TEXT,
      ask_model TEXT,
      reasoning TEXT,
      fastest TEXT,
      pitfalls TEXT,
      mother TEXT,
      doubt TEXT,
      related TEXT,
      has_image INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      broken INTEGER NOT NULL DEFAULT 0,
      appearances INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX questions_scope ON questions (module, category) WHERE broken = 0;
    CREATE INDEX questions_year ON questions (year);
    CREATE INDEX questions_region ON questions (region);
    CREATE INDEX questions_material ON questions (material_id);
    CREATE TABLE materials (
      mid TEXT PRIMARY KEY,
      subject TEXT NOT NULL DEFAULT 'xingce',
      title TEXT,
      body TEXT NOT NULL
    );
    CREATE TABLE question_materials (
      qid TEXT NOT NULL,
      mid TEXT NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (qid, mid)
    );
    CREATE TABLE papers (
      qid TEXT NOT NULL,
      paper TEXT NOT NULL,
      region TEXT,
      year INTEGER,
      seq INTEGER,
      PRIMARY KEY (qid, paper)
    );
    CREATE INDEX papers_scope ON papers (region, year);
  `)

  const insertQuestion = out.prepare(`INSERT INTO questions (
      qid, qtype, module, category, kadian, region, year, paper,
      stem, options, answer, analysis, material, material_id,
      ask_model, reasoning, fastest, pitfalls, mother, doubt, related,
      has_image, verified, broken, appearances
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insertLink = out.prepare('INSERT OR IGNORE INTO question_materials (qid, mid, seq) VALUES (?, ?, ?)')

  const stats = {
    sourceRows: 0,
    imported: 0,
    excluded: { blank: 0, badOptions: 0, badAnswer: 0 } as Record<string, number>,
    byQtype: {} as Record<string, number>,
    byModule: {} as Record<string, number>,
    byYear: {} as Record<string, number>,
    problems: [] as string[],
    materialFromTable: 0,
    questionsWithMaterial: 0,
    broken: [] as string[],
    rescued: [] as string[],
    materialNoise: [] as string[],
    relabelToZiliao: [] as string[],
  }
  // 内容指纹：同样的源数据必然得到同样的版本号
  const content = createHash('sha256')

  const rows = src.prepare('SELECT * FROM questions ORDER BY id').all() as unknown as SrcRow[]
  stats.sourceRows = rows.length

  // 材料引用组大小：同一份材料被多少道题挂。整节粘材料的组会大到离谱（几十题），
  // 是「材料噪音」判定（见 material-noise.ts）的主要信号，提前扫一遍供逐题查表
  const refCounts = new Map<string, number>()
  for (const r of rows) {
    for (const key of new Set(parseRefs(text(r.material_ref)).map((x) => x.key))) {
      refCounts.set(key, (refCounts.get(key) ?? 0) + 1)
    }
  }

  out.exec('BEGIN')
  try {
    for (const r of rows) {
      if (r.qtype === 'blank' || !text(r.answer).trim()) {
        stats.excluded.blank++
        continue
      }

      let options: SrcOption[]
      try {
        options = JSON.parse(r.options) as SrcOption[]
      } catch {
        options = []
      }
      if (!Array.isArray(options) || options.length < 2) {
        stats.excluded.badOptions++
        continue
      }

      // 答案以 answer 列为准：大写、去重、排序；每个字母都必须是某个选项
      const keys = options.map((o) => String(o.key).toUpperCase())
      const letters = [...new Set(text(r.answer).toUpperCase().match(/[A-H]/g) ?? [])].sort()
      if (letters.length === 0 || letters.some((l) => !keys.includes(l))) {
        stats.excluded.badAnswer++
        stats.problems.push(`答案与选项对不上：qid=${r.qid} answer=${JSON.stringify(r.answer)}`)
        continue
      }
      const answer = letters.join('')
      const qtype = letters.length > 1 ? 'multi' : r.qtype === 'judge' ? 'judge' : 'single'

      // 选项内容取 html（图片选项也在里面），没有就用 label；只剩一个字母说明图在题干里
      const normOptions = options.map((o) => {
        const key = String(o.key).toUpperCase()
        let body = text(o.html).trim() || text(o.label).trim()
        if (body === key) body = ''
        return { key, html: images.rewrite(body).replace(/^<p>([\s\S]*)<\/p>$/, '$1').trim() }
      })

      const stem = normalizeHtml(images.rewrite(text(r.stem)))
      const analysis = normalizeHtml(images.rewrite(text(r.analysis)))

      // 材料：题目自带的优先，没有就把引用到的材料正文拼起来；callout 会泄露答案，导入前剥掉
      let material = stripCallouts(normalizeHtml(images.rewrite(text(r.material))))
      const refs = r.material_ref ? parseRefs(r.material_ref) : []
      const matched = refs.flatMap((x) => (x.material ? [x.material] : []))
      if (!material && matched.length) {
        material = matched.map((m) => stripCallouts(normalizeHtml(images.rewrite(m.body)))).join('\n')
        stats.materialFromTable++
      }
      // 分组键 = 全部引用键。资料分析通常是一份材料 5 道题，按它就能整组练习
      let materialId = refs.map((x) => x.key).join(',') || null
      let broken = 0
      // 整节粘材料的噪音：非资料分析的超大材料组里，与材料没有依赖迹象的题
      // 摘掉材料当独立题（判定与豁免清单见 material-noise.ts，fail-safe）
      let noiseStripped = false
      const groupSize = refs.reduce((m, x) => Math.max(m, refCounts.get(x.key) ?? 0), 0)
      const noise = decideMaterial({
        module: text(r.module),
        category: text(r.category),
        groupSize,
        qid: r.qid,
        stemHtml: stem,
        analysisHtml: analysis,
        optionsHtml: normOptions.map((o) => o.html).join(''),
        materialHtml: material,
      })
      if (material && !noise.keep) {
        material = ''
        materialId = null
        noiseStripped = true
        stats.materialNoise.push(r.qid)
      }
      // 选调/事业单位卷不按五大模块分节，源库分类按题型格式猜的，读资料
      // 数据的题常被标成言语/数量——改标为资料分析，练习范围才对得上
      let module = text(r.module)
      if (noise.keep && shouldRelabelToZiliao({ module, stemHtml: stem, materialHtml: material })) {
        module = '资料分析'
        stats.relabelToZiliao.push(r.qid)
      }

      if (material) {
        stats.questionsWithMaterial++
      } else if (refs.length && !noiseStripped) {
        // 有引用却拿不到正文（源库 materials 表里缺这一份）。同一份引用会被挂到一整段题上，
        // 其中不少其实是独立题：题干具体、题干和解析里都没有「看材料」的迹象，就当作独立题，
        // 并清掉这个错误的引用；拿不准的一律按不可作答处理，不进练习。
        const stemText = plainText(stem).trim()
        const needsMaterial =
          stemText.length < 30 ||
          MATERIAL_DEPENDS.test(stemText) ||
          MATERIAL_DEPENDS.test(plainText(analysis)) ||
          ASKS_TABLE_DATA.test(stemText)
        if (needsMaterial) {
          broken = 1
          stats.broken.push(r.qid)
        } else {
          materialId = null
          stats.rescued.push(r.qid)
        }
      }

      // 蒸馏库的推理正文末尾重复了一段「最快解法」，fastest 字段单独有，这里截掉
      const reasoning = text(r.reasoning).replace(/\n+[\s\S]*?\*\*最快解法\*\*[\s\S]*$/, '').trim()
      const related = text(r.related)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))

      insertQuestion.run(
        r.qid,
        qtype,
        module,
        module === '资料分析' && stats.relabelToZiliao.includes(r.qid) ? '其他' : text(r.category),
        text(r.kadian) || null,
        text(r.region) || null,
        parseInt(text(r.year), 10) || null,
        text(r.paper) || null,
        stem,
        JSON.stringify(normOptions),
        answer,
        analysis || null,
        material || null,
        materialId,
        text(r.ask_model) || null,
        reasoning || null,
        text(r.fastest) || null,
        text(r.pitfalls) || null,
        text(r.mother) || null,
        text(r.doubt) || null,
        related.length ? JSON.stringify(related) : null,
        /<img\b/i.test(stem + analysis + material + normOptions.map((o) => o.html).join('')) ? 1 : 0,
        verified.has(r.qid) ? 1 : 0,
        broken,
        Number(r.freq) || 1,
      )
      for (const [seq, ref] of refs.entries()) {
        if (ref.material && !broken && !noiseStripped) insertLink.run(r.qid, ref.material.mid, seq)
      }

      stats.imported++
      stats.byQtype[qtype] = (stats.byQtype[qtype] ?? 0) + 1
      stats.byModule[module] = (stats.byModule[module] ?? 0) + 1
      const year = parseInt(text(r.year), 10)
      if (year) stats.byYear[year] = (stats.byYear[year] ?? 0) + 1
      content.update(`${r.qid}|${answer}|${stem.length}|${analysis.length}\n`)
    }

    // 只保留被题目引用到的材料
    const insertMaterial = out.prepare('INSERT OR IGNORE INTO materials (mid, subject, title, body) VALUES (?, ?, ?, ?)')
    const used = out.prepare('SELECT DISTINCT mid FROM question_materials').all() as unknown as { mid: string }[]
    for (const { mid } of used) {
      const m = materialByKey.get(mid)
      if (m) insertMaterial.run(mid, 'xingce', text(m.title) || null, normalizeHtml(images.rewrite(m.body)))
    }

    // 试卷出现记录：同一道题可能在多套卷子里出现
    const insertPaper = out.prepare('INSERT OR IGNORE INTO papers (qid, paper, region, year, seq) VALUES (?, ?, ?, ?, ?)')
    const appearances = src.prepare('SELECT qid, paper, region, year, seq FROM appearances').all() as unknown as {
      qid: string
      paper: string
      region: string
      year: string
      seq: number | null
    }[]
    for (const a of appearances) {
      insertPaper.run(a.qid, text(a.paper), text(a.region) || null, parseInt(text(a.year), 10) || null, a.seq ?? 0)
    }

    out.exec('COMMIT')
  } catch (err) {
    out.exec('ROLLBACK')
    throw err
  }

  const version = `${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}+${content.digest('hex').slice(0, 8)}`
  const insertMeta = out.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
  for (const [k, v] of [
    ['subject', 'xingce'],
    ['version', version],
    ['built_at', new Date().toISOString()],
    ['source', 'kaogong.db (GongkaoNaoku)'],
  ]) {
    insertMeta.run(k, v)
  }
  out.exec('VACUUM')
  out.close()
  src.close()

  // ---------- 清单与报告 ----------
  const check = new DatabaseSync(outFile, { readOnly: true })
  const count = (sql: string): number => (check.prepare(sql).get() as { n: number }).n
  const checks = {
    rows: count('SELECT COUNT(*) AS n FROM questions'),
    distinctQids: count('SELECT COUNT(DISTINCT qid) AS n FROM questions'),
    emptyAnswers: count("SELECT COUNT(*) AS n FROM questions WHERE answer = ''"),
    emptyStems: count("SELECT COUNT(*) AS n FROM questions WHERE stem = ''"),
    withAnalysis: count("SELECT COUNT(*) AS n FROM questions WHERE analysis IS NOT NULL AND analysis != ''"),
    withImages: count('SELECT COUNT(*) AS n FROM questions WHERE has_image = 1'),
    withMaterial: count('SELECT COUNT(*) AS n FROM questions WHERE material IS NOT NULL'),
    materials: count('SELECT COUNT(*) AS n FROM materials'),
    // 资料分析通常是一份材料 5 道题：按分组键统计 4 题以上的组
    materialGroups: count(
      'SELECT COUNT(*) AS n FROM (SELECT material_id FROM questions WHERE material_id IS NOT NULL GROUP BY 1 HAVING COUNT(*) >= 4)',
    ),
    ziliaoWithoutMaterial: count(
      "SELECT COUNT(*) AS n FROM questions WHERE module = '资料分析' AND material IS NULL",
    ),
    papers: count('SELECT COUNT(DISTINCT paper) AS n FROM papers'),
    withDeepNotes: count("SELECT COUNT(*) AS n FROM questions WHERE ask_model IS NOT NULL AND ask_model != ''"),
    withDoubt: count("SELECT COUNT(*) AS n FROM questions WHERE doubt IS NOT NULL AND doubt != ''"),
    multi: count("SELECT COUNT(*) AS n FROM questions WHERE qtype = 'multi'"),
    judge: count("SELECT COUNT(*) AS n FROM questions WHERE qtype = 'judge'"),
    optionCount8: count("SELECT COUNT(*) AS n FROM questions WHERE json_array_length(options) = 8"),
    leftoverOldPaths: count("SELECT COUNT(*) AS n FROM questions WHERE stem LIKE '%90-图片%' OR analysis LIKE '%90-图片%'"),
    broken: count('SELECT COUNT(*) AS n FROM questions WHERE broken = 1'),
    usable: count('SELECT COUNT(*) AS n FROM questions WHERE broken = 0'),
  }
  check.close()

  const dbBytes = statSync(outFile).size
  const manifest = {
    subject: 'xingce',
    version,
    builtAt: new Date().toISOString(),
    questions: checks.rows,
    db: { file: 'xingce.db', bytes: dbBytes, sha256: createHash('sha256').update(readFileSync(outFile)).digest('hex') },
    images: { count: images.copied, bytes: images.bytes },
  }
  writeFileSync(path.join(args.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  writeFileSync(
    path.join(args.out, 'report.json'),
    JSON.stringify(
      { ...stats, refUnmatched, images: { copied: images.copied, megabytes: Math.round(images.bytes / 1048576), missing: images.missing }, checks, elapsedMs: Date.now() - started },
      null,
      2,
    ) + '\n',
    'utf8',
  )

  console.log(`题 ${stats.imported}（源 ${stats.sourceRows}，排除 ${JSON.stringify(stats.excluded)}）`)
  console.log(`题型 ${JSON.stringify(stats.byQtype)}　模块 ${JSON.stringify(stats.byModule)}`)
  console.log(`图片 ${images.copied} 个 / ${Math.round(images.bytes / 1048576)} MB，缺失 ${images.missing.length} 个`)
  console.log(`库 ${(dbBytes / 1048576).toFixed(1)} MB，版本 ${version}，用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`)
  if (stats.problems.length) console.log(`问题 ${stats.problems.length} 条：`, stats.problems.slice(0, 5))
  console.log(`有材料引用但正文缺失：${stats.broken.length + stats.rescued.length} 题，其中 ${stats.broken.length} 题判为不可作答，${stats.rescued.length} 题是独立题`)
  console.log(`摘除整节粘材料的噪音：${stats.materialNoise.length} 题（判定与审计豁免见 material-noise.ts）`)
  if (images.missing.length) console.log('缺失图片：', images.missing.map((m) => `${m.rel}（${m.uses} 处）`).join(', '))
  if (refUnmatched) console.log(`材料引用不在 materials 表里（蒸馏库用粉笔 id，靠题目内联正文）：${refUnmatched} 处`)
}

main()
