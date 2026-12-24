const {constants} = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {dialog, shell} = require('electron');
const {registerGuarded} = require('./ipcGuard.cjs');
const {createStudioStore} = require('../services/studioStore.cjs');
const {createRegistryStore} = require('../services/registryStore.cjs');
const {rememberTemplates, checkpointInfo} = require('../services/business/businessCheckpoint.cjs');

const retryStarts = new Set(['smart', 'assemble', 'evidence', 'selection', 'slots']);

async function loadTemplate(file, signal) {
  try {
    const buffer = await fs.readFile(file.path, {signal});
    return {name:file.name, path:file.path, buffer};
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`无法读取分册「${file.name}」，请重新选择分册模板`, {cause:error});
  }
}

function templateMetadata(templates) {
  return templates.map(({name,path,buffer}) => ({
    name, path, sha256:createHash('sha256').update(buffer).digest('hex'),
  }));
}

function registerStudioIpc(services) {
  const history = require('../services/technical/historyReader.cjs').createHistoryReader(services.app);
  registerGuarded('history:list',()=>history.list());
  registerGuarded('history:read',(_,id,kind)=>history.read(id,kind));
  const studio = createStudioStore({getProject:id=>services.projectStore.getProject(id), getProjectDir:id=>services.projectStore.getProjectDir(id)});
  const bundles = new WeakMap();
  const supplementDirs = new WeakMap();
  const formatDocxPaths = new WeakMap();
  const running = new Map();
  const technicalTasks = new Map();
  function publishBundle(sender, id, files) {
    const byProject = bundles.get(sender) ?? new Map();
    bundles.set(sender, byProject);
    const current = byProject.get(id);
    const token = current && files.length === current.files.length &&
      files.every((file,i) => file.path === current.files[i].path) ? current.token : randomUUID();
    byProject.set(id,{token,files});
    return {token,names:files.map(file=>file.name)};
  }
  require('./technicalIpc.cjs').registerTechnicalIpc(services,studio,technicalTasks);
  services.isStudioProjectRunning = id => running.has(id) || technicalTasks.has(id);
  registerGuarded('studio:runningStatus', () => ({ business:[...running.keys()], technical:[...technicalTasks.keys()] }));
  const pendingTenders = new WeakMap();
  services.importStoredTender = async ({sender}, id, filePath) => {
    let original;
    const tender = await require('../services/business/importTender.cjs').importTender(services.app, async file => {
      if (!/\.(pdf|docx)$/i.test(file)) return;
      const stat = await fs.stat(file);
      original = {file, size:stat.size, mtime:stat.mtimeMs};
    }, filePath);
    if (!tender || !original) return tender;
    const token = randomUUID();
    const pending = pendingTenders.get(sender) ?? new Map();
    pending.set(id,{...original, token, text:tender.text});
    pendingTenders.set(sender,pending);
    return {...tender, importToken:token};
  };
  registerGuarded('studio:importTender', services.importStoredTender);
  function fieldTemplates() {
    return require('../services/business/fieldTemplateStore.cjs').createFieldTemplateStore(createRegistryStore(services.app));
  }
  registerGuarded('business:loadFieldTemplates', (_,id) => fieldTemplates().load(id));
  registerGuarded('business:saveFieldTemplates', (_,id,items,revision) => fieldTemplates().save(id,items,revision));
  registerGuarded('business:extractFieldTemplates', async (_,id) => {
    const company = createRegistryStore(services.app).load(id);
    const choice = await dialog.showOpenDialog({title:'从历史标书提取企业资料', properties:['openFile'],
      filters:[{name:'Word 文档',extensions:['docx']}]});
    if (choice.canceled || !choice.filePaths.length) return null;
    const file = choice.filePaths[0];
    if (!/\.docx$/i.test(file)) throw new Error('请选择 .docx 文件');
    const {runPython} = require('../services/business/pythonBridge.cjs');
    const result = await runPython(path.join(__dirname,'../services/business/extractCompanyFields.py'),
      {path:file,company:company.name});
    if (!result.candidates.length) throw new Error(result.mismatch ? '表中公司名称与所选公司不一致，请核对投标公司。' : '未找到企业基本情况表，可手工新建模板。');
    return result.candidates;
  });
  registerGuarded('business:cancel', ({sender},id) => {
    const task = running.get(id);
    if (!task || task.sender !== sender || task.controller.signal.aborted) return false;
    task.controller.abort();
    return true;
  });
  registerGuarded('business:steer', ({sender}, id, message) => {
    const task = running.get(id);
    if (!task || task.sender !== sender || task.controller.signal.aborted) return false;
    return task.steerer?.steer(message) ?? false;
  });
  registerGuarded('studio:load', (_,id) => studio.load(id));
  registerGuarded('studio:save', async ({sender},id,patch,revision) => {
    const checkRunning = () => {
      if (running.has(id) || technicalTasks.has(id)) throw new Error('本项目正在运行，请在任务完成后更换招文');
    };
    checkRunning();
    const draft = patch?.tender;
    const current = studio.load(id).tender;
    let source = current.text === draft?.text ? current.source : undefined;
    const imports = pendingTenders.get(sender);
    const pendingId = imports?.get(id)?.token === draft?.importToken ? id : undefined;
    const pending = imports?.get(pendingId);
    if (pending && pending.token === draft?.importToken && pending.text === draft.text) {
      // Only a main-process file picker may supply a path. A pasted or edited tender uses text alone.
      const bytes = await fs.readFile(pending.file);
      const stat = await fs.stat(pending.file);
      if (bytes.length !== pending.size || stat.mtimeMs !== pending.mtime) throw new Error('招文原件已变化，请重新导入');
      source = createHash('sha256').update(bytes).digest('hex') + path.extname(pending.file).toLowerCase();
      const target = path.join(studio.directory(id), 'tender-' + source);
      try { await fs.writeFile(target,bytes,{flag:'wx',mode:0o444}); }
      catch (error) {
        if (error.code !== 'EEXIST' || !(await fs.lstat(target)).isFile() || !(await fs.readFile(target)).equals(bytes)) throw error;
      }
    }
    checkRunning();
    const saved = studio.update(id,{tender:draft && {name:draft.name,text:draft.text,source}},revision);
    if (pending && imports.get(pendingId) === pending && pending.token === draft?.importToken) imports.delete(pendingId);
    return saved;
  });
  registerGuarded('business:restoreTemplates', async ({sender},id) => {
    const directory = studio.directory(id);
    const {stages,templates} = checkpointInfo(directory);
    const missing = await Promise.all(templates.map(async file => {
      const stat = await fs.stat(file.path).catch(() => null);
      return stat?.isFile() ? null : file.name;
    }));
    const missingNames = missing.filter(Boolean);
    // A second window may have changed the selection while the filesystem was checked.
    if (JSON.stringify(checkpointInfo(directory).templates) !== JSON.stringify(templates)) {
      return {bundle:null,stages:[],missingNames:[]};
    }
    const bundle = templates.length && !missingNames.length ? publishBundle(sender,id,templates) : null;
    return {bundle,stages,missingNames};
  });
  registerGuarded('business:chooseSupplementDir', async ({sender}) => {
    const {canceled, filePaths} = await dialog.showOpenDialog({
      title: '选择本项目临时补件目录', properties: ['openDirectory'],
    });
    if (canceled || !filePaths.length) return {canceled:true, path:''};
    const selected = supplementDirs.get(sender) ?? new Set();
    selected.add(filePaths[0]);
    supplementDirs.set(sender, selected);
    return {canceled:false, path:filePaths[0]};
  });
  registerGuarded('business:chooseFormatDocx', async ({sender}) => {
    const {canceled, filePaths} = await dialog.showOpenDialog({
      title: '选择招文格式 Word（选填）', properties: ['openFile'],
      filters: [{name: 'Word 文档', extensions: ['docx']}],
    });
    if (canceled || !filePaths.length) return {canceled:true, path:'', name:''};
    const file = filePaths[0];
    const name = path.basename(file);
    if (!name.toLowerCase().endsWith('.docx') || name.startsWith('~$')) {
      throw new Error('请选择有效的 .docx 格式文件');
    }
    const selected = formatDocxPaths.get(sender) ?? new Set();
    selected.add(file);
    formatDocxPaths.set(sender, selected);
    return {canceled:false, path:file, name};
  });
  registerGuarded('business:chooseTemplates', async ({sender},id) => {
    if (running.has(id)) throw new Error('请在装配完成后更换分册');
    const directory = studio.directory(id);
    const {revisions} = studio.load(id);
    const {canceled,filePaths} = await dialog.showOpenDialog({title:'选择一个或多个商务标分册',properties:['openFile','multiSelections'], filters:[{name:'Word 模板',extensions:['docx']}]});
    if (canceled || !filePaths.length) return null;
    const paths = filePaths.sort((a,b)=>path.basename(a).localeCompare(path.basename(b),'zh-CN',{numeric:true}));
    const names = paths.map(p=>path.basename(p));
    if (names.some(n=>!n.toLowerCase().endsWith('.docx') || n.startsWith('~$')) || new Set(names.map(n=>n.toLowerCase())).size !== names.length) throw new Error('只可选择不重名的 DOCX 分册');
    const selected = await Promise.all(paths.map((path,i)=>loadTemplate({path,name:names[i]})));
    if (running.has(id) || studio.load(id).revisions.tender !== revisions.tender) throw new Error('项目状态已变化，请重新选择分册');
    const files = templateMetadata(selected);
    rememberTemplates(directory,files);
    return publishBundle(sender,id,files);
  });
  registerGuarded('business:openFolder', async (_,id) => {
    const folder = studio.load(id).business?.folder;
    if (!folder || path.dirname(folder) !== path.join(studio.directory(id),'business_exports')) throw new Error('暂无导出目录');
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
  });
  registerGuarded('business:run', async ({sender},input) => {
    const id = input?.projectId;
    const bundle = bundles.get(sender)?.get(id);
    if (!bundle || bundle.token !== input.templates) throw new Error('请重新选择商务标分册');
    const retryFrom = input.retryFrom ?? 'smart';
    if (!retryStarts.has(retryFrom)) throw new Error('无效的重试起点');
    if (running.has(id)) throw new Error('本项目正在装配');
    const state = studio.load(id);
    if (!input.tender?.trim() || state.tender.text !== input.tender) throw new Error('招文已变化，请刷新项目');
    if (input.supplementDir && input.supplementDir !== state.business?.supplementDir &&
        !supplementDirs.get(sender)?.has(input.supplementDir)) throw new Error('请重新选择本项目临时补件目录');
    if (input.formatDocx) {
      if (typeof input.formatDocx !== 'string' ||
          (input.formatDocx !== state.business?.formatDocx && !formatDocxPaths.get(sender)?.has(input.formatDocx))) {
        throw new Error('请重新选择招文格式 Word');
      }
      const formatName = path.basename(input.formatDocx);
      if (!formatName.toLowerCase().endsWith('.docx') || formatName.startsWith('~$')) {
        throw new Error('招文格式 Word 必须为有效的 .docx 文件');
      }
      const formatStat = await fs.stat(input.formatDocx).catch(() => null);
      if (!formatStat?.isFile()) throw new Error('招文格式 Word 不存在或无法读取，请重新选择');
      await fs.access(input.formatDocx, constants.R_OK).catch(() => {
        throw new Error('招文格式 Word 不存在或无法读取，请重新选择');
      });
    }
    const registries = createRegistryStore(services.app);
    const registry = registries.load(input.companyId);
    const controller = new AbortController();
    const steerer = retryFrom === 'assemble' ? undefined : require('../services/codex/codexRunner.cjs').createCodexSteerer();
    const stop = () => controller.abort();
    sender.once('destroyed',stop);
    running.set(id,{controller,sender,steerer});
    try {
      const directory = studio.directory(id);
      const remembered = checkpointInfo(directory).templates;
      if (remembered.length !== bundle.files.length || remembered.some((file,i) => file.path !== bundle.files[i].path)) {
        throw new Error('分册选择已变化，请重新打开商务标工作台');
      }
      const templates = [];
      for (const file of bundle.files) {
        templates.push(await loadTemplate(file, controller.signal));
      }
      controller.signal.throwIfAborted();
      const {runCodexBusiness} = require('../services/business/codexBusinessRunner.cjs');
      const result = await runCodexBusiness({input:{...input,retryFrom}, tenderSource:state.tender.source, templates, registry, projectDir:directory,
        steerer,
        evidenceMemoryFile: () => registries.evidenceMemoryPath(registry.id),
        signal:controller.signal, config:retryFrom === 'assemble' ? undefined : services.configStore.load(), index:services.docIndexService, onProgress:(message,entry)=>{
          if (!sender.isDestroyed()) sender.send('business:progress',{projectId:id,message:String(message),...(entry ? {entry} : {})});
        }});
      const business = {...result, supplementDir:input.supplementDir || undefined, formatDocx:input.formatDocx || undefined};
      studio.update(id,{business},state.revisions);
      return business;
    } finally { steerer?.close(); running.delete(id); sender.removeListener('destroyed',stop); }
  });
}
module.exports = {registerStudioIpc};
