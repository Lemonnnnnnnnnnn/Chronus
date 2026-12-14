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
- 题库 `openBankDb`：应用运行时只读打开、业务代码里不许写；正常由导入脚本（`scripts/import-xingce.ts`）或同步下载替换，源库不在本机需要修坏数据时走 `scripts/` 下的离线补丁脚本就地修补（见下节）。

## 题库数据排障与就地修补

遇到错分类、错挂材料、缺图坏题等题库数据问题时，按以下流程处理（参考 `scripts/patch-bank-taxonomy.ts`、`scripts/patch-bank-callouts.ts`、`scripts/audit-material-noise.ts`）：

1. **只读定位与扩面盘点**：
   - 从练习页地址 `#/practice/<sessionId>/<seq>` 定位题目：以只读模式查 `data/app.db` 的 `session_questions`（按 `seq` 排序，URL 的 `<seq>` 为 1-based，对应下标 `seq - 1`）拿到 `qid`，再只读查 `data/bank/xingce/xingce.db`。
   - 遇到错标题先查整套 `paper`：不按五大模块分节的非标准卷（选调生、思维能力测验、基本素质/综合测试等）容易成批串模块；同时排查同类特征（如言语里混入纯数字/全图/`judge` 题、资料分析挂错无关图表或无材料数学题）。
   - 审计导出只放临时/scratch 目录，**严禁把题干、选项、解析写入仓库脚本、注释、测试或文档**。
2. **编写离线补丁脚本（不改应用代码）**：
   - 在 `scripts/` 下写幂等脚本：默认预览输出变更统计，带 `--apply` 才写库；映射表只记 `qid` 与目标字段/动作，目标 `module`/`category` 必须使用库内既有枚举。
   - 写操作需带 busy 重试（兼容运行中服务的只读连接）；落库前先在 `data/` 下备份 `xingce.db`。
   - 摘除错挂材料时，必须同步清空 `questions.material` / `material_id`、删 `question_materials` 对应行、清理孤儿 `materials` 行并重算 `has_image`；原材料丢失且无法作答的题置 `broken = 1` 移出练习池。
3. **刷新版本与校验（否则同步会异常）**：
   - 写入完成后执行 `VACUUM`（被占用时可跳过），按 `YYYY.MM.DD+<sha256前8位>` 更新库内 `meta` 表的 `version` 与 `built_at`。
   - **关闭数据库连接后**再读取最终 `xingce.db` 的 `bytes` 与 `sha256`，同步写回 `data/bank/xingce/manifest.json`。
   - 再次运行预览确认幂等（待变更 0），核对 `meta.version` 与 `manifest.json` 的 `version` / `bytes` / `sha256` 一致。
4. **同步与生效范围**：
   - 多设备要生效需运行 `npm run bank:publish` 发布新版本。
   - 已做过的历史题组在 `data/app.db` 的 `session_questions` 里抄录了组卷当时的 `module`/`category`（见 `server/routes/sessions.ts`），修题库不影响历史快照，只作用于后续新组卷与实时读题库的页面。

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
