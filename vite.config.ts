import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vite'

// 开发时界面由 Vite 提供（热更新会注入内联脚本），接口转发给独立运行的 server/standalone.ts。
// 打包后两者都由 Electron 主进程里的同一个 Hono 服务提供，不再需要代理。
const api = 'http://127.0.0.1:8787'

// 严格的 CSP 只保留给构建产物；开发模式下 Vite 的内联脚本和 HMR 需要放宽
const relaxCspInDev: Plugin = {
  name: 'chronus:relax-csp-in-dev',
  apply: 'serve',
  transformIndexHtml(html) {
    return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
  },
}

export default defineConfig({
  plugins: [react(), relaxCspInDev],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // 题库在 data/ 下有几万个图片文件，不能让开发服务器去监听它们
    watch: {
      ignored: ['**/data/**', '**/release/**', '**/dist/**', '**/dist-electron/**'],
    },
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/img': { target: api, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome140',
  },
})
