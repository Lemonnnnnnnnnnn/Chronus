import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, writeSync } from 'node:fs'
import path from 'node:path'

/**
 * 题库图片包：把几万张图片连成一个文件，方便当附件分发。
 * 不压缩（webp 本身已经压缩过），文件头里带索引，应用按位置随机读，不用解包。
 *
 *   偏移 0   8 字节   魔数 "CHRPACK1"
 *   偏移 8   4 字节   图片张数（小端 u32）
 *   偏移 12  索引     每张图：名字长度 u32 + 名字（UTF-8）+ 字节数 u32，按名字排序
 *   之后     数据     图片内容按索引里的顺序首尾相接
 */

const MAGIC = Buffer.from('CHRPACK1', 'ascii')
const CHUNK = 1 << 20

export interface PackEntry {
  /** 在包里的绝对偏移 */
  offset: number
  size: number
}

function readAt(fd: number, length: number, position: number): Buffer {
  const buf = Buffer.allocUnsafe(length)
  const n = readSync(fd, buf, 0, length, position)
  return n === length ? buf : buf.subarray(0, n)
}

/**
 * 只读文件头，建好索引。之后读单张图只碰它自己那一段。
 * chunk 是每次读多少字节来找索引的结尾；测试时调小，让索引跨很多块
 */
export function readPackIndex(file: string, chunk = CHUNK): Map<string, PackEntry> {
  const fd = openSync(file, 'r')
  try {
    const head = readAt(fd, 12, 0)
    if (head.length < 12 || !head.subarray(0, 8).equals(MAGIC)) throw new Error(`${file} 不是 Chronus 的图片包`)
    const count = head.readUInt32LE(8)

    // 索引有多长事先不知道：一块一块地读，解析到够数为止
    let base = 12
    let buf = readAt(fd, chunk, base)
    let p = 0
    const need = (n: number) => {
      while (buf.length - p < n) {
        const more = readAt(fd, chunk, base + buf.length)
        if (!more.length) throw new Error(`${file} 的图片包索引不完整`)
        buf = Buffer.concat([buf.subarray(p), more])
        base += p
        p = 0
      }
    }

    const index = new Map<string, PackEntry>()
    let dataOffset = 0
    for (let i = 0; i < count; i++) {
      need(4)
      const nameLen = buf.readUInt32LE(p)
      p += 4
      need(nameLen)
      const name = buf.subarray(p, p + nameLen).toString('utf8')
      p += nameLen
      need(4)
      const size = buf.readUInt32LE(p)
      p += 4
      index.set(name, { offset: dataOffset, size })
      dataOffset += size
    }
    const dataStart = base + p
    for (const entry of index.values()) entry.offset += dataStart
    return index
  } finally {
    closeSync(fd)
  }
}

/** 打开一个图片包。文件句柄在第一次读图时才打开 */
export class PackReader {
  private fd: number | null = null

  constructor(
    readonly file: string,
    readonly index: Map<string, PackEntry>,
  ) {}

  get size(): number {
    return this.index.size
  }

  has(name: string): boolean {
    return this.index.has(name)
  }

  read(name: string): Buffer | null {
    const entry = this.index.get(name)
    if (!entry) return null
    this.fd ??= openSync(this.file, 'r')
    return readAt(this.fd, entry.size, entry.offset)
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd)
    this.fd = null
  }
}

export function openPack(file: string): PackReader {
  return new PackReader(file, readPackIndex(file))
}

/**
 * 把一个目录里的文件打成一个包（不含子目录）。
 * 图片都很小，逐个同步读、顺序写：比流式快得多（几万个小文件走流要几分钟）。
 * 同一批文件打出来的包完全一样，所以校验值可以复现。
 */
export function writePack(dir: string, names: string[], out: string, onProgress?: (done: number) => void): {
  count: number
  bytes: number
  sha256: string
} {
  const sorted = [...names].sort()
  const contents = sorted.map((name) => {
    const bytes = readFileSync(path.join(dir, name))
    if (bytes.length > 0xffffffff) throw new Error(`${name} 太大了，放不进图片包`)
    return bytes
  })

  const head = Buffer.alloc(12)
  MAGIC.copy(head, 0)
  head.writeUInt32LE(sorted.length, 8)

  const fd = openSync(out, 'w')
  const hash = createHash('sha256')
  let bytes = 0
  const emit = (chunk: Buffer): void => {
    // writeSync 不保证一次写完，写到头为止
    for (let offset = 0; offset < chunk.length; ) offset += writeSync(fd, chunk, offset, chunk.length - offset)
    hash.update(chunk)
    bytes += chunk.length
  }
  try {
    emit(head)
    for (const [i, name] of sorted.entries()) {
      const nameBuf = Buffer.from(name, 'utf8')
      const entry = Buffer.alloc(8)
      entry.writeUInt32LE(nameBuf.length, 0)
      entry.writeUInt32LE(contents[i]!.length, 4)
      emit(entry.subarray(0, 4))
      emit(nameBuf)
      emit(entry.subarray(4))
    }
    for (const bytes_ of contents) {
      emit(bytes_)
      onProgress?.(1)
    }
  } finally {
    closeSync(fd)
  }
  return { count: sorted.length, bytes, sha256: hash.digest('hex') }
}
