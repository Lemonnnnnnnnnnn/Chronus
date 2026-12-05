// 由 scripts/build-icon.mjs 用 Electron 启动：把一张 SVG 画到画布上，存成 PNG。
// 入口是文件而不是内联代码，因为 Electron 只把文件当应用的主脚本。
// Electron 本身不参与打包，这个文件只在本机生成图标时运行。
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')

const size = Number(process.env.CHRONUS_ICON_SIZE ?? 1024)

app.whenReady().then(async () => {
  const svg = readFileSync(process.env.CHRONUS_ICON_SVG, 'utf8')
  const win = new BrowserWindow({ show: false, width: size, height: size })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0"><canvas width="${size}" height="${size}"></canvas></body>`)}`)
  const url = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image()
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(${JSON.stringify(svg)})))
    await img.decode()
    const g = document.querySelector('canvas').getContext('2d')
    g.imageSmoothingQuality = 'high'
    g.drawImage(img, 0, 0, ${size}, ${size})
    return document.querySelector('canvas').toDataURL('image/png')
  })()`)
  writeFileSync(process.env.CHRONUS_ICON_PNG, Buffer.from(url.split(',')[1], 'base64'))
  app.quit()
})
