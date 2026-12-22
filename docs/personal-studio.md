# 个人编审 v1 — 跨阶段契约

## 运行环境

从 `app/` 按根目录 README 安装依赖。商务模板及技术标 Word 处理依赖系统 Python 3.11：`python -m pip install -r requirements-studio.txt`。可用 `YIBIAO_PYTHON` 指定解释器。打包时 Python 脚本解包运行，PDF 处理优先用 `resources/review-harness/site-packages` 内的 pdfplumber、PyMuPDF；安装包不自动安装系统 Python。老式 Word / WPS 转换需本机 LibreOffice。

索引默认在 `D:/doc-index`，须保留其 `app`、配置和数据库，并使用能运行 `docidx.py` 的 Python 环境。索引只读；原盘离线时可查现有索引，不能用摘要代替高清核验。历史方案引用限索引已收录的原文片段。没有可核对原文时不伪造来源。

技术编标使用现有文本、视觉及生图设置。商务编标复用设置中的文本模型接口，要求该端点支持 Codex 使用的 Responses API、工具调用和图像输入；仅提供 Chat Completions 的端点不能用于商务编标。任务会把需要理解的招文、台账和原件图片发给所选模型，请使用获准处理这些材料的端点。商务和独立审核不共享线程或工作区，装配后只运行本地确定性快检。暗标开关不能识别图片或印章中的所有身份信息，定稿前应核对。Word 目录页码须在 Word 中更新域。

商务标会记住分册路径。项目内 `business_workspace` 保存只读输入快照、工具箱、独立 Codex 线程、高清渲染及 `assembly_plan.json`，由 Agent 自主决定探库、选材和装配顺序。停止后「智能继续」可续接原线程；「从查找原件重试」退出上一轮原件渲染断点、重新找件；「全部从头重跑」开启独立线程。「仅重新装配 Word」通过本地方案应用最新字段、报价、人员顺序或样式，不请求模型，也不依赖原件盘继续挂载。换招文使当前断点引用失效并保留模板选择。沙箱包含可能涉敏的输入、原件图和线程记录，不宜随 Word 成品分发。

## 数据与接口

- window.yibiao.docIndex：health()、search({keyword,type?,after?,minPages?,maxPages?,limit?})、info(docId)、sheet(docId,first,last)、render(docId,page)、virtualTree({view:credit|solution,type?,subject?,offset?,limit?,expiryBefore?,minPages?})；doc-index:同名通道。保留 doc_id、doc_type、subject、brief、page_count、expiry_date、doc_date、sample_path。预览 {data:PNG data URL,first_page,last_page}，目录 {groups:[{name,count}],items,total}。仅用只读连接查询，不更新索引。未挂盘仍允许查索引。失败用可展示的拒绝消息，健康检查返回状态。
- review：listRules()/saveRule(rule)/deleteRule(id) → ReviewRule[]，规则 {id,name,category,items:[{id,name,prompt}]}；autoEvaluate(payload) 复用 review:auto-evaluate。export.exportReviewReport 新增 decisions?:Record<req_id,{accepted:boolean,title?:string,evidence?:string}>；仅覆盖当次任务已存在的结论，不修改底层证据。
- bidStudio：load(projectId)/save(projectId,{tender},revision)。`%APPDATA%/yibiao-workspace/projects/<projectId>/bid_studio.json` 按 tender、business、technical 分区，version:1；禁止用旧 revision 覆盖新稿。更换招文后清除旧解析与商务关联，保留技术正文，重新解析后才能导出。
- technical：run(projectId,input,revision) 支持 analyze、outline、generate、ask、revise、reoutline、search、image，cancel 和 onProgress 管理任务；create、read、save、export 管理原生 DOCX。技术章 {id,title,level,mode:ai_free|manual|reference,strength:exact|moderate|light,reference}。原文直用不经模型，批量跳过手写和已保存章节。`technical_docs/<sha256>.docx` 先落盘再发布 documents 指针，首段为章节标题，整书导出按目录校准标题。提案同意后核对原文和版本再保存。history.list/read 只读旧 JSON，不经迁移接口。
- export.exportWord 兼容原参数，新增可选 stylePreset:ExportStylePreset；个人模板按 id 保存，页面、正文、分级标题、编号与目录、表格、页眉页脚、页码、水印、暗标开关，未传预设保持旧行为。所有 bridge 新增方法同步 preload、IPC handler 和 TS 类型，项目目录由主进程解析。
- 界面：[目录 | 候选材料 | 原件页]、[原文 | 审核]、[目录 | 编辑 | 助手]，左对齐，窄屏顺序堆叠。沿用系统中文字体和现有 --yb 令牌：#2174fd 操作、#1c2536 正文、#66707f 次级、#ffffff 纸面、#e6e9f0 分界、#a32619 过期。以页码与核验状态为焦点，不采用营销卡片。

- registry.list() → {id,name}[]；create(name)、load(companyId)、importFile(companyId,kind)、save(companyId,kind,rows,revision) → Registry（取消导入返回 null）。Registry={id,name,revision,tables:Record<Kind, Array<{id:string,fields:Record<string,string>}>>}，Kind=company|people|performance|finance|equipment；资质设备同一类。store=createRegistryStore(app)。
- business.chooseTemplates() 只通过对话框取分册，business.run({projectId,companyId,tender,templates,fields,order}) 产生新目录、分册和合并件，返回 {files,exceptions,sources,people}，sources 至少含 slotId、source_doc_id、source_page。business.onProgress 仅通知；无需逐条审核。明确错误的证据不插图；已查看但仍有轻微瑕疵的材料可带「已装入待复核」备注。
- export.listPresets()/savePreset(preset)/deletePreset(id)；技术章节直接用原生 Word 编辑器读写，经 python-docx、docxcompose 合并，商务分册保持源模板版式。每轮商务成品单独发布至项目 `business_exports`，同目录保留装配核验清单。常驻台账位于 `%APPDATA%/yibiao-workspace/company_registries/<companyId>/registry.json`，跨项目复用。
