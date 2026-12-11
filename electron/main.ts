import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, net, shell } from 'electron'
import { createApp, type ChronusApp } from '../server/index'
import { listen } from '../server/listen'
import { createKeychainSecretStore } from './secrets'
import { createUpdater } from './updater'

const here = path.dirname(fileURLToPath(import.meta.url))
const devUrl = process.env.VITE_DEV_SERVER_URL

function resolveDataDir(): string {
  if (process.env.CHRONUS_DATA_DIR) return process.env.CHRONUS_DATA_DIR
  // 开发模式直接用项目下的 data/，和浏览器调试时看到的是同一份数据
  return app.isPackaged ? app.getPath('userData') : path.resolve(here, '..', 'data')
}

let chronus: ChronusApp | null = null
let mainWindow: BrowserWindow | null = null
let baseUrl = ''
let token = ''
let quitting = false

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 880,
    minHeight: 620,
    show: false,
    title: 'Chronus',
    backgroundColor: '#f4f2ec',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  mainWindow = win

  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    mainWindow = null
  })

  // 界面只从本机服务加载；外部链接交给系统浏览器
  const isLocal = (url: string) => url.startsWith(`${baseUrl}/`) || (!!devUrl && url.startsWith(devUrl))
  win.webContents.on('will-navigate', (event, url) => {
    if (!isLocal(url)) event.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 缩放快捷键：默认菜单把「放大」注册成 CommandOrControl+Plus，而 '+' 是该键的
  // shifted 字符，Electron 解析 accelerator 时会强制带上 Shift；加上 Chromium 按修饰键
  // 精确匹配（Shift 多一点都不行），导致浏览器里能用的 Ctrl+= / Ctrl+小键盘+ 都无法
  // 触发放大，只有 Ctrl+- （不带 shifted 字符）正常。这里在事件分发前按物理键位
  // （KeyboardEvent.code）接管，Ctrl/Command 任意修饰组合、主键盘/小键盘都能用。
  // preventDefault 后事件不会再进默认菜单的加速键处理，避免双倍步进；步进 0.5 与
  // 默认菜单 role zoomIn/zoomOut 一致。Alt 排除是为了避免西欧键盘 AltGr（=Ctrl+Alt）误触。
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt || !(input.control || input.meta)) return
    const step = { Equal: 0.5, NumpadAdd: 0.5, Minus: -0.5, NumpadSubtract: -0.5 }[input.code]
    if (step !== undefined) {
      win.webContents.zoomLevel += step
      event.preventDefault()
    } else if (input.code === 'Digit0' || input.code === 'Numpad0') {
      win.webContents.zoomLevel = 0
      event.preventDefault()
    }
  })

  if (devUrl) void win.loadURL(devUrl)
  else void win.loadURL(`${baseUrl}/`)

  // 冒烟模式（CHRONUS_SMOKE=1）：页面加载完后在渲染进程里走一遍「取令牌 → 调接口」，把每一步的结果写文件后退出。
  // 用来验证打包后的应用：preload、令牌校验、主进程里的 SQLite、静态页面是否都正常。是否通过由脚本判断。
  const smokeOut = process.env.CHRONUS_SMOKE_OUT
  if (process.env.CHRONUS_SMOKE && smokeOut) {
    win.webContents.once('did-finish-load', () => {
      win.webContents
        .executeJavaScript(
          `(async () => {
            const out = { origin: location.origin, csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null }
            try {
              const b = await window.Chronus.bootstrap()
              out.bootstrap = b
              const step = async (key, url, init) => {
                try {
                  const res = await fetch(url, init)
                  out[key] = { status: res.status, body: await res.text() }
                } catch (err) {
                  out[key] = { error: String(err) }
                }
              }
              await step('health', b.baseUrl + '/api/health', { headers: { 'x-chronus-token': b.token } })
              await step('noToken', b.baseUrl + '/api/health')
              await step('root', b.baseUrl + '/')
              // 打包后的应用：走一次更新检查，确认这套流程不会让应用出问题（还没有发布过版本时应该报「没有成功」）
              if (window.Chronus.update) {
                try {
                  out.update = await window.Chronus.checkUpdate()
                } catch (err) {
                  out.update = { error: String(err) }
                }
              }
            } catch (err) {
              out.fatal = String(err)
            }
            // 等界面渲染出来（取到接口数据后才会出现状态文字）
            for (let i = 0; i < 50 && !document.body.innerText.includes('运行状态'); i++) {
              await new Promise((resolve) => setTimeout(resolve, 100))
            }
            out.rendered = document.getElementById('root')?.childElementCount ?? 0
            out.text = document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160)
            out.font = document.fonts.check('12px "Paper Mono"')
            return out
          })()`,
        )
        .then(
          (result: unknown) => {
            writeFileSync(smokeOut, JSON.stringify({ ok: true, result }, null, 2))
            app.exit(0)
          },
          (err: unknown) => {
            writeFileSync(smokeOut, JSON.stringify({ ok: false, error: String(err) }, null, 2))
            app.exit(1)
          },
        )
    })
  }
  return win
}

async function boot(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  await app.whenReady()

  const dataDir = resolveDataDir()
  mkdirSync(dataDir, { recursive: true })
  token = randomBytes(24).toString('hex')

  chronus = createApp({
    dataDir,
    version: app.getVersion(),
    token,
    staticDir: devUrl ? null : path.resolve(here, '..', 'dist'),
    secrets: createKeychainSecretStore(path.join(dataDir, 'secrets.json')),
    // net.fetch 走系统代理（同步题库、调用 AI 服务都要出网）
    fetchImpl: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
    devOrigins: devUrl ? [devUrl] : undefined,
  })

  // 只监听本机回环地址，端口由系统分配
  const server = await listen(chronus.app.fetch)
  baseUrl = `http://127.0.0.1:${server.port}`

  ipcMain.handle('chronus:bootstrap', () => ({
    baseUrl,
    token,
    platform: process.platform,
    version: app.getVersion(),
  }))
  ipcMain.on('chronus:set-background', (_event, color: unknown) => {
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) mainWindow?.setBackgroundColor(color)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  createUpdater(() => mainWindow)
  createWindow()

  const shutdown = () => {
    if (!chronus) return
    void server.close().catch(() => {})
    chronus.close()
    chronus = null
  }
  app.on('will-quit', shutdown)
  app.on('before-quit', (event) => {
    if (quitting || !chronus) return
    event.preventDefault()
    quitting = true
    // 退出前把还没推出去的做题记录推完，最多等几秒
    void chronus.sync.flush(5000).finally(() => app.quit())
  })
}

app.on('second-instance', () => {
  // 已在运行时再点图标：把窗口拉到前面
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('window-all-closed', () => {
  // macOS 习惯：关掉窗口后程序留在Dock里
  if (process.platform !== 'darwin') app.quit()
})

void boot()
