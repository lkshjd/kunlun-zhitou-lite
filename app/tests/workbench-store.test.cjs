const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {createProjectStore} = require('../electron/services/projectStore.cjs');
const {getWorkspaceDir} = require('../electron/utils/paths.cjs');
const {createWorkbenchStore} = require('../electron/services/workbenchStore.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-workbench-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const app = {getPath:()=>root};
  const projects = createProjectStore(app);
  const project = projects.createProject({name:'A'});
  const scope = Number(crypto.createHash('sha256').update(project.id).digest().readBigUInt64BE() >> 12n);
  const open = () => createWorkbenchStore(app,projects);
  const row = (rev,out='第一稿')=>({id:17,project:scope,kind:'doc',name:'投标书',rev,created:'2026-01-01',stamp:'2026-01-02',data:{mode:'技术方案',out}});
  return {open, scope, row, projects, project, dir:projects.getProjectDir(project.id),shared:getWorkspaceDir(app)};
}

test('草稿随项目改名、重启保留，历史可读，两个窗口只有一个能更新同一修订',async t=>{
  const {open,row,projects,project,dir}=fixture(t);
  const api=open();
  await api.execute('save',{row:row(1)});
  const attempts=await Promise.allSettled(['甲','乙'].map(out=>api.execute('save',{row:row(2,out)})));
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  assert.match(attempts.find(x=>x.status==='rejected').reason.message,/版本|更新/);
  assert.ok(fs.existsSync(path.join(dir,'workbench')));
  projects.updateProject(project.id,{name:'B'});
  const next=open();
  assert.equal((await next.execute('read',{id:17,version:1})).data.out,'第一稿');
  const current=await next.execute('read',{id:17});
  assert.equal(current.rev,2);
  assert.deepEqual(current.history.map(x=>x.id),[1]);
  const [summary]=await next.execute('list');
  assert.equal(summary.written,true);
  assert.equal(summary.data,undefined);
  await assert.rejects(next.execute('save',{row:{...row(3),project:9999}}),/项目/);
  projects.deleteProject(project.id);
  assert.deepEqual(await next.execute('list'),[]);
  await assert.rejects(next.execute('save',{row:row(3)}),/项目/);
  assert.equal(fs.existsSync(dir),false);
});

test('迁移可重试，不能覆盖新稿，未归属草稿、共享年度材料独立保留',async t=>{
  const {open,row,projects,project}=fixture(t);
  const api=open();
  const old=row(1);
  await api.execute('importRow',{row:old});
  await open().execute('importRow',{row:old});
  await api.execute('importRow',{row:row(2,'新稿')});
  await api.execute('importRow',{row:old});
  await assert.rejects(api.execute('importRow',{row:row(2,'冲突稿')}),/冲突/);
  await api.execute('importRow',{row:{...old,id:41,project:0}});
  await api.execute('prefSave',{key:'materials:工程/企业',value:{year:'2026'}});
  await api.execute('prefSave',{key:'materials:工程/企业',value:{year:'2025'},migrating:true});
  const current=await open().execute('read',{id:17});
  assert.equal(current.data.out,'新稿');
  assert.equal(current.history.length,1);
  projects.deleteProject(project.id);
  assert.equal((await open().execute('read',{id:41})).data.out,'第一稿');
  assert.equal((await open().execute('prefRead',{key:'materials:工程/企业'})).year,'2026');
});

test('附件按块校验且未完成不可见，重启后可从项目备份读取，失效导入凭证不会持久化',async t=>{
  const {open,row,dir,shared}=fixture(t);
  const api=open();
  const key=crypto.randomUUID();
  const input={key,name:'投标原件.pdf',type:'application/pdf',size:6,modified:17,meta:{count:1,text:'原件',review:'old',importToken:'old'}};
  const token=await api.execute('fileBegin',input);
  await api.execute('fileChunk',{token,offset:0,bytes:Uint8Array.of(37,80)});
  await assert.rejects(api.execute('fileChunk',{token,offset:0,bytes:Uint8Array.of(1)}),/顺序|位置/);
  await assert.rejects(api.execute('fileFinish',{token}),/完整|大小/);
  assert.equal(await api.execute('fileInfo',{key}),undefined);
  await api.execute('fileChunk',{token,offset:2,bytes:Uint8Array.of(68,70,10,11)});
  await api.execute('fileFinish',{token});
  const first=row(1);
  first.data.rich_out='KL-PAPER-1\n'+JSON.stringify({k:'photo',proofKey:key});
  await api.execute('save',{row:first});
  await api.execute('save',{row:row(2)});
  assert.ok(fs.readdirSync(path.join(dir,'workbench'),{recursive:true}).some(n=>n.endsWith('.pdf')));
  fs.renameSync(path.join(shared,'workbench'),path.join(shared,'offline'));
  const reopened=open();
  const file=await reopened.execute('fileInfo',{key});
  assert.equal(file.name,'投标原件.pdf');
  assert.deepEqual(file.meta,{count:1,text:'原件'});
  assert.deepEqual([...await reopened.execute('fileRead',{key,offset:2})],[68,70,10,11]);
  assert.ok((await reopened.attachment(key)).endsWith('.pdf'));
  await assert.rejects(api.execute('fileInfo',{key:'../user_config.json'}),/标识/);
  const duplicate=await reopened.execute('fileBegin',input);
  await reopened.execute('fileChunk',{token:duplicate,offset:0,bytes:Uint8Array.of(1,2,3,4,5,6)});
  await assert.rejects(reopened.execute('fileFinish',{token:duplicate}),/冲突/);
  fs.writeFileSync(await reopened.attachment(key),Buffer.from([37,80,68,70,10,99]));
  await assert.rejects(reopened.execute('fileRead',{key,offset:0,reader:crypto.randomUUID()}),/校验|损坏/);
});

test('版本正文校验失败时拒绝加载，不会静默返回空稿',async t=>{
  const {open,row,dir}=fixture(t);
  await open().execute('save',{row:row(1)});
  const base=path.join(dir,'workbench');
  const name=fs.readdirSync(base,{recursive:true}).find(n=>n.endsWith('.json')&&fs.readFileSync(path.join(base,n),'utf8').includes('第一稿'));
  fs.writeFileSync(path.join(base,name),'{}');
  await assert.rejects(open().execute('read',{id:17}),/校验|损坏/);
});

test('只绑定当前项目内已保存的技术稿，旧窗口不能抢占主稿或确认过期修订',async t=>{
  const {open,scope:project,row}=fixture(t);
  const api=open(),entry={docId:17,docRev:1,nativeRevision:3,tenderRevision:1,digest:'a'.repeat(64),sections:[]};
  await api.execute('save',{row:row(1)});
  assert.equal(await api.execute('binding',{project}),undefined);
  const saved=await api.execute('bind',{project,expected:0,entry});
  assert.equal(saved.version,1);
  assert.deepEqual(await open().execute('binding',{project}),saved);
  await assert.rejects(api.execute('bind',{project,expected:0,entry}),/主稿/);
  await assert.rejects(api.execute('bind',{project:42,expected:0,entry}),/项目/);
  await api.execute('save',{row:row(2)});
  await assert.rejects(api.execute('bind',{project,expected:1,entry}),/版本/);
  const biz=row(1);biz.id=18;biz.data.mode='商务标';
  await api.execute('save',{row:biz});
  await assert.rejects(api.execute('bind',{project,expected:1,entry:{...entry,docId:18}}),/技术稿/);
});
