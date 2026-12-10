import { randomUUID } from 'node:crypto'

/** 记录 id：随机的 UUID，三台设备各自生成也不会撞 */
export function newId(): string {
  return randomUUID()
}

/**
 * 上传图片的文件名：服务端生成的 UUID 加白名单扩展名。
 * 同步拉取时也用它把关：不是这个形状的名字不落盘，防住远端内容里的路径穿越。
 */
export function isUploadName(name: string): boolean {
  return name.length <= 96 && /^[\w-]+\.[\w]{2,5}$/.test(name)
}
