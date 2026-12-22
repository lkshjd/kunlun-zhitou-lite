const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { readCheckpoint, writeCheckpoint } = require('../electron/services/business/businessCheckpoint.cjs');

const ipcFile = require.resolve('../electron/ipc/studioIpc.cjs');
const realRequire = createRequire(ipcFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function setup(t, realRegistry = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kunlun-business-ipc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = id => path.join(root, id);
  for (const id of ['a', 'b']) fs.mkdirSync(directory(id));
  const selected = path.join(root, '03-分册.docx');
  fs.writeFileSync(selected, 'first template');
  const calls = [];
  const sent = [];
  let choice = { filePaths: [selected], canceled: false };
  let finishRun;
  const services = {
    app: {getPath: () => root},
    projectStore: { getProject: id => ['a', 'b'].includes(id), getProjectDir: directory },
    configStore: { load: () => ({}) },
  };

  function open() {
    const handlers = new Map();
    const module = { exports: {} };
    const replacements = {
      electron: { dialog: { showOpenDialog: async () => choice } },
      './ipcGuard.cjs': { registerGuarded: (channel, handler) => handlers.set(channel, handler) },
      './technicalIpc.cjs': { registerTechnicalIpc() {} },
      '../services/business/importTender.cjs': { importTender: async (_,onSelected) => {
        await onSelected(selected);
        return {name:path.basename(selected),text:'导入正文'};
      }},
      '../services/technical/historyReader.cjs': { createHistoryReader: () => ({}) },
      '../services/registryStore.cjs': realRegistry ? undefined : { createRegistryStore: () => ({ load: () => ({}) }) },
      '../services/business/codexBusinessRunner.cjs': { runCodexBusiness: async ctx => {
        calls.push(ctx);
        ctx.onProgress('旧进度');
        ctx.onProgress('查索引：刘汪洋', {time: 42, kind: 'action', text: '查索引：刘汪洋'});
        await finishRun;
        ctx.signal.throwIfAborted();
        return { files: [] };
      } },
    };
    const register = vm.runInThisContext(`(function(require, module, __dirname) {
${fs.readFileSync(ipcFile, 'utf8')}
})`, { filename: ipcFile });
    register(specifier => replacements[specifier] ?? realRequire(specifier), module, path.dirname(ipcFile));
    module.exports.registerStudioIpc(services);
    const sender = new EventEmitter();
    sender.isDestroyed = () => false;
    sender.send = (...args) => sent.push(args);
    const invoke = async (channel, ...args) => handlers.get(channel)({ sender }, ...args);
    invoke.from = async (other, channel, ...args) => handlers.get(channel)({ sender: other }, ...args);
    return invoke;
  }
  const ipc = open();
  return {
    selected, calls, sent, directory, open, ipc, app:services.app,
    cancelPicker: () => { choice = { canceled: true, filePaths: [] }; },
    setPicker: promise => { choice = promise; },
    blockRun: promise => { finishRun = promise; },
  };
}

test('template selection persists its SHA-256 and restores a project-bound token after restart', async t => {
  const { selected, directory, open, ipc, cancelPicker } = setup(t);
  assert.deepEqual(await ipc('business:restoreTemplates', 'a'), { bundle: null, stages: [], missingNames: [] });
  const chosen = await ipc('business:chooseTemplates', 'a');
  const name = path.basename(selected);
  assert.deepEqual(readCheckpoint(directory('a')).templates, [{ name, path: selected, sha256: digest('first template') }]);
  cancelPicker();
  assert.equal(await ipc('business:chooseTemplates', 'a'), null);

  const restarted = open();
  const restored = await restarted('business:restoreTemplates', 'a');
  assert.deepEqual(restored.bundle.names, [name]);
  assert.notEqual(restored.bundle.token, chosen.token);
  assert.equal((await restarted('business:restoreTemplates', 'b')).bundle, null);
  await assert.rejects(restarted('business:run', { projectId:'b', templates:restored.bundle.token }), /重新选择商务标分册/);
  await assert.rejects(ipc('business:restoreTemplates', '../a'), /已有项目/);
  fs.unlinkSync(selected);
  assert.deepEqual(await restarted('business:restoreTemplates', 'a'), { bundle: null, stages: [], missingNames: [name] });
});

test('business run validates retry modes and forwards current bytes with their local path', async t => {
  const { selected, directory, calls, sent, ipc } = setup(t);
  const tender = '投标文件';
  await ipc('studio:save', 'a', { tender:{ name:'招文', text:tender } }, 0);
  const { token } = await ipc('business:chooseTemplates', 'a');
  const input = { projectId:'a', companyId:'company', tender, templates:token };
  await assert.rejects(ipc('business:run', { ...input, retryFrom:'wrong' }), /无效的重试起点/);
  fs.writeFileSync(selected, 'updated template');
  for (const retryFrom of [undefined, 'assemble', 'evidence', 'selection', 'slots']) {
    await ipc('business:run', { ...input, retryFrom });
    const ctx = calls.at(-1);
    assert.equal(ctx.input.retryFrom, retryFrom ?? 'smart');
    assert.deepEqual(ctx.templates, [{
      name:path.basename(selected), path:selected, buffer:Buffer.from('updated template'),
    }]);
  }
  assert.equal(readCheckpoint(directory('a')).templates[0].sha256, digest('first template'));
  assert.equal(calls.length, 5);
  assert.deepEqual(sent.slice(0, 2), [
    ['business:progress', {projectId: 'a', message: '旧进度'}],
    ['business:progress', {projectId: 'a', message: '查索引：刘汪洋', entry: {time: 42, kind: 'action', text: '查索引：刘汪洋'}}],
  ]);
});

test('business steering is scoped to the active project and owning sender; stop still cancels the run', async t => {
  const { ipc, blockRun } = setup(t);
  const tender = '招文';
  await ipc('studio:save', 'a', { tender: { name: '招文', text: tender } }, 0);
  const { token } = await ipc('business:chooseTemplates', 'a');
  const gate = Promise.withResolvers();
  blockRun(gate.promise);
  const task = ipc('business:run', { projectId: 'a', companyId: 'company', tender, templates: token });
  try {
    assert.equal(await ipc.from(new EventEmitter(), 'business:steer', 'a', '拒绝越权'), false);
    assert.equal(await ipc('business:steer', 'b', '拒绝错项目'), false);
    assert.equal(await ipc('business:steer', 'a', '立即收口'), true);
    await assert.rejects(ipc('business:steer', 'a', ' '), /2000/);
    assert.equal(await ipc('business:cancel', 'a'), true);
    assert.equal(await ipc('business:steer', 'a', '已停止'), false);
  } finally { gate.resolve(); }
  await assert.rejects(task, { name: 'AbortError' });
  assert.equal(await ipc('business:steer', 'a', '已结束'), false);
});

test('a picker opened before an in-flight run cannot replace its remembered selection', async t => {
  const { selected, directory, ipc, setPicker, blockRun } = setup(t);
  const tender = '投标文件';
  await ipc('studio:save', 'a', { tender:{ name:'招文', text:tender } }, 0);
  const { token } = await ipc('business:chooseTemplates', 'a');
  const replacement = path.join(path.dirname(selected), '另一份分册.docx');
  fs.writeFileSync(replacement, 'replacement');
  const picker = Promise.withResolvers();
  const running = Promise.withResolvers();
  setPicker(picker.promise);
  blockRun(running.promise);
  const choosing = ipc('business:chooseTemplates', 'a');
  const task = ipc('business:run', { projectId:'a', companyId:'company', tender, templates:token });
  try {
    picker.resolve({ filePaths:[replacement], canceled:false });
    await assert.rejects(choosing, /项目状态已变化/);
    await assert.rejects(ipc('business:chooseTemplates', 'a'), /装配完成后更换分册/);
    assert.equal(readCheckpoint(directory('a')).templates[0].path, selected);
  } finally {
    running.resolve();
    await task;
  }
});

test('replacing the tender clears stage results while restoring the remembered template selection', async t => {
  const { directory, ipc } = setup(t);
  await ipc('studio:save', 'a', { tender:{ name:'旧招文', text:'旧正文' } }, 0);
  const bundle = await ipc('business:chooseTemplates', 'a');
  const state = readCheckpoint(directory('a'));
  state.stages.extraction = { key:'old', value:{} };
  writeCheckpoint(directory('a'), state);
  assert.deepEqual((await ipc('business:restoreTemplates', 'a')).stages, ['extraction']);
  const tender = '新正文';
  await ipc('studio:save', 'a', { tender:{ name:'新招文', text:tender } }, 1);
  assert.deepEqual(await ipc('business:restoreTemplates', 'a'), { bundle, stages:[], missingNames:[] });
  await assert.rejects(
    ipc('business:run', { projectId:'a', companyId:'company', tender:'旧正文', templates:bundle.token }),
    /招文已变化/,
  );
});

test('企业模板按公司持久化，拒绝旧版本、项目岗位和跨目录写入', async t => {
  const {app,ipc,open} = setup(t,true);
  const store = require('../electron/services/registryStore.cjs').createRegistryStore(app);
  const a = store.create('甲公司'), b = store.create('乙公司');
  const items = [{name:'企业资料', fields:{注册地址:'示例地址'}}];
  const read = 'business:loadFieldTemplates', save = 'business:saveFieldTemplates';
  assert.deepEqual(await ipc(read,a.id),{revision:0,items:[]});
  await ipc(save,a.id,items,0);
  assert.deepEqual(await open()(read,a.id),{revision:1,items});
  assert.deepEqual(await ipc(read,b.id),{revision:0,items:[]});
  assert.equal(store.load(a.id).revision,0);
  await assert.rejects(ipc(save,a.id,[],0),/已变化/);
  await assert.rejects(ipc(save,'../a',items,0),/编号无效/);
  for (const key of ['项目技术负责人','项目总监','投标报价','投标日期','投标保证金','__proto__']) {
    await assert.rejects(ipc(save,a.id,[{name:'不应写入',fields:{[key]:'内容'}}],1),/固定资料/);
  }
  assert.deepEqual(await ipc(save,a.id,[],1),{revision:2,items:[]});
  assert.deepEqual(await open()(read,a.id),{revision:2,items:[]});
});

test('历史 Word 提取、公司隔离、套用、项目装配输入与真实 Word 表格回填', async t => {
  const {app,ipc,selected,calls,directory,cancelPicker} = setup(t,true);
  const store = require('../electron/services/registryStore.cjs').createRegistryStore(app);
  const company = store.create('示例企业');
  const {resolvePythonRuntime,pythonEnvironment} = require('../electron/services/business/pythonBridge.cjs');
  const {python,sitePackages} = resolvePythonRuntime();
  const blank = path.join(directory('a'),'空白表.docx');
  require('node:child_process').execFileSync(python,['-B','-X','utf8','-c',`
from docx import Document
import sys
doc = Document()
table = doc.add_table(rows=0, cols=2)
values = [('投标人名称','示例企业'),('注册地址','公司地址'),('邮政编码','012345'),('技术负责人','历史人选'),('投标报价','900')]
for k,v in values:
    table.add_row().cells[0].text=k
doc.save(sys.argv[2])
table.rows[2].cells[0].text = '邮编'
for row, (_,v) in zip(table.rows,values):
    row.cells[1].text=v
doc.save(sys.argv[1])
`,selected,blank],{env:pythonEnvironment(sitePackages)});
  const before = fs.readFileSync(selected);
  const extract = 'business:extractFieldTemplates';
  await assert.rejects(ipc(extract,store.create('其他公司').id),/不一致/);
  const [candidate] = await ipc(extract,company.id);
  assert.equal(candidate.verified,true);
  assert.deepEqual(candidate.fields,{投标人名称:'示例企业',注册地址:'公司地址',邮编:'012345'});
  assert.deepEqual(before,fs.readFileSync(selected));
  await ipc('business:saveFieldTemplates',company.id,[candidate],0);
  const {items} = await ipc('business:loadFieldTemplates',company.id);
  const {applyFields} = require('../src/features/business/fieldTemplates.ts');
  const {fields} = applyFields({注册地址:'本次地址'}, {}, items[0].fields);
  await ipc('studio:save','a',{tender:{name:'招文',text:'项目招文'}},0);
  const {token} = await ipc('business:chooseTemplates','a');
  await ipc('business:run',{projectId:'a',companyId:company.id,templates:token,tender:'项目招文',fields});
  const {input,registry} = calls.at(-1);
  const data = require('../electron/services/business/prepareBusinessData.cjs').prepareData(input,registry,
    {fields:{技术负责人:'本次选配',邮政编码:'旧值'}, tables:{people:[]},sections:{}},[]);
  const source = fs.readFileSync(blank);
  const slots = await require('../electron/services/business/docxTemplateAnalyzer.cjs').analyze(source,'空白表.docx');
  const output = await require('../electron/services/business/docxTemplateAssembler.cjs').assemble(source,slots,data);
  for (const expected of ['本次地址','012345','本次选配']) assert.ok(output.text.includes(expected),output.text);
  assert.doesNotMatch(output.text,/历史人选|旧值|公司地址/);
  cancelPicker();
  assert.equal(await ipc(extract,company.id),null);
});

test('确认导入才保存本项目招文原版，改写正文或伪造原版标识不沿用', async t => {
  const {ipc,selected,directory,calls} = setup(t);
  const tender = await ipc('studio:importTender');
  const source = digest(fs.readFileSync(selected)) + '.docx';
  const file = path.join(directory('a'),'tender-' + source);
  assert.equal(fs.existsSync(file),false);
  const state = await ipc('studio:save','a',{tender},0);
  assert.equal(state.tender.source,source);
  assert.deepEqual(fs.readFileSync(file),fs.readFileSync(selected));
  const {token} = await ipc('business:chooseTemplates','a');
  await ipc('business:run',{projectId:'a',companyId:'company',templates:token,tender:tender.text});
  assert.equal(calls[0].tenderSource,source);
  const updated = await ipc('studio:save','a',{tender:{...tender,text:'新招文',source}},2);
  assert.equal(updated.tender.source,undefined);
  const other = await ipc('studio:save','b',{tender:{...tender,source}},0);
  assert.equal(other.tender.source,undefined);
});

test('business:chooseFormatDocx 按 sender 白名单校验，排除临时锁文件，并在重启后放行已保存的格式 Word', async t => {
  const { ipc, open, selected, calls, setPicker, cancelPicker } = setup(t);
  const root = path.dirname(selected);
  const formatFile = path.join(root, '招标文件格式.docx');
  const tempLock = path.join(root, '~$招标文件格式.docx');
  const wrongExt = path.join(root, '招标文件格式.pdf');
  fs.writeFileSync(formatFile, 'blank format docx');
  fs.writeFileSync(tempLock, 'lock');
  fs.writeFileSync(wrongExt, 'pdf');

  await ipc('studio:save', 'a', { tender: { name: '招文', text: '项目招文' } }, 0);
  const { token } = await ipc('business:chooseTemplates', 'a');

  cancelPicker();
  assert.deepEqual(await ipc('business:chooseFormatDocx'), { canceled: true, path: '', name: '' });

  setPicker({ canceled: false, filePaths: [tempLock] });
  await assert.rejects(ipc('business:chooseFormatDocx'), /有效的 \.docx/);

  setPicker({ canceled: false, filePaths: [wrongExt] });
  await assert.rejects(ipc('business:chooseFormatDocx'), /有效的 \.docx/);

  // Unwhitelisted path must be rejected
  await assert.rejects(
    ipc('business:run', { projectId: 'a', companyId: 'company', tender: '项目招文', templates: token, formatDocx: formatFile }),
    /重新选择招文格式 Word/,
  );

  // Whitelisted for current sender
  setPicker({ canceled: false, filePaths: [formatFile] });
  const picked = await ipc('business:chooseFormatDocx');
  assert.deepEqual(picked, { canceled: false, path: formatFile, name: '招标文件格式.docx' });

  // Another sender cannot use first sender's whitelist
  const otherSender = new EventEmitter();
  otherSender.isDestroyed = () => false;
  otherSender.send = () => {};
  await assert.rejects(
    ipc.from(otherSender, 'business:run', { projectId: 'a', companyId: 'company', tender: '项目招文', templates: token, formatDocx: formatFile }),
    /重新选择商务标分册/,
  );

  const saved = await ipc('business:run', {
    projectId: 'a', companyId: 'company', tender: '项目招文', templates: token, formatDocx: formatFile,
  });
  assert.equal(saved.formatDocx, formatFile);
  assert.equal(calls.at(-1).input.formatDocx, formatFile);

  // Across restart, saved state.business.formatDocx is allowed if still readable
  const restarted = open();
  const restored = await restarted('business:restoreTemplates', 'a');
  const rerun = await restarted('business:run', {
    projectId: 'a', companyId: 'company', tender: '项目招文', templates: restored.bundle.token, formatDocx: formatFile,
  });
  assert.equal(rerun.formatDocx, formatFile);

  // Deleted formatDocx must be rejected
  fs.unlinkSync(formatFile);
  await assert.rejects(
    restarted('business:run', { projectId: 'a', companyId: 'company', tender: '项目招文', templates: restored.bundle.token, formatDocx: formatFile }),
    /不存在或无法读取/,
  );
});
