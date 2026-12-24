import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFile} from 'node:fs/promises';

// Use the same TS sources as the renderer. No generated JS or test-only product switches.
async function load(name){
  const code=await readFile(new URL('../src/workbench/'+name+'.ts',import.meta.url),'utf8');
  const result=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  return import('data:text/javascript;base64,'+Buffer.from(result.outputText).toString('base64'));
}
const kbApi=await load('knowledgeApi');
const bridge=await load('nativeBridge');

test('8766 离线退避 60 秒，禁止重复写入；业务校验报错不影响后续查询',async t=>{
  const {kb}=kbApi;
  t.mock.timers.enable({apis:['Date'],now:1000});
  let count=0;
  t.mock.method(globalThis,'fetch',async ()=>{
    count++;
    if(count===1)throw new TypeError('Failed to fetch');
    if(count===2)return Response.json({error:'缺少标题'},{status:400});
    return Response.json([{id:'u4',name:'回执'}]);
  });
  await assert.rejects(kb('resources',{}),/离线|未连接/);
  t.mock.timers.tick(59999);
  await assert.rejects(kb('add',{body:'不应重试提交'}),/离线|未连接/);
  assert.equal(count,1);
  t.mock.timers.tick(1);
  await assert.rejects(kb('add',{}),/缺少标题/);
  assert.deepEqual(await kb('resources',{}),[{id:'u4',name:'回执'}]);
});
test('索引预览先查范围，高清渲染异常可看同页缩略图，正式选材禁止降级',async()=>{
  assert.equal(typeof bridge.indexPage,'function');
  const index={info:async()=>({page_count:3}),render:async()=>{throw Error('RENDER_FAIL')},
    sheet:async(id,first,last)=>({doc_id:id,first_page:first,last_page:last,data:'data:image/png;base64,YQ=='})};
  const preview=await bridge.indexPage(index,9,10);
  assert.deepEqual([preview.page,preview.total,preview.thumbnail,preview.mime],[3,3,true,'image/png']);
  await assert.rejects(bridge.indexPage(index,9,10,true),/页/);
  await assert.rejects(bridge.indexPage(index,9,2,true),/高清|RENDER_FAIL/);
  index.sheet=async()=>({doc_id:10,first_page:1,last_page:2,data:'data:image/png;base64,YQ=='});
  await assert.rejects(bridge.indexPage(index,9,1),/页|原件/);
});
test('投标人资料仅回填同一主体的空白字段，不覆盖手填文字',()=>{
  assert.equal(typeof bridge.fillBidder,'function');
  const text='项目名称：____\n投标人：____\n法定代表人：____\n注册地址：甲路\n统一社会信用代码：____\n联系电话：____';
  const facts={bidder_name:'甲公司',legal_rep:'李某',credit_code:'9133',contact_phone:'123',address:'乙路'};
  const filled=bridge.fillBidder(text,{name:'工程',company:'甲公司'},facts);
  assert.equal(filled,'项目名称：工程\n投标人：甲公司\n法定代表人：李某\n注册地址：甲路\n统一社会信用代码：9133\n联系电话：123');
  assert.doesNotMatch(bridge.fillBidder(text,{company:'乙公司'},facts),/甲公司|李某|9133|123/);
});
test('只把勾选的当前规则传入模型，已经删除的选项不能静默略过',()=>{
  assert.equal(typeof bridge.reviewPrompts,'function');
  const rules=[{id:'g',category:'商务',name:'资质',items:[{id:'p',name:'期限',prompt:'核对日期'},{id:'q',name:'精度',prompt:'不要发送'}]}];
  assert.deepEqual(bridge.reviewPrompts(rules,[JSON.stringify(['g','p'])]),['【商务 / 资质】期限：核对日期']);
  assert.throws(()=>bridge.reviewPrompts([],['removed']),/规则/);
});
test('技术稿按原生 ID 或标题识别章节，保留人工锁、引用强度和字数，不按旧顺序挪用章节',()=>{
  const list=[{id:'a',title:'总则',level:1},{id:'b',title:'质量',level:1}];
  const blocks=[{k:'h1',r:[{t:'质量'}]},{k:'p',r:[{t:'正文'}]},{k:'h1',r:[{t:'新增'}]},{k:'h1',r:[{t:'总则'}]}];
  const sections=bridge.technicalSections([{title:'总则',manual:true},{title:'质量',mode:'source',degree:'light',excerpt:'参考',words:'1300'}],blocks,list);
  assert.deepEqual(sections.map(x=>x.chapter.id).filter(x=>['a','b'].includes(x)),['b','a']);
  assert.equal(sections[0].chapter.targetWords,1300);
  assert.equal(sections[0].chapter.strength,'light');
  assert.equal(sections[0].chapter.reference,'参考');
  assert.equal(sections[0].chapter.mode,'reference');
  assert.equal(sections[2].chapter.mode,'manual');
  assert.equal(bridge.nativeChapter({title:'章节',mode:'source',degree:'full'}).strength,'exact');
  const [chapter]=bridge.technicalSections([{title:'正文',level:1}],[],[]);
  assert.equal(chapter.chapter.title,'正文');
  assert.throws(()=>bridge.technicalPrefs({targetPages:100,maxPages:90}),/上限/);
  assert.deepEqual(bridge.technicalPrefs({targetPages:'70',maxPages:'90',tables:'light',length:'detailed'}),{targetPages:70,maxPages:90,tableDensity:'light',length:'detailed'});
});

test('主稿的冲突判断保护既有原生稿、其他技术稿和同时修改的两端',()=>{
  const bound={docId:5,nativeRevision:2,tenderRevision:1,digest:'same'};
  const status=(patch={})=>bridge.syncKind({id:5,binding:bound,native:true,nativeRevision:2,tenderRevision:1,digest:'same',matches:true,...patch});
  assert.equal(status(),'synced');
  assert.equal(status({nativeRevision:3}),'native');
  assert.equal(status({digest:'new'}),'desk');
  assert.equal(status({digest:'new',nativeRevision:3}),'conflict');
  assert.equal(status({id:6}),'other');
  assert.equal(status({binding:undefined}),'existing');
  assert.equal(status({binding:undefined,native:false}),'first');
  assert.equal(status({matches:false}),'mismatch');
  assert.equal(status({tenderRevision:2}),'conflict');
});

test('技术标按招文识别暗标，区分否定、条件和商务标要求，并尊重手选评审方式和样式',()=>{
  for(const tender of ['本项目技术标采用暗标评审。','技术标评审方式：暗 标','技术方案实行匿名评审。','施工组织设计（暗标）','本项目采用暗标评审。','商务标明标，技术标暗标。']){
    assert.equal(bridge.requiresBlind({bidMode:'按招文识别',tender}),true,tender);
    assert.equal(bridge.requiresBlind({bidMode:'明标',tender}),false,tender);
  }
  for(const tender of ['商务标采用暗标，技术标采用明标。','技术标不采用暗标。','如采用暗标应隐去公司名。','技术标是否采用暗标：否。','本项目明标。','暗标评审不适用。'])
    assert.equal(bridge.requiresBlind({tender}),false,tender);
  assert.equal(bridge.requiresBlind({bidMode:'暗标'}),true);
  assert.equal(bridge.requiresBlind({bidMode:'明标',stylePreset:{blind:true}}),true);
});
