import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import pkg from 'electron-updater'
import type { UpdateInfo, UpdateState } from '../shared/types'

// electron-updater 是 CommonJS 模块，而主进程是 ESM：具名导入在 Electron 里解析不了，要走默认导出
const { autoUpdater } = pkg

/**
 * 应用更新。安装包发布在公开的代码仓库的 Release 里，启动后自己去查。
 *
 *   Windows：发现新版本就下载，下好了在设置页提示「重启更新」。
 *   macOS：没有开发者证书的应用只做了临时签名，系统的更新机制不认，所以只提示有新版本，
 *          点了跳到发布页，自己下载安装包覆盖安装。
 *   开发模式（npm run start）：没有更新来源，整套功能不出现。
 */

export const RELEASES_URL = 'https://github.com/Lemonnnnnnnnnnn/Chronus/releases'

const FIRST_CHECK_MS = 20_000
const INTERVAL_MS = 4 * 60 * 60_000

/** 错误信息只留第一行、最长 160 个字符：electron-updater 的错误有时带着整段响应 */
const brief = (message: string): string => {
  const line = message.split('\n')[0]?.trim() ?? ''
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

export function createUpdater(getWindow: () => BrowserWindow | null): { check(): Promise<void> } {
  // 只有打包后的应用才有更新来源；仓库地址写在安装包里，开发模式没有
  const supported = app.isPackaged
  const manual = process.platform === 'darwin'
  let state: UpdateState = { status: 'idle' }
  let checked = false

  const info = (): UpdateInfo => ({ supported, manual, state, checked })
  const push = (): void => {
    getWindow()?.webContents.send('chronus:update', info())
  }

  const check = async (): Promise<void> => {
    if (!supported) return
    try {
      await autoUpdater.checkForUpdates()
    } catch {
      // 失败会走下面的 error 事件，这里不用再处理
    }
  }

  // 接口在开发模式下也注册：界面问起来得到的是「不支持」，而不是没有回应
  ipcMain.handle('chronus:update', () => info())
  ipcMain.handle('chronus:update-check', () => check().then(() => info()))
  ipcMain.handle('chronus:update-install', () => {
    if (manual) void shell.openExternal(RELEASES_URL)
    else if (state.status === 'ready') setImmediate(() => autoUpdater.quitAndInstall())
    return info()
  })

  if (supported) {
    autoUpdater.autoDownload = !manual
    // Windows：下好的更新如果没点「重启更新」，退出应用时顺手装上
    autoUpdater.autoInstallOnAppQuit = !manual
    autoUpdater.logger = null

    autoUpdater.on('checking-for-update', () => {
      state = { status: 'checking' }
      push()
    })
    autoUpdater.on('update-available', (update) => {
      // Windows 接着自动下载；macOS 到此为止
      state = manual ? { status: 'available', version: update.version } : { status: 'downloading', version: update.version, percent: 0 }
      push()
    })
    autoUpdater.on('update-not-available', () => {
      checked = true
      state = { status: 'idle' }
      push()
    })
    autoUpdater.on('download-progress', (progress) => {
      if (state.status !== 'downloading') return
      state = { status: 'downloading', version: state.version, percent: progress.percent }
      push()
    })
    autoUpdater.on('update-downloaded', (update) => {
      checked = true
      state = { status: 'ready', version: update.version }
      push()
    })
    autoUpdater.on('error', (err: Error) => {
      checked = true
      // 用户正看着「有新版本」的提示时，后台的另一次检查失败不该把提示冲掉
      if (state.status === 'available' || state.status === 'ready') return
      state = { status: 'error', message: brief(err.message) }
      push()
    })

    setTimeout(() => void check(), FIRST_CHECK_MS)
    setInterval(() => void check(), INTERVAL_MS).unref()
  }

  return { check }
}
