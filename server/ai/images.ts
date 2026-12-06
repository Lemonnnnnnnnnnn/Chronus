import { deflateSync } from 'node:zlib'
import webp from 'webp-wasm'

/**
 * 题库图片都是 webp，多数服务的图片输入只收 jpg / png。
 * 发送前在本机解码成像素、再写成 PNG（通用格式）。解码用 webp-wasm（libwebp 的 WebAssembly 版），PNG 编码就在这里。
 */

export interface PngImage {
  data: Buffer
  width: number
  height: number
}

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function crc32(buf: Buffer): number {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  typeBuf.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 8 + data.length)
  return out
}

/** RGBA 像素 → PNG（8 位真彩色带透明度，每行不滤波，整体 deflate 压缩） */
export function encodePng(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Buffer {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    // 行首是滤波方式，0 表示不滤波
    raw[y * (stride + 1)] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // 颜色类型：RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** webp 图片的内容转成 PNG；解不了返回 null，调用方当作没有这张图 */
export async function webpToPng(source: Buffer): Promise<PngImage | null> {
  // 解码器拿的是参数底下的 ArrayBuffer。Buffer 可能只是共享池里的一段，所以切一块正好这么大的
  const exact = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer
  const image = await webp.decode(exact)
  return { data: encodePng(image.width, image.height, image.data), width: image.width, height: image.height }
}

/** 同一张图只会转一次：转过的留在内存里。load 取图片内容，取不到返回 null */
export function createImageReader(load: (name: string) => Promise<Buffer | null> | Buffer | null, maxCached = 200) {
  const cache = new Map<string, Promise<PngImage | null>>()
  return (name: string): Promise<PngImage | null> => {
    let pending = cache.get(name)
    if (!pending) {
      pending = Promise.resolve(load(name))
        .then((source) => (source ? webpToPng(source) : null))
        .catch((err: unknown) => {
          console.error(`[ai] cannot decode image ${name}:`, err)
          return null
        })
      cache.set(name, pending)
      if (cache.size > maxCached) cache.delete(cache.keys().next().value as string)
    }
    return pending
  }
}
