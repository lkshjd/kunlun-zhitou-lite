const assert=require('node:assert/strict');
const {dialog,app}=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
module.exports=async function checkTechnical({run,until,errors,shot}){
  const target=path.join(app.getPath('userData'),'技术标.docx');
  let prompts=0;
  dialog.showSaveDialog=async()=>{prompts++;return {filePath:target,canceled:false}};
  const call=(route,p={})=>run("api("+JSON.stringify(route)+","+JSON.stringify(p)+")");
  const tender='工期要求为九十天。';
  const project=(await call('save',{kind:'project',name:'项目一',data:{tender}})).id;
  await run("project="+project+";refresh()");
  const api=(await run('yibiao.project.list()'))[0].id;
  const data={tender,mode:'技术方案',out:'# 施工\n第一稿\n|工期|质量|\n|90天|合格|\n# 保修\n本项目承诺保修',targetPages:'10',maxPages:'50',tables:'light',length:'concise',
    chapters:[{title:'施工',level:1,words:'1000',mode:'source',degree:'full',excerpt:'第一稿'},{title:'保修',level:1,mode:'manual',manualText:'本项目承诺保修'}]};
  const save=(row,patch={},name='项目技术方案')=>call('save',{project,name,kind:'doc',id:row?.id,rev:row?.rev,data:{...data,...patch}});
  const load=()=>run("yibiao.bidStudio.load('"+api+"')");
  const legacyProject=(await call('save',{kind:'project',name:'旧稿修正',data:{tender}})).id;
  const repeated=await call('save',{project:legacyProject,kind:'doc',name:'带历史页数问题的技术稿',data:{...data,out:'# 工序\n先施工\n# 工序\n再验收',chapters:[
    {title:'工序',level:1,words:800},{title:'工序',level:1,words:900}
  ],targetPages:120,maxPages:60}});
  assert.equal(repeated.sync.kind,'error');
  const recovery={project:legacyProject,doc:repeated.id,rev:repeated.rev};
  const repair=await call('technical/session',recovery);
  assert.match(repair.sync.message,/超过页数上限/);
  assert.equal(repair.preferences.targetPages,120);
  assert.notEqual(repair.chapters[0].id,repair.chapters[1].id);
  await call('technical/apply',{...recovery,id:repair.chapters[1].id,kind:'preferences',words:'1200',
    preferences:{targetPages:50,maxPages:60}});
  const corrected=await call('read',{id:repeated.id});
  assert.deepEqual(corrected.data.chapters.map(c=>Number(c.words)),[800,1200]);
  assert.equal(corrected.data.targetPages,50);
  console.log('Recover invalid preferences and change only the second duplicate chapter');
  // The first co-edit in an empty project creates a new outline. Undo must
  // bring back the initial, chapterless document in both stores.
  const emptyProject=(await call('save',{kind:'project',name:'无章节项目',data:{tender}})).id;
  const blank=await call('save',{kind:'doc',project:emptyProject,name:'首轮共编',data:{mode:'技术方案',tender,step:1}});
  const firstChat={project:emptyProject,doc:blank.id,rev:blank.rev,prompt:'从空白稿建目录'};
  const created=await call('technical/chat',firstChat);
  assert.equal(created.canUndo,true);
  assert.equal((await call('read',{id:blank.id})).data.chapters.length,1);
  firstChat.rev=(await call('technical/undo',{...firstChat,rev:created.rev})).rev;
  const cleared=await call('read',{id:blank.id});
  assert.equal(cleared.data.chapters.length,0);
  assert.equal(cleared.data.out,'');
  assert.ok((await call('technical/chat',firstChat)).canUndo);
  console.log('First co-edit, undo to an empty outline and create again passed');
  await run("project="+project+";refresh()");
  const draft=await save();
  assert.equal(draft.sync?.kind,'synced',JSON.stringify(draft.sync));
  const first=await load();
  assert.equal(first.technical.preferences.maxPages,50);
  assert.equal(first.technical.chapters[0].mode,'reference');
  assert.equal(first.technical.chapters[0].targetWords,1000);
  const copy=await save(null,{out:'# 副本\n不可覆盖'},'项目副本');
  assert.equal(copy.sync.kind,'other');
  assert.deepEqual((await load()).revisions,first.revisions);
  const nativeEdit=body=>run("(async()=>{const id='"+api+"',a=yibiao.technical,s=await yibiao.bidStudio.load(id),c=s.technical.chapters[1];const bytes=await a.create(c,"+JSON.stringify(body)+");return a.save(id,s.technical,s.revisions,[{id:c.id,bytes}])})()");
  const updated=await nativeEdit('原生修改过的保修承诺');
  const check=row=>call('technical/status',{project,doc:row.id,rev:row.rev});
  assert.equal((await check(draft)).kind,'native');
  const modified=await save(draft,{out:data.out.replace('第一稿','第二稿')});
  assert.equal(modified.sync.kind,'conflict');
  assert.deepEqual((await load()).revisions,updated.revisions);
  const sync=(row,direction,status)=>call('technical/sync',{project,doc:row.id,rev:row.rev,direction,expected:status.expected});
  await assert.rejects(call('export/technical-native',{project,doc:modified.id,rev:modified.rev}),/同步|冲突/);
  const incoming=await sync(modified,'pull',modified.sync);
  assert.equal(incoming.sync.kind,'synced');
  const imported=await call('read',{id:modified.id});
  assert.match(imported.data.out,/原生修改过的保修承诺/);
  assert.match(imported.data.out,/90天/);
  assert.match((await call('read',{id:modified.id,version:modified.rev})).data.out,/第二稿/);
  assert.equal((await check(imported)).kind,'synced');
  await nativeEdit('原生保留版本');
  const outgoing=await save(imported,{out:data.out.replace('第一稿','第三稿')});
  assert.equal(outgoing.sync.kind,'conflict');
  await assert.rejects(sync(outgoing,'push',incoming.sync),/更新|变更/);
  const kept=await sync(outgoing,'push',outgoing.sync);
  assert.equal(kept.sync.kind,'synced');
  const archive=await call('read',{id:kept.backup});
  assert.match(archive.data.out,/原生保留版本/);
  assert.equal(archive.data.nativeArchive.length,2);
  await run("location.reload();void 0");
  await until("typeof S!=='undefined'&&S?.records&&document.getElementById('bidTable')");
  assert.equal((await check(outgoing)).kind,'synced');
  const normal=await call('export/technical-native',{project,doc:outgoing.id,rev:outgoing.rev});
  assert.equal(normal.path,target);
  const output=await require('mammoth').extractRawText({buffer:await fs.readFile(target)});
  assert.match(output.value,/第三稿/);
  assert.match(output.value,/90天/);
  const blind=await save(outgoing,{bidMode:'暗标',company:'甲方测试设计院',out:data.out.replace('第一稿','第三稿')+'\n# 验收\n第三稿验收说明\n甲方测试设计院'});
  assert.equal((await load()).technical.stylePreset.strictBlind,true);
  const prevented=await call('export/technical-native',{project,doc:blind.id,rev:blind.rev});
  assert.ok(prevented.issues.some(x=>x.code==='blind'));
  assert.equal(prompts,1);
  console.log('Technical rich DOCX, revisions, two-way conflicts, backups, restart and blind checks passed');
  const payload={project,doc:blind.id,rev:blind.rev};
  const session=await call('technical/session',payload);
  assert.equal(session.sync.kind,'synced');
  assert.equal(session.shortChapters.length,1);
  const id=session.chapters[0].id;
  const original=await call('chapter/write',{project,mode:'技术方案',tender,chapter:{title:'承诺',mode:'source',degree:'full',excerpt:'原样引用内容'}});
  assert.equal(original.text,'原样引用内容');
  const search=await call('technical/search',{...payload,prompt:'质量'});
  assert.equal(search.sources[0].text,'样例条款');
  await assert.rejects(call('technical/revise',{...payload,id,prompt:'图表保护'}),/图表/);
  const revised=await call('technical/revise',{...payload,id:session.chapters[2].id,prompt:'人工校对'});
  assert.match(revised.text,/第三稿/);
  await assert.rejects(call('technical/revise',{...payload,id:session.chapters[1].id,prompt:'锁定章'}),/手写|人工/);
  const updatedOutline=await call('technical/reoutline',{...payload,prompt:'修改目录'});
  assert.equal(updatedOutline.chapters.length,3);
  const generated=await call('technical/image',{...payload,prompt:'示意图'});
  assert.ok(generated.image.startsWith('data:image/png;base64,'));
  payload.rev=(await call('technical/apply',{...payload,id,kind:'image',value:generated.image})).rev;
  const appended=await call('technical/apply',{...payload,id,kind:'diagram',value:'flowchart LR\n A[设计] --> B[验收]'});
  payload.rev=appended.rev;
  assert.match((await call('read',{id:payload.doc})).data.out,/图片/);
  await run("window.testMessages=[];window.stopTest=yibiao.technical.onProgress(event=>testMessages.push(event.message));void 0");
  function start(prompt){
    return run("window.operation=api('technical/chat',"+JSON.stringify({...payload,id,prompt})+").catch(error=>({error:error.message}));void 0");
  }
  await start('停止用例');
  await until("testMessages.includes('接收指令 停止用例')");
  assert.ok(await call('technical/cancel',{project}));
  assert.match((await run('operation')).error,/停止/);
  await start('纠偏用例');
  await until("testMessages.includes('接收指令 纠偏用例')");
  assert.ok(await call('technical/steer',{project,message:'按现场要求完善'}));
  const chat=await run('operation');
  assert.ok(chat.canUndo,JSON.stringify(chat.error));
  payload.rev=chat.rev;
  assert.match((await call('read',{id:payload.doc})).data.out,/按现场要求完善/);
  const undo=await call('technical/undo',payload);
  payload.rev=undo.rev;
  assert.match((await call('read',{id:payload.doc})).data.out,/图片/);
  const backupSession=await call('technical/session',{project,doc:copy.id,rev:copy.rev});
  const again=await call('technical/session',{project,doc:copy.id,rev:copy.rev});
  assert.deepEqual(backupSession.chapters.map(c=>c.id),again.chapters.map(c=>c.id),'副稿也有稳定的章节编号');
  await run("stopTest();openDoc("+payload.doc+")");
  await until("!!document.querySelector('#main .stepBar [data-native-tech]')");
  await run("document.querySelector('[data-native-tech]').click()");
  await until("!!document.querySelector('.desk-panel[open] .technical-assistant')");
  await shot('technical-tools');
  const ui=(selector,value)=>run('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,'+JSON.stringify(value)+');el.dispatchEvent(new Event("input",{bubbles:true}))})()');
  await ui('.desk-tech .desk-pref input[type=number]','69');
  await until("!document.querySelector('.desk-tech .desk-primary').disabled");
  await run("document.querySelector('.desk-tech .desk-primary').click()");
  await until("document.querySelector('.desk-feedback')?.textContent.includes('更新工作台')");
  assert.equal((await load()).technical.preferences.maxPages,69);
  await run("document.querySelector('.desk-panel .native-toolbar button').click()");
  await until("!document.querySelector('.desk-panel')&&!jobLock");
  console.log('Test provider verified search, reference, revise, outline, Mermaid, stop, steer, undo and technical panel');
  // Changing the canonical tender invalidates Word export until the new text
  // really has been analyzed. The old analysis must not clear this flag.
  const revisedTender='技术标采用暗标评审。工期要求改为一百二十天。';
  const latest=await call('read',{id:payload.doc});
  const state=await load();
  await run("yibiao.bidStudio.save('"+api+"',{tender:{name:'第二版招文',text:"+JSON.stringify(revisedTender)+"}},"+JSON.stringify(state.revisions)+")");
  assert.equal((await check(latest)).kind,'mismatch');
  const oldAnalysis=await call('run',{mode:'招标解析',tender,technical:true});
  const changed=await save(latest,{tender:revisedTender,analysis:oldAnalysis,bidMode:'按招文识别'});
  assert.equal(changed.sync.kind,'conflict');
  await sync(changed,'push',changed.sync);
  assert.ok((await load()).technical.stale,'旧分析不能清除招文失效标记');
  const analysis=await call('run',{mode:'招标解析',tender:revisedTender,technical:true});
  const fresh=await save(changed,{tender:revisedTender,analysis,bidMode:'按招文识别'});
  assert.equal(fresh.sync.kind,'synced');
  const checked=await load();
  assert.ok(!checked.technical.stale,'解析新招文后应能再次导出');
  assert.equal(checked.technical.stylePreset.strictBlind,true,'招文中的暗标要求应生效');
  assert.ok(checked.technical.clauses.some(v=>v.quote==='工期要求改为一百二十天。'));
  const final=await call('export/technical-native',{project,doc:fresh.id,rev:fresh.rev});
  assert.equal(final.path,target);
  console.log('Re-analyzing the current tender clears stale chapters and auto-enables blind checks');
  assert.deepEqual(errors,[]);
};

// Only substitute the external model/index for these deterministic IPC tests.
// Electron, the chapter store, DOCX service, dialogs and renderer are real.
module.exports.testProvider=()=>{
  require('../electron/services/ai/imageClient.cjs').generateImageWithConfig=async app=>{
    const dir=require('../electron/utils/paths.cjs').getGeneratedImagesDir(app);
    assert.ok(dir.startsWith(app.getPath('userData')));
    await fs.mkdir(dir,{recursive:true});
    const file=path.join(dir,'image-fixture.png');
    const png=require('electron').nativeImage.createFromBitmap(Buffer.alloc(16,128),{width:2,height:2}).toPNG();
    await fs.writeFile(file,png);
    return {success:true,file_path:file,mime_type:'image/png'};
  };
  const runner=require('../electron/services/technical/codexTechnicalRunner.cjs');
  const native=runner.runTechnical;
  runner.runTechnical=async ctx=>{
    const {input,technical,signal,onProgress,steerer}=ctx;
    if(input.action==='generate'&&input.chapter?.strength==='exact')return native(ctx);
    if(input.action==='search')return {sources:[{docId:1,label:'历史',text:'样例条款'}]};
    if(input.action==='revise')return {text:'已修订 '+input.text};
    if(input.action==='reoutline')return {chapters:input.chapters};
    if(input.action!=='chat')throw Error('未预期的测试请求');
    if(input.prompt==='从空白稿建目录')return {
      chapters:[{id:'new_chapter',title:'共编目录',level:1,mode:'ai_free',reference:'',strength:'moderate'}],
      clauses:[],analysis:'',outlineChanged:true,edits:[],changedChapterIds:[],reply:'已建立目录'
    };
    onProgress('接收指令 '+input.prompt);
    const patch=await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('未收到纠偏或取消')),10000);
      signal.addEventListener('abort',()=>{clearTimeout(timeout);reject(Error('cancelled'))});
      steerer.listen(()=>{clearTimeout(timeout);resolve(steerer.take())});
    });
    const bytes=await require('../electron/services/technical/wordExport.cjs').createChapter({...input.chapter,text:patch});
    return {...technical,edits:[{id:input.chapter.id,bytes}],changedChapterIds:[input.chapter.id],reply:'已应用'};
  };
};
