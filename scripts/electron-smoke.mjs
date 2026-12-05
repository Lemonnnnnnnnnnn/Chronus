import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Electron 冒烟测试：启动应用（开发模式或打包后的可执行文件），
// 等它在渲染进程里走完「取令牌 → 调接口」并把结果写出来。
//
//   node scripts/electron-smoke.mjs                  开发模式（需要 npm run dev 已启动）
//   node scripts/electron-smoke.mjs --prod            加载构建产物 dist/（需要先 npm run build）
//   node scripts/electron-smoke.mjs <exe 路径>         打包后的应用

const args = process.argv.slice(2)
const exe = args.find((a) => !a.startsWith('--'))
const prod = args.includes('--prod')

const require = createRequire(import.meta.url)
const electron = require('electron')

const dataDir = mkdtempSync(path.join(tmpdir(), 'chronus-smoke-data-'))
const out = path.join(dataDir, 'result.json')
const env = {
  ...process.env,
  CHRONUS_DATA_DIR: dataDir,
  CHRONUS_SMOKE: '1',
  CHRONUS_SMOKE_OUT: out,
}
delete env.VITE_DEV_SERVER_URL
if (!exe && !prod) env.VITE_DEV_SERVER_URL = 'http://127.0.0.1:5173'

const child = exe
  ? spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(electron, ['.'], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: path.resolve('.') })

let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))

const deadline = Date.now() + 90_000
while (!existsSync(out) && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 250))
}

let code = 1
if (existsSync(out)) {
  const report = JSON.parse(readFileSync(out, 'utf8'))
  console.log(JSON.stringify(report, null, 2))
  // 通过标准：带令牌能取到健康信息；不带令牌被拒；界面渲染出了首页的选题区；
  // 正式模式（同源）首页能打开且 Paper Mono 字体加载成功
  const r = report.result ?? {}
  const healthOk = r.health?.status === 200 && JSON.parse(r.health.body).ok === true
  const rejected = r.noToken?.status === 401
  const rendered = r.rendered > 0 && typeof r.text === 'string' && r.text.includes('出一组题')
  const rootOk = exe || prod ? r.root?.status === 200 && r.font === true : true
  code = report.ok && healthOk && rejected && rendered && rootOk ? 0 : 1
} else {
  console.error('smoke test timed out. electron output:\n' + log)
}
child.kill()
await new Promise((r) => setTimeout(r, 500))
rmSync(dataDir, { recursive: true, force: true })
if (code !== 0 && log) console.error('\nelectron output:\n' + log)
process.exit(code)
