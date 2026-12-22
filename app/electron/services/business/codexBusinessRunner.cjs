const {constants} = require('node:fs');
const {normalizeStyle} = require('../export/styleStore.cjs');
const {readCheckpoint, writeCheckpoint} = require('./businessCheckpoint.cjs');
const {spawn} = require('node:child_process');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {runCodexTurn} = require('../codex/codexRunner.cjs');
const {hasModelKey} = require('../codex/apiKeyPool.cjs');
const {withKbProxy} = require('../codex/kbProxy.cjs');
const {publishExport} = require('./publishExport.cjs');
const {resolvePythonRuntime, pythonEnvironment, pythonScriptArgs} = require('./pythonBridge.cjs');
const {businessActivity, volumeActivity} = require('./businessActivity.cjs');
const {memoryName, updateName, readRegular, persistEvidenceMemory, scopedEvidenceMemory} = require('./evidenceMemory.cjs');

const guidePath = path.join(__dirname, 'bidding-AGENTS.md');
const cliDirectory = path.join(__dirname, 'cli');
const pythonModules = [
  [path.join(__dirname, '..', 'docIndexReader.py'), 'docIndexReader.py'],
  [path.join(__dirname, 'quickCheck.cjs'), 'quickCheck.cjs'],
  [path.join(__dirname, 'prepareBusinessData.cjs'), 'prepareBusinessData.cjs'],
  [path.join(__dirname, 'fieldPolicy.mjs'), 'fieldPolicy.mjs'],
  [path.join(__dirname, 'business_rules.cjs'), 'business_rules.cjs'],
  [path.join(__dirname, 'docxTemplate.py'), 'docxTemplate.py'],
  [path.join(__dirname, 'docxBlocks.py'), 'docxBlocks.py'],
  [path.join(__dirname, 'tenderFormat.py'), 'tenderFormat.py'],
  [path.join(__dirname, 'docxLayout.py'), 'docxLayout.py'],
  [path.join(__dirname, 'mergeDocx.py'), 'mergeDocx.py'],
  [path.join(__dirname, '..', 'export', 'templateStyle.py'), 'templateStyle.py'],
  [path.join(__dirname, '..', 'export', 'paragraphFormat.py'), 'paragraphFormat.py'],
  [path.join(__dirname, '..', 'export', 'wordCore.py'), 'wordCore.py'],
];
const businessIdleTimeout = 300_000;

function hash(value) {
  return createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
}

function atomicWrite(file, data) {
  return fs.mkdir(path.dirname(file), {recursive: true}).then(async () => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, data, {flag: 'wx', mode: 0o600});
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, {force: true}).catch(() => {});
    }
  });
}

async function writeSnapshot(file, data) {
  const stat = await fs.lstat(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('商务标输入快照路径异常');
  const contents = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const current = await fs.readFile(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (current && current.equals(contents)) {
    await fs.chmod(file, 0o444).catch(() => {});
    return;
  }
  if (current) await fs.chmod(file, 0o644).catch(() => {});
  await fs.writeFile(file, contents, {mode: 0o444});
  await fs.chmod(file, 0o444).catch(() => {});
}

async function ensureReadOnlyFile(source, destination) {
  const data = await fs.readFile(source);
  await writeSnapshot(destination, data);
  return hash(data);
}

function safeTemplateName(name) {
  if (typeof name !== 'string' || path.basename(name) !== name || !/\.docx$/iu.test(name) || name.startsWith('~$') || /[\\/:]/.test(name) || name === '合并投标文件.docx') {
    throw new Error('商务标模板文件名无效');
  }
  return name;
}

function jsonInput(input) {
  return {
    projectId: input.projectId,
    companyId: input.companyId,
    fields: input.fields || {},
    quote: input.quote || [],
    order: input.order || [],
    deadline: input.deadline || '',
    stylePreset: input.stylePreset == null ? null : normalizeStyle(input.stylePreset),
  };
}

function registrySnapshot(registry) {
  return {
    id: registry.id,
    name: registry.name,
    revision: registry.revision,
    tables: registry.tables,
  };
}

// Python stat exposes Windows hidden and reparse attributes, including junctions.
async function scanSupplements(directory, projectDir, signal) {
  if (!directory) return {items:[]};
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('临时补件目录无效');
  const scanner = String.raw`
import hashlib, json, stat, sys
from pathlib import Path
root, sandbox = map(Path, sys.argv[1:])
items = []
def linked(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
def visit(folder):
    for file in sorted(folder.iterdir(), key=lambda p: p.name):
        if len(items) >= 200:
            return
        if file.name.startswith('.') or file == sandbox:
            continue
        info = file.lstat()
        if linked(info) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_HIDDEN:
            continue
        if stat.S_ISDIR(info.st_mode):
            visit(file)
            continue
        ext = file.suffix.lower()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 50 * 1024**2 or ext not in (
                '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.pdf'):
            continue
        digest = hashlib.sha256()
        with file.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024**2), b''):
                digest.update(chunk)
        items.append(dict(supplement=file.relative_to(root).as_posix(), file_name=file.name,
                          ext=ext, size=info.st_size, sha256=digest.hexdigest()))
if root.is_dir() and not linked(root.lstat()):
    root = root.resolve()
    visit(root)
print(json.dumps(dict(items=items), ensure_ascii=False))
`;
  const sandbox = path.join(await fs.realpath(projectDir), 'business_workspace');
  const {stdout} = await execFile(resolvePythonRuntime().python,
    ['-I', '-B', '-X', 'utf8', '-c', scanner, directory, sandbox], {signal, windowsHide:true, maxBuffer:16 * 1024**2});
  return JSON.parse(stdout);
}

function materialKey(registry, input, supplementHash, formatDocxHash = '') {
  return hash([registry, input.companyId, input.deadline || '', supplementHash, formatDocxHash]);
}

function assemblyKey(input) {
  return hash([input.fields || {}, input.quote || [], input.order || [], input.stylePreset || null]);
}

function codexPrompt(layout, {resuming, retryFrom, materialChanged}) {
  const intent = retryFrom && retryFrom !== 'smart' && retryFrom !== 'assemble'
    ? `用户将重试起点设为“${retryFrom}”。将它作为本轮关注重点，自主决定需要复核或更新的内容，不执行固定阶段流水线。`
    : '';
  const freshness = materialChanged
    ? '常驻台账或原件盘状态较上次运行有变化。复用仍然可信的招文与模板理解，重新判断当前所需人员、业绩、财务和证照。'
    : '';
  return [
    '你是一名经验丰富的商务标编制人员。依照当前工作目录 AGENTS.md 快速完成可编辑初稿，优先节省生产人员查资料、填表和排版的时间。',
    '按本项目规定格式填报，防止旧分册夹带其他项目内容。允许增配且仅规定下限的岗位通常配约两倍，唯一岗位及明确人数限制按招文。批量查人、核图和插图。库中资料不全时保留已做内容、简记缺项，完成即交付，不额外审核或反复找错。',
    `只读输入目录：${layout.inputs}`,
    `原件/模板/快检工具目录：${layout.tools}`,
    `可写工作目录：${layout.work}`,
    `招标正文：${path.join(layout.inputs, 'tender.txt')}`,
    layout.original ? `招文原版：../inputs/${layout.original}。遇到复杂表格或格式不清时按需查阅，优先沿用招标人规定格式。` : '',
    layout.hasFormatDocx
      ? `用户已上传招标人空白格式 Word：../inputs/tender-format.docx（原文件名：${layout.formatDocxName}，只读）。用 docx_kit.py extract-format --out master.docx 原样复制底板，以 master.mode="ooxml" 交付。`
      : layout.original === 'tender.docx'
        ? '招文原件为 Word。用 docx_kit.py extract-format --out master.docx 切片提取《投标文件格式》，以 master.mode="ooxml" 交付。'
        : layout.original === 'tender.pdf'
          ? '纯 PDF 招文：用 docx_kit.py tender-sheet --find "投标文件格式" 定位章节，再用 tender-sheet --pages 按实际页码分批拼图，用 view_image 查看。固定条款逐字取自 tender.txt。总册唯一使用 master.mode="tender"。纯 PDF 严禁使用 officecli create、officecli add markdown、pdf2docx 或手写 python-docx 脚本。'
          : '暂无招文原件。按已保存的招文正文使用 master.mode="tender" 编排总册；extract-format 仅适用于 Word 原件或上传的空白格式 Word。',
    `公司常驻台账：${path.join(layout.inputs, 'registry.json')}`,
    `本轮字段、报价、人员顺序与样式：${path.join(layout.inputs, 'input.json')}`,
    `运行环境（doc-index 根目录与挂载状态）：${path.join(layout.inputs, 'env.json')}`,
    '分册模板是只读副本，位于 inputs/templates/。严禁查找、写入或修改用户原始模板。',
    '所有已选固定分册按模板原位装配（volumes 可省略未改分册），用 project_edits 清理旧项目残留。固定分册与总册独立，严禁用旧公司分册 import_volume 冒充招文封面、投标函或承诺书。',
    layout.hasFormatDocx || layout.original === 'tender.docx'
      ? '有真实 Word 底板时，officecli 仅做原位填报，严禁使用 add markdown。用 docx_kit.py build-evidence --spec evidence.json --out evidence.docx，再用 append-docx --base master.docx --append evidence.docx 拼入附件，返回的 sources 写入 master.sources。交付前用 docx_kit.py preview --file master.docx --pages "1,2,3,5,10" 和 view_image 抽检。'
      : '按招文真实顺序从零编写 master.blocks，使用默认 Word 层级 heading（level 1/2/3）、toc、paragraph 和 table（rows），末尾写 {"type":"evidence","spec":"evidence.json"}。证照由装配工具审计并直接拼入总册。交付前运行 docx_kit.py assemble，再用 docx_kit.py preview --file "draft/合并投标文件.docx" --pages "1,2,3,5,10" 和 view_image 抽检。',
    '总册使用正规居中封面、真实 Word 目录域和一二三级大纲，设置 refresh_toc: true。抽检无叠字、无表格裁边、无空白废页且大纲完整。公司证照、业绩证明和拟派人员证照写入 evidence.json，横向扫描的竖版证书传 rotate 摆正。严禁手写 python-docx 脚本拼附件。',
    '正式正文、表格和图片下方严禁写入「来源：原件索引」「页码：第X页」「【待填】」「【待补】」「【待签章】」等内部标注或占位提示。缺失项一律留空，统一记入 exceptions。',
    '核验营业执照或资质证书后，将法定代表人、统一社会信用代码、成立日期、注册资本、住所等真实信息回填对应表格，严禁写「以营业执照为准」代替。封面填全项目名称、标段/编号、投标人、日期；主要监理人员情况表和个人简历表必须按已选人员展开填写。',
    '陌生模板和复杂履历用 docx_kit.py inspect 核对原始段落、表格位置，用 volumes[].edits 或 D 类 sections 块数组按人、按项目混排。按招文需要设置目录和 refresh_toc，详见 AGENTS.md 第五节。',
    '可以自由选择检索、目录浏览、脚本批处理、看图和装配的顺序；不要等待外层逐项派工。',
    '本轮原件数据源已锁定。只用 doc_tools.py 访问本轮索引；不可直接访问另一套库或沿用其它数据源的材料编号。',
    layout.supplements?.items.length ? '优先检查 ../inputs/supplements.json，用户为本项目准备了当期临时补件（征信截图、无在建截图、保证金回单等）。先用 doc_tools.py 查验并装入，配不到再查企业库或记缺件。' : '',
    '所有写入成品的原件页必须先通过 doc_tools.py render 真实渲染查看，并在装配方案保留 source_page 和 source_doc_id（临时补件改用 source_supplement）。允许合理冗余并用简短备注提示复核；只有主体错、明确过期失效、严重模糊或类型明显不符才拒收。',
    '完成前在当前目录保存 assembly_plan.json。使用模板与快检工具生成分册、合并 Word 和装配核验清单。确定性检查有问题时可自行修正。',
    '编标只使用确定性快检。',
    resuming ? '这是已有商务标线程的续接。先查看当前输入、已有 assembly_plan.json、原件审计日志和已有产物，再自主决定继续工作。' : '',
    freshness,
    intent,
  ].filter(Boolean).join('\n');
}

async function readState(file) {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    return value?.version === 1 ? value : {version: 1};
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {version: 1};
    throw error;
  }
}

async function createLayout({projectDir, tender, tenderHash, original, formatDocx, formatDocxHash = '', input, registry, templates, indexHealth, signal, generation, memoryFile, kb, supplements, supplementHash}) {
  signal.throwIfAborted();
  if (!Array.isArray(templates) || !templates.length) throw new Error('请先选择商务标分册模板');
  const names = new Set();
  for (const template of templates) {
    safeTemplateName(template.name);
    if (names.has(template.name.toLocaleLowerCase())) throw new Error('商务标分册模板不能重名');
    names.add(template.name.toLocaleLowerCase());
  }
  const templatesHash = hash(templates.map(({name, buffer}) => [name, hash(buffer)]));
  const key = hash([tenderHash, templatesHash, generation]);
  const root = path.join(await fs.realpath(projectDir), 'business_workspace');
  const run = path.join(root, 'runs', key);
  const inputs = path.join(run, 'inputs');
  const copies = path.join(inputs, 'templates');
  const tools = path.join(run, 'tools');
  const work = path.join(run, 'work');
  await Promise.all([fs.mkdir(copies, {recursive: true}), fs.mkdir(tools, {recursive: true}), fs.mkdir(work, {recursive: true})]);
  for (const folder of [root, path.dirname(run), run, inputs, copies, tools, work]) {
    const stat = await fs.lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('商务标工作目录路径异常');
  }
  signal.throwIfAborted();

  const registryData = registrySnapshot(registry);
  const inputData = jsonInput(input);
  const stateFile = path.join(run, 'run-state.json');
  const state = await readState(stateFile);
  const indexStatus = input.retryFrom === 'assemble' && state.indexStatus || hash([
    kb.useRemote ? 'remote' : 'local', kb.useRemote ? kb.baseUrl : kb.localRoot,
    indexHealth.available, indexHealth.sourceMounted, indexHealth.indexRevision,
  ]);
  const environment = {
    docIndexRoot: kb.localRoot,
    kbMode: kb.useRemote ? 'remote' : 'local',
    ...(kb.useRemote ? {kbBaseUrl: kb.proxyUrl} : {}),
    indexAvailable: Boolean(indexHealth?.available),
    sourceDiskMounted: Boolean(indexHealth?.sourceMounted),
    indexStatus,
    indexRevisionKnown: Boolean(indexHealth.indexRevision),
    deadline: input.deadline || '',
    hasFormatDocx: Boolean(formatDocx),
    ...(formatDocx ? {formatDocxName: formatDocx.name} : {}),
    nodeExecutable: process.execPath,
    workspaceRoot: run,
    writableDirectory: work,
    tempDirectory: path.join(work, 'tmp'),
  };
  const snapshots = new Map();
  async function snapshot(file, bytes) {
    await writeSnapshot(file, bytes);
    snapshots.set(file, hash(Buffer.from(bytes)));
  }
  await Promise.all(Object.entries({
    'tender.txt': tender, 'registry.json': JSON.stringify(registryData, null, 2),
    'input.json': JSON.stringify(inputData, null, 2), 'env.json': JSON.stringify(environment, null, 2),
  }).map(([name, bytes]) => snapshot(path.join(inputs, name), bytes)));
  if (original) await snapshot(path.join(inputs, original.name), original.bytes);
  if (formatDocx) await snapshot(path.join(inputs, 'tender-format.docx'), formatDocx.bytes);
  for (const item of supplements.items) {
    signal.throwIfAborted();
    const parts = item.supplement.split('/');
    const name = parts.pop();
    let folder = inputs;
    for (const part of ['supplements', ...parts]) {
      folder = path.join(folder, part);
      await fs.mkdir(folder, {recursive:true});
      if (!(await fs.lstat(folder)).isDirectory()) throw new Error('补件快照目录异常');
    }
    const original = path.join(input.supplementDir, item.supplement);
    const stat = await fs.lstat(original);
    if (!stat.isFile() || stat.size !== item.size) throw new Error('补件已变更，请重新装配');
    const bytes = await fs.readFile(original, {signal});
    if (hash(bytes) !== item.sha256) throw new Error('补件已变更，请重新装配');
    await snapshot(path.join(folder, name), bytes);
  }
  await snapshot(path.join(inputs, 'supplements.json'), JSON.stringify(supplements));
  const memorySnapshot = path.join(inputs, memoryName);
  const memory = await Promise.resolve().then(() => readRegular(memoryFile?.())).catch(() => null);
  if (memory) await snapshot(memorySnapshot, scopedEvidenceMemory(memory, indexStatus));
  else if (await fs.lstat(memorySnapshot).then(stat => stat.isFile() && stat.nlink === 1).catch(() => false)) {
    await fs.chmod(memorySnapshot, 0o644);
    await fs.unlink(memorySnapshot);
  }
  const templateHashes = [];
  for (const template of templates) {
    signal.throwIfAborted();
    const file = path.join(copies, safeTemplateName(template.name));
    await snapshot(file, template.buffer);
    templateHashes.push([template.name, hash(template.buffer)]);
  }

  await fs.mkdir(path.join(work, 'tmp'), {recursive: true});
  await fs.mkdir(path.join(work, 'renders'), {recursive: true});
  const sources = [
    [path.join(__dirname, '../codex/doc_tools.py'), 'doc_tools.py'],
    ...['docx_kit.py', 'bid_check.py'].map(name => [path.join(cliDirectory, name), name]),
    ...pythonModules,
  ];
  const toolHashes = new Map();
  for (const [source, name] of sources) toolHashes.set(name, await ensureReadOnlyFile(source, path.join(tools, name)));
  await ensureReadOnlyFile(guidePath, path.join(work, 'AGENTS.md'));
  const sourcePaths = Object.fromEntries(templates.filter(template => template.path).map(template => [template.name, {
    path: template.path,
    sha256: hash(template.buffer),
  }]));
  const inputHashes = {
    analysis: hash([tenderHash, templatesHash]),
    material: materialKey(registryData, inputData, supplementHash, formatDocxHash),
    assembly: assemblyKey(inputData),
  };
  return {root, run, inputs, copies, tools, work, stateFile, state, indexStatus, tenderHash, original:original?.name,
    hasFormatDocx: Boolean(formatDocx), formatDocxName: formatDocx?.name,
    formatDocxSource: formatDocx ? {path: formatDocx.path, name: formatDocx.name, sha256: formatDocx.sha256} : null,
    templateHashes, sourcePaths, inputHashes, environment, toolHashes, snapshots, supplements,
    planFile: path.join(work, 'assembly_plan.json'), auditFile: path.join(work, 'render-audit.jsonl'),
    stagingRoot: path.join(work, 'staging')};
}

async function verifyToolbox(layout) {
  const entries = await fs.readdir(layout.tools);
  if (entries.length !== layout.toolHashes.size) throw new Error('商务标工具箱出现额外文件，已停止发布');
  const files = [...layout.snapshots, ...[...layout.toolHashes].map(([name, hash]) => [path.join(layout.tools, name), hash])];
  for (const [file, expected] of files) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || hash(await fs.readFile(file)) !== expected) throw new Error('商务标输入或工具箱已变更，已停止发布');
  }
}

async function runCli(layout, scriptName, args, signal, dependencies = {}) {
  signal.throwIfAborted();
  const {python, sitePackages} = resolvePythonRuntime();
  const script = path.join(layout.tools, scriptName);
  const env = {...pythonEnvironment(sitePackages), PYTHONUTF8: '1'};
  const child = spawn(dependencies.python || python, pythonScriptArgs(script, ...args.map(String)), {
    cwd: layout.tools, env, signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = [];
  const stderr = [];
  let outBytes = 0;
  let errBytes = 0;
  let pending = '';
  const output = await new Promise((resolve, reject) => {
    // Large audited image sets and native pagination can exceed three minutes.
    const timer = ['assemble', 'merge'].includes(args[0]) ? undefined : setTimeout(() => child.kill(), 180_000);
    const finish = (error, value) => {
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on('data', chunk => {
      outBytes += chunk.length;
      if (outBytes > 64 * 1024 ** 2) return child.kill();
      stdout.push(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      errBytes += Buffer.byteLength(chunk);
      if (errBytes > 4 * 1024 ** 2) return child.kill();
      stderr.push(chunk);
      const lines = (pending + chunk).split(/\r?\n/u);
      pending = lines.pop();
      for (const line of lines) if (/^原位装配 \d+\/\d+ · /u.test(line)) dependencies.progress?.(line);
    });
    child.once('error', error => finish(signal.aborted ? signal.reason : error.code === 'ENOENT'
      ? new Error('找不到商务标 Python，请配置 YIBIAO_PYTHON 并安装 requirements-studio.txt 中的依赖。', {cause: error})
      : error));
    child.once('close', (code, stoppedBy) => {
      if (signal.aborted) return finish(signal.reason);
      if (code !== 0) {
        const detail = stderr.join('').trim().split(/\r?\n/u).at(-1);
        return finish(new Error(`${scriptName} 执行失败${detail ? `：${detail.slice(0, 650)}` : `（退出码 ${code ?? stoppedBy}）`}`));
      }
      if (pending && /^原位装配 \d+\/\d+ · /u.test(pending)) dependencies.progress?.(pending);
      finish(null, Buffer.concat(stdout).toString('utf8'));
    });
  });
  signal.throwIfAborted();
  try { return JSON.parse(output); }
  catch (error) {
    const tail = stderr.join('').trim().split(/\r?\n/u).at(-1)?.slice(0, 220);
    throw new Error(`${scriptName} 未返回有效 JSON${tail ? `：${tail}` : ''}`, {cause: error});
  }
}

async function hasFile(file) {
  return fs.access(file).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error));
}

function localReassemblyAllowed(state, layout, retryFrom) {
  if (retryFrom === 'assemble') return state.agentComplete === true && state.inputHashes?.analysis === layout.inputHashes.analysis
    && state.inputHashes?.material === layout.inputHashes.material;
  return retryFrom === 'smart' && state.inputHashes?.analysis === layout.inputHashes.analysis
    && state.inputHashes?.material === layout.inputHashes.material
    && state.agentComplete === true;
}

async function renderAudit(layout) {
  const rows = await fs.readFile(layout.auditFile, 'utf8').catch(error => error.code === 'ENOENT' ? '' : Promise.reject(error));
  return new Set(rows.split(/\r?\n/u).filter(Boolean).flatMap(line => {
    try {
      const value = JSON.parse(line);
      if (!Number.isSafeInteger(value.page)) return [];
      if (typeof value.source_supplement === 'string' && value.doc_id === undefined) {
        return [JSON.stringify([value.source_supplement, value.page])];
      }
      return Number.isSafeInteger(value.doc_id) ? [JSON.stringify([value.doc_id, value.page])] : [];
    } catch { return []; }
  }));
}

async function readPlan(layout) {
  let plan;
  try { plan = JSON.parse(await fs.readFile(layout.planFile, 'utf8')); }
  catch (error) { throw new Error('商务标 Agent 未保存有效 assembly_plan.json。', {cause: error}); }
  const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const masterMode = plan?.master?.mode;
  if (layout.original === 'tender.pdf' && !layout.hasFormatDocx && masterMode !== 'tender') {
    throw new Error('纯 PDF 招文须使用 master.mode="tender" 按 blocks 生成总册。');
  }
  const independentMaster = masterMode === 'tender' || masterMode === 'ooxml';
  const tenderMode = !independentMaster && plan?.format_mode === 'tender';
  const volumesOk = independentMaster
    ? (plan?.volumes == null || Array.isArray(plan.volumes))
    : (Array.isArray(plan?.volumes) && plan.volumes.length > 0);
  const optionalObj = value => value == null || isPlainObject(value);
  if (plan?.version !== 1 || !volumesOk ||
      !optionalObj(plan.fields) || !optionalObj(plan.tables) ||
      !optionalObj(plan.sections) || !optionalObj(plan.images) ||
      (!tenderMode && !independentMaster && (!isPlainObject(plan.fields) || !isPlainObject(plan.tables)))) {
    throw new Error('assembly_plan.json 格式不完整，成品未发布。');
  }
  if (plan.master != null) {
    if (!['merge', 'tender', 'ooxml'].includes(masterMode)) {
      throw new Error('总册方案无效，master.mode 须为 merge、tender 或 ooxml。');
    }
    if (masterMode === 'tender' && (!Array.isArray(plan.master.blocks) || !plan.master.blocks.length)) {
      throw new Error('总册方案无效，按招文编排时须提供非空 blocks。');
    }
    if (masterMode === 'ooxml' && (typeof plan.master.file !== 'string' || !plan.master.file.trim())) {
      throw new Error('总册方案无效，ooxml 模式须提供非空 file 路径。');
    }
  }
  return plan;
}

async function validateSources(layout, checklist) {
  const audit = await renderAudit(layout);
  const sources = Array.isArray(checklist.sources) ? checklist.sources : [];
  for (const source of sources) {
    const {source_doc_id:id, source_supplement:file, source_page:page} = source;
    const valid = file === undefined ? Number.isSafeInteger(id) && id > 0 :
      id === undefined && layout.supplements.items.some(item => item.supplement === file);
    if (!valid || !Number.isSafeInteger(page) || page < 1 || !audit.has(JSON.stringify([file ?? id, page]))) {
      throw new Error(`原件溯源核验失败：${source.label || source.slotId || '未命名槽位'} 缺少真实 render 记录。`);
    }
  }
  return sources;
}

async function executeAssembly(layout, signal, dependencies, onProgress, plan) {
  await verifyToolbox(layout);
  const staging = path.join(layout.stagingRoot, randomUUID().slice(0, 8));
  const workStat = await fs.lstat(layout.work);
  if (!workStat.isDirectory() || workStat.isSymbolicLink()) throw new Error('商务标工作目录已变更');
  await fs.mkdir(layout.stagingRoot, {recursive: true});
  const stagingStat = await fs.lstat(layout.stagingRoot);
  if (!stagingStat.isDirectory() || stagingStat.isSymbolicLink()) throw new Error('商务标暂存目录已变更');
  await fs.mkdir(staging);
  const masterMode = plan.master?.mode;
  const independentMaster = masterMode === 'tender' || masterMode === 'ooxml';
  onProgress(masterMode === 'ooxml' ? '正在装配固定分册并交付 OOXML 总册'
    : masterMode === 'tender' ? '正在装配固定分册并按招文编排总册'
    : '正在按方案原位装配 Word');
  const run = dependencies.runCli || runCli;
  await run(layout, 'docx_kit.py', ['assemble', '--output-dir', staging], signal, {...dependencies, progress: onProgress});
  onProgress(independentMaster ? '正在核验总册版面' : '正在合并商务标分册');
  await run(layout, 'docx_kit.py', ['merge', '--finalize', '--output-dir', staging], signal, dependencies);
  onProgress('正在执行编标快检');
  await run(layout, 'bid_check.py', ['check', '--directory', staging], signal, dependencies);
  const checklist = JSON.parse(await fs.readFile(path.join(staging, '装配核验清单.json'), 'utf8'));
  const names = !independentMaster && plan.format_mode === 'tender' ? plan.volumes.map(row => row.template)
    : layout.templateHashes.map(([name]) => name);
  names.forEach(safeTemplateName);
  const expected = new Set(names);
  if (independentMaster || expected.size > 1) expected.add('合并投标文件.docx');
  const {files} = checklist;
  if ((independentMaster && checklist.master_mode !== masterMode) ||
      !Array.isArray(files) || files.length !== expected.size || new Set(files).size !== expected.size ||
      !files.every(name => expected.has(name))) throw new Error('装配清单缺少分册或合并成品');
  for (const name of files) {
    if (!(await fs.lstat(path.join(staging, name))).isFile()) throw new Error(`装配成品缺失：${name}`);
  }
  const sources = await validateSources(layout, checklist);
  return {staging, files, checklist, sources};
}

async function publishAssembly(ctx, assembled, dependencies) {
  const {projectDir, registry, input, signal, onProgress} = ctx;
  signal.throwIfAborted();
  const exportRoot = path.join(projectDir, 'business_exports');
  await fs.mkdir(exportRoot, {recursive: true});
  const temporary = await fs.mkdtemp(path.join(exportRoot, '.business-publish-'));
  const folder = path.join(exportRoot, `${new Date().toISOString().slice(0, 10)}-${randomUUID()}`);
  const result = {
    folder,
    files: assembled.files.map(name => path.join(folder, name)),
    ...(assembled.checklist.master_mode && { master_mode: assembled.checklist.master_mode }),
    sources: assembled.sources,
    layout: assembled.checklist.layout,
    exceptions: assembled.checklist.exceptions,
    people: assembled.checklist.people,
    companyId: registry.id,
    companyName: assembled.checklist.companyName || registry.name,
    fields: input.fields || {},
    quote: input.quote || [],
    deadline: input.deadline || '',
  };
  try {
    for (const name of assembled.files) {
      signal.throwIfAborted();
      await fs.copyFile(path.join(assembled.staging, name), path.join(temporary, name), constants.COPYFILE_EXCL);
    }
    await fs.writeFile(path.join(temporary, '装配核验清单.json'), JSON.stringify(result, null, 2), {flag: 'wx', signal});
  } catch (error) {
    await fs.rm(temporary, {recursive: true, force: true}).catch(() => {});
    throw error;
  }
  onProgress?.('商务标文件已生成，正在发布');
  await (dependencies.publishExport || publishExport)(temporary, folder, signal);
  void fs.rm(assembled.staging, {recursive: true, force: true}).catch(() => {});
  return result;
}

async function verifyOriginalTemplates(layout) {
  for (const [name, source] of Object.entries(layout.sourcePaths)) {
    const current = await fs.readFile(source.path).catch(error => {
      throw new Error(`原始模板「${name}」已无法读取；沙箱保留，成品未发布。`, {cause: error});
    });
    if (hash(current) !== source.sha256) throw new Error(`原始模板「${name}」在装配期间发生变化；沙箱保留，成品未发布。`);
  }
  if (layout.formatDocxSource) {
    const {name, path: sourcePath, sha256} = layout.formatDocxSource;
    const current = await fs.readFile(sourcePath).catch(error => {
      throw new Error(`招文格式 Word「${name}」已无法读取；沙箱保留，成品未发布。`, {cause: error});
    });
    if (hash(current) !== sha256) throw new Error(`招文格式 Word「${name}」在装配期间发生变化；沙箱保留，成品未发布。`);
  }
}

async function runCodexBusiness(ctx, dependencies = {}) {
  const {input, templates, registry, projectDir, signal} = ctx;
  const emit = ({text, kind, message = text}) => ctx.onProgress?.(message, {time: Date.now(), kind, text});
  const onProgress = text => emit(volumeActivity(text) ?? {kind: 'status', text});
  signal.throwIfAborted();
  if (!projectDir || !input?.companyId || input.companyId !== registry?.id) throw new Error('商务标项目或公司台账不匹配');
  if (typeof input.tender !== 'string' || !input.tender.trim()) throw new Error('缺少招标正文');
  if (!Array.isArray(templates) || !templates.length) throw new Error('请先选择商务标分册模板');
  const retryFrom = input.retryFrom || 'smart';
  if (!['smart', 'assemble', 'evidence', 'selection', 'slots'].includes(retryFrom)) throw new Error('商务标重试起点无效');

  onProgress('正在准备隔离的商务标工作沙箱');
  let indexHealth = {available: false, sourceMounted: false};
  try { if (retryFrom !== 'assemble') indexHealth = await ctx.index?.health?.({signal}) || indexHealth; }
  catch (error) { signal.throwIfAborted(); indexHealth.message = error.message; }
  const config = ctx.codexConfig || ctx.config;
  const kbConfig = ctx.config?.enterprise_kb ?? config?.enterprise_kb;
  const localRoot = kbConfig?.local_root || process.env.DOC_INDEX_ROOT || 'D:/doc-index';
  const useRemote = indexHealth.activeMode === 'remote' && Boolean(kbConfig?.base_url);
  const run = ({proxyUrl} = {}) => runBusinessWithIndex(ctx, dependencies, {retryFrom, emit, onProgress, indexHealth, config,
    kb: {useRemote, proxyUrl, baseUrl: kbConfig?.base_url, localRoot}});
  return useRemote ? withKbProxy(kbConfig, run) : run();
}

async function runBusinessWithIndex(ctx, dependencies, {retryFrom, emit, onProgress, indexHealth, config, kb}) {
  const {input, templates, registry, projectDir, signal} = ctx;
  const checkpoint = readCheckpoint(projectDir);
  const source = ctx.tenderSource;
  let original;
  if (typeof source === 'string' && /^[a-f0-9]{64}\.(pdf|docx)$/.test(source)) {
    const bytes = await readRegular(path.join(projectDir, 'tender-' + source), Number.MAX_SAFE_INTEGER).catch(() => null);
    if (bytes && hash(bytes) === source.slice(0,64)) original = {name:'tender' + path.extname(source),bytes};
    else onProgress('招文原版不可用，继续使用已保存的招标正文。');
  }
  let formatDocx;
  let formatDocxHash = '';
  if (input.formatDocx) {
    if (typeof input.formatDocx !== 'string' || !path.isAbsolute(input.formatDocx)) {
      throw new Error('招文格式 Word 路径无效');
    }
    const formatName = path.basename(input.formatDocx);
    if (!/\.docx$/iu.test(formatName) || formatName.startsWith('~$')) {
      throw new Error('招文格式 Word 必须为有效的 .docx 文件');
    }
    const bytes = await readRegular(input.formatDocx, Number.MAX_SAFE_INTEGER).catch(error => {
      throw new Error(`无法读取招文格式 Word「${formatName}」，请重新选择`, {cause: error});
    });
    if (!bytes) throw new Error(`无法读取招文格式 Word「${formatName}」，请重新选择`);
    formatDocxHash = hash(bytes);
    formatDocx = {path: input.formatDocx, name: formatName, bytes, sha256: formatDocxHash};
  }
  const tenderHash = hash(original ? [input.tender, source] : input.tender);
  const templatesHash = hash(templates.map(({name, buffer}) => [name, hash(buffer)]));
  // Rebuild former PDF-only runs under the ordered, declarative plan format.
  const purePdf = original?.name === 'tender.pdf' && !formatDocx;
  const analysis = hash([tenderHash, templatesHash, ...(purePdf ? ['pdf-tender-blocks-v2'] : [])]);
  const active = checkpoint.stages.codex;
  const supplements = await scanSupplements(input.supplementDir, projectDir, signal);
  const supplementHash = hash(supplements);
  let generation = randomUUID();
  if (retryFrom !== 'slots' && active?.key === analysis) {
    let company = active.companyId;
    if (!company) {
      const legacyKey = hash([tenderHash, templatesHash, active.generation]);
      const legacyRegistry = path.join(projectDir, 'business_workspace', 'runs', legacyKey, 'inputs', 'registry.json');
      company = await readRegular(legacyRegistry).then(bytes => bytes && JSON.parse(bytes).id).catch(() => null);
    }
    if (company === registry.id &&
        (active.supplementHash ?? hash({items:[]})) === supplementHash &&
        (active.formatDocxHash ?? '') === formatDocxHash) generation = active.generation;
  }
  const layout = await createLayout({projectDir, tender: input.tender, tenderHash, original, formatDocx, formatDocxHash, input, registry, templates,
    generation, indexHealth, signal, memoryFile: ctx.evidenceMemoryFile, kb, supplements, supplementHash});
  const {state, indexStatus} = layout;
  const previousHashes = state.inputHashes;
  const indexChanged = Boolean(state.indexStatus && state.indexStatus !== indexStatus);
  const materialChanged = Boolean(previousHashes?.material && previousHashes.material !== layout.inputHashes.material)
    || indexChanged;
  let verifiedPlanHash;
  const planHash = async () => hash(await fs.readFile(layout.planFile));
  const save = () => atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
  const markCheckpoint = ready => {
    checkpoint.stages.codex = {key: analysis, generation, ready, companyId: registry.id, supplementHash, formatDocxHash};
    writeCheckpoint(projectDir, checkpoint);
  };
  const publish = async (plan) => {
    plan ??= await readPlan(layout);
    state.inputHashes = layout.inputHashes;
    state.planHash = verifiedPlanHash = await planHash();
    state.agentComplete = true;
    state.status = 'agent-complete';
    markCheckpoint(true);
    await save();
    const assembled = await executeAssembly(layout, signal, dependencies, onProgress, plan);
    await verifyOriginalTemplates(layout);
    const result = await publishAssembly({...ctx, onProgress}, assembled, dependencies);
    state.status = 'published';
    state.lastExport = result.folder;
    state.lastAssembly = layout.inputHashes.assembly;
    await save();
    onProgress('商务标装配完成');
    return result;
  };
  if (await hasFile(layout.planFile) && localReassemblyAllowed(state, layout, retryFrom)
      && (retryFrom === 'assemble' || !state.indexStatus || state.indexStatus === indexStatus)
      && state.planHash === await planHash()) {
    ctx.steerer?.pause(); // Reusing a Word result or local plan does not open an Agent turn.
    const plan = await readPlan(layout);
    const hasEvidenceSpec = plan.master?.mode === 'tender' && plan.master.blocks.some(block => block?.type === 'evidence');
    if (!hasEvidenceSpec && retryFrom === 'smart' && state.status === 'published' && state.lastAssembly === layout.inputHashes.assembly && state.lastExport
        && path.dirname(state.lastExport) === path.join(projectDir, 'business_exports')) {
      const previous = await fs.readFile(path.join(state.lastExport, '装配核验清单.json'), 'utf8')
        .then(JSON.parse).catch(() => null);
      if (previous?.files?.length && (await Promise.all(previous.files.map(hasFile))).every(Boolean)) {
        onProgress('已复用装配好的 Word 分册');
        return previous;
      }
    }
    onProgress('已复用商务标装配方案，直接重新装配 Word');
    return publish(plan);
  }
  if (retryFrom === 'assemble') throw new Error('没有与当前招文、模板及台账匹配的装配方案，无法仅重新装配。');

  if (!config?.base_url || !hasModelKey(config) || !config.model_name) throw new Error('请在设置中配置主模型。');
  const resources = ctx.resources || process.env.KUNLUN_DEV_RESOURCES || (__dirname.includes('app.asar') && process.resourcesPath)
    || path.resolve(__dirname, '../../../resources');
  const officecliDir = path.join(resources, 'officecli');
  const configureRuntime = options => {
    // Tools resolve their inputs relative to the copied toolbox.
    options.env.PYTHONDONTWRITEBYTECODE = '1';
    if (!purePdf) options.env.OFFICECLI_RESIDENT_FLUSH = 'each';
    options.env.TEMP = options.env.TMP = path.join(layout.work, 'tmp');
    options.config = {...options.config, sandbox_workspace_write: {
      exclude_tmpdir_env_var: true, exclude_slash_tmp: true, network_access: kb.useRemote,
    }};
    const pathKey = Object.keys(options.env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
    const hostPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1];
    const {python, sitePackages} = resolvePythonRuntime();
    options.env[pathKey] = [!purePdf && officecliDir, path.isAbsolute(python) && path.dirname(python), options.env[pathKey], hostPath]
      .filter(Boolean).join(path.delimiter);
    options.env.YIBIAO_PYTHON = python;
    options.env.PYTHONPATH = pythonEnvironment(sitePackages).PYTHONPATH;
  };
  if (retryFrom === 'evidence' || retryFrom === 'selection' || materialChanged) {
    const resetEvidence = retryFrom === 'evidence' || indexChanged;
    for (const name of ['assembly_plan.json', ...(resetEvidence ? ['render-audit.jsonl', updateName] : [])]) {
      const file = path.join(layout.work, name);
      if (await hasFile(file)) await fs.rename(file, path.join(layout.work, `previous-${randomUUID()}-${name}`));
    }
  }
  // Do not resume a conversation that still contains IDs from a different catalog snapshot.
  if (indexChanged) delete state.threadId;
  state.agentComplete = false;
  state.inputHashes = layout.inputHashes;
  state.indexStatus = indexStatus;
  markCheckpoint(false);
  const previousThreadId = state.threadId;
  const threadOptions = {
    workingDirectory: layout.work,
    skipGitRepoCheck: true,
    model: config.model_name,
    sandboxMode: 'workspace-write',
    approvalPolicy: 'never',
    networkAccessEnabled: kb.useRemote,
    webSearchMode: 'disabled',
  };
  const prompt = codexPrompt(layout, {resuming: Boolean(previousThreadId), retryFrom, materialChanged});
  state.status = 'running';
  state.startedAt ||= new Date().toISOString();
  await atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
  let turnCompleted;
  let lastProgress;
  let renders = 0;
  const completedItems = new Set();
  const onEvent = async event => {
      signal.throwIfAborted();
      if (event.type === 'codex.steered') {
        // Codex item IDs are local to a subprocess/turn.
        completedItems.clear();
        emit({ kind: 'status', text: '已追加指令：' + event.message.replace(/\s+/gu, ' ').slice(0, 150) });
        return;
      }
      const entries = businessActivity(event, renders);
      if (entries.length && event.type === 'item.completed' && event.item?.id) {
        if (completedItems.has(event.item.id)) return;
        completedItems.add(event.item.id);
      }
      for (const entry of entries) {
        if (entry.rendered) renders++;
        if (entry.text === lastProgress && entry.kind !== 'action') continue;
        lastProgress = entry.text;
        emit(entry);
      }
  };
  try {
    try {
      await verifyToolbox(layout);
      ({ completed: turnCompleted } = await runCodexTurn({ workspace: layout.work, runtimeDir: layout.run,
        resources, config, prompt, signal, steerer: ctx.steerer, threadId: previousThreadId, threadOptions, configureRuntime,
        steerContext: '最终仍须保存 assembly_plan.json 并遵守原件高清核验、溯源与异常登记规则。',
        idleTimeoutMs: dependencies.idleTimeout || businessIdleTimeout, onEvent,
        onThreadStarted: async id => {
          state.threadId = id;
          await atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
        },
      }, dependencies));
    } catch (error) {
      state.status = signal.aborted ? 'interrupted' : 'needs-resume';
      state.inputHashes = layout.inputHashes;
      state.lastError = String(error.message || error).slice(0, 500);
      await atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
      if (error.code === 'REVIEW_SDK_IDLE') {
        throw new Error('商务标 Agent 连续 5 分钟未收到执行事件；工作沙箱与线程已保留，可继续续跑。', {cause: error});
      }
      throw error;
    }
    signal.throwIfAborted();
    if (!turnCompleted) {
      state.status = 'needs-resume';
      await atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
      throw new Error('商务标 Agent 未正常结束；线程与工作沙箱已保留，可继续续跑。');
    }
    if (!(await hasFile(layout.planFile))) {
      state.status = 'needs-resume';
      state.agentComplete = false;
      await atomicWrite(layout.stateFile, JSON.stringify(state, null, 2));
      throw new Error('商务标 Agent 尚未保存 assembly_plan.json；工作沙箱已保留，可继续续跑。');
    }
    state.status = 'agent-complete';
    return await publish();
  } finally {
    await persistEvidenceMemory(ctx.evidenceMemoryFile, layout, {indexStatus, expectedPlanHash: verifiedPlanHash,
      canRememberMissing: Boolean(indexHealth.available && indexHealth.sourceMounted && indexHealth.indexRevision)})
      .catch(() => {}); // Never mask the run's result or cancellation with an optional memory failure.
  }
}

module.exports = {runCodexBusiness, codexPrompt, hash, runCli};
