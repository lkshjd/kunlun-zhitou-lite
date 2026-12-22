const FixedMaterials=(()=>{
 let s,list,selected,seq=0,url='',candidate
 const payload=d=>({company:d.company,tender:d.tender,bid:d.bid,fixedSelection:d.fixedSelection})
 function mount(){
  $('layoutOverview').insertAdjacentHTML('afterend','<div id="fixedBar"><strong>企业固定材料</strong><span id="fixedCount"></span><button type="button" class="btn compact" id="fixedManage">选择与更新</button></div>')
  $('fixedManage').onclick=open
  refreshCount()
 }
 async function refreshCount(){
  const el=$('fixedCount')
  if(!el)return
  const r=await api('fixed/list',payload(studio.d))
  if(el.isConnected)el.textContent=r.items.length?'已收录 '+r.items.length+' 份 · 生成前可调整':'仅适用于 '+r.company
 }
 async function open(){
  s=studio
  list=await api('fixed/list',payload(s.d))
  if(studio!==s)return
  if(s.d.company!==list.company)return toast('固定材料仅供 '+list.company+' 使用，请核对投标公司。')
  selected=new Set(list.items.filter(x=>x.selected).map(x=>x.slot))
  draw()
 }
 function clean(){
  seq++
  if(url)URL.revokeObjectURL(url)
  url=''
 }
 function draw(){
  clean()
  const row=x=>'<div class="fixedRow"><label><input type="checkbox" data-slot="'+x.slot+'" '+(selected.has(x.slot)?'checked ':'')+(x.expired?'disabled':'')+'><span>'+e(x.name.replace(/\.pdf$/,''))+' · '+x.count+' 页<small>'+e(x.number)+(x.expiry?'　'+(x.expired?'已过期':'有效期至 ')+x.expiry:'')+'</small></span></label>'+link('预览','FixedMaterials.preview('+str(x.slot)+')')+link('更新','FixedMaterials.edit('+str(x.slot)+')')+'</div>'
  const group=cert=>list.items.filter(x=>!!x.number===cert).map(row).join('')
  popup('企业固定材料','<p>'+e(list.company)+'</p><p>勾选仅用于本稿。更新原件后，新稿使用新版，已保存稿保留原件。请核对招标年度、认证范围及有效期。</p><h3>体系认证</h3>'+group(true)+'<h3>年度审计报告</h3>'+group(false)+'<p id="fixedTotal"></p>',btn('企业模板中心','FixedMaterials.templates()')+btn('新增审计年度','FixedMaterials.edit("")')+btn(s.d.out?'应用并另存新稿':'确认本稿选材','FixedMaterials.apply()','','primary'))
  for(const x of modal.querySelectorAll('[data-slot]'))x.onchange=()=>{if(x.checked)selected.add(x.dataset.slot);else selected.delete(x.dataset.slot);total()}
  total()
 }
 function total(){
  const chosen=list.items.filter(x=>selected.has(x.slot))
  $('fixedTotal').textContent='本稿选用 '+chosen.length+' 份，共 '+chosen.reduce((a,x)=>a+x.count,0)+' 页'
 }
 async function apply(){
  if(studio!==s||s.d.company!==list.company)return
  const selection=Object.fromEntries(list.items.filter(x=>selected.has(x.slot)).map(x=>[x.slot,x.key]))
  modal.close()
  if(!s.d.out){s.d.fixedSelection=selection;markDirty();$('fixedCount').textContent='本稿选用 '+selected.size+' 份';return}
  if((dirty||!s.id)&&!await saveStudio())return
  const r=await studioJob('正在插入固定材料并另存副本…',()=>api('fixed/apply',{doc:s.id,rev:s.rev,selection}))
  if(!r||studio!==s||dirty)return
  await refresh();await openDoc(r.id,0,"edit")
 }
 function preview(slot){
  const versions=list.history[slot]
  popup('原件预览','<select id="fixedVersion">'+versions.map((x,i)=>'<option value="'+i+'">'+e(x.name)+' · '+e(x.updated.replace('T',' '))+'</option>').reverse().join('')+'</select><div id="fixedViewer"></div>',btn('返回材料列表','FixedMaterials.draw()'))
  $('fixedVersion').onchange=()=>view(versions[+$('fixedVersion').value])
  $('fixedVersion').onchange()
 }
 function view(x){
  const el=$('fixedViewer')
  el.innerHTML='<div class="actions"><button id="fixedPrev">上一页</button><input id="fixedPage" type="number" style="width:85px" min="1" max="'+x.count+'" value="1"> / '+x.count+' 页<button id="fixedNext">下一页</button></div><img id="fixedImage" style="width:100%" alt="正在读取原件">'
  const field=$('fixedPage')
  async function show(n){
   clean()
   const token=seq,page=Math.max(1,Math.min(x.count,Math.trunc(n)||1))
   field.value=page
   $('fixedPrev').disabled=page===1;$('fixedNext').disabled=page===x.count
   const blob=await api('volume/attachment',{key:x.key,page},true)
   if(token===seq&&field.isConnected)$('fixedImage').src=url=URL.createObjectURL(blob)
  }
  $('fixedNext').onclick=()=>show(+field.value+1)
  $('fixedPrev').onclick=()=>show(+field.value-1)
  field.onchange=()=>show(+field.value)
  show(1)
 }
 function edit(slot){
  clean();candidate=null
  const old=list.items.find(x=>x.slot===slot)
  popup(old?'更新'+old.name.replace('.pdf',''):'新增年度审计报告',
   (old?.number?field('新证书编号','fixedNo','')+field('新证书有效期至','fixedExpiry','','','date'):old?'':field('报告年度','fixedYear','','例如 2026','number'))+
   '<p>请选择完整 PDF、JPG、PNG，或按页码连续编号的 ZIP、RAR 图片包。保存前请核对公司和页序。</p><input id="fixedFile" type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.rar,.zip"><p id="fixedHint"></p><div id="fixedViewer"></div>',
   btn('返回','FixedMaterials.draw()')+'<button class="primary" id="fixedSave" disabled>保存为企业新版</button>')
  const file=$('fixedFile'),save=$('fixedSave'),hint=$('fixedHint')
  file.onchange=async()=>{
   const f=file.files[0]
   save.disabled=true;candidate=null;clean();$('fixedViewer').replaceChildren()
   if(!f)return
   file.disabled=true;hint.textContent='正在整理原件…'
   try{
    const result=await api('fixed/upload',f)
    if(!file.isConnected)return
    candidate=result;hint.textContent=result.count+' 页　'+result.note
    view(result);save.disabled=false
   }catch(err){hint.textContent=err.message}finally{file.disabled=false}
  }
  save.onclick=async()=>{
   const key=slot||get('fixedYear')
   if(!candidate||!confirm('确认属于 '+list.company+'，并将此文件保存为企业固定材料？'))return
   save.disabled=true
   try{
    await api('fixed/save',{slot:key,key:candidate.key,previous:old?.key||'',expiry:get('fixedExpiry'),number:get('fixedNo')})
    list=await api('fixed/list',payload(s.d))
    selected.add(key)
    for(const x of list.items)if(x.expired)selected.delete(x.slot)
    if(file.isConnected){draw();refreshCount()}
    toast('企业资料已更新。请确认本稿选材后应用。')
   }catch(err){hint.textContent=err.message;save.disabled=false}
  }
 }
 let template
 async function templates(part='roles'){
  const r=await api('template/read',{company:s.d.company,part})
  if(s!==studio)return
  template=r
  popup('企业模板中心', '<p>修改只影响本企业后续生成的新稿。请勿写入某个项目的人员、日期、报价及签章。</p><select id="templatePart">'+Object.entries(r.labels).map(([k,v])=>'<option value="'+e(k)+'" '+(k===part?'selected':'')+'>'+e(v)+'</option>').join('')+'</select><p>'+(r.grid?'每行一条，用 | 分隔。保留表头、序号、指标和行列数。':'每行一个段落，可调整顺序。')+'</p><textarea id="templateValue" style="width:100%;height:48vh;line-height:1.7">'+e(r.value)+'</textarea>',btn('返回固定材料','FixedMaterials.draw()')+btn('保存企业新版本','FixedMaterials.saveTemplate()','','primary'))
  $('templatePart').onchange=function(){
   if($('templateValue').value!==r.value&&!confirm('放弃未保存的修改？')){this.value=part;return}
   templates(this.value)
  }
 }
 async function saveTemplate(){
  if(!confirm('保存后，本企业后续生成的商务标将采用此版本。确认保存？'))return
  try{
   await api('template/save',{company:s.d.company,part:template.part,version:template.version,value:$('templateValue').value})
   draw();toast('企业模板已更新，旧稿保持原样')
  }catch(err){$('modalmsg').textContent=err.message}
 }
 return {templates,saveTemplate,mount,refresh:refreshCount,open,apply,edit,draw,preview}
})()
