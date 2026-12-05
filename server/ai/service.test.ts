import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { test } from 'node:test'
import { z } from 'zod'
import webp from 'webp-wasm'
import { openAppDb, row } from '../db'
import type { SecretStore } from '../secrets'
import { AiError } from './client'
import { htmlToText, imageFileName } from './html'
import { encodePng, webpToPng } from './images'
import { AiNotConfiguredError, ZHIPU_KEY_NAME, getCached, inputHash, runTask, type AiTask } from './service'

// ---------- 题库 HTML 转文本 ----------

test('题库 HTML 转纯文本：还原实体、分段、图片换成占位', () => {
  const out = htmlToText(
    '<p>2023&nbsp;年，A&nbsp;&amp; B 的差为&nbsp;：<u>120</u> 亿元。</p><p>问：增长率<img src="/img/xingce/abc123.webp" data-kind="formula" />约为多少？<br>另起一行</p><span class="img-missing">〔图片缺失〕</span>',
  )
  assert.equal(out.text, '2023 年，A & B 的差为：120 亿元。\n问：增长率[图1]约为多少？\n另起一行\n〔图片缺失〕')
  assert.deepEqual(out.images, ['/img/xingce/abc123.webp'])
  assert.equal(imageFileName('/img/xingce/abc123.webp'), 'abc123.webp')
  assert.equal(imageFileName('https://example.com/a.png?q=1'), null)
  assert.equal(imageFileName('/img/xingce/../../secret.txt'), null)
})

// ---------- PNG 编码与 webp 解码 ----------

test('encodePng 写出的是结构完整的 RGBA PNG', () => {
  const png = encodePng(2, 2, new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 4]))
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR')
  assert.equal(png.readUInt32BE(16), 2)
  assert.equal(png.readUInt32BE(20), 2)
  assert.equal(png[24], 8)
  assert.equal(png[25], 6)
  // 签名 8 字节，IHDR 块 25 字节，接着就是 IDAT；解压后每行前面一个滤波字节 0，其余就是原来的像素
  const idatStart = 33
  assert.equal(png.subarray(idatStart + 4, idatStart + 8).toString('ascii'), 'IDAT')
  const raw = inflateSync(png.subarray(idatStart + 8, idatStart + 8 + png.readUInt32BE(idatStart)))
  assert.deepEqual([...raw], [0, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255, 255, 1, 2, 3, 4])
})

test('webp 文件能解码并转成 PNG，尺寸和颜色对得上', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-img-'))
  try {
    // 一张 8×6 的图：左半红、右半蓝
    const w = 8
    const h = 6
    const pixels = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        ;[pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]] = x < w / 2 ? [230, 20, 20, 255] : [20, 20, 230, 255]
      }
    }
    const file = path.join(dir, 't.webp')
    writeFileSync(file, await webp.encode({ data: pixels, width: w, height: h } as never, { quality: 100 }))
    const png = await webpToPng(readFileSync(file))
    assert.ok(png)
    assert.equal(png.width, w)
    assert.equal(png.height, h)
    assert.equal(png.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(png.data.readUInt32BE(16), w)
    const raw = inflateSync(png.data.subarray(41, 41 + png.data.readUInt32BE(33)))
    // 每行开头一个滤波字节；webp 是有损的，颜色允许差一点
    const channel = (x: number, y: number, c: number) => raw[y * (w * 4 + 1) + 1 + x * 4 + c]!
    const near = (a: number, b: number) => Math.abs(a - b) < 12
    assert.ok(near(channel(0, 0, 0), 230) && near(channel(0, 0, 2), 20), '左上角应该是红色')
    assert.ok(near(channel(w - 1, h - 1, 2), 230) && near(channel(w - 1, h - 1, 0), 20), '右下角应该是蓝色')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- 任务执行与缓存 ----------

function secretStore(initial: Record<string, string> = {}): SecretStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    async get(name) {
      return data.get(name) ?? null
    },
    async set(name, value) {
      data.set(name, value)
    },
    async delete(name) {
      data.delete(name)
    },
  }
}

const double: AiTask<{ n: number }, { n: number }> = {
  name: 'test:double',
  model: 'test-model',
  reasoningEffort: 'low',
  version: 1,
  build: (input) => [{ role: 'user', content: `把 ${input.n} 翻倍，只输出 JSON：{"n": 数字}` }],
  schema: z.object({ n: z.number() }),
}

function fixture(content: string | ((body: { messages: { content: string }[] }) => string)) {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-ai-'))
  const db = openAppDb(path.join(dir, 'app.db'))
  const secrets = secretStore({ [ZHIPU_KEY_NAME]: 'test-key' })
  const calls: { content: string }[] = []
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(init!.body as string) as { messages: { content: string }[] }
    calls.push({ content: body.messages[0]!.content })
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: typeof content === 'function' ? content(body) : content } }] }))
  }
  return { db, secrets, calls, deps: { db, secrets, fetchImpl }, cleanup: () => void (db.close(), rmSync(dir, { recursive: true, force: true })) }
}

test('第一次调模型并存进缓存；同样的输入再要就直接给缓存，输入变了才重新生成', async () => {
  const f = fixture('```json\n{"n": 42}\n```')
  try {
    const key = { qid: 'q1', hash: inputHash(double, [21]) }
    const first = await runTask(f.deps, double, key, { n: 21 })
    assert.deepEqual(first, { output: { n: 42 }, model: 'test-model', cached: false })
    assert.equal(f.calls.length, 1)
    assert.match(f.calls[0]!.content, /把 21 翻倍/)

    const second = await runTask(f.deps, double, key, { n: 21 })
    assert.deepEqual(second, { output: { n: 42 }, model: 'test-model', cached: true })
    assert.equal(f.calls.length, 1)
    assert.equal(row<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM ai_cache')?.n, 1)

    // 换一个作答（哈希不同）就重新生成
    await runTask(f.deps, double, { qid: 'q1', hash: inputHash(double, [10]) }, { n: 10 })
    assert.equal(f.calls.length, 2)
    assert.equal(row<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM ai_cache')?.n, 2)
  } finally {
    f.cleanup()
  }
})

test('模型返回的结构不对就不采用，也不写缓存；缓存里的内容不符合现在的结构时当作没有', async () => {
  const f = fixture('{"answer": "我不知道"}')
  try {
    const key = { qid: 'q1', hash: 'h' }
    await assert.rejects(runTask(f.deps, double, key, { n: 1 }), (e: unknown) => e instanceof AiError && e.kind === 'failed')
    assert.equal(row<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM ai_cache')?.n, 0)
    assert.equal(getCached(f.db, double, 'q1', 'h'), null)

    // 手里塞一条旧结构的缓存
    f.db.prepare('INSERT INTO ai_cache (id, task, qid, input_hash, output_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)').run('c1', double.name, 'q1', 'h', '{"x":1}')
    assert.equal(getCached(f.db, double, 'q1', 'h'), null)
  } finally {
    f.cleanup()
  }
})

test('没有配置 API Key 时不调模型', async () => {
  const f = fixture('{"n": 2}')
  try {
    await f.secrets.delete(ZHIPU_KEY_NAME)
    await assert.rejects(runTask(f.deps, double, { qid: 'q1', hash: 'h' }, { n: 1 }), AiNotConfiguredError)
    assert.equal(f.calls.length, 0)
  } finally {
    f.cleanup()
  }
})

test('缓存键跟着任务版本变：改了提示词，旧缓存不再命中', () => {
  assert.notEqual(inputHash(double, [1]), inputHash({ ...double, version: double.version + 1 }, [1]))
  assert.notEqual(inputHash(double, [1]), inputHash(double, [2]))
  assert.equal(inputHash(double, [1]), inputHash(double, [1]))
})
