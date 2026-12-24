const {app,dialog}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {Document,Packer,Paragraph}=require('docx');
const {randomUUID}=require('node:crypto');

module.exports=async function review({wc,run,until,url,errors,shot}){
  const folder=app.getPath('userData'),target=path.join(folder,'review.docx');
  const service=require('../electron/services/reviewAgentService.cjs');
  const finding={req_id:'R1',title:'现场工期',status:'pass',severity:'general',evidence:'已提供九十天工期承诺。',rfp_pages:[1],bid_pages:[1]};
  const queries=[];
  // Simulate only the external agent and its report location. Exercise actual file
  // registration, rule CRUD, local checks, report assembly and the DOCX exporter.
  service.runReviewAgentJob=async({fileService,bidId,tenderIds,query,progress,signal,steerer})=>{
    const bid=await fileService.getReviewAgentDocument(bidId,'bid');
    const tender=await fileService.getReviewAgentDocument(tenderIds[0],'tender');
    assert.ok(bid.filePath.includes('attachments')&&tender.filePath.includes('attachments'));
    queries.push(query);
    progress({stage:'step',label:'正在核对工期'});
    if(query.includes('测试停止'))await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('未收到停止请求')),12000);
      signal.addEventListener('abort',()=>{clearTimeout(timeout);reject(Error('已停止模型复核'))});
    });
    progress({stage:'finding',finding});
    await fs.writeFile(path.join(folder,'findings.jsonl'),JSON.stringify(finding));
    return {summary:'模型返回测试结果'};
  };
  service.resolveReviewReportSource=async(_app,fileService,bidId,_tenderId,tenderIds)=>{
    const bid=await fileService.getReviewAgentDocument(bidId,'bid');
    const tender=await fileService.getReviewAgentDocument(tenderIds[0],'tender');
    return {folder,bid:{name:'投标.docx',blockCount:1},tenders:[{name:'招标.docx',blockCount:1}],originalPaths:[bid.filePath,tender.filePath]};
  };
  const targetPdf=path.join(folder,'review.pdf');
  dialog.showSaveDialog=async(...args)=>({filePath:args.at(-1).defaultPath.endsWith('.pdf')?targetPdf:target,canceled:false});
  const call=(route,p)=>run('api('+JSON.stringify(route)+','+JSON.stringify(p)+')');
  const originals=new Map();
  async function file(text,name,snapshot=false){
    const key=randomUUID();
    const bytes=originals.get(name)??(snapshot?await wc.printToPDF({pageSize:'A4'}):await Packer.toBuffer(new Document({sections:[{children:[new Paragraph(text)]}]})));
    originals.set(name,bytes);
    const token=await run("yibiao.workbench.store('fileBegin',"+JSON.stringify({key,name,modified:10,size:bytes.length,meta:{text,snapshot}})+")");
    await run("yibiao.workbench.store('fileChunk',{token:'"+token+"',offset:0,bytes:Uint8Array.from(atob('"+bytes.toString('base64')+"'),c=>c.charCodeAt(0))})");
    await run("yibiao.workbench.store('fileFinish',{token:'"+token+"'})");
    return {name,version:key};
  }
  const tender='要求工期为九十天。',bid='本单位承诺九十天工期。';
  const files={bid:await file(bid,'投标.docx'),tender:await file(tender,'招标.docx')};
  const rule={id:'term',category:'专项',name:'承诺',items:[{id:'a',name:'工期',prompt:'核对天数'},{id:'b',name:'范围',prompt:'不应发送的条目'}]};
  await call('review/rule/save',{rule});
  const input={mode:'标书审核',scope:'technical',ruleKeys:[JSON.stringify(['term','a'])],tender,bid,files,checks:[]};
  const local=await call('run',input);
  assert.equal(queries.length,0);
  assert.match(local.text,/仅运行本地/);
  const review=await call('run',{...input,useAI:true});
  assert.match(queries[0],/核对天数/);
  assert.doesNotMatch(queries[0],/不应发送/);
  assert.equal(review.ai.error,undefined,review.ai.error);
  assert.equal(review.ai.groups.substantiveCheckResult.findings[0].title,'现场工期');
  const report={source:review.nativeReport,format:'docx'};
  const saved=await call('save',{name:'已完成审核',kind:'doc',data:{...input,out:review.text,result:review}});
  await wc.loadURL(url);
  await until("!!document.querySelector('#bidTable table')");
  await run('openDoc('+saved.id+')');
  await until("document.querySelector('#reviewDesk')?.textContent.includes('最新原件复核报告')");
  await until("!!document.querySelector('#srcText .desk-word-block[aria-current]')");
  await shot('review-report');
  for(const label of ['Word','PDF']){
    const locked=await run("(()=>{const bar=document.querySelector('.nativeReportActions'),buttons=[...bar.querySelectorAll('button')];const button=buttons.find(b=>b.textContent.includes('"+label+"'));button.click();return bar.getAttribute('aria-busy')==='true'&&buttons.every(b=>b.disabled)})()");
    assert.ok(locked,'报告导出按钮在生成期间应立即反馈并阻止重复操作');
    await until("!!document.querySelector('.nativeReportActions button:enabled')&&!document.querySelector('.nativeReportActions[aria-busy=true]')");
  }
  const pdfDoc=await require('pdf-lib').PDFDocument.load(await fs.readFile(targetPdf));
  assert.ok(pdfDoc.getPageCount()>=1);
  assert.match((await require('mammoth').extractRawText({path:target})).value,/现场工期/);
  await fs.appendFile(path.join(folder,'findings.jsonl'),'\\n');
  await assert.rejects(call('export/review-report',report),/已变化/);
  const altered=await call('run',{...input,bid:'不同的送审文字',useAI:true});
  assert.ok(altered.ai.error&&!altered.nativeReport);
  const clone=await file(bid,'投标.docx');
  const updated=await call('run',{...input,files:{...files,bid:clone},useAI:true});
  assert.ok(updated.nativeReport);
  await assert.rejects(call('export/review-report',report),/重新审核|已变化/);
  const pdf=await file(bid,'工作台送审.pdf',true);
  const snapshot=await call('run',{...input,files:{...files,bid:pdf},useAI:true});
  assert.ok(snapshot.nativeReport,snapshot.ai.error);
  await call('review/rule/delete',{id:rule.id});
  const stale=await call('run',{...input,useAI:true});
  assert.match(stale.ai.error,/已变更/);
  assert.equal(queries.length,3);
  await run("window.stopped=api('run',"+JSON.stringify({...input,ruleKeys:[],question:'测试停止',useAI:true})+");void 0");
  await until("!!document.getElementById('stopDeskReview')");
  await run("document.getElementById('stopDeskReview').click()");
  const stopped=await run('stopped');
  assert.match(stopped.ai.error,/停止/);
  assert.equal(stopped.nativeReport,undefined);
  assert.deepEqual(errors,[]);
  console.log('PASS scoped rule injection, local-only checks, restored Word and PDF report buttons, stale guards, review PDF and cancellation');
};
