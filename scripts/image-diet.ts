import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

/**
 * 题库图片瘦身：申论库 85% 的图是解析思维导图（线稿+文字），源站原图是
 * 未优化的 PNG，图片包因此虚胖到 205 MB。这里做两类观感无损的重编码：
 *
 *   - PNG → 调色板量化（libimagequant，quality 90）：思维导图的文字锐度
 *     不丢，实测大图能压到原图 1/3 以下
 *   - JPEG → mozjpeg 重编码（quality 80）
 *
 * 文件名保持不变：名字是源文件内容的 SHA-256（导入时的去重键），db 里的
 * /img 引用不受影响，图片包重建后自然变小。压缩收益不足 5% 或原图太小
 * 时保留原文件，不为省几 KB 白付画质损失。导入（import-shenlun）与就地
 * 修补（patch-shenlun-images）共用本模块，将来重导入结果一致。
 */

/** 小于这个体积的图不值得重编码 */
const MIN_BYTES = 16 * 1024
/** 压不到原大小的 95% 以下就保留原文件 */
const KEEP_RATIO = 0.95

export async function dietImage(buf: Buffer, ext: string): Promise<Buffer | null> {
  const e = ext.toLowerCase()
  if (buf.length < MIN_BYTES) return null
  let out: Buffer
  if (e === '.png') {
    out = await sharp(buf).png({ palette: true, quality: 90, effort: 7 }).toBuffer()
  } else if (e === '.jpg' || e === '.jpeg') {
    out = await sharp(buf).jpeg({ quality: 80, mozjpeg: true }).toBuffer()
  } else {
    return null
  }
  return out.length < buf.length * KEEP_RATIO ? out : null
}

export interface DietDirStats {
  /** 目录里的文件总数（含不支持的格式） */
  count: number
  /** 实际被重编码的文件数 */
  changed: number
  bytesBefore: number
  bytesAfter: number
}

/**
 * 并发压缩一个图片目录。write=false 只算账不动文件（预览）；
 * write=true 就地覆盖，文件名和尺寸都不变。
 */
export async function dietDir(imgDir: string, opts: { write?: boolean; concurrency?: number } = {}): Promise<DietDirStats> {
  const write = opts.write ?? false
  const limit = opts.concurrency ?? 4
  const files = readdirSync(imgDir)
  const stats: DietDirStats = { count: files.length, changed: 0, bytesBefore: 0, bytesAfter: 0 }
  let cursor = 0
  async function worker(): Promise<void> {
    while (cursor < files.length) {
      const name = files[cursor++]
      const file = path.join(imgDir, name)
      const before = statSync(file).size
      stats.bytesBefore += before
      let after = before
      const ext = path.extname(name)
      if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
        const out = await dietImage(readFileSync(file), ext)
        if (out) {
          after = out.length
          if (write) writeFileSync(file, out)
          stats.changed++
        }
      }
      stats.bytesAfter += after
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, files.length) || 1 }, worker))
  return stats
}
