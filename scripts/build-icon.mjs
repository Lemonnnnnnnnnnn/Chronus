import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * 把图标的源文件 build/icon.svg 渲染成 build/icon.png（1024×1024），并同步一份给网页当 favicon。
 *
 *   npm run icon
 *
 * 打包时 electron-builder 用 build/icon.png 生成 Windows 的 .ico 和 macOS 的 .icns。
 * 渲染借助 Electron 自带的 Chromium（scripts/icon-render.cjs）：系统里没有别的 SVG 转位图工具，而 Electron 是现成的。
 */

const require = createRequire(import.meta.url)
const electron = require('electron') // 在普通 Node 里，这个模块导出的是 Electron 可执行文件的位置

const root = path.resolve('.')
const svgFile = path.join(root, 'build', 'icon.svg')
const pngFile = path.join(root, 'build', 'icon.png')
const favicon = path.join(root, 'public', 'favicon.svg')

if (!existsSync(svgFile)) {
  console.error(`找不到 ${svgFile}`)
  process.exit(1)
}

const env = { ...process.env, CHRONUS_ICON_SVG: svgFile, CHRONUS_ICON_PNG: pngFile }
// 这几个变量会让 Electron 不按普通应用的方式启动
for (const name of ['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'CHRONUS_SMOKE', 'CHRONUS_DATA_DIR']) delete env[name]

const result = spawnSync(electron, [path.join(root, 'scripts', 'icon-render.cjs')], {
  encoding: 'utf8',
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
})

if (result.status !== 0 || !existsSync(pngFile)) {
  console.error(`图标渲染失败（退出码 ${result.status}）\n${result.stderr || result.stdout}`)
  process.exit(1)
}

copyFileSync(svgFile, favicon)
const png = readFileSync(pngFile)
console.log(`build/icon.png  ${png.readUInt32BE(16)}×${png.readUInt32BE(20)}  ${(png.length / 1024).toFixed(1)} KB`)
console.log('public/favicon.svg')
