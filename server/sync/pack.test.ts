import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openPack, PackReader, readPackIndex, writePack } from './pack'

/** 一批有代表性的文件名（导入脚本生成的图片名）和内容 */
const SAMPLES: [string, number][] = [
  ['公式图-1a2b3c4d5e6f.webp', 1],
  ['tiku-00001234567890123456789012345678.webp', 5000],
  ['abc-def_123.GIF.webp', 0],
  ['z.webp', 300],
  ['0.webp', 17],
]

function fixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chronus-pack-'))
  const img = path.join(dir, 'img')
  mkdirSync(img)
  for (const [name, size] of SAMPLES) {
    const bytes = Buffer.alloc(size)
    for (let i = 0; i < size; i++) bytes[i] = (i * 7 + name.length) & 0xff
    writeFileSync(path.join(img, name), bytes)
  }
  return dir
}

const content = (name: string, size: number): Buffer => {
  const bytes = Buffer.alloc(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 7 + name.length) & 0xff
  return bytes
}

test('打包再读出来，每张图的内容和原来一样', async () => {
  const dir = fixture()
  try {
    const names = readdirSync(path.join(dir, 'img'))
    const file = path.join(dir, 'test.imgpack')
    const info = writePack(path.join(dir, 'img'), names, file)
    assert.equal(info.count, SAMPLES.length)
    assert.equal(info.bytes, readFileSync(file).length)
    assert.match(info.sha256, /^[0-9a-f]{64}$/)

    const pack = openPack(file)
    try {
      assert.equal(pack.size, SAMPLES.length)
      for (const [name, size] of SAMPLES) {
        assert.ok(pack.has(name), name)
        assert.deepEqual(pack.read(name), content(name, size))
      }
      assert.equal(pack.read('missing.webp'), null)
    } finally {
      pack.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('索引跨很多块读（每次只读几个字节）也能完整解析', async () => {
  const dir = fixture()
  try {
    const names = readdirSync(path.join(dir, 'img'))
    const file = path.join(dir, 'test.imgpack')
    writePack(path.join(dir, 'img'), names, file)
    for (const chunk of [1, 3, 7, 64]) {
      const index = readPackIndex(file, chunk)
      const pack = new PackReader(file, index)
      try {
        assert.equal(index.size, SAMPLES.length, `chunk ${chunk}`)
        for (const [name, size] of SAMPLES) assert.deepEqual(pack.read(name), content(name, size), `${name} / chunk ${chunk}`)
      } finally {
        pack.close()
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('同样一批文件打出来的包完全一样（校验值可复现）；不是图片包的文件打不开', async () => {
  const a = fixture()
  const b = fixture()
  try {
    const names = readdirSync(path.join(a, 'img'))
    const fa = path.join(a, 'x.imgpack')
    const fb = path.join(b, 'x.imgpack')
    // 传进去的顺序不同，包的内容也要一样
    const ra = writePack(path.join(a, 'img'), names, fa)
    const rb = writePack(path.join(b, 'img'), [...names].reverse(), fb)
    assert.equal(ra.sha256, rb.sha256)
    assert.ok(readFileSync(fa).equals(readFileSync(fb)))

    const notPack = path.join(a, 'other.bin')
    writeFileSync(notPack, 'not a pack at all')
    assert.throws(() => readPackIndex(notPack), /不是 Chronus 的图片包/)
    // 魔数对、索引不完整
    const truncated = path.join(a, 'truncated.imgpack')
    writeFileSync(truncated, readFileSync(fa).subarray(0, 20))
    assert.throws(() => readPackIndex(truncated), /不完整/)
  } finally {
    rmSync(a, { recursive: true, force: true })
    rmSync(b, { recursive: true, force: true })
  }
})
