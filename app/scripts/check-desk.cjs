const {app,BrowserWindow}=require('electron'),path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const cache=path.resolve('.cache');
const perf=process.argv.includes('--performance');
const generated=process.argv[3]?.match(/^--desk-profile=(profile-local-[a-zA-Z0-9]{6})$/)?.[1];
fs.mkdirSync(cache,{recursive:true});
const profile=generated?path.join(cache,generated):fs.mkdtempSync(path.join(cache,'profile-local-'));
app.setPath('userData',profile);
app.setPath('appData',profile);
process.env.APPDATA=profile;
Object.defineProperty(process,'resourcesPath',{value:path.resolve('resources'),configurable:true});
app.disableHardwareAcceleration();
const pause=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
 const w=new BrowserWindow({show:false,width:1440,height:920,useContentSize:true,webPreferences:{offscreen:true,preload:path.resolve('electron/preload.cjs'),sandbox:false,contextIsolation:true,backgroundThrottling:false}});
 const wc=w.webContents;
 wc.setFrameRate(60);
 const noop=async()=>({ok:true});
 const {ipcMain}=require('electron');
 const handle=ipcMain.handle.bind(ipcMain),channels=new Set(),blocked=[];
 let chunkReads=0,interruptMigration=process.argv.includes('--storage');
 ipcMain.handle=(name,handler)=>{
   channels.add(name);
   if(process.argv.includes('--local-files')&&['review:auto-evaluate','file:run-review-agent','technical:run'].includes(name))
     return handle(name,()=>{blocked.push(name);throw Error('本地审核不得访问模型')});
   if(name!=='workbench:store')return handle(name,handler);
   return handle(name,(event,op,data)=>{
     if(op==='fileRead')chunkReads++;
     if(interruptMigration&&op==='importRow'&&data.row.rev===2){
       interruptMigration=false;
       throw Error('模拟断电后重试迁移');
     }
     return handler(event,op,data);
   });
 };
 if(process.argv.includes('--technical'))require('./check-technical.cjs').testProvider();
 wc.once('did-finish-load',()=>setImmediate(()=>{
 require('../electron/ipc/index.cjs').registerIpcHandlers({app,mainWindow:w,checkAndDownloadUpdate:noop,triggerUpdateDownload:noop,quitAndInstall(){}});
 for(const name of ['studio:runningStatus','business:chooseFormatDocx','business:loadFieldTemplates','business:saveFieldTemplates','business:extractFieldTemplates']) assert.ok(channels.has(name),name);
 console.log('IPC runtime checked: all 5 present');
 }));
 const run=js=>wc.executeJavaScript(js);
 const until=async js=>{for(let i=0;i<220;i++){if(await run(js))return;await pause(100)}throw Error('timeout '+js+' '+await run('document.body.innerText.slice(0,500)'))};
 const shot=async name=>{
   wc.invalidate();
   await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
   await wc.capturePage();
   await pause(180);
   fs.writeFileSync(path.join(cache,'ui-'+name+'.png'),(await wc.capturePage()).toPNG());
 };
 const errors=[];
 const legacyOcrWarning=ev=>/^Warning: Parameter not found: (language_model_|segsearch_|classify_integer_matcher_multiplier|assume_fixed_pitch_char_segment|allow_blob_division)/.test(ev.message);
 wc.on('console-message',ev=>{if(ev.level==='error'&&!legacyOcrWarning(ev)&&!ev.message.includes('Content Security Policy'))errors.push(ev.message)});
 const requests=[];
 wc.on('console-message',ev=>{if(ev.level==='error'&&!legacyOcrWarning(ev))console.log('ERROR',ev.message.slice(0,200),ev.lineNumber)});
 wc.session.webRequest.onCompleted(d=>{if(d.method==='POST'||d.url.includes('876'))requests.push([d.url,d.statusCode])});
 const url=process.argv[2];
 assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
 if(process.argv.includes('--storage')){
   await require('./check-storage.cjs')({wc,run,until,url,errors,reads:()=>chunkReads});
   app.exit(0);return;
 }
 await wc.loadURL(url);
 await run('window.confirm=()=>true;window.alert=msg=>console.log(msg);void 0');
 await pause(800);
 console.log('layout',await run('getComputedStyle(document.querySelector("#workspace")).padding'));
 await until('!!document.querySelector("#bidTable table")');
 if(process.argv.includes('--local-files')){
   await require('./check-local-review.cjs')({wc,run,until,blocked,errors});
   app.exit(0);return;
 }
 if(process.argv.includes('--mvp')){
   await require('./check-mvp.cjs')({run,until,errors});
   app.exit(0);return;
 }
 if(process.argv.includes('--review')){
   await require('./check-workbench-review.cjs')({wc,run,until,url,errors,shot});
   app.exit(0);return;
 }
 if(process.argv.includes('--technical')){
   await require('./check-technical.cjs')({wc,run,until,errors,shot});
   app.exit(0);return;
 }
 if(process.argv.includes('--native')){
   await require('./check-native.cjs')({wc,run,until,errors,shot});
   app.exit(0);return;
 }
 if(perf){
 console.log('startup',await run("performance.getEntriesByType('resource').filter(r=>r.name.includes('/desk/')&&r.name.endsWith('.js')).map(x=>[Math.round(x.startTime),Math.round(x.responseEnd)]);"));
 const measurements=await run(`(async()=>{
    const records=[],long=[];
    const observer=new PerformanceObserver(list=>long.push(...list.getEntries().map(x=>Math.round(x.duration))));
    observer.observe({type:'longtask',buffered:true});
    const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
    const route=async (name,selector)=>{
      const now=performance.now();
      go(name);
      const sync=performance.now()-now;
      while(!document.querySelector(selector)&&performance.now()-now<3000)await new Promise(r=>setTimeout(r,10));
      await paint();
      records.push([name,Math.round(sync),Math.round(performance.now()-now),!!document.querySelector(selector)]);
    };
    for(let i=0;i<2;i++){
      await route('工作台','#main .hero');
      await route('系统设置','#model');
      await route('标书审核','#bid');
      await route('商务标编写','#bidTable');
    }
    await route('标书审核','#bid');
    document.getElementById('bid').value='测试投标文件';
    const start=document.querySelector('#main button[onclick="runTask()"]');
    start.click();
    const busy=start.disabled&&start.getAttribute('aria-busy')==='true';
    start.click();
    const deadline=performance.now()+5000;
    while(start.disabled&&performance.now()<deadline)await new Promise(r=>setTimeout(r,16));
    const released=!start.disabled&&!start.hasAttribute('aria-busy');
    Trace.close();await route('商务标编写','#bidTable');
    const btn=document.querySelector('[data-path=guided]');
    const css=getComputedStyle(btn);
    const anim=[css.transitionProperty,css.transitionDuration];
    const t=performance.now();btn.click();
    await paint();
    const response=[Math.round(performance.now()-t),!!document.querySelector('.setup')];
    await new Promise(r=>setTimeout(r,150));
    observer.disconnect();
    return {records,long,anim,response,busy,released}
 })()`);
 console.log('timings',JSON.stringify(measurements));
 const fill=(sel,str)=>run('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(x),"value").set.call(x,'+JSON.stringify(str)+');x.dispatchEvent(new Event("input",{bubbles:true}))})()');
 await until('!!document.querySelector(".setup textarea")');
 await fill('.setup input','性能测试');
 await fill('#tenderText','项目名称：施工监理项目。项目负责人应当提供资格证书。');
 const click=label=>run('[...document.querySelectorAll(".stepFoot button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+').click()');
 await click('下一步');
 await until('studio.step===2&&!jobLock');
 await click('生成目录');
 await until('studio.step===3&&!jobLock');
 await click('编写正文');
 await until('!!document.querySelector("#writer")&&!jobLock');
 const pages=await run(`(async()=>{
   const a=[];
   for(const n of [90,900,3000,7200]){
     const str='# 技术标\\n'+Array.from({length:n},(_,i)=>'第'+i+'段 '+('施工监理项目安全质量管理。'.repeat(6))).join('\\n');
     const t=performance.now();Paper.render(str);const start=performance.now();
     const r=await LivePages.flush();const end=performance.now();
     const again=await LivePages.flush();
     a.push([n,r.count,Math.round(start-t),Math.round(end-start),Math.round(performance.now()-end),again.count]);
   }
   return a
 })()`);
 console.log('pages',JSON.stringify(pages),'errors',errors);

 assert.ok(measurements.records.every(row=>row[3]));
 assert.ok(measurements.response[1]&&measurements.busy&&measurements.released);
 assert.ok(pages.every(row=>row[1]>0&&row[1]===row[5]));
 assert.ok(pages.at(-1)[1]>=500);
 const cleared=await run(`(async()=>{
   const root=$('writer');
   root.focus();
   const original=Paper.serialize();
   const begin=performance.now();
   getSelection().selectAllChildren(root);
   const press=(key,code,ctrlKey=false)=>!root.dispatchEvent(new KeyboardEvent('keydown',{key,code,ctrlKey,bubbles:true,cancelable:true}));
   const deleted=press('Delete','Delete');
   const remaining=root.innerText.trim().length;
   await LivePages.flush();
   const ms=Math.round(performance.now()-begin);
   const undo=press('z','KeyZ',true)&&Paper.serialize()===original;
   const redo=press('y','KeyY',true)&&!root.textContent.trim();
   return {deleted,remaining,ms,undo,redo};
 })()`);
 console.log('clear 500+ pages in temporary editor',cleared);
 assert.ok(cleared.deleted&&cleared.remaining===0&&cleared.undo&&cleared.redo);
 assert.deepEqual(errors,[]);
 app.exit(0);return;
 }
 await pause(520);await shot('local');
 const click=async(scope,label)=>{
   const sel='[...document.querySelectorAll('+JSON.stringify(scope+' button')+')].find(x=>x.textContent.trim()==='+JSON.stringify(label)+' && x.getClientRects().length)';
   await until('!!'+sel);
   await run(sel+'.click()');
 };
 const fill=(sel,str)=>run('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(x),"value").set.call(x,'+JSON.stringify(str)+');x.dispatchEvent(new Event("input",{bubbles:true}))})()');
 assert.equal((await run('window.yibiao.project.list()')).length,0);
 for (const path of ['technical','credit','library','resources','home','review','projects','settings','knowledge','ask','standards','']) {
   await run('location.hash='+JSON.stringify(path));
   await pause(520);
   await shot('front-'+(path||'index'));
 }
 await run('document.querySelector("[data-path=guided]").click()');
 await until('!!document.querySelector(".setup textarea")');
 await pause(300);await shot('setup-local');

 await fill('.setup input','本地 IPC 验证');
 await fill('#tenderText','项目名称：施工监理项目。工期二百天。投标人必须提供资格证书。投标截止日期为一月五日。');
 await click('.stepFoot','下一步');
 await until('studio.step===2&&!jobLock');
 await pause(700);await shot('front-analysis');
 await click('.stepFoot','生成目录');
 await until('studio.step===3&&!jobLock');
 await pause(600);await shot('front-outline');
 await click('.stepFoot','编写正文');
 await until('!!document.querySelector("#writer")&&!jobLock');
 await pause(1400);
 assert.ok(await run('document.querySelector("#writer").innerText.includes("投标函")'));
 await until('document.querySelector(\'.printCard\')!==null');await pause(850);await shot('front-writer');
 const layoutTest=await run(`(async()=>{
   const original=Paper.serialize();
   const long='智能监理审查逐页核对正文。'.repeat(340);
   Paper.render('# 技术标\\n'+long);
   const first=await LivePages.flush();
   const second=await LivePages.flush();
   const cards=[...document.querySelectorAll('.printCard')];
   const gaps=[...document.querySelectorAll('.printSplit')].map((n,i)=>{
      let t=n.nextSibling;while(t&&!t.textContent)t=t.nextSibling;const r=document.createRange();r.selectNodeContents(t);
      return Math.round(r.getClientRects()[0].top-cards[i+1].getBoundingClientRect().top)
   });
   const ok=Paper.plain(Paper.serialize()).includes(long);
   const stable=JSON.stringify(first.marks)===JSON.stringify(second.marks);
   Paper.render(original);await LivePages.flush();
   return [first.count,gaps,ok,stable]
 })()`);
 console.log('long paragraph pagination',layoutTest);
 assert.ok(layoutTest[0]>=3&&layoutTest[1].length===layoutTest[0]-1&&layoutTest[1].every(y=>y>=88&&y<119)&&layoutTest[2]&&layoutTest[3]);
 const tableTest=await run(`(async()=>{
   const saved=Paper.serialize(),cells=Array.from({length:87},(_,i)=>[[{t:i?String(i):'序号'}],[{t:'测试表格行'+i}]]);
   Paper.render('KL-PAPER-1\\n'+[ {k:'table',rows:cells},{k:'p',r:[{t:'下一页'}],breakBefore:true} ].map(b=>JSON.stringify(b)).join('\\n'));
   const check=await LivePages.flush();
   const rows=[...document.querySelectorAll('#writer tr')],cards=[...document.querySelectorAll('.printCard')];
   const bounds=rows.every(r=>{
     const pos=r.getBoundingClientRect().top-cards[r.dataset.paperPage-1].getBoundingClientRect().top;
     return pos>86&&pos+r.offsetHeight<1040;
   });
   const proof=[check.count,document.querySelectorAll('.pageRepeat').length,bounds,check.body.at(-1)];
   Paper.render(saved);await LivePages.flush();
   return proof
 })()`);
 console.log('table headers, margins and explicit break',tableTest);
 assert.ok(tableTest[0]>=3&&tableTest[1]===tableTest[0]-2&&tableTest[2]&&tableTest[3]==='下一页');
 const risks=await run(`(async()=>{
   const audit=await api('run',{mode:'标书审核',scope:'business',tender:'【第1页】\\n项目名称：施工监理项目。最高投标限价为100万元。工期200天。\\n评分标准\\n企业业绩（10分）\\n监理大纲（20分）\\n项目负责人（10分）',bid:'【第2页】\\n投标报价为110万元。工期210天。企业业绩。XXX。'});
   return [audit.stats,audit.weights.inScopeTotal,audit.items.find(x=>x.ruleId==='T01')?.locations.bid[0]?.page,audit.weights.rows.map(x=>[x.name,x.inScope])]
 })()`);
 console.log('rule check',risks);
 assert.ok(risks[0].fatal>0&&risks[1]===20&&risks[2]===2);
 const imageInput=await run(`(async()=>{
   const canvas=document.createElement('canvas');canvas.width=840;canvas.height=200;
   const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,840,200);
   ctx.fillStyle='black';ctx.font='58px Arial';ctx.fillText('KUNLUN 20261222',26,118);
   const img=await new Promise(resolve=>canvas.toBlob(resolve));
   const data=await api('parse-original',new File([img],'test.png',{type:'image/png'}));
   const image=await api('proof',{version:data.originalVersion,page:1});
   return [data.text,image.jpeg.length]
 })()`);
 console.log('local OCR',imageInput);
 assert.ok(imageInput[0].replace(/\s/g,'').includes('20261222')&&imageInput[1]>1000);
 const zip=new (require('jszip'))();
 zip.file('ppt/slides/slide1.xml','<a:sld xmlns:a="urn:ppt"><a:p><a:t>招标附件</a:t></a:p></a:sld>');
 const slides=await zip.generateAsync({type:'base64'});
 assert.ok(await run("api('parse-original',new File([Uint8Array.from(atob('"+slides+"'),c=>c.charCodeAt(0))],'a.pptx')).then(r=>r.text.includes('招标附件'))"));
 const sample=await wc.printToPDF({pageSize:'A4'});
 const sampleTest=await run(`(async()=>{
  const bytes=Uint8Array.from(atob('${sample.toString('base64')}'),c=>c.charCodeAt(0));
  const layout=await api('volume/layout',new File([bytes],'测试样卷.pdf',{type:'application/pdf'}));
  const {text,book}=await api('business/write',layout);
  const packet={text,token:book.token,items:[]};
  const index=await api('volume/index',packet);
  const pg=index.pages[0],lines=text.split('\\n').slice(0,pg.lines[1]);
  const sheet=await api('volume/sheet',{...packet,page:1,lines});
  const built=await api('volume/build',packet);
  return [index.count,pg.fields.length,sheet.image.length,built.count]
 })()`);
 console.log('sample PDF',sampleTest);
 assert.ok(sampleTest[0]===sampleTest[3]&&sampleTest[1]>0&&sampleTest[2]>1000);
 await click('.pageMode','分页预览');
 await until('document.querySelector("#sheetFrame img")?.naturalWidth>500');
 assert.ok(await run("document.querySelector('#sheetFrame img').naturalHeight>700"));
 await pause(1400);await shot('front-preview');
 await click('.pageMode','正文编辑');
 await click('.officeTabs','视图');
 await click('.officeRow','页面设置');
 for(const value of ['25,25,26,26','隔离测试','{页码}']){
   await until('!!document.querySelector("dialog[open] #deskPromptValue")');
   await fill('#deskPromptValue',value);await click('dialog[open]','确定');
 }
 await until("JSON.parse(document.querySelector('#writer').dataset.pageOptions).header==='隔离测试'");
 await run('saveStudio()');
 await until('!jobLock&&!dirty');
 console.log('page preview and editor dialogs passed');
 console.log('PDF',await run("(async()=>{const r=await api('volume/build',{name:studio.title,items:[]}); const pdf=await api('volume/pdf',r,true); const page=await api('volume/page',{key:r.key,page:1},true); return [r.count,pdf.size,page.size]})()"));
 await run('Volume.open();void 0');
 await until('document.querySelector("#volImg")?.naturalWidth>0');await run('document.querySelector("#volImg").decode().then(()=>true)');
 await pause(1700);
 console.log('volume',await run('document.querySelector("#volImg").getBoundingClientRect().toJSON()'));
 await shot('front-volume');
 await run("document.querySelector('.klVol').close()");

 console.log('word bytes',await run('api("export",{name:studio.title,rich:Paper.serialize(),text:studio.d.out}).then(x=>x.size)'));
 const id=await run('studio.id'),rows=await run('window.yibiao.project.list()');
 const materialCheck=await run(`(async()=>{
   const test={...studio.d,company:'测试公司'};
   const original=await api('save',{name:'附件隔离测试',kind:'doc',project:studio.project,data:test});
   const pdf=await api('export',{rich:Paper.serialize(),text:test.out});
   const canvas=document.createElement('canvas');
   const blob=await new Promise(r=>canvas.toBlob(r));
   const upload=await api('fixed/upload',new File([blob],'审计报告.png',{type:'image/png'}));
   await api('fixed/save',{company:test.company,key:upload.key,slot:'2026'});
   const copy=await api('fixed/apply',{company:test.company,doc:original.id,rev:original.rev,selection:{2026:upload.key}});
   const after=await api('read',{id:copy.id}),before=await api('read',{id:original.id});
   const items=after.data.supplements.flow;
   const view=await api('volume/pagination',{items});
   const formatted=await api('business/reformat',{doc:copy.id,rev:copy.rev,choices:{body:{font:'宋体',pt:12,chars:2},page:{top:21}}});
   const body=await api('read',{id:formatted.id}),parts=Paper.fromText(body.data.rich_out);
   const word=await api('export',{rich:body.data.rich_out,withAttachments:true,items});
   const responses=await api('auto/responses',{doc:copy.id,rev:copy.rev});
   return [before.data.supplements?.flow?.length||0,items.length,view.total-view.count,parts[0].pageOptions.top,
     parts.find(x=>x.k==='p').fmt.indent,word.size>pdf.size,responses.rows.length>0]
 })()`);
 assert.deepEqual(materialCheck,[0,1,1,21,24,true,true]);
 console.log('material, layout and response checks passed');
 assert.equal(rows.length,1);
 const state=await run('window.yibiao.bidStudio.load('+JSON.stringify(rows[0].id)+')');
 assert.ok(state.tender.text.includes('工期二百天'));
 const b64=await run('api("export",{name:studio.title,rich:Paper.serialize(),text:studio.d.out}).then(b=>b.arrayBuffer()).then(a=>btoa(String.fromCharCode(...new Uint8Array(a))))');
 const word=path.join(profile,'qa.docx');
 fs.writeFileSync(word,Buffer.from(b64,'base64'));
 await run('reviewStudio()');
 await until('!!document.querySelector("#bid")');
 const originalText=await run("get('bid')");
 assert.ok(originalText.includes('【第2页】')&&await run("!!wizard.bid.version && wizard.bid.count===get('bid').match(/【第[0-9]+页】/g).length"));
 const initial=await run('wizard.bid');
 console.log('submitted pages',initial.count);
 assert.equal(initial.count,5);
 assert.ok(await run("api('proof',{...wizard.bid,query:'法定代表人身份证明',page:2}).then(r=>r.marks.length>0&&r.page===2)"));
 await click('.double','开始本地审核');
 await until('!!document.querySelector("#reviewDesk .finding")');
 await click('#sourceArea','投标文件');
 await until('!!document.querySelector("#sourceNo")');
 await click('#sourceArea','编辑投标正文');
 await until('!!document.querySelector("#auditWriter")');
 await run("const aw=document.querySelector('#auditWriter');aw.lastElementChild.append('复审测试XXX');aw.dispatchEvent(new InputEvent('input',{bubbles:true}));void 0");
 await click('#auditEdit','保存并复审');
 await until("!!document.querySelector('#reviewDesk .finding')&&!document.querySelector('#auditEdit')&&get('bid').includes('复审测试XXX')");
 assert.ok(await run("activeDoc.items.some(x=>x.ruleId==='T01'&&x.locations.bid.some(y=>y.page>0))"));
 console.log('review source, edit and recheck passed');
 await click('#reviewDesk','返回审核设置');
 wc.debugger.attach('1.3');
 const root=await wc.debugger.sendCommand('DOM.getDocument');
 const input=await wc.debugger.sendCommand('DOM.querySelector',{nodeId:root.root.nodeId,selector:'#bidfile'});
 await wc.debugger.sendCommand('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[word]});
 wc.debugger.detach();
 await pause(500);
 await until('!document.querySelector("#bidfile").disabled');
 console.log('Word import',await run("document.querySelector('#bidstatus').innerText"));
 assert.ok(await run("get('bid').includes('投标函') && document.querySelector('#bidstatus').innerText.includes('qa.docx')"));
 await fill('#bid',originalText);
 await click('.double','开始本地审核');
 await until('!!document.getElementById("reviewDesk")');
 await pause(1000);await shot('front-report');
 assert.ok(await run('document.querySelector("#reviewDesk").innerText.includes("风险审查")'));
 await click('#auditTabs','商务响应');
 assert.ok(await run('document.getElementById("reportRead").innerText.includes("资格证书")'));
 await click('#auditTabs','完整报告');
 await click('#auditTabs','智能评分');
 await run('Trace.dispose();desktopDesk.open("原件审核")');
 await until('document.body.innerText.includes("准备材料")');
 await click('.native-toolbar','‹ 返回工作台');
 await run('go("企业知识库")');
 await until('!!document.querySelector("#results .empty,#results .result")');
 console.log('requests',requests,'errors',errors);
 assert.ok(requests.some(([u,s])=>u.endsWith('/enterprise-kb/resources')&&s===200));
 assert.ok(requests.every(([u])=>u.startsWith(url+'enterprise-kb/')));
 const forbidden=await run("fetch('/enterprise-kb/save',{method:'POST',headers:{'X-Kunlun':'1'}}).then(r=>r.status)");
 assert.equal(forbidden,404);
 await wc.loadURL(url+'?reload=1#doc-'+id);
 await until('!!document.querySelector("#writer")');
 console.log('reopen',await run('studio.title+" "+studio.d.out.length'));
 assert.equal((await run('window.yibiao.project.list()'))[0].id,rows[0].id);
 await run('window.confirm=()=>true;window.alert=msg=>console.log(msg);void 0');
 await run("go('商务标编写')");
 await until('!!document.querySelector("[data-path=manual]")');
 await run("document.querySelector('[data-path=manual]').click()");
 await fill('#manualTitle','手动样稿');
 await click('dialog','进入正文');
 await until('!!document.querySelector("#writer")');
 await run("Paper.insert('手动正文测试');markDirty();saveStudio()");
 await until('!!studio.id&&!jobLock');
 console.log('manual',await run("studio.id+' '+studio.d.out"));
 await run('shareStudio()');
 await until('!!document.querySelector("#localTeam")?.contentDocument?.querySelector("#teamWriter[contenteditable=true]")');
 const team=js=>run("document.getElementById('localTeam').contentWindow.eval("+JSON.stringify(js)+")");
 assert.ok(await team('txt.value.includes("手动正文测试")'));
 await team("el('comment').value='核对测试';post()");
 assert.ok(await team("el('comments').innerText.includes('核对测试')"));
 await team("task(0);el('taskName').value='校验清单';saveTask(0,0)");
 await until("document.querySelector('#localTeam').contentDocument.body.innerText.includes('校验清单')");
 await team("Paper.insert('协作新增段落');sync(true)");
 await until("document.elementFromPoint(450,420)?.id==='localTeam'");
 await pause(1300);await shot('front-team');
 await team("leaveRoom()");
 await until("!document.querySelector('#localTeam')&&document.querySelector('#writer')?.innerText.includes('协作新增段落')");
 console.log('team editor, notes and tasks passed');
 await run("go('技术标编写')");
 await until('!!document.querySelector("#bidTable")');
 await click('.listActions','新增');
 await until('!!document.querySelector("#tenderText")');
 await fill('.setup input','技术标测试');
 if(!await run('get("tenderText")'))await fill('#tenderText','项目名称：施工监理项目。安全和质量要求。工期二百天。投标人必须提供资格证书。');
 await click('.stepFoot','下一步');
 await until('studio.step===2&&!jobLock');
 await click('.stepFoot','生成目录');
 await until('studio.step===3&&!jobLock');
 await click('.stepFoot','编写正文');
 await until('!!document.querySelector("#writer")&&!jobLock');
 await pause(500);await shot('front-techwriter');
 assert.ok(await run("window.yibiao.bidStudio.load('"+rows[0].id+"').then(s=>s.technical.chapters.length>0)"));

 await run(`(async()=>{
   const r=window.yibiao.registry;
   const c=await r.create('测试企业');
   const s=await r.save(c.id,'people',[{id:crypto.randomUUID(),fields:{姓名:'测试人员',证书名称:'监理工程师'}}],c.revision);
   await r.save(c.id,'performance',[{id:crypto.randomUUID(),fields:{项目名称:'测试业绩',合同金额:'1000'}}],s.revision);
 })()`);
 await run("go('商务标编写')");
 await until('!!document.querySelector("[data-path=auto]")');
 await run("document.querySelector('[data-path=auto]').click()");
 await until('!!document.querySelector("#tenderText")');
 await fill('#tenderText','项目名称：本地测试标段。总监理工程师1人。投标人必须提供资格证书。');
 await fill('.setup input','编标联调');
 await until('!!studio.title&&!!studio.d.company&&!studio.project');
 await click('.stepFoot','解析并匹配材料');
 await until('!!document.querySelector("[data-act=summary]")');
 await click('dialog[open]','核对生成方案');
 await click('#smDialog','人员推荐');
 await until('document.querySelector("[data-seat]")?.options.length>1');
 await run("const seat=document.querySelector('[data-seat]');seat.value='1';seat.dispatchEvent(new Event('change',{bubbles:true}));void 0");
 await click('#smDialog','企业业绩');
 await run("document.querySelector('[data-work]').click()");
 await click('#smDialog','证明材料');
 assert.ok(await run("document.querySelector('#smBody').innerText.includes('测试业绩')"));
 await click('#smDialog','确认并生成候选稿');
 await until('!!document.querySelector(".autoReview")');
 assert.ok(await run("studio.d.out.includes('测试人员')&&studio.d.out.includes('测试业绩')"));
 await shot('front-auto');
 console.log('automatic selection and draft passed');
 await run("modal.close()");
 await run("Evidence.open();void 0");
 await until("document.querySelector('#evPanel')?.innerText.includes('测试人员')");
 for(const tab of ['业绩筛选','业绩取证','人员证明','身份证核对','附件核对']){
   await click('#evTabs',tab);await pause(200);
   assert.ok(await run("document.querySelector('#evPanel').innerText.trim().length>8"));
 }
 await shot('front-evidence');
 await run("document.querySelector('#evExit').click()");
 await run("go('系统设置')");
 await until('!!document.querySelector("#model")');
 await until('main.innerText.includes("条可见资料")');
 await fill('#url','http://127.0.0.1:18799/v1');
 await fill('#model','local-test');
 await click('#main','应用设置');
 await until('S.localModel.model==="local-test"');
 assert.equal(await run('window.yibiao.config.load().then(c=>c.model_name)'),'local-test');
 console.log('settings saved');
 await click('#main','高级设置');
 await until('!!document.querySelector(".native-root:not([hidden]) .model-settings")');
 await click('.native-toolbar','‹ 返回工作台');
 for(const tab of ['监理工作台','知识图谱','企业经营','成果档案','人员推荐','智能体中心','工标查询','监理规划审核','方案审查','文件查重','报价测算','人员与业绩']){
  await run('go('+JSON.stringify(tab)+')');await pause(180);
  if(!(await run('main.innerText.trim().length>2')))throw Error(tab);
 }
 console.log('end',errors,requests);
 assert.equal(errors.length,0);assert.ok(requests.every(([u])=>u.startsWith(url+'enterprise-kb/')));
 console.log('PASS',profile);
 app.exit(0);
}).catch(err=>{console.error(err);app.exit(1)});
