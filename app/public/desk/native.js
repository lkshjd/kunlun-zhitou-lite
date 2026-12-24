// Entry points for the existing desktop tools, keeping the current draft mounted.
const DeskTools=(()=>{
 window.addEventListener('kunlun:review-progress',({detail:{run,label}})=>{
  let box=$('deskReviewProgress')
  if(!label){
   if(box?.dataset.run===run)box.remove()
   return
  }
  if(!box){
   box=document.createElement('div')
   box.id='deskReviewProgress';box.dataset.run=run
   box.innerHTML='<span role="status"></span><input maxlength="2000" aria-label="补充审核要求" placeholder="补充审核要求"><button type="button" class="btn compact">发送</button><button type="button" class="btn compact" id="stopDeskReview">停止复核</button>'
   document.body.append(box)
   const input=box.querySelector('input'),send=box.querySelector('button')
   send.onclick=async()=>{
    if(!input.value.trim()||send.disabled)return
    const message=input.value.trim();send.disabled=true
    try{
     const ok=await yibiao.file.steerReviewAgent(run,message)
     if(ok&&message===input.value.trim())input.value=''
     box.firstChild.textContent=ok?'已提交补充要求':'当前阶段暂不可插话'
    }catch(error){box.firstChild.textContent=error.message}finally{send.disabled=false}
   }
   input.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing)send.click()}
   $('stopDeskReview').onclick=async function(){
    this.disabled=true
    try{await yibiao.file.stopReviewAgent(run);box.firstChild.textContent='已请求停止…'}
    catch(error){this.disabled=false;box.firstChild.textContent=error.message}
   }
  }
  if(box.dataset.run===run)box.firstChild.textContent=label
 })
 let ruleKeys=[]
 function rules(keys=[]){
  ruleKeys=Array.isArray(keys)?keys.slice():[]
  if($('deskRules'))$('deskRules').textContent='审核规则库 · 已选 '+ruleKeys.length
 }
 async function editRules(){
  if(activeRun!==null)return toast('请等待当前审核完成')
  const before=serial
  const result=await desktopDesk.panel({kind:'rules',project,ruleKeys})
  if(before!==serial||page!=='标书审核')return
  if(result){
   rules(result)
   invalidateReport()
   toast(result.length?'已选 '+result.length+' 项，启用模型并导入两份原件后生效':'已清空本次专项要求')
  }
 }
 async function registry(){
  const before=serial
  await desktopDesk.panel({kind:'registry',project})
  if(before!==serial)return
  await refresh()
  if(before===serial&&page==='人员与业绩')lookup(0)
 }
 async function business(){
  if(jobLock||!studio||!commercial())return
  if(!studio.d.tender?.trim())return toast('请先导入或填写招标文件')
  if(!studio.project&&studio.id)return chooseProject('business')
  const s=studio
  if((dirty||!s.id)&&!await studioJob('正在保存当前文稿…',persistStudio))return
  if(s!==studio||dirty)return
  await desktopDesk.panel({kind:'business',project:s.project,tender:s.d.tender,company:s.d.company})
  await refresh()
 }
 function chooseProject(next){
  const choices=S.records.filter(x=>x.kind==='project').map(x=>'<option value="'+Number(x.id)+'">'+e(x.name)+'</option>').join('')
  popup('另存到项目','<p>这份草稿尚未绑定项目。原稿和已有版本将保留，接下来编辑项目内的副本。</p>'+
   '<label for="copyProject">目标项目</label><select id="copyProject" onchange="document.getElementById(\'copyName\').hidden=this.value!==\'0\'"><option value="0">新建项目</option>'+choices+'</select>'+
   '<div id="copyName">'+field('新项目名称','copyTitle',studio.title)+'</div>',btn('另存并继续','DeskTools.copyProject('+str(next)+','+studio.id+')','save','primary'))
 }
 async function copyProject(next,source){
  if(jobLock||studio?.id!==source||studio.project)return
  const s=studio,d=s.d
  const saved=await studioJob('正在另存项目副本…',async()=>{
   if(dirty)await persistStudio()
   let target=Number(get('copyProject'))
   if(target){
    const p=await api('read',{id:target})
    if(p.data.tender&&p.data.tender!==d.tender)throw Error('所选项目的招文与当前稿不同，请核对或新建项目。')
   }else{
    target=(await api('save',{name:get('copyTitle'),kind:'project',data:{status:'编制',tender:d.tender,tenderVersion:d.tenderVersion,tenderName:d.tenderName}})).id
   }
   const row=await api('save',{project:target,kind:'doc',name:s.title,data:{...d,step:s.step,nativeRevision:undefined}})
   await api('activate',{id:target})
   return row
  })
  if(!saved)return
  modal.close()
  await refresh()
  await openDoc(saved.id)
  if(studio?.id===saved.id)await (next==='business'?business():next==='export'?exportNative():technical())
 }
 async function prepared(next='technical'){
  if(jobLock||!studio||commercial())return
  const s=studio
  if(s.id&&!s.project)return chooseProject(next)
  if((dirty||!s.id)&&!await studioJob('正在保存工作台版本…',persistStudio))return
  if(s===studio&&!dirty)return s
 }
 async function syncHint(s,reload=false){
  if(s!==studio||commercial())return
  let current=s.sync
  if(s.id&&s.project&&(!current||reload)){
   const rev=s.rev
   try{current=await api('technical/status',{doc:s.id,rev,project:s.project})}
   catch(error){current={kind:'error',message:error.message}}
   if(s!==studio||rev!==s.rev)return
   s.sync=current
  }
  const button=main.querySelector('[data-native-tech]')
  if(!button||!current)return
  const conflict=current.stale||['existing','conflict','native','mismatch','error','desk'].includes(current.kind)
  button.classList.toggle('sync-warning',conflict)
  const text={existing:'已有原生稿',conflict:'版本冲突',native:'原生稿已更新',other:'副稿',error:'同步未完成',mismatch:'核对招文',desk:'待同步'}[current.kind]
  button.textContent='技术标工具'+(text?' · '+text:current.stale?' · 需重新解析':'')
  button.title=current.message
  if(!dirty&&$('savedMark')&&!current.stale&&current.kind==='synced')$('savedMark').textContent='已保存并同步'
 }
 async function technical(){
  const s=await prepared()
  if(!s)return
  jobLock=true
  try{
   await desktopDesk.panel({kind:'technical',project:s.project,doc:s.id,rev:s.rev})
   const fresh=await api('read',{id:s.id})
   if(studio!==s)return
   if(fresh.rev!==s.rev){
    if(dirty)return toast('工作台另有未保存内容，请在历史版本中核对新稿')
    Object.assign(s,{d:fresh.data,rev:fresh.rev,stale:false,sync:null})
    if(s.step===4&&!s.d.out)s.step=s.d.chapters?.length?3:1
    drawStep()
    await refresh()
   }else await syncHint(s,true)
  }finally{jobLock=false}
 }
 async function exportNative(){
  const s=await prepared('export')
  if(!s)return
  const result=await studioJob('正在核对暗标信息并生成原生 Word…',()=>api('export/technical-native',{doc:s.id,rev:s.rev,project:s.project}))
  if(!result)return
  if(result.issues?.length){
   const risk=result.issues.some(x=>x.code==='blind')
   popup(risk?'暗标终检未通过':result.path?'Word 已导出 · 请复核':'已取消导出',
    result.issues.map(x=>'<p><b>'+e(x.label)+'</b> '+e(x.detail)+'</p>').join(''),btn('返回核对','modal.close()'))
  }else toast(result.path?'已导出原生 Word':'已取消导出')
 }
 let exporting=false
 async function report(format){
  if(activeDoc.stale||!activeDoc.nativeReport||$('draftHint')?.textContent)return toast('当前原稿已变更，请重新审核')
  if(exporting)return
  exporting=true
  const bar=document.querySelector('#reviewDesk .nativeReportActions')
  const label=bar?.querySelector('small'),before=label?.textContent
  if(label){label.setAttribute('role','status');label.textContent=format==='pdf'?'正在导出 PDF 报告…':'正在导出 Word 报告…'}
  bar?.setAttribute('aria-busy','true')
  bar?.querySelectorAll('button').forEach(b=>b.disabled=true)
  try{
   const result=await api('export/review-report',{source:activeDoc.nativeReport,format})
   if(!result.canceled)toast(result.success?'已导出原件复核报告':result.message||'未能导出报告')
  }catch(error){toast(error.message)}finally{
   exporting=false
   if(label)label.textContent=before
   bar?.removeAttribute('aria-busy')
   bar?.querySelectorAll('button').forEach(b=>b.disabled=false)
  }
 }
 window.addEventListener('kunlun:profile-saved',async({detail})=>{
  const key=detail.project
  if(!S||key!==(studio?.project??project))return
  const data=await api('bidder/profile',{project:key})
  if(key!==(studio?.project??project))return
  S.bidderProfile=data
  if(studio&&commercial()&&!studio.d.company&&data.facts?.bidder_name){
   studio.d.company=data.facts.bidder_name
   const input=main.querySelector('input[data-key="company"]')
   if(input)input.value=studio.d.company
   markDirty()
  }
  toast('投标人资料已更新，后续编写将使用最新资料')
 })
 function wordBlocks(box,data){
  box.innerHTML=data.word.map(x=>'<div class="desk-word-block"'+(x.number===data.page?' aria-current="true"':'')+'><small>第 '+Number(x.number)+' 块</small><div>'+e(x.markdown)+'</div></div>').join('')
  box.querySelector('[aria-current=true]')?.scrollIntoView({block:'center'})
 }
 return {wordBlocks,copyProject,rules,editRules,selected:()=>ruleKeys.slice(),registry,business,report,technical,syncHint,exportNative}
})()
