const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFile } = require('node:child_process');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { promisify } = require('node:util');
const { createStudioStore } = require('../electron/services/studioStore.cjs');
const { createChapterStore } = require('../electron/services/technical/chapterStore.cjs');
const { createChapter } = require('../electron/services/technical/wordExport.cjs');
const { runTechnical, grounded, restoreChapters } = require('../electron/services/technical/codexTechnicalRunner.cjs');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');

const exec = promisify(execFile);
const {python,sitePackages} = resolvePythonRuntime();
const pythonOptions = { env:pythonEnvironment(sitePackages),windowsHide:true };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const tender = '工期为３０\r\n  天，按期验收。';
const row = {title:'工期',quote:'工期为30天，按期验收。',detail:'确定工期'};
const chapter = {id:'quality',title:'质量',level:1,mode:'ai_free',strength:'moderate',reference:'',targetWords:640,guidance:'先写质量控制'};
const manual = {...chapter,id:'locked',title:'手写',level:2,mode:'manual'};
const historical = '现场质量负责人组织复检抽样试验并记录实际检测参数及时向监理机构提交材料试验结论以便统一归档追踪施工过程';
const source = {docId:17,label:'旧方案',text:historical};
const projectId = 'chat-project';

async function cli(root, ...args) {
  const file = path.join(root,'tools/tech_kit.py');
  try { return JSON.parse((await exec(python,pythonScriptArgs(file,...args),{...pythonOptions,cwd:root})).stdout); }
  catch (error) { if (error.stdout?.trim()) throw new Error(JSON.parse(error.stdout).error); throw error; }
}
async function py(root, code, ...args) {
  return (await exec(python,['-B','-X','utf8','-c',isolatedPathSetup + code,...args],{...pythonOptions,cwd:root})).stdout;
}
async function register(studio, runTurn, send = () => {}, { tasks = new Map(), run = ctx => runTechnical(ctx,{runTurn}) } = {}) {
  const file = require.resolve('../electron/ipc/technicalIpc.cjs');
  const load = createRequire(file);
  const handlers = new Map();
  const module = {exports:{}};
  const evaluate = vm.runInThisContext('(function(require,module){\n' + await fs.readFile(file,'utf8') + '\n})',{filename:file});
  evaluate(name=> name === 'electron' ? {dialog:{}} : name === './ipcGuard.cjs' ?
    {registerGuarded:(name, handler)=>handlers.set(name,handler)} : load(name),module);
  const sender = new EventEmitter();
  sender.isDestroyed = () => false;
  sender.send = send;
  const index = {async info(id){return {doc_id:id,doc_type:'技术资料',subject:source.label}},async excerpt(){return historical}};
  module.exports.registerTechnicalIpc({docIndexService:index,configStore:{load:()=>({})}},studio,tasks,{runTechnical:run});
  const invoke = async (channel,...args)=> handlers.get('technical:'+channel)({sender},...args);
  invoke.from = async (owner,channel,...args)=> handlers.get('technical:'+channel)({sender:owner},...args);
  invoke.sender = sender;
  return invoke;
}

test('同一窗口可并行运行不同项目的技术标，关闭窗口会停止所属任务', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'parallel-technical-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const studio = createStudioStore({getProject:id=>id === 'a' || id === 'b',getProjectDir:id=>path.join(root,id)});
  const tasks = new Map();
  const ipc = await register(studio, undefined, undefined, { tasks,
    run: ({signal}) => new Promise(resolve => signal.addEventListener('abort',resolve,{once:true})) });
  const input = {action:'search',prompt:'施工部署'};
  const first = ipc('run','a',input,0);
  const second = ipc('run','b',input,0);
  const finished = Promise.allSettled([first,second]);
  try {
    assert.deepEqual([...tasks.keys()],['a','b']);
    assert.equal(await ipc.from(new EventEmitter(),'cancel','a'),false);
    await assert.rejects(ipc('run','a',input,0),/本项目正在运行/);
  } finally { ipc.sender.emit('destroyed'); }
  for (const result of await finished) {
    assert.equal(result.status,'rejected');
    assert.match(result.reason.message,/已停止技术标任务/);
  }
  assert.equal(tasks.size,0);
  assert.equal(ipc.sender.listenerCount('destroyed'),0);
});

test('new outline ignores arbitrary or missing IDs and smooths levels; exact tender spans win over normalized matches', () => {
  const proposed = [{id:'untrusted',title:'甲',level:4},{title:'乙',level:5},{id:'untrusted',title:'丙',level:6}];
  const outline = restoreChapters(proposed,[]);
  assert.deepEqual(outline.map(c=>c.level),[1,2,3]);
  assert.equal(new Set(outline.map(c=>c.id)).size,3);
  assert.ok(outline.every(c=>/^[a-f0-9-]{36}$/.test(c.id)));
  assert.throws(()=>restoreChapters([{...proposed[0],level:1}],[chapter]),/未知/);
  const exact = { ...row, quote:'３０' };
  assert.deepEqual(grounded([row,exact,{...row,quote:'凭空条款'}],tender),[{...row,quote:tender},exact]);
  assert.deepEqual(grounded([{...row,quote:'A'}],'Ａ，A'),[{...row,quote:'A'}]);
  assert.deepEqual(grounded([{...row,quote:'f'}],'ﬃ'),[]);
});

test('chat tools edit real DOCX files, check, commit atomically and undo only the latest AI turn', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(),'technical-chat-'));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  const studio = createStudioStore({getProject:id=>id===projectId,getProjectDir:()=>project});
  const store = createChapterStore(studio);
  studio.update(projectId,{tender:{name:'招文',text:tender}},0);
  studio.update(projectId,{business:{companyName:'示例咨询公司'}},1);
  const input = {chapters:[chapter,manual],clauses:[],analysis:'',preferences:{length:'详细',tableDensity:'适中'},
    documents:{},stylePreset:{blind:true},stale:true};
  const template = path.join(project,'user.docx');
  await fs.writeFile(template,await createChapter({...chapter,text:'用户已手改 原句后半'}));
  await py(project,[
    'import sys,base64', 'from io import BytesIO', 'from docx import Document', 'p=sys.argv[1]', 'd=Document(p)',
    'body=d.paragraphs[1]', 'body.clear()', 'body.add_run("用户已手改 原句").bold=True', 'body.add_run("后半")',
    'body.runs[1].add_picture(BytesIO(base64.b64decode(sys.argv[2])))', 'd.add_table(1,1).cell(0,0).text="用户表格"', 'd.save(p)',
  ].join('\n'),template,png);
  const original = await fs.readFile(template);
  const locked = await createChapter({...manual,text:'不可修改的手写内容'});
  const before = await store.save(projectId,input,2,[{id:chapter.id,bytes:original},{id:manual.id,bytes:locked}]);
  let newId, turn = 0;
  const bible = '# 项目设定集\n工期：30 天。\n质量目标：按招文验收。\n';
  const opening = '质量XXX待补充';
  const progress = [];
  const invoke = await register(studio,async ({workspace,threadId,onThreadStarted,onEvent})=>{
    turn++;
    assert.equal(threadId,turn===1 ? undefined : 'coauthor-thread');
    await onThreadStarted('coauthor-thread');
    const status = await cli(workspace,'status');
    const work = name=>path.join(workspace,'work',name);
    if(turn===1) {
      await onEvent({type:'thread.started'});
      assert.equal(status.hasBible,false);
      assert.deepEqual(await cli(workspace,'read-bible'),{ok:true,exists:false,text:''});
      await fs.writeFile(work('drafts/项目事实.md'),bible);
      assert.deepEqual(await cli(workspace,'save-bible','--file','work/drafts/项目事实.md'),
        {ok:true,path:'work/project_bible.md',chars:bible.length});
      assert.deepEqual(await cli(workspace,'read-bible'),{ok:true,exists:true,text:bible});
      assert.deepEqual(status.preferences,input.preferences);
      assert.equal(status.clauseCount,0);
      assert.deepEqual(status.chapters.map(c=>[c.id,c.targetWords,c.guidance,c.words>0]),[
        ['quality',640,'先写质量控制',true],['locked',640,'先写质量控制',true],
      ]);
      assert.match((await cli(workspace,'read','--id','quality')).text,/用户已手改 原句后半[\s\S]*用户表格/);
      await fs.writeFile(work('outline.json'),JSON.stringify({chapters:[{id:chapter.id,title:chapter.title,level:3},
        {id:'made-up',title:'资源计划',level:5,targetWords:800,guidance:'先列表'},{id:manual.id,title:manual.title,level:2}]}));
      const {chapters} = await cli(workspace,'write-outline','--file','work/outline.json');
      newId=chapters[1].id;
      assert.notEqual(newId,'made-up');
      assert.deepEqual(chapters.map(c=>c.level),[1,2,2]);
      assert.equal(chapters[0].mode,chapter.mode);
      assert.equal(chapters[1].guidance,'先列表');
      await fs.writeFile(work('clauses.json'),JSON.stringify({clauses:[row],analysis:'工期按招文'}));
      assert.equal((await cli(workspace,'save-clauses','--file','work/clauses.json')).clauseCount,1);
      await fs.writeFile(work('draft.md'),opening+'\n\n## 设备配置\n\n|设备|用途|\n|---|---|\n|**测量仪**|示例咨询公司放线|\n\n'+historical);
      await assert.rejects(cli(workspace,'write-chapter','--id',manual.id,'--file','work/draft.md'), /manual/);
      const item = {type:'command_execution', command:'python tools/tech_kit.py write-chapter --id ' + newId + ' --file /private/draft.md'};
      await onEvent({type:'item.started',item});
      await cli(workspace,'write-chapter','--id',newId,'--file','work/draft.md');
      await onEvent({type:'item.completed',item});
      await onEvent({type:'item.completed',item:{type:'reasoning',text:'原始内容不外显',summary:'已核对资源计划。'}});
      const storedSummary = JSON.parse(await fs.readFile(work('chapter_summaries.json'),'utf8'))[newId];
      assert.equal(storedSummary.words,(opening+'设备配置设备用途测量仪示例咨询公司放线'+historical).length);
      assert.equal(storedSummary.tables,1);
      assert.equal(storedSummary.images,0);
      assert.deepEqual(storedSummary.headings,['设备配置']);
      assert.equal(storedSummary.firstParagraph,opening);
      assert.equal((await cli(workspace,'patch-chapter','--id',chapter.id,'--find','原句后','--replace','新句')).replaced,1);
      const summaries = (await cli(workspace,'summaries')).chapters;
      const patched = summaries.find(c=>c.id===chapter.id);
      assert.equal(patched.firstParagraph,'用户已手改 新句半');
      assert.equal(patched.tables,1);
      assert.equal(patched.images,1);
      assert.deepEqual(summaries.find(c=>c.id===newId),{id:newId,title:'资源计划',words:storedSummary.words,
        tables:1,images:0,headings:['设备配置'],firstParagraph:opening});
      await assert.rejects(cli(workspace,'patch-chapter','--id',chapter.id,'--find','不存在','--replace','某句'), /唯一/);
      const readback = await cli(workspace,'read','--id',chapter.id);
      assert.match(readback.text,/用户已手改 新句半/);
      assert.match(readback.text,/用户表格/);
      const structure = await py(workspace,[
        'from docx import Document', 'd=Document("work/chapters/quality.docx")',
        'print(len(d.inline_shapes), len(d.tables), d.paragraphs[1].runs[0].bold)',
      ].join('\n'));
      assert.equal(structure.trim(),'1 1 True');
      assert.match((await cli(workspace,'read','--id',newId)).text,/测量仪\t示例咨询公司放线/);
      const check = await cli(workspace,'check');
      assert.deepEqual(check.placeholders,[{id:newId,matches:['XXX','待补充']}]);
      assert.deepEqual(check.blindLeaks,[{id:newId,matches:['示例咨询公司']}]);
      await fs.writeFile(work('excerpt-audit.jsonl'),'{"doc_id":17,"keyword":"质量"}\n');
      await fs.writeFile(work('chapters/locked.docx'),original); // Even direct sandbox writes cannot replace manual content.
      await fs.writeFile(work('reply.md'),'已编写资源计划并保留用户表格。');
    } else if(turn===2) {
      assert.equal(status.hasBible,true);
      assert.equal(await fs.readFile(work('project_bible.md'),'utf8'),bible);
      assert.deepEqual(status.chapters.map(({id,tables,images})=>[id,tables,images]),
        [[chapter.id,1,1],[newId,1,0],[manual.id,0,0]]);
      await fs.writeFile(work('output.json'),JSON.stringify({reply:'没有需要改动的内容。'}));
    } else {
      await fs.writeFile(work('draft.md'),'第二轮的新正文');
      await cli(workspace,'write-chapter','--id',newId,'--file','work/draft.md');
      await fs.writeFile(work('reply.md'),'更新资源计划。');
    }
    return {completed:true};
  }, (channel,payload)=>{ if (channel==='technical:progress') progress.push(payload); });
  const chat = revision=>invoke('run',projectId,{action:'chat',prompt:'共编施工技术标'},revision);
  const changed = await chat(before.revision);
  assert.deepEqual(progress.map(event=>event.activity),[
    {kind:'status',text:'正在准备技术标协作'}, {kind:'status',text:'智能协作者已启动'},
    {kind:'action',text:'写入章节：资源计划'}, {kind:'thought',text:'已核对资源计划。'},
    {kind:'status',text:'正在核对本轮改动'},
  ]);
  assert.ok(progress.every(event=>event.projectId===projectId && event.message===event.activity.text));
  assert.equal(changed.reply,'已编写资源计划并保留用户表格。');
  assert.deepEqual(changed.changedChapterIds,[chapter.id,newId]);
  assert.deepEqual(changed.sources,[source]);
  assert.deepEqual(changed.checkIssues.copiedChapters,[newId]);
  assert.equal(changed.canUndo,true);
  assert.equal(changed.outlineChanged,true);
  assert.equal(changed.clausesChanged,true);
  assert.equal(changed.state.technical.stale,false);
  assert.deepEqual(changed.state.technical.clauses,[{...row,quote:tender}]);
  assert.deepEqual(await store.read(projectId,manual.id,changed.state.revision), locked);
  assert.notDeepEqual(await store.read(projectId,chapter.id,changed.state.revision), original);
  const noop = await chat(changed.state.revision);
  assert.equal(noop.state.revision,changed.state.revision);
  assert.equal(noop.canUndo,true);
  const second = await chat(noop.state.revision);
  assert.deepEqual(second.changedChapterIds,[newId]);
  const undone = await invoke('undo',projectId,second.state.revision);
  assert.deepEqual(undone.technical,changed.state.technical);
  await assert.rejects(invoke('undo',projectId,undone.revision),/没有可撤销/);
});

test('thread rotates at both persisted limits, observes both usage shapes, and preserves project memory', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(),'technical-thread-limits-'));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  const stateFile = path.join(project,'technical_workspace/work/state.json');
  const runs = [];
  let event;
  const run = nextEvent => {
    event = nextEvent;
    return runTechnical({projectDir:project,input:{action:'chat',prompt:'继续写书'},tender}, {async runTurn(options) {
      const id = options.threadId || 'thread-' + (runs.length + 1);
      runs.push({threadId:options.threadId,prompt:options.prompt});
      assert.match(options.prompt,/status、read-bible、summaries/);
      await options.onThreadStarted(id);
      if (event) await options.onEvent(event);
      await fs.writeFile(path.join(options.workspace,'work/reply.md'),'已核对。');
      return {completed:true,threadId:id};
    }});
  };
  const load = async()=>JSON.parse(await fs.readFile(stateFile,'utf8'));
  const seed = async patch=>fs.writeFile(stateFile,JSON.stringify({...await load(),...patch}));
  await run({type:'turn.completed',usage:{input_tokens:3000}});
  const first = await load();
  assert.equal(first.turns,1);
  assert.equal(first.lastInputTokens,3000);
  const bibleFile = path.join(path.dirname(stateFile),'project_bible.md');
  await fs.writeFile(bibleFile,'项目事实保留');
  await seed({turns:5,lastInputTokens:119999});
  await run({type:'turn.completed',turn:{usage:{input_tokens:117000}}});
  assert.equal(runs[1].threadId,'thread-1');
  assert.equal((await load()).turns,6);
  assert.equal((await load()).lastInputTokens,117000);
  await run();
  assert.equal(runs[2].threadId,undefined);
  assert.equal((await load()).threadId,'thread-3');
  assert.equal((await load()).turns,1);
  assert.equal((await load()).lastInputTokens,0);
  await run({type:'turn.completed',turn:{usage:{input_tokens:120000}}});
  assert.equal(runs[3].threadId,'thread-3');
  assert.equal((await load()).turns,2);
  assert.equal((await load()).lastInputTokens,120000);
  await run({type:'turn.completed',usage:{input_tokens:9200}});
  assert.equal(runs[4].threadId,undefined);
  assert.equal((await load()).threadId,'thread-5');
  assert.equal((await load()).turns,1);
  assert.equal((await load()).lastInputTokens,9200);
  assert.equal(await fs.readFile(bibleFile,'utf8'),'项目事实保留');
});

test('a copy-check rewrite reuses its current thread even after observing the token threshold and counts once', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(),'technical-rewrite-budget-'));
  t.after(()=>fs.rm(project,{recursive:true,force:true}));
  const seen = [];
  const result = await runTechnical({projectDir:project,tender,input:{action:'generate', chapter:{...chapter,mode:'reference',reference:historical}}},
    {async runTurn(options) {
      seen.push(options.threadId);
      await options.onThreadStarted('rewrite-thread');
      if (seen.length === 1) await options.onEvent({type:'turn.completed',usage:{input_tokens:135000}});
      await fs.writeFile(path.join(options.workspace,'work/output.json'), JSON.stringify({text:seen.length === 1 ? historical : '试验员现场复测。'}));
      return {completed:true};
    }});
  assert.equal(result.text,'试验员现场复测。');
  assert.deepEqual(seen,[undefined,'rewrite-thread']);
  const state = JSON.parse(await fs.readFile(path.join(project,'technical_workspace/work/state.json'),'utf8'));
  assert.equal(state.turns,1);
  assert.equal(state.lastInputTokens,135000);
});

test('草稿批量验收复用 Word 统计与暗标检查，按目录落盘并跳过手写锁定章', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'technical-batch-drafts-'));
  t.after(() => fs.rm(project, {recursive:true, force:true}));
  const entry = (id, title, targetWords = 1000) => ({...chapter, id, title, level:2, targetWords});
  const chapters = [chapter, entry('ready','工序质量'), entry('short','工期控制'), entry('absent','责任分工'),
    entry('dirty','设备复核',0), entry('empty','竣工交接'), entry('broken','验收留痕'), {...manual,id:'manual'}];
  const locked = await createChapter({...manual,text:'锁定原稿与图表不得覆盖。'});
  const full = '复核工序记录与检验批。'.repeat(90);
  const table = '|项目|频次|\n|---|---|\n|实测|每批|';
  const technical = {chapters, clauses:[], analysis:'', documents:{manual:{}}, stylePreset:{strictBlind:true}};
  const result = await runTechnical({projectDir:project,tender,technical,blindKeywords:['示例咨询公司'],
    input:{action:'chat',prompt:'批量起草各组章节'},readChapter:async () => locked}, {async runTurn(options) {
    assert.match(options.prompt,/五段工程槽位法.*检查|五段工程槽位法.*管道表/u);
    assert.match(options.prompt,/check-drafts --ids/u);
    assert.match(options.prompt,/commit-drafts.*严禁主 Agent.*apply_patch/u);
    const {workspace} = options;
    const draft = (id, text) => fs.writeFile(path.join(workspace,'work','drafts',id + '.md'),text);
    const tool = (...args) => cli(workspace,...args);
    await draft('ready','## 工序质量\n\n' + full + '\n\n' + table);
    await draft('short','测'.repeat(849));
    await draft('dirty','**示例 咨询公司** 提供设备：XXX，待补充，【】。');
    await draft('empty','## 竣工交接\n\n');
    await draft('manual','禁止覆盖的旧草稿');
    const inspected = await tool('check-drafts');
    assert.deepEqual(inspected.chapters.map(({id,status}) => [id,status]),[
      ['ready','ok'],['short','under'],['absent','missing'],['dirty','needs_fix'],['empty','missing'],['broken','missing'],
    ]);
    assert.deepEqual(inspected.underIds,['short']);
    assert.deepEqual(inspected.missingIds,['absent','empty','broken']);
    assert.deepEqual(inspected.fixIds,['dirty']);
    assert.equal(inspected.okCount,1);
    assert.equal(inspected.totalChapters,6);
    assert.equal(inspected.totalTables,1);
    assert.equal(inspected.totalWords,inspected.chapters.reduce((sum,row) => sum + row.actualWords,0));
    assert.equal(inspected.estimatedPages,Math.round((inspected.totalWords / 580 + 0.35) * 10) / 10);
    const {chapters:filtered} = await tool('check-drafts','--ids','dirty, ready');
    assert.deepEqual(filtered.map(row => row.id),['ready','dirty']);
    assert.equal(filtered[0].actualWords,full.length + '项目频次实测每批'.length);
    assert.deepEqual(filtered[1].placeholders,['XXX','待补充','【】']);
    assert.deepEqual(filtered[1].blindLeaks,['示例咨询公司']);
    await assert.rejects(tool('check-drafts','--ids','../ready'),/有效章节 ID/u);
    await assert.rejects(tool('check-drafts','--ids','unknown'),/当前目录/u);
    await assert.rejects(fs.stat(path.join(workspace,'work','chapters','ready.docx')), {code:'ENOENT'});

    await fs.symlink(path.join(workspace,'work','chapters'),path.join(workspace,'work','drafts','broken.md'),'junction');
    await assert.rejects(tool('check-drafts','--ids','broken'),/无符号链接/u);
    await draft('short','测'.repeat(850));
    await draft('dirty','复验设备误差并由监理员归档。');
    assert.equal((await tool('check-drafts','--ids','ready,short,dirty')).okCount,3);
    const published = await tool('commit-drafts');
    assert.deepEqual(published.committed,['ready','short','dirty']);
    assert.deepEqual(published.skipped,['quality','absent','empty','manual']);
    assert.equal(published.failed.length,1);
    assert.equal(published.failed[0].id,'broken');
    assert.match(published.failed[0].error,/无符号链接/u);
    assert.deepEqual(await fs.readFile(path.join(workspace,'work','chapters','manual.docx')),locked);
    assert.equal((await tool('read','--id','dirty')).text.split('\n').at(-1),'复验设备误差并由监理员归档。');
    let cache = JSON.parse(await fs.readFile(path.join(workspace,'work','chapter_summaries.json'),'utf8'));
    assert.equal(cache.ready.words,filtered[0].actualWords);
    assert.equal(cache.ready.tables,1);
    assert.equal(cache.short.firstParagraph,'测'.repeat(120));
    await draft('dirty','先验收复检数据，再归档。');
    assert.deepEqual(await tool('commit-drafts','--ids','manual,dirty,absent'),{
      committed:['dirty'],skipped:['absent','manual'],failed:[],
    });
    cache = JSON.parse(await fs.readFile(path.join(workspace,'work','chapter_summaries.json'),'utf8'));
    assert.equal(cache.dirty.firstParagraph,'先验收复检数据，再归档。');
    await fs.writeFile(path.join(workspace,'work','reply.md'),'草稿已核验。');
    return {completed:true};
  }});
  assert.deepEqual(result.changedChapterIds,['ready','short','dirty']);
});

test('tech_kit status 与 check 输出全书页数预算、偏薄章节及 under/ok/over 状态', async t => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'technical-page-budget-'));
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  const root = path.join(project, 'technical_workspace');
  const work = path.join(root, 'work');
  const tools = path.join(root, 'tools');
  await fs.mkdir(path.join(work, 'chapters'), { recursive: true });
  await fs.mkdir(tools, { recursive: true });
  for (const [src, name] of [
    ['../electron/services/technical/tech_kit.py', 'tech_kit.py'],
    ['../electron/services/technical/wordExport.py', 'wordExport.py'],
    ['../electron/services/export/templateStyle.py', 'templateStyle.py'],
    ['../electron/services/export/paragraphFormat.py', 'paragraphFormat.py'],
    ['../electron/services/export/wordCore.py', 'wordCore.py'],
  ]) {
    await fs.writeFile(path.join(tools, name), await fs.readFile(path.resolve(__dirname, src)));
  }

  const writeBook = async (preferences, chapters) => {
    await fs.writeFile(path.join(work, 'book.json'), JSON.stringify({
      chapters, clauses: [], analysis: '', preferences, blind: false, strictBlind: false, blindKeywords: [],
    }));
  };

  const c1 = { id: 'c1', title: '第一章 施工部署', level: 1, mode: 'ai_free', strength: 'moderate', reference: '', targetWords: 1000 };
  const c2 = { id: 'c2', title: '手写锁定章', level: 2, mode: 'manual', strength: 'moderate', reference: '', targetWords: 1000 };
  await writeBook({}, [c1, c2]);
  await fs.writeFile(path.join(work, 'draft.md'), '施工措施细则'.repeat(50) + '\n\n|项|值|\n|---|---|\n|1|2|\n');
  await cli(root, 'write-chapter', '--id', 'c1', '--file', 'work/draft.md');
  await fs.writeFile(path.join(work, 'chapters/c2.docx'), await createChapter({ ...c2, text: '手写短文' }));

  const stDefault = await cli(root, 'status');
  assert.equal(stDefault.pageBudget.targetPages, 200);
  assert.equal(stDefault.pageBudget.minPages, 160);
  assert.equal(stDefault.pageBudget.maxPages, null);
  assert.equal(stDefault.totalTables, 1);
  assert.ok(stDefault.totalWords > 300);
  assert.equal(stDefault.estimatedPages, Math.round((stDefault.totalWords / 580 + 0.35) * 10) / 10);

  const chkUnder = await cli(root, 'check');
  assert.equal(chkUnder.pageSummary.status, 'under');
  assert.deepEqual(chkUnder.shortChapters.map(item => item.id), ['c1']);

  // Verify maxPages rules: 500, 300, 100, 80, and over/ok transitions
  for (const [maxPages, minPages, targetPages] of [
    [500, 400, 460],
    [300, 240, 276],
    [100, 80, 92],
    [80, 70, 75],
  ]) {
    await writeBook({ maxPages }, [c1, c2]);
    const st = await cli(root, 'status');
    assert.deepEqual(st.pageBudget, { minPages, targetPages, maxPages, targetTotalWords: targetPages * 500 });
  }

  // Test ok and over with maxPages: 3 (minPages: 2, maxPages: 3)
  await writeBook({ maxPages: 3 }, [c1]);
  await fs.writeFile(path.join(work, 'ok.md'), '工期控制细则'.repeat(200));
  await cli(root, 'write-chapter', '--id', 'c1', '--file', 'work/ok.md');
  const chkOk = await cli(root, 'check');
  assert.equal(chkOk.pageSummary.status, 'ok');
  assert.deepEqual(chkOk.shortChapters, []);
  await fs.writeFile(path.join(work, 'over.md'), '工期控制细则'.repeat(400));
  await cli(root, 'write-chapter', '--id', 'c1', '--file', 'work/over.md');
  const chkOver = await cli(root, 'check');
  assert.equal(chkOver.pageSummary.status, 'over');
});
