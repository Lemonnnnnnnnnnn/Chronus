import { randomUUID } from 'node:crypto'

/** 记录 id：随机的 UUID，三台设备各自生成也不会撞 */
export function newId(): string {
  return randomUUID()
}
