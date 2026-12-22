const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {readCheckpoint} = require('../electron/services/business/businessCheckpoint.cjs');
const {runCodexBusiness, runCli} = require('../electron/services/business/codexBusinessRunner.cjs');
const {resolvePythonRuntime} = require('../electron/services/business/pythonBridge.cjs');

const config = {base_url: 'https://codex.example/v1', api_key: 'test-key', model_name: 'test-model'};
const input = {projectId: 'p1', companyId: 'company-1', tender: '招标正文', fields: {}, quote: [], order: [], deadline: ''};

function plan(name) {
  return {version: 1, volumes: [{template: name, slots: []}], fields: {}, tables: {}, sections: {}, images: {}, exceptions: [], people: []};
}

function fixture(t, stream, {templateBytes, tenderBytes, tenderExtension = '.docx', people = []} = {}) {
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'kunlun-business-codex-'));
  let layout;
  let starts = 0;
  let resumes = 0;
  const progress = [];
  const activities = [];
  const proxies = [];
  const cliCalls = [];
  const originalPath = path.join(root, '01-封面.docx');
  const memoryDir = path.join(root, 'company_registries', input.companyId);
  fsSync.mkdirSync(memoryDir, {recursive: true});
  const memoryFile = path.join(memoryDir, 'evidence-memory.md');
  const bytes = templateBytes ?? Buffer.from('original template bytes');
  const tenderSource = tenderBytes && createHash('sha256').update(tenderBytes).digest('hex') + tenderExtension;
  const setup = Promise.all([fs.writeFile(originalPath, bytes),
    tenderBytes && fs.writeFile(path.join(root, 'tender-' + tenderSource), tenderBytes)]).then(() => root);
  t.after(async () => {
    await fs.rm(await setup, {recursive: true, force: true});
  });
  const dependencies = {
    resources: path.resolve(__dirname, '../resources'),
    runtimeOptions: (_resources, directory) => ({
      codexPathOverride: process.execPath,
      env: {CODEX_HOME: path.join(directory, 'runtime'), PATH: process.env.PATH},
    }),
    async startCodexProtocolProxy(options) {
      const proxy = {options, closed: false};
      proxies.push(proxy);
      return {baseUrl: 'http://127.0.0.1:12345', apiKey: 'local-token', async close() { proxy.closed = true; }};
    },
    createReviewClient: async options => {
      assert.equal(options.baseUrl, 'http://127.0.0.1:12345');
      assert.equal(options.apiKey, 'local-token');
      assert.equal(options.env.KUNLUN_REVIEW_MODEL_KEY, 'local-token');
      assert.equal(options.config.model_providers.kunlun_review.base_url, options.baseUrl);
      return {
      startThread(options) { starts++; layout = {work: options.workingDirectory}; return {options, kind: 'start'}; },
      resumeThread(id, options) { resumes++; layout = {work: options.workingDirectory}; return {options, id, kind: 'resume'}; },
      };
    },
    streamReviewTurn: async (thread, prompt, signal, onEvent) => stream({thread, prompt, signal, onEvent, layout}),
    runCli: async (runLayout, script, args, signal) => {
      signal.throwIfAborted();
      assert.ok(proxies.every(proxy => proxy.closed), 'close the proxy before local assembly');
      cliCalls.push({script, args});
      if (script === 'docx_kit.py' && args[0] === 'assemble') {
        const output = args[args.indexOf('--output-dir') + 1];
        await fs.mkdir(output, {recursive: true});
        await fs.writeFile(path.join(output, '01-封面.docx'), 'assembled');
        await fs.writeFile(path.join(output, '装配核验清单.json'), JSON.stringify({
          files: ['01-封面.docx'], sources: [], exceptions: [], people: [], companyName: '测试公司',
        }));
      }
      return {exceptions: []};
    },
  };
  const run = async (patch = {}, signal = new AbortController().signal, registryRevision = 1, modelConfig = config, activeMode) => {
    const directory = await setup;
    return runCodexBusiness({
      projectDir: directory,
      tenderSource,
      signal,
      input: {...input, ...patch},
      templates: [{name: path.basename(originalPath), path: originalPath, buffer: bytes}],
      registry: {id: input.companyId, name: '测试公司', revision: registryRevision, tables: {
        company: [], people, performance: [], finance: [], equipment: [],
      }},
      evidenceMemoryFile: () => memoryFile,
      index: {health: async () => ({activeMode, available: true, sourceMounted: true, indexRevision: 'test-index-v1'})},
      config: modelConfig,
      onProgress(message, entry) { progress.push(message); activities.push(entry); },
    }, dependencies);
  };
  return {setup, run, memoryFile, cliCalls, proxies, starts: () => starts, resumes: () => resumes,
    get layout() { return layout; }, dependencies, progress, activities};
}

test('独立总册发布单个固定分册与按招文混排的总册，保留原件和分册版式', async t => {
  const AdmZip = require('adm-zip');
  const { load } = require('cheerio');
  const { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow } = require('docx');
  const template = '01-封面.docx';
  const merged = '合并投标文件.docx';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY/zPwPCfgQLARInmUQNGDRg1YDAZAABYbQIemZfduAAAAABJRU5ErkJggg==', 'base64');
  const table = (...texts) => new Table({ rows: [new TableRow({ children: texts.map(text =>
    new TableCell({ children: [new Paragraph(text)] })) })] });
  const [packedTemplate, tenderBytes] = await Promise.all([
    Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph('旧工程资格审查'), new Paragraph({ text: '固定资格材料', heading: HeadingLevel.HEADING_2 }),
      table('固定资格表'), new Paragraph({ children: [new ImageRun({ data: png, type: 'png', transformation: { width: 16, height: 16 } })] }),
    ] }] })),
    Packer.toBuffer(new Document({ sections: [{ children: [table('招文原表', '待填')] }] })),
  ]);
  const templateZip = new AdmZip(packedTemplate);
  const templateStyles = load(templateZip.readAsText('word/styles.xml'), {xml:true});
  templateStyles('w\\:style[w\\:styleId="Normal"]').append('<w:rPr><w:color w:val="225588"/></w:rPr>');
  templateZip.updateFile('word/styles.xml', Buffer.from(templateStyles.xml()));
  const templateBytes = templateZip.toBuffer();
  const data = plan(template);
  data.tables.people = ['p1'];
  data.volumes[0].project_edits = [{ part: '/word/document.xml', p: 0, expect: '旧工程资格审查', find: '旧工程', replace: '本次工程' }];
  data.master = { mode: 'tender', blocks: [
    {type:'heading',level:1,text:'一、投标函'}, {type:'toc'},
    {type:'tender_table',table:0,cells:[{row:0,col:1,text:{field:'项目名称'}}]},
    {type:'import_volume',template},
    {type:'records',table:'people',items:{p1:[{type:'paragraph',text:{record_field:'姓名'}}]}},
    {type:'table',rows:[Array.from({length:9},(_, index) => '报价列 ' + (index + 1))]},
    {type:'image',source_doc_id:7,source_page:2,path:'renders/证照.png',label:'总册原件'},
    {type:'page_break'}, {type:'page_break'}, {type:'paragraph',text:'总册签章页'},
  ], format_rules:[{selector:{contains:'总册签章页'},style:{align:'right'}}] };
  const f = fixture(t, async ({layout,onEvent}) => {
    await onEvent({type:'thread.started',thread_id:'test-master'});
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify(data));
    await fs.writeFile(path.join(layout.work, 'renders', '证照.png'), png);
    await fs.writeFile(path.join(layout.work, 'render-audit.jsonl'), JSON.stringify({doc_id:7,page:2,path:'renders/证照.png',
      sha256:createHash('sha256').update(png).digest('hex')}) + '\n');
    await onEvent({type:'turn.completed'});
  }, {templateBytes,tenderBytes,people:[{id:'p1',fields:{姓名:'王甲'}}]});
  let layout, assembled, documents;
  f.dependencies.runCli = async (current, script, args, signal, opts) => {
    layout = current;
    assert.deepEqual(await fs.readFile(path.join(current.tools, 'wordCore.py')),
      await fs.readFile(path.resolve(__dirname, '../electron/services/export/wordCore.py')));
    const result = await runCli(current, script, args, signal, opts);
    if (args[0] === 'assemble') {
      const staging = args.at(-1);
      assembled = await fs.readFile(path.join(staging, merged));
      documents = JSON.parse(await fs.readFile(path.join(staging, 'documents.json'), 'utf8')).documents;
    }
    return result;
  };
  const result = await f.run({fields:{项目名称:'本次工程'}, stylePreset:{header:'统一页眉'}});
  assert.deepEqual(result.files.map(file => path.basename(file)), [template, merged]);
  assert.equal(result.master_mode, 'tender');
  assert.deepEqual(await fs.readFile(result.files[1]), assembled, '版面核验不得重写独立总册');
  assert.deepEqual(result.sources, [{slotId:merged + '#block-1',label:'总册原件',source_doc_id:7,source_page:2}]);
  assert.equal(result.layout.toc, 1);
  assert.deepEqual(result.layout.consecutiveBreaks, []);
  const zip = new AdmZip(assembled);
  const xml = load(zip.readAsText('word/document.xml'), {xml:true});
  assert.match(xml('w\\:body').text(), /一、投标函.*招文原表本次工程.*本次工程资格审查.*固定资格材料.*固定资格表.*王甲.*总册签章页/su);
  assert.equal(xml('w\\:tbl').length, 3);
  const wide = xml('w\\:tbl').last();
  assert.equal(wide.find('w\\:gridCol').length, 9);
  assert.equal(wide.find('w\\:tblLayout').attr('w:type'), 'fixed');
  assert.equal(wide.find('w\\:tblBorders > *').length, 6);
  assert.equal(wide.find('w\\:vAlign[w\\:val="center"]').length, 9);
  assert.equal(wide.find('w\\:tblHeader[w\\:val="1"]').length, 1);
  assert.equal(wide.find('w\\:cantSplit[w\\:val="1"]').length, 1);
  assert.ok(wide.find('w\\:gridCol').toArray().reduce((sum, col) => sum + Number(xml(col).attr('w:w')), 0) <= 9412);
  assert.equal(xml('a\\:blip').length, 2);
  const fixedParagraph = xml('w\\:p').filter((_, p) => xml(p).text() === '本次工程资格审查');
  const fixedStyle = fixedParagraph.find('w\\:pStyle').attr('w:val');
  const styles = load(zip.readAsText('word/styles.xml'), {xml:true});
  assert.equal(styles('w\\:style').filter((_, s) => styles(s).attr('w:styleId') === fixedStyle).find('w\\:color').attr('w:val'), '225588');
  assert.equal(xml('w\\:p').last().find('w\\:jc').attr('w:val'), 'right');
  const headers = zip.getEntries().filter(entry => /^word\/header\d+\.xml$/.test(entry.entryName));
  assert.equal(headers.length, 3);
  assert.ok(headers.every(entry => (entry.getData().toString().match(/统一页眉/gu) ?? []).length === 1));
  const footers = zip.getEntries().filter(entry => /^word\/footer\d+\.xml$/.test(entry.entryName));
  assert.equal(footers.length, 3);
  assert.ok(footers.every(entry => /w:instr="NUMPAGES"/.test(entry.getData().toString())));
  assert.deepEqual(documents.map(doc => doc.name), [template, merged]);
  assert.doesNotMatch(documents[0].text, /一、投标函|招文原表|旧工程/u);
  assert.match(documents[1].text, /总册签章页/u);
  assert.deepEqual(await fs.readFile(path.join(await f.setup, template)), templateBytes);

  const signal = new AbortController().signal;
  const assemble = async (scheme, output) => {
    await fs.writeFile(path.join(layout.work, 'test-plan.json'), JSON.stringify(scheme));
    return runCli(layout, 'docx_kit.py', ['assemble','--plan','test-plan.json','--output-dir',output], signal);
  };
  for (const invalid of ['../' + template, '未选分册.docx']) {
    await assert.rejects(assemble({...data,master:{mode:'tender',blocks:[{type:'import_volume',template:invalid}]}}, 'invalid'),
      /本轮已装配的分册文件名/u);
  }
  await fs.appendFile(path.join(layout.work, 'renders', '证照.png'), '篡改');
  await assert.rejects(assemble(data,'tampered'), /缺少匹配的高清渲染记录/u);
  const legacy = await assemble({...data,master:{mode:'merge'}},'merge-only');
  assert.deepEqual(legacy.files,[template]);
  const oldTender = await assemble({...plan(template),format_mode:'tender',
    volumes:[{template:'旧版重编.docx',blocks:[{type:'paragraph',text:'旧版按招文重编'}]}]},'legacy-tender');
  assert.deepEqual(oldTender.files,['旧版重编.docx']);
});

test('business keeps proxy ports out of its index fingerprint and starts fresh when the catalog changes', async t => {
  const profiles = [];
  const f = fixture(t, async ({thread, layout, onEvent}) => {
    const bytes = await fs.readFile(path.join(layout.work, '../inputs/env.json'), 'utf8');
    assert.doesNotMatch(bytes, /kb-fixture-key/u);
    const environment = JSON.parse(bytes);
    profiles.push(environment);
    assert.equal(thread.options.networkAccessEnabled, environment.kbMode === 'remote');
    if (environment.kbMode === 'remote') {
      assert.match(environment.kbBaseUrl, /^http:\/\/127\.0\.0\.1:\d+$/u);
      assert.equal((await fetch(environment.kbBaseUrl + '/forbidden')).status, 403);
    }
    await onEvent({type:'thread.started', thread_id:'indexed-business'});
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify(plan('01-封面.docx')));
    await onEvent({type:'turn.completed'});
  });
  const model = {...config, enterprise_kb:{base_url:'http://127.0.0.1:1',api_key:'kb-fixture-key',local_root:'E:/local-index'}};
  await f.run({}, undefined, 1, model, 'remote');
  await assert.rejects(fetch(profiles[0].kbBaseUrl + '/forbidden'));
  await f.run({}, undefined, 2, model, 'remote');
  assert.equal(profiles[0].indexStatus, profiles[1].indexStatus);
  assert.equal(f.resumes(), 1);
  await f.run({}, undefined, 2, model, 'local');
  assert.equal(f.starts(), 2);
  assert.notEqual(profiles[1].indexStatus, profiles[2].indexStatus);
  assert.equal(profiles[2].docIndexRoot, 'E:/local-index');
  assert.equal(profiles[2].kbBaseUrl, undefined);
});

test('Codex automatic reconnect notices update progress and do not fail business runs', async t => {
  const f = fixture(t, async ({thread, onEvent}) => {
    await onEvent({type: 'thread.started', thread_id: 'business-reconnect'});
    await onEvent({type: 'error', message: 'Reconnecting... 1/5 (network issue)'});
    await fs.writeFile(path.join(thread.options.workingDirectory, 'assembly_plan.json'), JSON.stringify(plan('01-封面.docx')));
    await onEvent({type: 'turn.completed'});
  });
  const result = await f.run();
  assert.equal(result.files.length, 1);
  assert.ok(f.progress.includes('网络波动，正在自动重连 1/5…'));
  assert.ok(f.activities.some(entry => entry.kind === 'status' && entry.text === '网络波动，正在自动重连 1/5…'
    && Number.isFinite(entry.time)));
});

test('non-reconnect Codex error events remain fatal', async t => {
  const f = fixture(t, async ({onEvent}) => {
    await onEvent({type: 'error', message: 'Authentication failed'});
  });
  await assert.rejects(f.run(), /Authentication failed/u);
});

test('injects company memory and atomically merges audited pages and scoped notes even after cancellation', async t => {
  const controller = new AbortController();
  const original = '# 人工记录\n\n保留自订说明。\n- [原件] 7 | 1 | 2027-01-01 | 年度资料 | 原备注 | 2026-01-02 | old\n' +
    '- [原件] 8 | 2 |  | 历史合同 | 保留 | 2026-01-02 | old\n';
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const pngHash = createHash('sha256').update(png).digest('hex');
  let indexStatus;
  let turn = 0;
  const f = fixture(t, async ({layout, signal, onEvent}) => {
    turn++;
    const inputs = path.join(layout.work, '..', 'inputs');
    const env = JSON.parse(await fs.readFile(path.join(inputs, 'env.json'), 'utf8'));
    const injected = await fs.readFile(path.join(inputs, 'evidence-memory.md'), 'utf8');
    if (turn === 1) {
      assert.match(injected, /保留自订说明。/u);
      assert.doesNotMatch(injected, /\[原件\]/u);
      assert.equal((await fs.stat(path.join(inputs, 'evidence-memory.md'))).mode & 0o200, 0);
      indexStatus = env.indexStatus;
      assert.match(indexStatus, /^[a-f0-9]{64}$/u);
    } else {
      assert.match(injected, /确认公章/u);
      assert.equal(env.indexStatus, indexStatus);
    }
    await onEvent({type:'thread.started', thread_id:'business-memory'});
    const data = plan('01-封面.docx');
    data.volumes[0].slots = [{id:'c1', kind:'C', label:'甲公司资质'}];
    data.images.c1 = [{source_doc_id:7, source_page:1, path:'renders/real.png', note:'已核对主体'},
      {source_doc_id:9, source_page:1, path:'renders/tampered.png', note:'不应写回'}];
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify(data));
    await fs.writeFile(path.join(layout.work, 'renders', 'real.png'), png);
    await fs.writeFile(path.join(layout.work, 'renders', 'tampered.png'), Buffer.concat([png, Buffer.from('bad')]));
    await fs.writeFile(path.join(layout.work, 'render-audit.jsonl'), [
      {doc_id:7, page:1, path:'renders/real.png', sha256:pngHash},
      {doc_id:9, page:1, path:'renders/tampered.png', sha256:pngHash},
    ].map(row => JSON.stringify(row)).join('\n'));
    await fs.writeFile(path.join(layout.work, 'evidence-memory-update.md'), [
      '- [原件] 7 | 1 |  | 甲公司资质 | 确认公章',
      '- [原件] 99 | 1 |  | 不存在 | 忽略',
      '- [缺件] 甲公司 2025 年度验收件 | 已查合同目录',
      '- [目录] 合同/甲公司 | 按页拆分',
    ].join('\n'));
    if (turn === 1) {
      controller.abort(new Error('test cancellation'));
      signal.throwIfAborted();
    }
    await onEvent({type:'turn.completed'});
  });
  await fs.writeFile(f.memoryFile, original);
  await assert.rejects(f.run({}, controller.signal), /test cancellation/u);
  const interrupted = await fs.readFile(f.memoryFile, 'utf8');
  assert.equal(interrupted.match(/\[原件\] 7 \| 1/g)?.length, 2);
  assert.match(interrupted, /保留自订说明。/u);
  assert.match(interrupted, /\[原件\] 8 \| 2.*old/u);
  assert.match(interrupted, /2027-01-01.*年度资料.*原备注.*old/u);
  assert.match(interrupted, /甲公司资质.*已核对主体；确认公章.*\d{4}-\d{2}-\d{2}/u);
  assert.ok(interrupted.includes('- [缺件] 甲公司 2025 年度验收件') && interrupted.includes(indexStatus));
  assert.match(interrupted, /\[目录\] 合同\/甲公司/u);
  assert.doesNotMatch(interrupted, /\[原件\] (?:9|99) \|/u);
  await f.run();
  assert.equal(await fs.readFile(f.memoryFile, 'utf8'), interrupted);
});

test('runs one native Codex session in a project isolated from review, publishes, then reassembles locally', async t => {
  const f = fixture(t, async ({thread, onEvent, layout}) => {
    await onEvent({type: 'thread.started', thread_id: 'business-thread-1'});
    await fs.writeFile(path.join(thread.options.workingDirectory, 'assembly_plan.json'), JSON.stringify(plan('01-封面.docx')));
    await onEvent({type: 'turn.completed'});
  });
  const first = await f.run();
  assert.equal(f.starts(), 1);
  assert.equal(f.resumes(), 0);
  assert.deepEqual(f.proxies.map(({options, closed}) => ({baseUrl: options.baseUrl, apiKey: options.apiKey,
    protocol: options.protocol, closed})), [{baseUrl: config.base_url, apiKey: config.api_key,
    protocol: 'openai-responses-compat', closed: true}]);
  assert.equal(first.files.length, 1);
  assert.equal(first.companyId, input.companyId);
  assert.ok(first.folder.includes(path.join('business_exports', new Date().toISOString().slice(0, 10))));
  assert.match(f.cliCalls.map(row => row.script + ':' + row.args[0]).join(','), /docx_kit\.py:assemble,docx_kit\.py:merge,bid_check\.py:check/);
  const workspace = path.join(await f.setup, 'business_workspace');
  assert.equal(await fs.readFile(path.join(workspace, 'runs', (await fs.readdir(path.join(workspace, 'runs')))[0], 'inputs', 'tender.txt'), 'utf8'), input.tender);
  assert.equal(await fs.readFile(path.join(await f.setup, '01-封面.docx'), 'utf8'), 'original template bytes');
  assert.ok(readCheckpoint(await f.setup).stages.codex.ready);

  const before = f.cliCalls.length;
  const second = await f.run({fields: {投标日期: '2026-12-14'}, retryFrom: 'smart'});
  assert.equal(f.starts(), 1, 'field edits must not start another Codex thread');
  assert.equal(f.resumes(), 0);
  assert.equal(f.proxies.length, 1);
  assert.equal(f.cliCalls.length, before + 3);
  assert.notEqual(second.folder, first.folder);
  await f.run({retryFrom: 'assemble'}, undefined, 1, null);
  assert.equal(f.proxies.length, 1);
});

test('registry changes resume the same native thread and cancellation retains its thread and workspace', async t => {
  const f = fixture(t, async ({thread, onEvent}) => {
    await onEvent({type: 'thread.started', thread_id: 'business-thread-resumable'});
    await fs.writeFile(path.join(thread.options.workingDirectory, 'assembly_plan.json'), JSON.stringify(plan('01-封面.docx')));
    await onEvent({type: 'turn.completed'});
    if (thread.kind === 'resume') assert.match(thread.id, /business-thread-resumable/);
  });
  await f.run();
  await f.run({retryFrom: 'selection'}, undefined, 2, {...config, api_protocol: 'openai_chat'});
  assert.equal(f.resumes(), 1, 'registry changes should continue the project Codex thread');
  assert.equal(f.proxies[1].options.protocol, 'openai-chat');
  assert.equal(f.proxies[1].closed, true);

  const controller = new AbortController();
  const stopped = fixture(t, async ({onEvent, signal}) => {
    await onEvent({type: 'thread.started', thread_id: 'business-thread-stopped'});
    controller.abort(new DOMException('Stopped', 'AbortError'));
    signal.throwIfAborted();
  });
  await assert.rejects(stopped.run({}, controller.signal), /Stopped/);
  assert.equal(stopped.proxies[0].closed, true);
  assert.equal(stopped.proxies[0].options.signal, controller.signal);
  const runRoot = path.join(await stopped.setup, 'business_workspace', 'runs');
  const runName = (await fs.readdir(runRoot))[0];
  const state = JSON.parse(await fs.readFile(path.join(runRoot, runName, 'run-state.json'), 'utf8'));
  assert.equal(state.threadId, 'business-thread-stopped');
  assert.equal(state.status, 'interrupted');
  assert.equal(await fs.readFile(path.join(await stopped.setup, '01-封面.docx'), 'utf8'), 'original template bytes');
  assert.equal(await fs.stat(path.join(await stopped.setup, 'business_exports')).then(() => true, () => false), false);
});

test('business closes the proxy when SDK initialization fails', async t => {
  const f = fixture(t);
  f.dependencies.createReviewClient = async () => { throw new Error('SDK initialization failed'); };
  await assert.rejects(f.run(), /SDK initialization failed/);
  assert.equal(f.proxies[0].closed, true);
  assert.equal(f.cliCalls.length, 0);
});

test('Codex workspace assembles all 11 real volumes, normalizes money, compresses original pages and locally rebuilds', async t => {
  const root = await fs.realpath(fsSync.mkdtempSync(path.join(os.tmpdir(), 'kunlun-codex-docx-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const dir = path.resolve(__dirname, '../../docs/11-其它材料(1)');
  if (!fsSync.existsSync(dir)) return t.skip('local business templates not installed');
  const names = (await fs.readdir(dir)).filter(name => /^\d\d-.*\.docx$/iu.test(name)).sort();
  assert.equal(names.length, 11);
  const templates = await Promise.all(names.map(async name => ({
    name, path: path.join(dir, name), buffer: await fs.readFile(path.join(dir, name)),
  })));
  let turns = 0;
  const {python} = resolvePythonRuntime();
  const py = (args, options) => execFileSync(python, ['-B', '-X', 'utf8', ...args], options);
  const deps = {
    runtimeOptions: (_r, dir) => ({codexPathOverride: process.execPath, env: {CODEX_HOME: path.join(dir, 'runtime')}}),
    createReviewClient: async () => ({startThread: options => options}),
    streamReviewTurn: async (thread, _prompt, _signal, onEvent) => {
      turns++;
      const work = thread.workingDirectory;
      await onEvent({type: 'thread.started', thread_id: 'real-volumes-mock'});
      assert.equal(thread.sandboxMode, 'workspace-write');
      const analyzed = JSON.parse(py([path.resolve(work, '../tools/docx_kit.py'), 'analyze'], {cwd: work}));
      const slots = analyzed.volumes.flatMap(row => row.slots);
      assert.ok(['A', 'B', 'C', 'D'].every(kind => slots.some(slot => slot.kind === kind)));
      const slot = slots.find(({kind, label}) => kind === 'C' && label === '营业执照');
      const relative = 'renders/sample.png';
      const png = path.join(work, relative);
      py(['-c', 'import sys,random; from PIL import Image; Image.frombytes("RGB",(2400,2000),random.Random(5).randbytes(14400000)).save(sys.argv[1])', png]);
      const sha256 = createHash('sha256').update(await fs.readFile(png)).digest('hex');
      await fs.writeFile(path.join(work, 'render-audit.jsonl'), JSON.stringify({path: relative, doc_id: 7, page: 1, sha256}) + '\n');
      await fs.writeFile(path.join(work, 'assembly_plan.json'), JSON.stringify({
        ...analyzed, version: 1, fields: {项目名称: '示例工程', 投标保证金: '人民币壹拾壹万元整（¥110000.00）'},
        tables: {people: ['p1', 'p2']}, sections: {}, exceptions: [],
        images: {[slot.id]: [{path: relative, source_doc_id: 7, source_page: 1, note: '示例复核备注'}]},
      }));
      await onEvent({type: 'item.completed',item:{type:'command_execution',id:'render-1',command:'python doc_tools.py render {"doc_id":7,"page":1}',exit_code:0}});
      await onEvent({type: 'turn.completed'});
    },
  };
  const progress = [];
  const ctx = {
    projectDir: root, input, templates, config, signal: new AbortController().signal, onProgress: s => progress.push(s),
    registry: {id:input.companyId, name:'测试单位', revision:1, tables:{company:[], finance:[], performance:[], equipment:[],
      people:[{id:'p1', fields:{姓名:'王甲', 岗位:'工程师'}}, {id:'p2', fields:{姓名:'李乙', 岗位:'监理员'}}]}},
  };
  const result = await runCodexBusiness(ctx, deps);
  assert.equal(result.files.length, 12);
  assert.match(progress.join('\n'), /原位装配 11\/11/);
  assert.match(progress.join('\n'), /高清看图：材料 #7 第 1 页（第 1 张）/);
  assert.deepEqual(result.sources.map(s => [s.source_doc_id, s.source_page]), [[7, 1]]);
  assert.ok(result.exceptions.some(row => row.status === 'inserted-review'));
  const inspect = JSON.parse(py(['-c', `
import io, json, sys, zipfile
from docx import Document
from PIL import Image
bond, qualification, merged = sys.argv[1:]
with zipfile.ZipFile(qualification) as package:
    images = []
    for name in package.namelist():
        if name.startswith("word/media/"):
            data = package.read(name)
            with Image.open(io.BytesIO(data)) as img:
                images.append([img.format, max(img.size), len(data)])
text = lambda p: "\\n".join(p._element.xpath(".//w:t/text()"))
print(json.dumps(dict(bond=text(Document(bond)), qualification=text(Document(qualification)),
                      merged=text(Document(merged)),images=images), ensure_ascii=False))
`, result.files[3], result.files[6], result.files.at(-1)]));
  assert.match(inspect.bond.replace(/\s/gu, ''), /[¥￥]110000\.00[（(]大写：人民币壹拾壹万元整[）)]/u);
  assert.match(inspect.qualification, /王甲/);
  assert.match(inspect.merged.replace(/\s/gu, ''), /壹拾壹万元整/);
  assert.ok(inspect.images.some(([format, edge, size]) => format === 'JPEG' && edge === 1800 && size < 2_000_000));
  const rebuilt = await runCodexBusiness({...ctx, config: undefined, input: {...input, retryFrom:'assemble',
    order:['p2','p1'], fields:{投标保证金:'220000'}}}, deps);
  assert.equal(turns, 1);
  assert.deepEqual(rebuilt.people.map(p => p.id), ['p2','p1']);
  assert.notEqual(rebuilt.folder, result.folder);
  for (const template of templates) assert.deepEqual(await fs.readFile(template.path), template.buffer);
});

test('OOXML 总册使用 build-evidence 和 append-docx 交付，验证审计、导航与末次修复', async t => {
  const AdmZip = require('adm-zip');
  const { load } = require('cheerio');
  const { Document, Packer, Paragraph, Table, TableCell, TableRow } = require('docx');
  const { python, sitePackages } = resolvePythonRuntime();
  const { pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');
  const pyEnv = pythonEnvironment(sitePackages);
  const template = '01-封面.docx';
  const merged = '合并投标文件.docx';
  const png = execFileSync(python, ['-B', '-c', isolatedPathSetup +
    'from PIL import Image\nImage.new("RGB", (80, 160), "white").save(sys.stdout.buffer, format="PNG")'], {env:pyEnv});
  const [templateBytes, formatBytes] = await Promise.all([
    Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('固定分册内容')] }] })),
    Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph('招标人空白格式投标函'), new Paragraph('一、投标函'), new Paragraph('（一）投标人信息'),
      new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('投标人')] }), new TableCell({ children: [new Paragraph('待填')] })] })] }),
    ] }] })),
  ]);

  let capturedRuntimeOptions;
  let capturedPrompt;
  let capturedEnvJson;
  let runWorkDir;
  let formatFile;
  const f = fixture(t, async ({ layout, prompt, onEvent }) => {
    runWorkDir = layout.work;
    capturedPrompt = prompt;
    const inputsDir = path.join(layout.work, '..', 'inputs');
    capturedEnvJson = JSON.parse(await fs.readFile(path.join(inputsDir, 'env.json'), 'utf8'));
    const copiedFormat = path.join(inputsDir, 'tender-format.docx');
    assert.deepEqual(await fs.readFile(copiedFormat), formatBytes);
    assert.equal((await fs.stat(copiedFormat)).mode & 0o200, 0, 'tender-format.docx must be read-only');

    // Run extract-format (copies tender-format.docx verbatim)
    const cli = (...args) => JSON.parse(execFileSync(python,
      pythonScriptArgs(path.resolve(layout.work, '../tools/docx_kit.py'), ...args),
      { cwd: layout.work, env: pyEnv, stdio:['ignore','pipe','pipe'] }));
    const extracted = cli('extract-format', '--out', 'master.docx');
    assert.equal(extracted.source, 'tender-format.docx');
    assert.equal(extracted.mode, 'copy');
    assert.deepEqual(await fs.readFile(path.join(layout.work, 'master.docx')), formatBytes);

    // Simulate an edited table with border settings only in the original cells.
    const dirty = new AdmZip(formatBytes);
    const xml = load(dirty.readAsText('word/document.xml'), {xml:true});
    xml('w\\:tblPr w\\:tblBorders').remove();
    const firstCell = xml('w\\:tc').first();
    if (!firstCell.children('w\\:tcPr').length) firstCell.prepend('<w:tcPr/>');
    firstCell.children('w\\:tcPr').append('<w:tcBorders><w:top w:val="single"/></w:tcBorders>');
    xml('w\\:tbl').first().append('<w:tr><w:tc><w:p><w:r><w:t>追加行</w:t></w:r></w:p></w:tc></w:tr>');
    dirty.updateFile('word/document.xml', Buffer.from(xml.xml()));
    await fs.writeFile(path.join(layout.work, 'master.docx'), dirty.toBuffer());

    await fs.writeFile(path.join(layout.work, 'extra.docx'), templateBytes);
    await fs.writeFile(path.join(layout.work, 'renders', 'license.png'), png);
    const items = [
      {path:'renders/license.png',source_doc_id:101,source_page:1,group:'企业资格',heading:'营业执照',label:'执照原件',rotate:90},
      {path:'renders/license.png',source_doc_id:101,source_page:2,group:'企业资格',heading:'资质证书',level:4},
    ];
    await fs.writeFile(path.join(layout.work, 'evidence.json'), JSON.stringify({items}));
    const rejected = pattern => err => pattern.test(err.stderr.toString());
    const build = (spec, out) => cli('build-evidence', '--spec', spec, '--out', out);
    assert.throws(() => build('evidence.json','evidence.docx'), rejected(/高清渲染记录/u));
    assert.throws(() => build('../inputs/env.json','evidence.docx'), rejected(/相对文件路径/u));
    assert.throws(() => build('evidence.json','../evidence.docx'), rejected(/相对文件路径/u));
    await fs.symlink(path.join(layout.work, 'renders'), path.join(layout.work, 'redirect'), 'junction');
    assert.throws(() => build('evidence.json','redirect/evidence.docx'), rejected(/符号链接或目录联接/u));

    const audit = items.map(item => JSON.stringify({doc_id:101, page:item.source_page, path:item.path,
      sha256:createHash('sha256').update(png).digest('hex')})).join('\n');
    await fs.writeFile(path.join(layout.work, 'render-audit.jsonl'), audit + '\n');
    await fs.appendFile(path.join(layout.work, 'renders', 'license.png'), 'changed');
    assert.throws(() => build('evidence.json','evidence.docx'), rejected(/高清渲染记录/u));
    await fs.writeFile(path.join(layout.work, 'renders', 'license.png'), png);
    const evidence = build('evidence.json','evidence.docx');
    assert.equal(evidence.path, 'evidence.docx');
    assert.equal(evidence.pages, 2);
    assert.deepEqual(evidence.sources, [
      {path:'renders/license.png',source_doc_id:101,source_page:1,label:'执照原件'},
      {path:'renders/license.png',source_doc_id:101,source_page:2},
    ]);
    const attachment = new AdmZip(await fs.readFile(path.join(layout.work, evidence.path)));
    const attachmentXml = attachment.readAsText('word/document.xml');
    const doc = load(attachmentXml, {xml:true});
    assert.deepEqual(doc('w\\:body > w\\:p w\\:t').toArray().map(p => doc(p).text()), ['企业资格','营业执照','资质证书']);
    assert.deepEqual(doc('w\\:pStyle').toArray().map(p => doc(p).attr('w:val')).filter(id => id.startsWith('Heading')),
      ['Heading2','Heading3','Heading4']);
    assert.equal(doc('w\\:keepNext:not([w\\:val="0"])').length, 3);
    assert.equal(doc('w\\:pageBreakBefore').length, 1);
    assert.equal(doc('a\\:blip').length, 2);
    const extents = doc('wp\\:extent').toArray().map(node => ['cx','cy'].map(dim => Number(doc(node).attr(dim))));
    assert.equal(extents[0][0], 2 * extents[0][1]);
    assert.equal(extents[1][1], 2 * extents[1][0]);
    const size = key => Number(doc('w\\:pgSz').attr('w:' + key)) * 635;
    const margin = key => Number(doc('w\\:pgMar').attr('w:' + key)) * 635;
    const usableWidth = size('w') - margin('left') - margin('right');
    const usableHeight = size('h') - margin('top') - margin('bottom');
    assert.ok(extents.every(([w,h]) => w <= usableWidth && h <= usableHeight - 22 * 36000));
    assert.doesNotMatch(attachmentXml, /来源：原件索引|页码：|执照原件/u);

    const appended = cli('append-docx', '--base', 'master.docx', '--append', 'extra.docx', '--append', evidence.path);
    assert.equal(appended.path, 'master.docx');
    assert.equal(appended.sections, 3);

    // Save ooxml master plan (omitting volumes so fixed templates are auto-filled)
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify({
      version: 1,
      fields: { 项目名称: '示例项目' },
      tables: {},
      master: {
        mode: 'ooxml',
        file: 'master.docx',
        sources: evidence.sources,
      },
    }));

    await onEvent({ type: 'thread.started', thread_id: 'ooxml-master-thread' });
    await onEvent({ type: 'turn.completed' });
  }, { templateBytes });

  const origCreateClient = f.dependencies.createReviewClient;
  f.dependencies.createReviewClient = async options => {
    capturedRuntimeOptions = options;
    return origCreateClient(options);
  };
  f.dependencies.runCli = (current, script, args, signal, opts) => runCli(current, script, args, signal, opts);

  const root = await f.setup;
  formatFile = path.join(root, '空白格式.docx');
  await fs.writeFile(formatFile, formatBytes);

  const result = await f.run({ formatDocx: formatFile, stylePreset: { header: '统一页眉' } });
  assert.equal(capturedRuntimeOptions.env.OFFICECLI_RESIDENT_FLUSH, 'each');
  assert.ok(capturedRuntimeOptions.env.PATH.includes(path.join(f.dependencies.resources, 'officecli')));
  assert.equal(capturedEnvJson.hasFormatDocx, true);
  assert.equal(capturedEnvJson.formatDocxName, '空白格式.docx');
  assert.match(capturedPrompt, /tender-format\.docx/u);
  assert.equal(result.master_mode, 'ooxml');
  assert.deepEqual(result.files.map(file => path.basename(file)), [template, merged]);
  assert.deepEqual(result.sources, [
    {slotId:merged + '#ooxml-1',label:'执照原件',source_doc_id:101,source_page:1},
    {slotId:merged + '#ooxml-2',label:merged,source_doc_id:101,source_page:2},
  ]);

  const mergedZip = new AdmZip(await fs.readFile(result.files[1]));
  const docXml = mergedZip.readAsText('word/document.xml');
  assert.match(docXml, /招标人空白格式投标函/u);
  assert.match(docXml, /固定分册内容/u);
  assert.match(docXml, /追加行/u);
  assert.match(docXml, /<w:tblBorders>/u);
  assert.match(docXml, /<w:outlineLvl w:val="0"\/><\/w:pPr>.*?一、投标函/su);
  assert.match(docXml, /<w:outlineLvl w:val="1"\/><\/w:pPr>.*?（一）投标人信息/su);
  assert.match(docXml, /营业执照/u);
  assert.doesNotMatch(docXml, /来源：原件索引|页码：第/u);
  assert.ok(mergedZip.getEntries().some(e => /^word\/header\d+\.xml$/.test(e.entryName) && e.getData().toString().includes('统一页眉')));

  // Verify checkpoint stores formatDocxHash
  const cp = readCheckpoint(root);
  assert.equal(cp.stages.codex.formatDocxHash, createHash('sha256').update(formatBytes).digest('hex'));

  // Reject path traversal & unverified sources in ooxml mode
  const cliInRun = (...args) => JSON.parse(execFileSync(python,
    pythonScriptArgs(path.resolve(runWorkDir, '../tools/docx_kit.py'), ...args),
    { cwd: runWorkDir, env: pyEnv }));
  await fs.writeFile(path.join(runWorkDir, 'bad-plan.json'), JSON.stringify({
    version: 1, fields: {}, tables: {},
    master: { mode: 'ooxml', file: '../inputs/tender-format.docx', sources: [] },
  }));
  assert.throws(() => cliInRun('assemble', '--plan', 'bad-plan.json', '--output-dir', 'bad-out'),
    err => err.stderr.toString().includes('商务标工作目录内'));

  await fs.writeFile(path.join(runWorkDir, 'bad-src-plan.json'), JSON.stringify({
    version: 1, fields: {}, tables: {},
    master: { mode: 'ooxml', file: 'master.docx', sources: [{ path: 'renders/license.png', source_doc_id: 999, source_page: 1, label: '伪造' }] },
  }));
  assert.throws(() => cliInRun('assemble', '--plan', 'bad-src-plan.json', '--output-dir', 'bad-src-out'),
    err => err.stderr.toString().includes('高清渲染记录'));

  // Clearing formatDocx triggers a fresh generation and sets hasFormatDocx: false
  let secondEnv;
  let secondPrompt;
  const f2 = fixture(t, async ({ layout, prompt, onEvent }) => {
    secondPrompt = prompt;
    secondEnv = JSON.parse(await fs.readFile(path.join(layout.work, '..', 'inputs', 'env.json'), 'utf8'));
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify(plan(template)));
    await onEvent({ type: 'thread.started', thread_id: 'no-format-thread' });
    await onEvent({ type: 'turn.completed' });
  }, { templateBytes });
  await f2.run();
  assert.equal(secondEnv.hasFormatDocx, false);
  assert.equal(secondEnv.formatDocxName, undefined);
  assert.match(secondPrompt, /extract-format/u);
});

test('纯 PDF 拒绝转换底板，tender-sheet 定位格式文字并按实际页码拼图', async t => {
  const { python, sitePackages } = resolvePythonRuntime();
  const { pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');
  const { Document, Paragraph, Packer } = require('docx');
  const templateBytes = await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('固定分册')]}]}));
  const env = pythonEnvironment(sitePackages);
  const pdf = execFileSync(python, ['-B', '-X', 'utf8', '-c', isolatedPathSetup + `
import fitz
with fitz.open() as pdf:
    for index in range(1,8):
        page = pdf.new_page(width=210, height=297)
        text = {1:'目录：投标文件格式', 4:'第五章 投标文件格式', 5:'关键报价表'}.get(index, '附件说明')
        page.insert_text((18, 35), text, fontname='china-s')
    sys.stdout.buffer.write(pdf.tobytes())
`], {env});
  const f = fixture(t, async ({layout, prompt, onEvent}) => {
    const cli = (...args) => JSON.parse(execFileSync(python,
      pythonScriptArgs(path.resolve(layout.work, '../tools/docx_kit.py'), ...args),
      {cwd:layout.work, env, stdio:['ignore','pipe','pipe']}));
    const rejected = pattern => error => pattern.test(error.stderr.toString());
    assert.match(prompt, /tender-sheet --find "投标文件格式"/u);
    assert.match(prompt, /总册唯一使用 master\.mode="tender"/u);
    assert.match(prompt, /严禁使用 officecli create、officecli add markdown、pdf2docx/u);
    assert.match(prompt, /\{"type":"evidence","spec":"evidence\.json"\}/u);
    assert.match(prompt, /preview --file "draft\/合并投标文件\.docx"/u);
    assert.doesNotMatch(prompt, /append-docx|preview --file master\.docx/u);
    assert.doesNotMatch(prompt, /extract-format --start-page/u);
    assert.throws(() => cli('extract-format','--out','master.docx'), rejected(/tender-sheet.*从零新建 master\.docx/u));
    assert.equal(fsSync.existsSync(path.join(layout.work, 'master.docx')), false);
    const found = cli('tender-sheet');
    assert.equal(found.total_pages, 7);
    assert.deepEqual(found.matches.map(match => match.page), [1,4]);
    assert.ok(found.matches.every(match => /投标文件格式/u.test(match.snippet.replace(/\s/g,''))));
    assert.deepEqual(cli('tender-sheet','--find','关键报价表').matches.map(match => match.page), [5]);
    for (const [selection, pages] of [['1-6',[1,2,3,4,5,6]], ['4,1,7',[4,1,7]]]) {
      const sheet = cli('tender-sheet','--pages',selection);
      assert.deepEqual(sheet.pages,pages);
      assert.equal(sheet.total_pages,7);
      assert.match(sheet.path,/^renders\/tender-sheet-[a-f0-9]+\.png$/u);
      const png = await fs.readFile(path.join(layout.work,sheet.path));
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16),2 * 420 + 3 * 20);
      assert.equal(png.readUInt32BE(20),Math.ceil(pages.length / 2) * (594 + 34) + (Math.ceil(pages.length / 2) + 1) * 20);
    }
    assert.throws(() => cli('tender-sheet','--pages','1-7'), rejected(/最多指定 6 页/u));
    assert.throws(() => cli('tender-sheet','--pages','8'), rejected(/共 7 页/u));
    const file = path.join(layout.work, 'assembly_plan.json');
    await fs.writeFile(file, JSON.stringify({...plan('01-封面.docx'), master:{mode:'ooxml',file:'master.docx'}}));
    assert.throws(() => cli('assemble'), rejected(/纯 PDF 招文须使用 master\.mode="tender"/u));
    await fs.writeFile(file, JSON.stringify({version:1, master:{mode:'tender',blocks:[{type:'heading',level:1,text:'投标文件'}]}}));
    await onEvent({type:'thread.started',thread_id:'pdf-tender-sheet'});
    await onEvent({type:'turn.completed'});
  }, {templateBytes,tenderBytes:pdf, tenderExtension:'.pdf'});
  f.dependencies.runCli = runCli;
  assert.equal((await f.run()).master_mode,'tender');
});

test('声明式 evidence 块按顺序写入审计原件、标准标题和不裁边宽表', async t => {
  const AdmZip = require('adm-zip');
  const { load } = require('cheerio');
  const { Document, Paragraph, Packer } = require('docx');
  const merged = '合并投标文件.docx';
  const templateBytes = await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('固定分册独立交付')]}]}));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY/zPwPCfgQLARInmUQNGDRg1YDAZAABYbQIemZfduAAAAABJRU5ErkJggg==', 'base64');
  const imagePath = 'renders/evidence.png';
  const scheme = {version:1, master:{mode:'tender',blocks:[
    {type:'heading',level:1,text:'第一章 投标文件'}, {type:'toc',depth:3},
    {type:'heading',level:2,text:'（一）报价'},
    {type:'heading',level:3,text:'三、格式标注的小节'},
    {type:'heading',level:4,text:'补充说明'},
    {type:'table',rows:[['规格','数量']]},
    {type:'table',rows:[Array.from({length:9},(_, index) => '报价列' + (index + 1))]},
    {type:'heading',level:1,text:'第二章 资格附件'},
    {type:'evidence',spec:'evidence.json'},
  ]}};
  const f = fixture(t, async ({layout,onEvent}) => {
    await fs.writeFile(path.join(layout.work, 'assembly_plan.json'), JSON.stringify(scheme));
    await fs.writeFile(path.join(layout.work, 'renders', 'evidence.png'), png);
    await fs.writeFile(path.join(layout.work, 'evidence.json'), JSON.stringify([
      {path:imagePath,source_doc_id:7,source_page:1,group:'公司证明',heading:'营业执照',label:'企业证照'},
      {path:imagePath,source_doc_id:7,source_page:2,group:'公司证明',heading:'资格证书',rotate:90},
    ]));
    await fs.writeFile(path.join(layout.work, 'render-audit.jsonl'), [1,2].map(page => JSON.stringify({
      doc_id:7,page,path:imagePath,sha256:createHash('sha256').update(png).digest('hex'),
    })).join('\n'));
    await onEvent({type:'thread.started',thread_id:'declarative-evidence'});
    await onEvent({type:'turn.completed'});
  }, {templateBytes});
  let runLayout;
  f.dependencies.runCli = (layout, ...args) => {
    runLayout = layout;
    return runCli(layout, ...args);
  };
  const result = await f.run();
  assert.deepEqual(result.files.map(file => path.basename(file)),['01-封面.docx',merged]);
  assert.deepEqual(result.sources, [
    {slotId:merged + '#evidence-1',label:'企业证照',source_doc_id:7,source_page:1},
    {slotId:merged + '#evidence-2',label:merged,source_doc_id:7,source_page:2},
  ]);
  assert.equal(result.layout.toc,1);
  const zip = new AdmZip(await fs.readFile(result.files[1]));
  const xml = load(zip.readAsText('word/document.xml'),{xml:true});
  const styles = load(zip.readAsText('word/styles.xml'),{xml:true});
  const body = xml('w\\:body');
  const text = body.text();
  assert.match(text,/报价列9.*第二章 资格附件公司证明营业执照.*资格证书/su);
  assert.doesNotMatch(text,/固定分册独立交付|来源：原件索引|企业证照/u);
  for (const [title, level] of [['第一章 投标文件',1],['（一）报价',2],['三、格式标注的小节',3],['补充说明',4],
    ['第二章 资格附件',1],['公司证明',2],['营业执照',3],['资格证书',3]]) {
    const heading = body.children('w\\:p').filter((_, node) => xml(node).text() === title);
    assert.equal(heading.find('w\\:pStyle').attr('w:val'),'Heading' + level);
    assert.equal(heading.find('w\\:outlineLvl, w\\:rFonts, w\\:sz').length,0);
  }
  for (const [id,size] of [['Normal',24],['Heading1',32],['Heading2',28],['Heading3',26],['Heading4',24]]) {
    const style = styles('w\\:style').filter((_, s) => styles(s).attr('w:styleId') === id);
    assert.equal(style.find('w\\:color').attr('w:val'),'000000');
    assert.equal(style.find('w\\:color').attr('w:themeColor'),undefined);
    assert.equal(Number(style.find('w\\:sz').attr('w:val')),size);
    assert.match(style.find('w\\:rFonts').attr('w:eastAsia'),/宋体|黑体/u);
    if (id !== 'Normal') assert.ok(style.find('w\\:keepNext').length);
  }
  const tables = body.children('w\\:tbl').toArray();
  const section = body.children('w\\:p').find('w\\:sectPr').first();
  const pageWidth = Number(section.find('w\\:pgSz').attr('w:w')) - Number(section.find('w\\:pgMar').attr('w:left'))
    - Number(section.find('w\\:pgMar').attr('w:right'));
  for (const [index, table] of tables.entries()) {
    const tbl = xml(table);
    assert.equal(tbl.find('w\\:tblLayout').attr('w:type'),'fixed');
    assert.equal(tbl.find('w\\:tblBorders > *').length,6);
    assert.ok(tbl.find('w\\:tblBorders > *').toArray().every(edge => xml(edge).attr('w:val') === 'single'));
    assert.ok(tbl.find('w\\:vAlign').toArray().every(el => xml(el).attr('w:val') === 'center'));
    assert.ok(tbl.find('w\\:sz').toArray().every(el => xml(el).attr('w:val') === (index ? '18' : '21')));
    const width = Number(tbl.find('w\\:tblW').attr('w:w'));
    assert.equal(width,pageWidth);
    assert.equal(tbl.find('w\\:gridCol').toArray().reduce((sum,col) => sum + Number(xml(col).attr('w:w')),0),width);
  }
  assert.equal(tables.length,2);
  assert.equal(body.find('a\\:blip').length,2);
  const alternate = async spec => {
    const invalid = {...scheme,master:{mode:'tender',blocks:[{type:'evidence',spec}]}};
    await fs.writeFile(path.join(runLayout.work,'invalid-plan.json'),JSON.stringify(invalid));
    return runCli(runLayout,'docx_kit.py',['assemble','--plan','invalid-plan.json','--output-dir','test-rejected'],new AbortController().signal);
  };
  await assert.rejects(alternate('../inputs/evidence.json'),/相对文件路径/u);
  await fs.symlink(path.join(runLayout.work,'renders'),path.join(runLayout.work,'redirect-spec'),'junction');
  await assert.rejects(alternate('redirect-spec/evidence.json'),/符号链接或目录联接/u);
  // A smart rerun must audit the current evidence, even when assembly_plan.json did not change.
  await fs.appendFile(path.join(runLayout.work,imagePath),'篡改');
  await assert.rejects(f.run(),/缺少匹配的高清渲染记录/u);
  assert.equal(f.starts(),1);
});

test('OOXML 清洗补齐表宽、边框和导航，移除重复分页及空分节', () => {
  const { python, sitePackages } = resolvePythonRuntime();
  const { pythonEnvironment, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');

  const out = execFileSync(python, ['-B', '-X', 'utf8', '-c', isolatedPathSetup + `
import json, sys, zipfile
from lxml import etree
sys.path.insert(0, sys.argv[1])
from tenderFormat import clean_ooxml_bytes, ensure_ooxml_tables_and_headings

# Also directly verify clean_ooxml_bytes on synthetic dirty OOXML
dirty_xml = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:spacing w:line="240" w:lineRule="exact"/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="1"/></w:pPr>
      <w:r><w:rPr><w:color w:val="#1A2B3C"/><w:sz w:val="21.5"/></w:rPr><w:t>Test</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t> 15 </w:t></w:r></w:p>
    <w:p><w:r><w:t>- 17 -</w:t></w:r></w:p>
    <w:p><w:r><w:t>— 18 —</w:t></w:r></w:p>
    <w:p><w:r><w:t>第 19 页</w:t></w:r></w:p>
    <w:p><w:r><w:drawing/><w:t>21</w:t></w:r></w:p>
    <w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>22</w:t></w:r></w:fldSimple></w:p>
    <w:p><w:r><w:t>第一章 投标文件</w:t></w:r></w:p>
    <w:p><w:r><w:t>一、投标函</w:t></w:r></w:p>
    <w:p><w:r><w:br w:type="page"/><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>需另页显示</w:t></w:r></w:p>
    <w:p><w:r><w:t>（一）. 证明材料</w:t></w:r></w:p>
    <w:p><w:pPr><w:outlineLvl w:val="4"/></w:pPr><w:r><w:t>二、已设级别</w:t></w:r></w:p>
    <w:p><w:r><w:t>三、目录项..... 9</w:t></w:r></w:p>
    <w:p><w:r><w:t>四、这里是正文；不能是标题。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr><w:tblW w:w="20000" w:type="dxa"/><w:tblInd w:w="480" w:type="dxa"/></w:tblPr>
      <w:tblGrid><w:gridCol w:w="20000"/></w:tblGrid>
      <w:tr><w:trPr><w:trHeight w:val="360" w:hRule="exact"/></w:trPr>
        <w:tc><w:tcPr><w:tcW w:w="20000" w:type="dxa"/><w:tcBorders><w:top w:val="single"/></w:tcBorders></w:tcPr>
          <w:p><w:r><w:t>24</w:t></w:r></w:p><w:p><w:r><w:t>五、表内文字</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906"/><w:pgMar w:left="1000" w:right="1000"/></w:sectPr></w:pPr></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="7777"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>后续有正文的横向节</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="16838" w:orient="landscape"/></w:sectPr>
  </w:body>
</w:document>'''.encode('utf-8')
import io
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w') as zf:
    zf.writestr('word/document.xml', dirty_xml)
cleaned, stats = clean_ooxml_bytes(buf.getvalue())
with zipfile.ZipFile(io.BytesIO(cleaned), 'r') as zf:
    xml_out = zf.read('word/document.xml').decode('utf-8')
from docx.oxml.ns import qn
body = etree.fromstring(xml_out.encode('utf-8')).find(qn('w:body'))
paragraphs = {''.join(t.text for t in p.iter(qn('w:t'))): p for p in body.findall(qn('w:p'))}
assert not {' 15 ', '- 17 -', '— 18 —', '第 19 页'} & paragraphs.keys()
assert {'21', '22'} <= paragraphs.keys()
for title, level in {'第一章 投标文件':'0', '一、投标函':'0', '（一）. 证明材料':'1', '二、已设级别':'4'}.items():
    assert paragraphs[title].find('.//' + qn('w:outlineLvl')).get(qn('w:val')) == level
for title in ('三、目录项..... 9', '四、这里是正文；不能是标题。'):
    assert paragraphs[title].find('.//' + qn('w:outlineLvl')) is None
table = body.find(qn('w:tbl'))
assert [t.text for t in table.iter(qn('w:t'))] == ['24', '五、表内文字']
assert table.find('.//' + qn('w:outlineLvl')) is None
borders = table.find(qn('w:tblPr') + '/' + qn('w:tblBorders'))
assert [etree.QName(edge).localname for edge in borders] == ['top','left','bottom','right','insideH','insideV']
assert all([edge.get(qn('w:' + attr)) for attr in ('val','sz','space','color')] == ['single','4','0','auto'] for edge in borders)
with zipfile.ZipFile(io.BytesIO(ensure_ooxml_tables_and_headings(buf.getvalue())), 'r') as zf:
    light = zf.read('word/document.xml').decode('utf-8')
assert '- 17 -' in light and 'w:tblBorders' in light and 'w:outlineLvl w:val="1"' in light
assert 'w:lineRule="atLeast"' in light and 'w:hRule="atLeast"' in light and '"exact"' not in light
assert 'w:tblInd w:w="0" w:type="dxa"' in light and 'w:tblW w:w="9906"' in light
assert 'w:gridCol w:w="9906"' in light and 'w:tcW w:w="9906"' in light
assert light.count('w:type="page"') == 1 and '<w:pageBreakBefore' not in light, light
assert '7777' not in light and '后续有正文的横向节' in light and '16838' in light
print(json.dumps({'stats': stats, 'xml': xml_out}, ensure_ascii=False))
`, path.resolve(__dirname, '../electron/services/business')], { env: pythonEnvironment(sitePackages), encoding: 'utf8' });

  const parsed = JSON.parse(out.trim().split(/\r?\n/).at(-1));
  assert.equal(parsed.stats.colors_fixed, 1);
  assert.equal(parsed.stats.sizes_fixed, 1);
  assert.equal(parsed.stats.autospace_removed, 2);
  assert.equal(parsed.stats.row_heights_relaxed, 1);
  assert.equal(parsed.stats.cells_valigned, 1);
  assert.equal(parsed.stats.page_numbers_removed, 4);
  assert.equal(parsed.stats.table_borders_added, 1);
  assert.equal(parsed.stats.outline_levels_added, 3);
  assert.match(parsed.xml, /w:val="1A2B3C"/);
  assert.match(parsed.xml, /w:val="22"/);
  assert.doesNotMatch(parsed.xml, /autoSpaceDE|autoSpaceDN/);
  assert.match(parsed.xml, /w:hRule="atLeast"/);
  assert.match(parsed.xml, /w:vAlign w:val="center"/);
});
