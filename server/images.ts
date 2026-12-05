import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { openPack, type PackReader } from './sync/pack'

/**
 * 一个科目的题库图片从哪里读。
 *
 * 开发机上是由导入脚本解出来的 img/ 目录；装好的应用里是一个图片包（<科目>.imgpack），从私有仓库下载得到。
 * 目录里有就按目录读，没有再查图片包。
 */

/** 图片文件名：导入脚本生成的都是字母数字加短横线，带扩展名 */
export function isImageName(name: string): boolean {
  return name.length <= 128 && /^[\w-]+\.[\w]{2,5}$/.test(name)
}

export class ImageStore {
  private pack: PackReader | null = null
  private packTried = false

  constructor(
    /** data/bank/<科目> */
    readonly bankDir: string,
    private readonly subject: string,
  ) {}

  private get imgDir(): string {
    return path.join(this.bankDir, 'img')
  }

  private get packFile(): string {
    return path.join(this.bankDir, `${this.subject}.imgpack`)
  }

  /** 目录里有的图片：返回文件路径，没有返回 null */
  file(name: string): string | null {
    if (!isImageName(name)) return null
    const file = path.join(this.imgDir, name)
    return existsSync(file) ? file : null
  }

  /** 图片内容；目录和图片包里都没有返回 null */
  read(name: string): Buffer | null {
    const file = this.file(name)
    if (file) return readFileSync(file)
    if (!isImageName(name) || !this.openPack()) return null
    return this.pack!.read(name)
  }

  /** 有没有图片包可用 */
  hasPack(): boolean {
    return this.openPack() !== null
  }

  /** 放掉图片包的文件句柄（替换包之前要调用） */
  release(): void {
    this.pack?.close()
    this.pack = null
    this.packTried = false
  }

  /** 图片包第一次用到时才打开、读索引。打不开（文件不存在或者损坏）就不再试 */
  private openPack(): PackReader | null {
    if (this.pack) return this.pack
    if (this.packTried) return null
    this.packTried = true
    if (!existsSync(this.packFile)) return null
    try {
      this.pack = openPack(this.packFile)
      return this.pack
    } catch (err) {
      console.error(`[bank] cannot open image pack ${this.packFile}:`, err)
      return null
    }
  }
}
