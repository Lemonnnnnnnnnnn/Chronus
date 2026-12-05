# Chronus.

个人用的公考刷题应用（行测）。桌面端，Windows 和 macOS（Apple 芯片）。

制图纸风格：暖纸底、淡蓝灰网格、发丝线分割、无圆角；朱砂色只给可点击和选中态。

## 功能

- **组卷刷题**：混合练习或按模块/大类定向练习，可按年份、地区收窄；题量 10–50；不限时、单题限时或整组限时
- **逐题计时**：记录每题用时；统计页有正确率 × 平均用时（按模块和大类）、每日题量趋势、慢题清单
- **AI 解析**：答完一题后可让 AI 针对这一次作答讲解（智谱 GLM，带题图）；结果按题目和作答内容缓存
- **多设备同步**：做题记录经一个 GitHub 私有仓库在设备间同步；每台设备只写自己的文件，按记录合并，离线也能做
- **题库分发**：题库文件和图片包放在私有仓库的 Release 附件里，新设备填入访问令牌后自动下载、校验、安装

## 不含题库

题库内容受来源条款限制，仅限个人学习使用，**本仓库不包含任何题目、解析或图片**，也不要把它们放进这里。题库存放在你自己的私有数据仓库（结构见 `scripts/publish-bank.ts`），由导入脚本从本地的源数据库生成。

## 开发

```bash
npm install
npm run dev        # Vite (127.0.0.1:5173) + 本机接口 (127.0.0.1:8787)
npm test           # node --test，服务端单元测试
npm run build      # 类型检查 + 网页 + Electron 主进程
npm run icon       # build/icon.svg → build/icon.png（借助 Electron 渲染）
npm run dist       # 本机打一个未打包成安装器的应用目录
npm run smoke -- --prod   # 打包形态的冒烟测试
```

发布：推送 `v*` 标签，GitHub Actions 会在 Windows 和 macOS 上各构建一个安装包并发布到 Release。Windows 接到标签版本后自动更新；macOS 因未做开发者签名，应用只提示新版本、去发布页手动安装。

## 目录

```
server/          纯 Node 接口（Hono + node:sqlite），不依赖 Electron
  sync/            GitHub 同步、题库下载校验、图片包格式
  ai/              智谱客户端、按任务组织的提示词与缓存
electron/        主进程（窗口、钥匙串、自动更新）
src/             React 界面
scripts/         题库导入/发布、图标、冒烟测试、开发用的仿 GitHub 接口
design/          答题页静态稿（占位题）
```
