# 昆仑智投极速版

本仓库提供 [React 前端](app/src/)、[Electron 主进程与后端服务](app/electron/)、[文档处理工具](app/review-harness/) 和 [运行时 Python 脚本](runtime/resources/)。企业知识库默认连接本机 127.0.0.1 的 8300 端口，可在设置中修改。

完整桌面功能还需要单独准备便携版运行时、模型和第三方工具。仓库不含业务数据、用户配置或安装包。上游来源见 [项目说明](app/README.md) 和 [前端许可](app/LICENSE.frontend)。

## 开发和验证

在 Windows PowerShell 中从工作区根目录运行。需要 Node.js 22+、npm 和 PATH 可调用的 Python 3.11（缓存测试需要 NumPy）。[个人编审安装与数据说明](docs/personal-studio.md)。

```powershell
Set-Location app
$env:ELECTRON_RUN_AS_NODE = $null
npm ci --ignore-scripts
python -m pip install -r requirements-studio.txt
node scripts/install-electron.mjs
npm run build:web
npm run dev
```

在 `app/` 中运行以下命令。

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 检查主进程语法和依赖 |
| `npm run typecheck` / `npm run check:ipc-web` | 检查类型和渲染进程的 IPC 契约 |
| `npm test` | 运行 Node 和 Python 回归测试 |
| `npm run smoke` / `npm run smoke:web` | 运行主进程及界面冒烟测试。先执行 `npm run build:web` |
| `npm run build:web` | 构建 Vite 前端 |
| `npm run pack` / `npm run dist` | 前端构建完成后，生成 Windows 解包目录或 NSIS 安装包。输出在 `app/release/` |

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
