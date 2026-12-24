const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {app}=require('electron');
const {Document,Paragraph,Packer}=require('docx');

module.exports=async function checkLocal({wc,run,until,blocked,errors}){
 const create=async(name,paragraphs)=>{
   const file=path.join(app.getPath('userData'),name+'.docx');
   await fs.writeFile(file,await Packer.toBuffer(new Document({sections:[{children:paragraphs.map(text=>new Paragraph(text))}]})));
   return file;
 };
 const actual=process.argv.includes('--acceptance-files');
 const root=path.resolve('../第二轮MVP人工验收报告');
 const tender=actual?path.join(root,'测试原始资料','二轮验收－社区服务中心改造工程招标文件.docx'):
   await create('招文',['项目名称：社区服务中心改造工程。工期为90日。','工程概况','改造服务大厅。','二、施工部署','划分施工区域。','三、质量控制','验收合格。','评分标准：质量控制10分。','否决条款：工期超限。']);
 const bid=actual?path.join(root,'技术标导出成果','A-原生导出-技术标.docx'):
   await create('技术标',['项目名称：社区服务中心改造工程。计划工期90日。','工程概况','服务大厅改造。','施工部署','划分区域。']);
 const loadFile=async(k,file)=>{
   await fs.access(file);
   wc.debugger.attach('1.3');
   try{
     const {root}=await wc.debugger.sendCommand('DOM.getDocument');
     const {nodeId}=await wc.debugger.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector:'#'+k+'file'});
     await wc.debugger.sendCommand('DOM.setFileInputFiles',{nodeId,files:[file]});
   }finally{wc.debugger.detach()}
   await until("!$('"+k+"file').disabled&&$('"+k+"status').textContent.includes("+JSON.stringify(path.basename(file))+")");
   assert.equal(await run("!!$('"+k+"').importFailed"),false);
 };
 await run("go('标书审核');void 0");
 await until("!!$('bidfile')");
 await loadFile('tender',tender);
 await loadFile('bid',bid);
 await run("$('scope').selectedIndex=1;$('scope').dispatchEvent(new Event('input'));void 0");
 const outline=await run("api('technical/outline',{tender:get('tender'),useAI:false})");
 console.log('Local outline',outline.chapters.map(c=>c.title));
 const status=await run("[get('tender').length,get('bid').length,$('useAI').disabled,main.querySelector('button[onclick=\"runTask()\"]')?.textContent.trim()]");
 console.log('Imported DOCX pair, model disabled and action',status);
 assert.ok(status[0]&&status[1]);
 await run("main.querySelector('button[onclick=\"runTask()\"]')?.click()");
 await until("!!$('reviewDesk')&&activeRun===null");
 const original=await run("({text:get('out'),local:activeDoc.localOnly,source:activeDoc.parsers})");
 console.log('Review',original.local,original.source);
 assert.deepEqual(blocked,[]);
 assert.equal(status[2],true);
 assert.equal(status[3],'开始本地审核');
 assert.equal(original.local,true);
 assert.equal(outline.chapters.length,actual?8:3);
 assert.match(outline.chapters[0].title,/工程概况/);
 const excerpt=chapter=>run("api('chapter/write',{tender:get('tender'),mode:'技术方案',useAI:false,chapter:"+JSON.stringify(chapter)+"})");
 const intro=await excerpt(outline.chapters[0]),last=await excerpt(outline.chapters.at(-1));
 assert.match(intro.text,/服务大厅/);
 assert.match(last.text,actual?/交付清单/:/验收合格/);
 assert.doesNotMatch(last.text,/评分标准|否决条款/);
 assert.match(original.text,/本地规则审核 · 技术标/);
 assert.match(original.text,/本地规则审核/);
 assert.doesNotMatch(original.text,/F27 项目名称不一致/);
 const exportsDir=actual?await fs.mkdtemp(path.resolve('.cache/round2-docx-')):app.getPath('userData');
 if(actual)console.log('Developer test output',exportsDir);
 const saveReport=async(name)=>{
   const dest=path.join(exportsDir,name+'.docx');
   const complete=new Promise(resolve=>wc.session.once('will-download',(_,item)=>{
     item.setSavePath(dest);
     item.once('done',(_,state)=>resolve(state));
   }));
   await run("Array.from(document.querySelectorAll('#reviewDesk button')).find(b=>b.textContent.trim()==='导出审核 Word').click()");
   const state=await Promise.race([complete,new Promise(resolve=>setTimeout(()=>resolve('timeout'),15000))]);
   assert.equal(state,'completed');
   const zip=await require('jszip').loadAsync(await fs.readFile(dest));
   const xml=await zip.file('word/document.xml').async('string');
   assert.match(xml,/本地规则审核/);
   console.log('DOCX exported and read',name);
   return xml.replace(/<[^>]+>/g,'');
 };
 assert.match(await saveReport('原始核对'),/社区服务中心改造工程/);
 const forced=await run("api('review/local',{...collect(),useAI:true})");
 assert.equal(forced.localOnly,true);
 assert.deepEqual(blocked,[]);
 await run("Trace.close()");
 for(const days of [120,90]){
   const defect=actual?path.join(root,'测试原始资料',days===120?'独立标书审核-缺陷正文-120日.txt':'独立标书审核-修复工期后-90日.txt'):
     await create('复审'+days,['项目名称：社区服务中心改造工程。计划工期'+days+'日。','重点难点：待补充。']);
   await loadFile('bid',defect);
   assert.ok(await run("activeDoc.stale&&reportBlocked()"));
   await run("runTask()");
   await until("!!$('reviewDesk')&&!activeDoc.stale");
   const result=await run("({issues:activeDoc.items.map(i=>i.ruleId),text:get('out')})");
   console.log('Recheck',days,result.issues);
   assert.equal(result.issues.includes('C02'),days===120);
   assert.equal(result.issues.includes('F01'),false);
   assert.equal(result.issues.includes('F21'),days===120);
   assert.match(result.text,/待补充/);
   const report=await saveReport('复审'+days);
   assert.equal(report.includes('F21'),days===120);
   assert.match(report,/待补充/);
   await run('Trace.close()');
 }
 assert.deepEqual(blocked,[]);
 assert.deepEqual(errors,[]);
 console.log('PASS local DOCX review, report, replacement, 120/90 days and no model IPC');
};
