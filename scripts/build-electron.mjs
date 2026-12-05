import { build, context } from 'esbuild'

// 把 Electron 主进程和 preload 打成两个文件。
// 第三方依赖一律外置，运行时从 node_modules 加载，打包时由 electron-builder 带上。
const watch = process.argv.includes('--watch')

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  packages: 'external',
  logLevel: 'info',
}

const targets = [
  {
    ...common,
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.mjs',
    format: 'esm',
  },
  {
    ...common,
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
    format: 'cjs',
  },
]

if (watch) {
  for (const t of targets) {
    await context(t).then((ctx) => ctx.watch())
  }
} else {
  for (const t of targets) {
    await build(t)
  }
}
