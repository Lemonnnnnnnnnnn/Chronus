import { contextBridge, ipcRenderer } from 'electron'
import type { UpdateInfo } from '../shared/types'

// 渲染进程只能拿到这些能力：问主进程要接口地址和令牌；让窗口底色跟随主题；查看和触发应用更新。
contextBridge.exposeInMainWorld('Chronus', {
  bootstrap: () => ipcRenderer.invoke('chronus:bootstrap'),
  setBackground: (color: string) => ipcRenderer.send('chronus:set-background', color),
  update: () => ipcRenderer.invoke('chronus:update'),
  checkUpdate: () => ipcRenderer.invoke('chronus:update-check'),
  installUpdate: () => ipcRenderer.invoke('chronus:update-install'),
  onUpdate: (listener: (info: UpdateInfo) => void) => {
    const handler = (_event: unknown, info: UpdateInfo) => listener(info)
    ipcRenderer.on('chronus:update', handler)
    return () => ipcRenderer.removeListener('chronus:update', handler)
  },
})
