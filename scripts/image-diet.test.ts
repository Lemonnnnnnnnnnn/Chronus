import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { dietImage } from './image-diet'

// 合成图代替真题图片（题库内容不进仓库）：压缩级别 0 的 PNG 体积虚高，
// 调色板量化后必然大幅缩小，正好构造 dietImage 的「有收益」分支
async function synthPng(level: 0 | 9): Promise<Buffer> {
  const raw = Buffer.alloc(600 * 400 * 3)
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = (i / 3) % 256
    raw[i + 1] = ((i / 3) * 7) % 256
    raw[i + 2] = ((i / 3) * 13) % 256
  }
  return sharp(raw, { raw: { width: 600, height: 400, channels: 3 } }).png({ compressionLevel: level }).toBuffer()
}

test('PNG 调色板量化：虚胖大图被重编码且明显变小', async () => {
  const buf = await synthPng(0)
  const out = await dietImage(buf, '.png')
  assert.ok(out, '大 PNG 应当被重编码')
  assert.ok(out!.length < buf.length * 0.5)
})

test('小图直接跳过，不值得为几 KB 重编码', async () => {
  const tiny = await sharp({ create: { width: 50, height: 40, channels: 3, background: 'white' } }).png().toBuffer()
  assert.equal(await dietImage(tiny, '.png'), null)
})

test('JPEG mozjpeg 重编码有收益', async () => {
  const raw = Buffer.alloc(600 * 400 * 3)
  for (let i = 0; i < raw.length; i += 3) {
    raw[i] = (i / 3) % 256
    raw[i + 1] = ((i / 3) * 7) % 256
    raw[i + 2] = ((i / 3) * 13) % 256
  }
  const buf = await sharp(raw, { raw: { width: 600, height: 400, channels: 3 } }).jpeg({ quality: 100 }).toBuffer()
  const out = await dietImage(buf, '.jpg')
  assert.ok(out && out.length < buf.length)
})

test('其它格式（webp 等）不动', async () => {
  const webp = await sharp({ create: { width: 600, height: 400, channels: 3, background: 'white' } }).webp().toBuffer()
  assert.equal(await dietImage(webp, '.webp'), null)
})
