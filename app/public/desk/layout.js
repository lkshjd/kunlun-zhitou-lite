// 只保留与本次招标原件匹配的排版、报价及证明。
const TenderLayout=(()=>{
 let timer,serial=0
 const scopes={body:'正文',title:'标题',table:'表格'}
 const edges={left:'左',right:'右',top:'上',bottom:'下'}
 const fields={font:'字体',pt:'字号（磅）',line:'固定行距（磅）',multiple:'倍数行距',chars:'首行缩进（字符）',before:'段前（磅）',after:'段后（磅）',align:'对齐'}
 function changed(k,text,version,typing=false){
  const s=studio,d=s.d
  if(d[k]===text&&(d[k+'Version']||'')===(version||''))return false
  if(typing&&s.typing===k&&!version&&(!s.id||k==='bid')&&!d.out&&!d.chapters.length)return false
  if(k==='bid')return !!(d.bid||d.bidVersion||d.out||d.chapters.length||d.evidence||d.supplements)
  return !!(d.tender||d.tenderVersion||d.out||s.id||d.chapters.length||d.evidence||d.supplements)
 }
 function replace(k,text,name,version,typing=false,confirmed=false){
  const s=studio,old=s.d,main=k==='tender'
  if(!confirmed&&(dirty||old.out||s.id||old.price||old.supplements)&&!confirm((main?'更换招标文件将新建独立项目。':'更换招标附件将另建商务稿。')+'已保存的原稿保留。未保存的修改、旧报价、已选材料和排版设置不会带入。继续吗？'))return false
  clearTimeout(autosaveTimer);clearTimeout(timer);serial++
  const d={mode:'商务标',company:old.company,author:old.author,dept:old.dept,role:'',creation:old.creation==='auto'?'auto':'guided',
   tender:'',bid:'',chapters:[],analysis:{},pins:[],out:'',question:'',step:1}
  if(main){s.project=project=0;localStorage.klproject='0';s.title='';s.titleEdited=false}
  else for(const f of ['tender','tenderName','tenderVersion','detectedTitle'])d[f]=old[f]
  d[k]=text;d[k+'Name']=name||'';d[k+'Version']=version||''
  Object.assign(s,{id:0,rev:0,d,step:1,names:null,stale:false,failed:new Set(),typing:typing?k:null,ai:false,layoutPreview:null})
  formRedo=[];formUndo=[];selectedChapter=0
  history.replaceState(null,'',location.pathname+location.search+'#new-bid')
  dirty=true;drawStep();markDirty()
  toast(main?'已切换到新项目，原稿保留。':'将另存新稿，请按新附件重新选材。')
  return true
 }
 function summary(r){
  const page=r.sheet||{},manual=r.manual||{}
  const status=Object.keys(manual).length?'含人工设置':'自动识别'
  const desc=Object.entries(edges).filter(([k])=>page[k]).map(([k,label])=>label+' '+page[k]+' mm').join('　')
  const rows=Object.entries(scopes).map(([k,label])=>{
   const a=manual[k]
   if(!a)return ''
   return '<p>'+label+'　'+Object.entries(a).map(([key,v])=>e(fields[key]||key)+' '+e(({left:'左对齐',right:'右对齐',center:'居中',justify:'两端对齐'})[v]||v)).join('　')+'</p>'
  }).join('')
  return '<p>'+status+'　'+e(page.size||'A4（默认）')+'　'+e(desc)+'</p>'+rows
 }
 function setup(){
  const parent=$('tenderText').closest('.fields')
  parent.insertAdjacentHTML('afterend','<div id="layoutOverview"><div><strong>商务标格式</strong> <span id="layoutStatus"></span></div><button type="button" class="btn compact" id="layoutPick">核对与设置</button></div>')
  $('layoutPick').onclick=()=>settings(studio)
  if(studio.d.tender)preview(studio)
  else $('layoutStatus').textContent='上传招标文件后自动识别'
 }
 function changedText(k,upload=false){
  const s=studio
  s.typing=upload?null:k
  delete s.d.layoutChoices;delete s.d.tenderLayout;s.layoutPreview=null
  preview(s)
 }
 function preview(s){
  const seq=++serial,d=s.d,el=$('layoutStatus')
  clearTimeout(timer)
  if(!el)return
  el.textContent=d.tender?'正在识别纸张、段落和样表…':'请上传招标文件'
  if(!d.tender)return
  timer=setTimeout(async()=>{
   try{
    const p={company:d.company,layoutChoices:d.layoutChoices}
    for(const key of ['tender','bid'])for(const suffix of ['','Name','Version'])p[key+suffix]=d[key+suffix]
    const r=await api('business/preview',p)
    if(seq!==serial||s!==studio||s.d!==d||!el.isConnected)return
    s.layoutPreview=r
    if(d.layoutChoices&&r.stamp)d.layoutChoices.stamp=r.stamp
    el.textContent=(r.sheet.size||'A4（默认）')+' · 匹配 '+r.pages.length+' 页 · 恢复 '+r.tables.length+' 张表'+(r.warnings.length?' · '+r.warnings.length+' 项提醒':'')+(d.layoutChoices?' · 含人工设置':'')
   }catch(err){if(seq===serial)el.textContent='自动识别未完成，可人工设置。'+err.message}
  },450)
 }
 function settings(s){
  const d=s.d,r=s.layoutPreview||d.tenderLayout||{},values=d.layoutChoices?.values||r.manual||{}
  const select=(scope,k,label,items)=>'<label>'+e(label)+'<select data-scope="'+scope+'" data-field="'+k+'"><option value="">跟随原件</option>'+items.map(([v,t])=>'<option value="'+e(v)+'" '+(values[scope]?.[k]===v?'selected':'')+'>'+e(t)+'</option>').join('')+'</select></label>'
  const num=(scope,k,label,min,max,step=0.1)=>'<label>'+e(label)+'<input data-field="'+k+'" data-scope="'+scope+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'" value="'+e(values[scope]?.[k])+'" placeholder="自动"></label>'
  const page=select('page','size','纸张',[['A4','A4'],['Letter','Letter']])+Object.entries(edges).map(([k,l])=>num('page',k,l+'边距（毫米）',5,50)).join('')
  const styles=Object.entries(scopes).map(([k,l])=>'<h3>'+l+'</h3><div class="layoutFields">'+
   select(k,'font','字体',['宋体','黑体','仿宋','仿宋_GB2312','楷体','楷体_GB2312','微软雅黑'].map(t=>[t,t]))+
   num(k,'pt',fields.pt,6,72,.5)+num(k,'line',fields.line,6,120)+num(k,'multiple',fields.multiple,1,4,.01)+
   select(k,'align','对齐',[['left','居左'],['center','居中'],['right','居右'],['justify','两端对齐']])+
   (k==='table'?'':num(k,'chars',fields.chars,0,6)+num(k,'before',fields.before,0,120)+num(k,'after',fields.after,0,120))+'</div>').join('')
  const hints=[...(r.instructions||[]),...(r.rules||[]),...(r.styles||[])].map(x=>'<p>'+(x.page?(x.source==='bid'?'附件':'')+'第 '+Number(x.page)+' 页　':'')+e(x.text)+'</p>').join('')
  popup('核对商务标格式','<div class="layoutForm">'+summary(r)+'<p>留空跟随原件。手动填写的值优先用于当前商务稿。固定行距和倍数行距只能选一种。</p>'+
   (r.warnings||[]).map(w=>'<p class="layoutWarn">'+e(w)+'</p>').join('')+
   (hints?'<details><summary>查看识别条款和各页样式</summary>'+hints+'</details>':'')+
   '<h3>页面</h3><div class="layoutFields">'+page+'</div>'+styles+'</div>',btn('清空人工设置','TenderLayout.reset()')+btn(d.out?'应用并另存新稿':'确认本次设置','TenderLayout.confirmSettings()','','primary'))
  modal.querySelectorAll('[data-field=line],[data-field=multiple]').forEach(input=>input.oninput=()=>{
   if(input.value)input.closest('.layoutFields').querySelector(input.dataset.field==='line'?'[data-field=multiple]':'[data-field=line]').value=''
  })
 }
 function reset(){for(const field of modal.querySelectorAll('.layoutForm [data-field]'))field.value=''}
 async function confirmSettings(){
  const s=studio,values={}
  for(const el of modal.querySelectorAll('.layoutForm [data-field]')){
   if(!el.reportValidity())return
   if(el.value==='')continue
   ;(values[el.dataset.scope]??={})[el.dataset.field]=el.tagName==='SELECT'?el.value:Number(el.value)
  }
  modal.close()
  if(!s.d.out){
   if(Object.keys(values).length)s.d.layoutChoices={values}
   else delete s.d.layoutChoices
   markDirty();preview(s);return
  }
  if((dirty||!s.id)&&!await saveStudio())return
  const r=await studioJob('正在按确认的格式另存商务标…',()=>api('business/reformat',{doc:s.id,rev:s.rev,choices:values}))
  if(!r||studio!==s||dirty)return
  await refresh();await openDoc(r.id,0,'edit');$('tenderReport')?.click()
 }
 async function inspect(s){
  const rich=s.d.rich_out||Paper.serialize(),data={...s.d,rich_out:rich}
  const r=await api('business/audit',{project:s.project,data})
  if(s!==studio||rich!==(s.d.rich_out||Paper.serialize()))throw Error('正文已变化，请重新复核。')
  return r
 }
 async function audit(s){
  const r=await studioJob('正在对照招标原件复核排版…',()=>inspect(s))
  if(!r)return
  popup('商务标格式复核','<p>'+(r.printedPages?'正文排版共 '+r.printedPages+' 页。':'')+'核对 '+r.count+' 项，发现 '+(r.differences||0)+' 处版式差异。</p>'+
   (r.issues.length?'<ol>'+r.issues.map(v=>'<li>'+e(v)+'</li>').join('')+'</ol>':'<p>已识别的格式项未发现差异。请核对分页预览。</p>'),btn('返回正文','modal.close()')+btn('格式设置','modal.close();$("layoutSettings").click()','','primary'))
 }
 async function preflight(s){
  try{
   if(s.d.mode==='商务标')return await Suite.check(s,true)
   const r=await inspect(s)
   return !r.issues.length||confirm('已核对 '+r.count+' 项版式，发现 '+(r.differences||0)+' 处差异，共 '+r.issues.length+' 条提醒。\n'+r.issues.slice(0,5).join('\n')+'\n仍要导出审阅稿吗？可取消后在正文点击“格式复核”。')
  }catch(err){toast(err.message);return false}
 }
 return {setup,changed,replace,changedText,summary,settings,reset,confirmSettings,audit,preflight}
})()
