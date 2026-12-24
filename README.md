# 123

双击 [启动昆仑智投.cmd](启动昆仑智投.cmd)，也可在 app 目录运行 `npm run dev`。桌面窗口标题包含“昆仑智投本地版”。项目和招文通过原来的 Electron 接口读写，编标装配、原件审核、系统设置和台账继续使用 [原项目后端](app/electron/)。[React 工作台](app/src/workbench/)负责页面挂载和数据访问，使用根据原型移植的[本地交互组件](app/public/desk/)。这些组件由本地构建提供，不从原型服务加载页面或脚本。单独运行 `npm run dev:web` 只用于查看页面，浏览器没有桌面接口。

## 本地编审工作台

- 桌面启动器在 127.0.0.1 的 5174 端口提供前端。升级后请从原来的桌面用户和端口打开一次，以便自动复制并校验旧版 IndexedDB 中的草稿、历史、设置与附件。迁移保留原数据。遇到中断时点击“重新加载并重试”，完成前请保留浏览器数据。
- 商务标可从候选稿、分步编写或手动新建进入正文。通过页面顶部项目选择器的“本地工具”可打开原生装配、技术章节、原件审核、常驻台账及任务控制台。在正文页也可双击标题进入原生编辑器。系统设置的“高级设置”提供原有配置选项。
- 在 app 目录运行 `npm run smoke:desk` 可用临时 Electron 用户目录测试本地构建。此测试需要企业知识库已启动，只读取资料列表，不添加企业资料。
- 项目和招标依据仍由原 Electron 后端管理。关闭应用后可整体备份 `%APPDATA%\yibiao-workspace`。项目内草稿、历史、主稿绑定与引用附件保存在 `projects\<项目 ID>\workbench`，无项目草稿、附件原件和企业共享年度材料保存在工作区的 workbench 子目录。无项目稿可另存到项目并保留原稿。
- 商务标的“原生装配”使用项目招文、企业台账、分册和补件目录。投标人资料按项目独立保存。资料与公司不匹配时请先核对主体。
- 在“技术标工具”中设置字数、页数、表格密度和导出样式，或使用共编、修订、检索及配图。每个项目只绑定一份主稿。发生冲突时，“取回原生稿”把原工作台稿保存在历史里，“用工作台稿同步”先另存原生备份。可在备份稿的工具中下载各章节原始 Word 文件。招文变化后先重新解析并核对条款。暗标导出后仍需人工检查图片、签章、文件名和版式。
- 关闭模型时，前端在独立 Worker 中运行从原型移植的纯文本规则，按分册列出风险、证据和评分覆盖预估。实际模型复核使用原项目接口。“标书审核”中的“审核规则库”可勾选复核要求，启用模型并导入招标和投标两份 Word 或 PDF 原件后生效。可导出与最新原件复核结果一致的 Word 和 PDF 报告。前端生成的整卷 PDF 以页面图像保留编辑器布局，正文 Word 支持继续编辑。两种导出分页可能不同。
- 正文、目录、整卷预览和送审共用前端分页结果。支持长段跨页、手动分页、跨页表头和商务标章节另起页。送审时仅对可读文字做本地核查，扫描证明请查看原页。
- 上传区用本地模型读取 PNG、JPEG 等图片，PPTX 读取幻灯片文字。离线 OCR 依赖 `runtime/resources/ocr-models` 的中英文模型。启动或构建前端时会自动准备静态资源。
- 协作页支持本机成员管理、章节分工、评论和合稿，数据保存在当前电脑，不能跨电脑邀请或同步。样卷编辑支持在 PDF 原页上修改可识别文字，扫描件和复杂表格需人工检查。
- 本地版本未接入原型专项审查引擎及自动证明核验。候选稿和材料清单须人工复核。原件服务与企业资料库分别配置。

## 企业知识库和原型对照

- 桌面启动器会尝试在本机 8766 端口启动原型自带的资料服务，也可用 `npm run kb` 单独启动。首次运行需要 `docs/昆仑智投原型_20261222.zip`。原包不含来源数据，启动器会初始化空库。故障不影响本地项目编制。
- [前端代理](app/vite.config.ts)和[打包后使用的本机接口](app/electron/ipc/workbenchIpc.cjs)只允许查询、添加、详情、解析原件和下载原件五类企业知识库请求。资料和原件保存在 `runtime/workbench`，请整体备份。原包的服务还包含其他接口，桌面工作台不调用这些接口。请勿使用 8766 网页处理项目。 服务离线时，工作台在 60 秒内暂停自动重试并提供已有索引和台账的只读查询。恢复后可手动重新连接。
- 原项目用于编标取证的原件索引是独立服务，原有 8300 接口不能指向 8766。企业资料使用 SQLite 全文检索，桌面端用本地 BGE 模型对候选资料排序。未匹配关键词时最多显示三条语义候选。原件 OCR 沿用各自的识别流程。
- 压缩包原版对照服务运行在 [127.0.0.1:8767](http://127.0.0.1:8767/)，使用 `runtime/prototype-comparison`，不与桌面版共享业务数据。

完整桌面功能还需要本机运行时、模型和第三方工具。仓库不含业务数据、用户配置或安装包。上游来源见 [项目说明](app/README.md) 和 [前端许可](app/LICENSE.frontend)。

## 开发和验证

在 Windows PowerShell 中从工作区根目录运行。需要 Node.js 22+、npm 和 PATH 可调用的 Python 3.11（缓存测试需要 NumPy）。[个人编审安装与数据说明](docs/personal-studio.md)。

```powershell
Set-Location app
$env:ELECTRON_RUN_AS_NODE = $null
npm ci --ignore-scripts
python -m venv .cache/venv
.\.cache\venv\Scripts\python.exe -m pip install -r requirements-studio.txt numpy PyMuPDF pdfplumber openpyxl rapidocr-onnxruntime
node scripts/install-electron.mjs
npm run build:web
npm run dev
```

在 `app/` 中运行以下命令。

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 检查主进程语法和依赖 |
| `npm run typecheck` / `npm run check:ipc-web` | 检查类型和渲染进程的 IPC 契约 |
| `npm test` | 运行 Node 和 Python 回归测试。Windows 目录联接测试需要 Python 3.12+，请将测试环境的 Scripts 放到 PATH 首位并将 YIBIAO_PYTHON 指向其中的 python.exe |
| `npm run smoke:desk` | 构建后在独立桌面配置中检查工作台、编标分页、送审、协作和设置 |
| `npm run test:workbench` | 构建并在临时 Electron 配置中测试迁移重试、项目隔离、原生装配入口、技术标双向同步、原件审核、界面交互和分页性能。需开启 8766。使用测试模型响应，实际调用本机文档和报告引擎 |
| `npm run perf:desk` | 在 60 帧离屏窗口测量页面切换、按钮反馈和 90、900、3000 段文档分页耗时 |
| `npm run smoke` / `npm run smoke:web` | 运行主进程及界面冒烟测试。先执行 `npm run build:web` |
| `npm run build:web` | 构建 Vite 前端 |
| `npm run pack` / `npm run dist` | 前端构建完成后，生成 Windows 解包目录或 NSIS 安装包。输出在 `app/release/` |

未安装 `docs/11-其它材料(1)` 时跳过真实分册测试。原件图片预览测试还需要独立的 docidx、media 和有效的 `DOC_INDEX_PHOTO_ID`。跳过的测试不计为通过。

`npm run dev` 运行本次源码构建。`runtime/昆仑智投.exe` 为独立便携版，不会随源码构建自动更新。

## 重建共享运行时联接点

`app/resources/` 下的五个 NTFS Junction 分别指向 `runtime/resources/` 中的同名目录。克隆后先放入完整的便携版运行时。移动工作区后，绝对目标路径需要重新建立。以下命令从工作区根目录运行，会先检查五个目标和已有路径，再更新指向旧位置的联接点。

```powershell
$root = (Get-Location).ProviderPath
$links = Join-Path $root 'app\resources'
$names = 'ocr-models', 'ocr-v6', 'review-codex', 'review-harness', 'review-search'
$existing = @{}
foreach ($name in $names) {
    $link = Join-Path $links $name
    $target = Join-Path $root "runtime\resources\$name"
    if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw "缺少运行时目录 $target" }
    $item = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
    if ($item -and $item.LinkType -ne 'Junction') { throw "已有路径 $link 不是 Junction" }
    $existing[$name] = $item
}
New-Item -ItemType Directory -Path $links -Force | Out-Null
foreach ($name in $names) {
    $link = Join-Path $links $name
    $target = Join-Path $root "runtime\resources\$name"
    $item = $existing[$name]
    if ($item -and $item.Target -eq $target) { continue }
    if ($item) {
        cmd.exe /d /c rmdir $link
        if ($LASTEXITCODE -ne 0) { throw "无法移除旧联接点 $link" }
    }
    cmd.exe /d /c mklink /J $link $target
    if ($LASTEXITCODE -ne 0) { throw "无法创建联接点 $link" }
}
Get-ChildItem -LiteralPath $links | Select-Object Name, LinkType, Target
```

打包前请确认共享运行时的 `review-harness/site-packages` 含 `app/requirements-studio.txt` 中的 Word 依赖及 PyMuPDF；原生 wheel 必须匹配 `ocr-v6` 内置 Python 的版本和 Windows x64 架构。内置解释器的 `python313._pth` 需保留相对条目 `../../review-harness/site-packages`，否则商务标 Agent 在终端直接执行工具时无法从 `PYTHONPATH` 加载这些依赖。安装后的 Windows 不需要额外安装系统 Python。
