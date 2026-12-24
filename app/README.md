# 昆仑智投极速版开发工程

Electron 主进程、React/TypeScript 前端和 Vite 构建位于 `app/`。桌面端从 `src/main.tsx` 启动工作台，本地工具按需加载，共用一个工具栏。目录说明和测试覆盖见 [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md)。工作区运行时、文档和历史归档见[根目录指南](../README.md)。

## 本地运行

从 `app/` 运行。先按[根目录指南](../README.md#重建共享运行时联接点)准备五个 NTFS Junction，将 `app/resources/` 接到 `runtime/resources/`。

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm ci --ignore-scripts
node scripts/install-electron.mjs
npm run build:web
npm run dev
```

`npm run dev:web` 启动 Vite 开发服务器。桌面 IPC 通过 Electron 调用。`npm run build:web` 将工作台和按需加载的工具写入 `dist/`，界面冒烟和桌面打包都读取这个目录。

## 界面入口

桌面开发和生产构建都从 `index.html` 加载 `src/main.tsx`。`App.tsx` 只挂载一个工作台。`public/desk/` 提供同一窗口内的编标、审标和编辑器交互，依赖工作台桥接。原件审核、原生装配和高级设置在首次打开时加载，工具栏可以切换当前工具或返回工作台。

升级后重新执行 `npm run build:web`，检查 `dist/legacy/` 不再存在。旧的本地草稿和项目数据继续由原迁移逻辑处理。

## 检查和打包

- `npm run check`、`npm run typecheck` 和 `npm run check:ipc-web` 检查语法、依赖、类型和 IPC 契约。
- `npm test` 运行 Node 与 Python 回归。`npm run smoke` 和 `npm run smoke:web` 验证 Electron 主进程和界面。`npm run smoke:ocr` 用合成中英文样本验证两套 OCR 引擎。
- `npm run pack` 生成 Windows 解包目录。`npm run dist` 生成 NSIS 安装包，输出都在 `release/`，并从共享运行时复制所需资源。

应用设置位于 `%APPDATA%/yibiao-client/user_config.json`。项目、知识库、附件和迁移数据位于 `%APPDATA%/yibiao-workspace/`。冒烟测试使用工程内的隔离配置。

上游为 FB208/OpenBidKit_Yibiao（AGPL-3.0）。发行版和上游的差异见 [上游源码与差异分析](../docs/06-上游源码与差异分析.md)。
