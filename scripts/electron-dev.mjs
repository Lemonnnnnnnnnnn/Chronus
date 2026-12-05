import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

// 开发模式下启动 Electron：界面从 Vite 开发服务器加载（热更新），
// 接口仍由 Electron 主进程内的服务提供。
const require = createRequire(import.meta.url)
const electron = require('electron')

const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: process.env.VITE_DEV_SERVER_URL ?? 'http://localhost:5173',
  },
})

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
