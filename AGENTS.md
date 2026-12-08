# AGENTS.md

Chronus —— 个人公考刷题应用（行测 + 申论）。Electron 桌面端（Windows / macOS Apple 芯片）：
React 界面 + Hono 纯 Node 接口 + `node:sqlite`。架构与功能的完整说明见 `README.md`，先读它。

## 命令

```bash
npm run dev                  # Vite (127.0.0.1:5173) + 接口 tsx watch (127.0.0.1:8787)
npm run typecheck            # tsc --noEmit（含 src / shared / server / electron / scripts）
npm test                     # node --test 跑 server/**/*.test.ts
node --import tsx --test server/selection.test.ts   # 只跑单个测试文件
npm run build                # 类型检查 + 网页 + Electron 主进程
npm run smoke -- --prod      # 打包形态冒烟测试
```

没有配置 lint。Node >= 22.13（依赖内置 `node:sqlite`，不要引入 better-sqlite3）。

## 目录与分层边界

- `server/` 纯 Node 接口（Hono），**不得依赖 Electron** —— 它同时跑在独立进程（`server/standalone.ts`，开发/浏览器调试）和 Electron 主进程里。
- `electron/` 只做主进程的事：窗口、钥匙串密钥、自动更新。它包装 `server/index.ts` 的 `createApp`。
- `src/` React 界面，只通过 HTTP 调接口（`src/lib/api.ts`）：Electron 里经 preload 桥 `window.Chronus` 拿 baseUrl + 令牌，浏览器开发走 Vite 代理 `/api`、`/img`。
- `shared/` 前后端共享类型，两边都能引；server 不引 `src/`，src 不引 `server/`。
- 路由在 `server/routes/*`，由 `createApi` 统一注册；鉴权中间件在外层 `createApp`。
- `server/ai/` OpenAI 兼容 SDK，提示词按任务放在 `server/ai/tasks/`。
- `data/`（gitignore）运行时数据：`app.db`（可写，WAL）、`bank/`（题库，**只读**）、图片包、`secrets.json`。

## 数据库

两个库，规矩不同（见 `server/db.ts`）：

- 应用库 `openAppDb`：可写，schema 变更走 `server/migrate.ts` 的迁移，新表/新列加在那里。
- 题库 `openBankDb`：只读打开，只能由导入脚本（`scripts/import-xingce.ts`）或同步下载替换，代码里不许写。

## 测试约定

- 测试与源码同目录，`*.test.ts`，用 `node:test` + `node:assert/strict`。
- 涉库逻辑用内存库（`new DatabaseSync(':memory:')`）建小 fixture，见 `server/selection.test.ts`。

## 设计与界面约定

「制图纸」风格，定义在 `src/styles/tokens.css`，改样式先看它：

- 暖纸底、淡蓝灰网格、发丝线分割；`--radius: 0`，**不加圆角**。
- 朱砂色 `--accent` 只给可点击和选中态；对错色只在提交后出现。
- 组件样式用 CSS Modules（`X.module.css`），全局变量和公共类在 `src/styles/`。
- 静态稿参考 `design/answer.html`。

## 语言与提交

- 代码注释、README、commit message 全部用中文；标识符用英文。
- 注释风格：解释「为什么」和业务规则，不逐行复述代码。

## 硬性红线与坑

- **题库内容不入库**：来源条款限制，仓库里永远不放任何题目、解析、题图。也不要把题目内容写进测试或文档。
- **自动化验证不碰真实数据**：`data/app.db` 是真实练习数据，练习池调度、统计都靠它，且作答会随同步扩散到其它设备；垃圾会话/作答手工清理很痛苦。要验证接口或界面，先起隔离实例再打：`CHRONUS_DATA_DIR=$(mktemp -d) CHRONUS_PORT=8788 npx tsx server/standalone.ts`（启动日志里的 `(data: …)` 可确认挂的目录）；连着真实 `data/` 的 8787/5173 只许 GET，不许 POST/PUT/DELETE。
- 题库图片请求带不了请求头，令牌放 `?t=` 查询参数（见 `src/lib/api.ts` 的 `imgUrl`）。
- Vite 开发服务器 ignore 了 `data/`（几万个图片文件，不能监听）；开发模式放宽 CSP（`vite.config.ts` 内联脚本），严格 CSP 只在构建产物里。
- Electron 开着 `contextIsolation` + `sandbox`，preload 编译成 `.cjs`；渲染进程没有 Node 能力。
- 发布：推 `v*` 标签触发 GitHub Actions（`.github/workflows/release.yml`）双平台出安装包；macOS 未签名只能提示更新，Windows 自动更新。
- 同步经 GitHub 私有仓库，每台设备只写自己的文件、按记录合并（`server/sync/`）；改同步逻辑先读 `server/sync/engine.ts` 和 `records.ts`。
