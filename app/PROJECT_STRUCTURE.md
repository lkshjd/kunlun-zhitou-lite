# 桌面应用工程目录与维护

```text
app/
├── electron/                          主进程、预加载桥接、页面外壳及兼容入口
│   ├── bidder/                        投标人资料采集窗口
│   ├── ipc/                           按业务域注册 IPC、装配服务、处理更新
│   ├── services/                      桌面业务服务
│   │   ├── codex/                     三域执行底座、协议代理与只读索引工具
│   │   ├── ai/、file/、doc2markdown/  模型列表与生图、文件导入、结构化文档转换
│   │   ├── export/                    样式预设与 Word 样式处理
│   │   ├── review/、search/           审核会话、证据预览、语义检索进程
│   │   └── business/、technical/      商务装配、技术标 Agent 和原生 Word 章节
│   └── utils/                         工作区路径和 DOM 兼容层
├── src/                               React/TypeScript 门户、模型设置和审核工作区
│   ├── workbench/                     工作台入口、页面路由、文档存储及前端分页
│   ├── features/native-review/         审核、预览、语义检索与报告导出
│   ├── features/studio/、business/、technical/  项目、历史只读、商务标及技术标
│   ├── features/library/、registry/、export/    虚拟目录、常驻台账、个人样式
│   ├── shared/、styles/、types/        上游公共组件、样式与实际桥接类型
├── public/desk/                       工作台页面、编辑器和审核交互
├── dist/                              Vite 生产构建
│   └── assets/                        前端 JS 与样式
├── assets/                            应用图标及静态文件
├── resources/                         五个指向 runtime/resources/ 的 NTFS Junction
│   ├── ocr-models/、ocr-v6/           Tesseract 语言包、Python/ONNX 与 OCR 模型
│   ├── review-codex/、review-harness/ Codex CLI 与审核 PDF 工具及 Python 包
│   └── review-search/                 ONNX 编码器、词表与检索实现
├── scripts/                           Electron 安装、语法、依赖与冒烟入口
├── tests/                             Node/Python 回归与历史专项探测
│   ├── fixtures/                       生成合成 OCR 测试样本
│   └── smoke/                          Electron 双语 OCR 子进程探测
├── .cache/                            本机 Electron 下载缓存与临时测试输出
├── package.json / package-lock.json    本地命令和锁定依赖
└── electron-builder.yml               Windows 打包和外部资源布局
```

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行 Node 单元、IPC 契约和 Python 语义检索缓存测试 |
| `npm run test:node` / `npm run test:python` | 分别运行 Node 或 Python 测试 |
| `npm run check:syntax` | 对 `electron/` 下每个 JS、CJS 和 MJS 执行 `node --check` |
| `npm run verify` / `npm run check` | 检查依赖解析，或顺序运行语法与依赖检查 |
| `npm run smoke` | 使用项目内临时配置执行 Electron 主进程冒烟，检查 IPC 注册、模块和资源 |
| `npm run smoke:ocr` | 生成中英文样本，连续启动两个真实 Electron OCR 进程并逐项比较输出和核验状态 |
| `npm run dev:web` | 启动 Vite，仅在 Electron 内可调用桌面接口 |
| `npm run typecheck` / `npm run build:web` | TypeScript 检查与生成 dist |
| `npm run check:ipc-web` / `npm run smoke:web` | 检查新源码桥接引用与真实 Electron 渲染 |
| `npm run dev` | 用共享运行时启动开发版界面 |

命令使用 Windows、Node 22+、已安装的 Electron 和可运行的五个 Junction。Python 缓存测试需要可从 PATH 调用且可导入 NumPy 的 Python。OCR 冒烟使用共享 OCR 运行时中的 Python、Pillow 和 Windows 的微软雅黑字体。历史专项探测需要对应的外部样本和测试环境。

## 工作区与共享资源

工作区根目录的 `runtime/` 保存便携版与共享运行时，`docs/` 保存架构和还原文档，`archive/` 保存旧补丁、逆向参考资料、实测报告和备份。

`app/resources/` 的五个条目分别连接到 `runtime/resources/` 的同名目录。复制或移动后按[根目录指南](../README.md#重建共享运行时联接点)重建。开发与冒烟读取工程资源目录，打包按 `electron-builder.yml` 的 `extraResources` 复制资源。

`dist/` 由 `npm run build:web` 生成，界面冒烟前需先构建。运行 `npm run pack` 或 `npm run dist` 时会自动重新构建前端，清除上次构建的旧文件。

## 前端迁移范围

上游参考 FB208/OpenBidKit_Yibiao 提交 d52ebffff88baf7c7b640f776d2cf2ed5404d473（LICENSE.frontend）。生产入口为 `dist/index.html`。项目、编标、审标和资料管理由 React 源码维护，历史项目通过只读接口查看，不再保留旧业务写入接口。商务标、技术标与审核共用 Codex 执行底座，但线程与工作区隔离。见[数据契约及运行环境](../docs/personal-studio.md)。

`check:ipc-web` 对照 preload 的运行时导出、TypeScript 声明以及主进程通道清单，检查新 `src/` 的直接引用、局部别名和带注解的桥接参数。审核和模型设置实际调用的接口具有专用类型，其他接口声明其形参数量和公开成员，复杂的业务载荷使用 `unknown`。

`smoke:web` 使用生产构建和实际 preload。主进程替身覆盖文档导入、原页和证据图、实时结论、单条复核、追问、停止和续审、混合文件证据跳转及两种报告格式。同一命令也以实际主进程检查新菜单、审核上传、建项、招文、章节生成与 DOCX 回读、旧项目只读查看。两个进程使用工程内的独立临时配置。
