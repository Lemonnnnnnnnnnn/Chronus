/// <reference types="vite/client" />
import type { UpdateInfo } from '../shared/types'


/** Electron preload 暴露的最小接口；在普通浏览器里开发时不存在 */
export interface Bootstrap {
  baseUrl: string
  token: string | null
  platform: string
  version: string
}

interface ChronusBridge {
  bootstrap(): Promise<Bootstrap>
  setBackground(color: string): void
  update(): Promise<UpdateInfo>
  checkUpdate(): Promise<UpdateInfo>
  /** Windows：退出并安装已下载的更新；macOS：打开发布页 */
  installUpdate(): Promise<UpdateInfo>
  /** 主进程推来的更新状态变化；返回取消订阅的函数 */
  onUpdate(listener: (info: UpdateInfo) => void): () => void
}

declare global {
  interface Window {
    Chronus?: ChronusBridge
  }
}

export {}
