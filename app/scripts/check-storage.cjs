// Invoked by check-desk.cjs in an isolated Electron profile. No business data is opened.
const assert = require('node:assert/strict');
const {BrowserWindow} = require('electron');
const {Document,Packer,Paragraph} = require('docx');
const {createHash}=require('node:crypto');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
module.exports = async function verify({wc,run,until,url,errors,reads}) {
  await wc.loadURL(url+'desk/logo.svg');
  await wait(250);
  const project=await run("window.yibiao.project.create({name:'旧项目'})");
  const key=Number(createHash('sha256').update(project.id).digest().readBigUInt64BE()>>12n);
  const bytes=await Packer.toBuffer(new Document({sections:[{children:[new Paragraph('工程建设招标文件原件')]}]}));
  const version=await run(`(async()=>{
    const open=indexedDB.open('kunlun.editor',1);
    open.onupgradeneeded=()=>{for(const name of ['records','versions','files','prefs'])open.result.createObjectStore(name)};
    const db=await new Promise((ok,no)=>{open.onsuccess=()=>ok(open.result);open.onerror=no});
    const tx=db.transaction(['records','versions','files','prefs'],'readwrite');
    const version=crypto.randomUUID();
    const file=new File([Uint8Array.from(atob('${bytes.toString('base64')}'),x=>x.charCodeAt(0))],'招文.docx',{lastModified:1234});
    tx.objectStore('files').put({file,text:'招文',role:'tender',review:'失效的原件句柄'},version);
    const row={id:82,kind:'doc',name:'旧稿',project:${key},stamp:'2026-01-01',rev:1,data:{out:'第一稿',tenderVersion:version}};
    tx.objectStore('versions').put(row,[82,1]);
    tx.objectStore('records').put({...row,rev:2,data:{...row.data,out:'第二稿'}},82);
    tx.objectStore('prefs').put({year:'2026',history:{2026:[{key:version}]}},'materials:甲');
    await new Promise((ok,no)=>{tx.oncomplete=ok;tx.onabort=no});
    db.close();
    return version
  })()`);
  await wc.loadURL(url);
  await until("document.body.innerText.includes('重新加载并重试')&&document.body.innerText.includes('模拟断电后重试迁移')");
  assert.equal(await run("yibiao.workbench.store('migrated',{origin:location.origin})"),false);
  assert.equal(await run("indexedDB.databases().then(rows=>rows.some(x=>x.name==='kunlun.editor'))"),true);
  await run("void [...document.querySelectorAll('button')].find(b=>b.textContent==='重新加载并重试').click()");
  await until('!!document.querySelector("#bidTable table")');
  assert.equal(await run("typeof window.yibiao.workbench?.store"),'function');
  assert.equal(await run("api('read',{id:82,version:1}).then(x=>x.data.out)"),'第一稿');
  assert.equal(await run("api('read',{id:82}).then(x=>x.data.out)"),'第二稿');
  assert.equal(await run("indexedDB.databases().then(rows=>rows.some(x=>x.name==='kunlun.editor'))"),true);
  await run("api('save',{id:82,kind:'doc',name:'旧稿',project:"+key+",rev:2,data:{out:'新稿'}})");
  await wc.loadURL(url+'desk/logo.svg');
  // Clearing browser storage in the temporary profile must not lose the migrated versions.
  await wc.session.clearStorageData({storages:['indexdb','localstorage']});
  await wc.loadURL(url);
  await until('!!document.querySelector("#bidTable table")');
  const before=reads();
  const proof=await run("api('proof',{version:'"+version+"',name:'招文.docx',page:1})");
  assert.ok(proof.word.length);
  assert.equal(reads()-before,0,'Word 按内容块预览，不需要把整份原件传回工作台');

  await run(`Promise.all(Array.from({length:4},()=>api('source',{version:'${version}'}).then(f=>f.size)))`);
  const result=await run(`(async()=>{
    const a=await api('read',{id:82});
    const f=await api('source',{version:'${version}'});
    const prefs=await yibiao.workbench.store('prefRead',{key:'materials:甲'});
    return [a.data.out,a.rev,a.history.map(r=>r.id),f.name,f.size,f.lastModified,prefs.year]
  })()`);
  assert.deepEqual(result,['新稿',3,[2,1],'招文.docx',bytes.length,1234,'2026']);
  assert.equal(reads()-before,1,'同一份不可变附件的并发和连续预览仅需读取一次');
  const restored=await run(`yibiao.workbench.store('fileReview',{key:'${version}',role:'tender'})`);
  assert.ok(restored.review_id && restored.review_id!=='失效的原件句柄');
  const a=project.id;
  await run('project='+key+';refresh()');
  const b=await run("yibiao.project.create({name:'新项目'}).then(r=>r.id)");
  await run("window.eventsForTest=[]; window.stopProfile=yibiao.bidderProfile.onRefresh(r=>eventsForTest.push(r.projectId)); void 0");
  for (const id of [a,b]) await run(`yibiao.bidderProfile.open({projectId:'${id}'})`);
  const collectors=BrowserWindow.getAllWindows().filter(w=>w.webContents!==wc);
  assert.equal(collectors.length,2);
  for(const win of collectors){
    if(win.webContents.isLoading())await new Promise(ok=>win.webContents.once('did-finish-load',ok));
    const projectId=new URL(win.webContents.getURL()).searchParams.get('projectId');
    assert.ok([a,b].includes(projectId));
    await win.webContents.executeJavaScript(`yibiao.bidderProfile.save({projectId:'${projectId}',profile:{facts:{bidder_name:'${projectId}'}}})`);
  }
  await until('eventsForTest.length===2');
  await until("S.bidderProfile?.facts?.bidder_name==="+JSON.stringify(a));
  assert.deepEqual((await run('eventsForTest')).sort(),[a,b].sort());
  for(const id of [a,b]){
    assert.equal(await run(`yibiao.bidderProfile.load({projectId:'${id}'}).then(r=>r.profile.facts.bidder_name)`),id);
  }
  await run('stopProfile(); void 0');
  for(const win of collectors)await new Promise(ok=>{win.once('closed',ok);win.close()});
  // The menu accelerator must use the visible document, even when a native
  // page in the background has another project selected.
  await run("yibiao.project.setActive('"+b+"')");
  const {openBidderProfile}=require('../electron/services/bidderProfileOpener.cjs');
  for(const [visible,expected] of [[key,a],[0,'']]){
    await run('project='+visible+'; void 0');
    assert.ok(openBidderProfile(null,'快捷键打开').success);
    let dialog;
    for(let i=0;i<120;i++){
      dialog=BrowserWindow.getAllWindows().find(w=>w.webContents!==wc);
      if(dialog&&!dialog.webContents.isLoading()&&dialog.webContents.getURL().includes('collector.html'))break;
      await wait(100);
    }
    assert.ok(dialog);
    assert.equal(new URL(dialog.webContents.getURL()).searchParams.get('projectId'),expected,'菜单快捷键必须跟随工作台项目，独立草稿使用默认资料');
    await new Promise(ok=>{dialog.once('closed',ok);dialog.close()});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS migrated drafts, attachments, reload, isolated bidder windows and keyboard shortcut');
};
