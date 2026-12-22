// 仅本机编辑器加载。组卷页码以补件前的原始版面为锚点。
const Volume=(()=>{
 let shell,job,owner,book,mode,result,page,version=0,url='',items=[],slot=null,anchor=1
 const id=k=>shell.querySelector('#vol'+k)
 const html=(k,s)=>{id(k).innerHTML=s}
 const note=(s,error=false)=>{id('Note').textContent=s;id('Note').classList.toggle('err',error)}
 const close=()=>{if(!job)shell.close()}
 const list=()=>mode==='bound'?book.slots:[]
 function open(at=Sheets.origin(),display=Sheets.previewPage()){
  if(jobLock||job)return toast('请等待当前操作完成')
  owner=studio;book=owner.d.book
  mode=book?'bound':'flow'
  if(shell?.open)return
  shell=document.createElement('dialog');shell.className='klVol'
  document.body.appendChild(shell)
  shell.innerHTML=`<header><div><b>商务标组卷</b><small class="ellipsis">${e(owner.title)}</small></div>
    <span class="grow"></span><span id="volInfo"></span>
    <button id="volAudit">选材核对</button><button id="volSave" class="primary" onclick="Volume.download()">${I('download')}导出整卷 PDF</button>
    <button id="volExit" aria-label="关闭" onclick="Volume.close()">${I('x')}</button></header>
   <div class="volGrid">
    <section class="volIndex"><div id="volMode"></div><div class="volTabs">
     <button id="volContents" onclick="Volume.tabs(false)">整卷目录</button>
     <button id="volSocial" onclick="Volume.tabs(true)">社保证明</button></div>
     <div id="volNav"></div></section>
    <section class="volStage"><div class="volPages">
     <button aria-label="上一页" onclick="Volume.move(-1)">${I('chevron-left')}</button>
     <input type="number" id="volPage" min="1" aria-label="预览页码" onchange="Volume.go(this.value)">
     <small id="volCount"></small>
     <button aria-label="下一页" onclick="Volume.move(1)">${I('chevron-right')}</button>
     <button onclick="Volume.zoom()" id="volZoom">适合宽度</button>
    </div><div id="volPaper"><img hidden id="volImg" alt="合卷页面预览"><div id="volEmpty">正在排版…</div></div></section>
    <section class="volTools"><h3>补充证明材料</h3>
     <label for="volTarget">选择补件位置</label><select id="volTarget" onchange="Volume.pick(this.value)"></select>
     <label for="volAction">处理方式</label>
     <select id="volAction" onchange="Volume.action()"><option value="after">在指定页后插入</option><option value="replace">替换指定页</option></select>
     <div class="volFields"><label>原卷页码<input type="number" id="volAnchor" min="0" value="1" onchange="Volume.anchor()"></label>
     <label id="volThrough" hidden>结束页码<input type="number" id="volEnd" min="1" value="1"></label></div>
     <p id="volHelp"></p>
     <input hidden type="file" id="volFiles" accept="application/pdf,image/jpeg,image/png,image/webp" multiple>
     <button id="volDrop" onclick="Volume.choose()">${I('paperclip')}<strong>拖入材料或点击选择</strong><small>PDF、JPG、PNG、WebP</small></button>
     <div id="volFirm"></div>
     <div id="volPlace" hidden><h3>附件随章节排版</h3>
      <label for="volWhich">已入卷材料</label><select id="volWhich" onchange="Volume.showPlace()"></select>
      <label for="volSection">紧跟此节末页</label><select id="volSection"></select>
      <button id="volApply" onclick="Volume.place()">保存位置并重排</button>
     </div><div id="volList"></div>
     <div id="volModel"></div>
     <p class="volTip">本机保存。社保月份、人员身份、证照有效期及签章请逐项复核。</p>
    </section>
   </div><footer id="volNote" role="status"></footer>`
  shell.addEventListener('cancel',ev=>{if(job)ev.preventDefault()})
  shell.addEventListener('close',ev=>{version++;URL.revokeObjectURL(url);ev.target.remove();Sheets.refresh()})
  shell.onkeydown=ev=>{
   if(ev.target.matches('input,select')||job)return
   if(['ArrowLeft','ArrowRight'].includes(ev.key)){ev.preventDefault();move(ev.key==='ArrowLeft'?-1:1)}
  }
  id('Audit').onclick=()=>{
   if(job||jobLock)return
   if(typeof Evidence==='undefined')return note('请重新启动新版服务',true)
   Evidence.open(mode,()=>init())
  }
  const drop=id('Drop')
  shell.ondragover=ev=>ev.preventDefault()
  shell.ondrop=ev=>ev.preventDefault()
  drop.ondragover=ev=>{ev.preventDefault();drop.classList.add('drag')}
  drop.ondragleave=()=>drop.classList.remove('drag')
  drop.ondrop=ev=>{ev.preventDefault();drop.classList.remove('drag');add([...ev.dataTransfer.files])}
  id('Files').onchange=ev=>{add([...ev.target.files]);ev.target.value=''}
  shell.showModal()
  init(at,display)
 }
 function init(at=0,display=0){
  slot=null;result=null;page=1;anchor=1;id('Place').hidden=true
  items=[...(owner.d.supplements?.[mode]||[])]
  id('Save').disabled=true
  id('Img').hidden=true;id('Empty').hidden=false;id('Empty').textContent='正在排版…';id('Info').textContent=''
  html('Mode',book?`<select aria-label="组卷模式" onchange="Volume.switchMode(this.value)">
     <option value="bound" ${mode==='bound'?'selected':''}>同项目原版 · 含证明</option>
     <option value="flow" ${mode==='flow'?'selected':''}>编辑正文重排 · 不含原扫描件</option>
    </select>`:'<b>编辑正文重排</b>')
  html('Model',owner.d.formatKind==='supervision-10'?`<input type="file" hidden id="volTemplate" accept="application/pdf" onchange="Volume.importLayout(this.files[0]);this.value=''">
    <button class="link" onclick="this.previousElementSibling.click()">${book?'更换':'导入'}同项目投标函样卷</button>
    <p>仅读取同项目的版式、报价、人员和证明。原有正文将保存到历史版本。</p>`:'')
  html('Target','<option value="">手动指定位置</option><option value="0">封面 · 卷首插入</option>'+list().map(x=>`<option value="${x.page}">社保 · ${e(x.label)} · 第 ${x.page} 页</option>`).join(''))
  html('Firm','')
  if(owner.d.company==='新疆昆仑工程咨询管理集团有限公司'){
   if(mode==='bound')html('Firm','<button class="link" onclick="Volume.firm(true)">将资质和营业执照设为固定证照</button>')
   else html('Firm','<button class="link" onclick="Volume.firm(false)">插入昆仑固定证照</button>')
  }
  id('Social').hidden=!list().length
  id('Action').value='after';id('Anchor').value=1
  action();renderList();tabs(false)
  run(async()=>{
   await build(items,(at||display)?0:1)
   if(display&&mode==='flow')await go(display)
   else if(at&&at<=result.baseCount){
    if(list().some(s=>s.page===at)){tabs(true);await pick(String(at))}
    else{id('Anchor').value=at;await changeAnchor()}
   }else if(at)await go(1,true)
  })
 }
 async function run(fn){
  if(job||jobLock)return
  job=true;jobLock=true;shell.classList.add('waiting')
  try{await fn()}catch(err){if(!result)id('Empty').textContent=err.message;note(err.message,true)}finally{job=false;jobLock=false;shell.classList.remove('waiting')}
 }
 function tabs(social){
  id('Contents').classList.toggle('active',!social)
  id('Social').classList.toggle('active',social)
  if(social){
   html('Nav',list().map(x=>`<button class="volPerson" data-slot="${x.page}" onclick="Volume.pick('${x.page}')">
     <span>${e(x.label)}<small>${items.some(k=>k.page===x.page)?'已补件':x.mixed?'含工程云截图':'样卷材料'} · ${x.matches===1?'库内同名':'待核实'}</small></span>
     <small>${x.page}</small></button>`).join(''))
  }else{
   html('Nav',[...(result?.toc||[]),...(result?.inserted||[])].sort((a,b)=>a[2]-b[2]).map(([l,t,n])=>`<button data-page="${n}" style="--depth:${Math.min(l,4)}" title="${e(t)}" onclick="Volume.go(${n})"><span>${e(t)}</span><small>${n}</small></button>`).join('')||'<p>可从预览上方输入页码定位。</p>')
  }
  highlight()
 }
 function highlight(){
  let selected=null
  for(const b of id('Nav').querySelectorAll('button')){
   b.classList.remove('selected')
   if((b.dataset.page&&+b.dataset.page<=page&&(!selected||+selected.dataset.page<=+b.dataset.page))||+b.dataset.slot===slot?.page)selected=b
  }
  if(!selected)return
  selected.classList.add('selected')
  const nav=id('Nav'),row=selected.getBoundingClientRect(),panel=nav.getBoundingClientRect()
  if(row.top<panel.top||row.bottom>panel.bottom)nav.scrollTop+=row.top-panel.top-panel.height*.38
 }
 async function build(candidate,at,save=false){
  const d=owner.d
  note('正在按正文和材料顺序组卷…')
  const next=await api('volume/build',{text:d.out,tender:d.tender,company:d.company,name:owner.title,
    token:mode==='bound'?book.token:null,rich:mode==='flow'?Paper.serialize():undefined,items:candidate})
  if(save){
   const old=d.supplements,prior=d.rich_out
   d.supplements={...old,[mode]:candidate}
   try{await persistStudio()}catch(err){d.supplements=old;showProofBody(d,prior);throw err}
  }
  result=next;items=candidate
  id('Save').disabled=false
  const count=next.count
  id('Info').textContent=mode==='bound'?count+' 页 · '+book.tables+' 个表格区 · '+book.slots.length+' 处社保':count+' 页 · 正文重排'
  id('Count').textContent='/ '+count
  id('Page').max=count;id('Anchor').max=next.baseCount;id('End').max=next.baseCount
  renderList();tabs(id('Social').classList.contains('active'))
  note(save?'补件清单已保存，可移除补件恢复原页。':mode==='bound'?'原版保留扫描证明和原有版式，段落及单元格修改按预览导出。正文增删或改样式请选“编辑正文重排”。':'随章节的附件会在正文改动后重新定位。按页插入或替换的材料请核对原卷页码。')
  if(next.fallback?.length)note('标题已变更或重名，以下附件暂排卷末，请重新选择章节。'+next.fallback.join('、'),true)
  if(at===0)return
  if(at<0)at=attachmentPage(items.length-1)||1
  await go(at,true)
 }
 function switchMode(v){if(!job){mode=v;init()}}
 function showPlace(){
  const x=items[+id('Which').value]
  id('Section').value=x?.sectionEnd&&result?.anchors?.[x.sectionEnd]?x.sectionEnd:''
 }
 function place(){
  if(!result||job||mode!=='flow')return
  const i=+id('Which').value,x=items[i],title=id('Section').value
  if(!x||x.mode!=='after')return
  const list=items.slice()
  list[i]={...x,sectionEnd:title,tail:true,page:0,end:0}
  run(async()=>{await build(list,0,true);await locate(i)})
 }
 function renderList(){
  if(mode==='flow'&&result&&Object.keys(result.anchors||{}).length&&items.some(x=>x.mode==='after')){
   const keep=id('Which').value
   html('Which',items.map((x,i)=>x.mode==='after'?'<option value="'+i+'">'+e(x.name)+'</option>':'').join(''))
   if(keep&&items[+keep]?.mode==='after')id('Which').value=keep
   html('Section','<option value="">卷末</option>'+Object.keys(result.anchors).reverse().map(t=>'<option value="'+e(t)+'">'+e(t)+'</option>').join(''))
   id('Place').hidden=false;showPlace()
  }else id('Place').hidden=true
  html('List','<h4>本次补件 · '+items.length+'</h4>'+items.map((x,i)=>`<div class="volItem"><button onclick="Volume.locate(${i})" title="${e(x.name)}"><span class="ellipsis">${e(x.name)}</span><small>${x.mode==='replace'?'替换 '+x.page+'–'+x.end:x.mode==='social'?'更新同页社保':x.sectionEnd&&result?.anchors?.[x.sectionEnd]?'随章节 · '+e(x.sectionEnd):x.tail?'卷末':x.page===0?'卷首':x.page+' 页后'} · ${x.count} 页</small></button><button aria-label="移除补件" onclick="Volume.remove(${i})">${I('x')}</button></div>`).join(''))
 }
 // 同名材料按实际入卷顺序匹配。随章节排版后，旧的原卷页码不再有效。
 function attachmentPage(i){
  const name=items[i]?.name
  const hits=result.inserted.filter(m=>m[1]===name)
  if(hits.length<=1)return hits[0]?.[2]
  const order=x=>{
   if(x.mode==='social')return (+x.page+1)*2
   if(x.mode==='replace')return +x.page*2
   const end=x.sectionEnd?result.anchors?.[x.sectionEnd]||result.baseCount:x.tail?result.baseCount:+x.page
   return end*2+1
  }
  const rank=items.filter((x,j)=>x.name===name&&(order(x)<order(items[i])||(order(x)===order(items[i])&&j<i))).length
  return hits[rank]?.[2]
 }
 function locate(i){
  if(!result)return
  if(!id('Place').hidden&&items[i].mode==='after'){id('Which').value=i;showPlace()}
  const n=attachmentPage(i)
  if(n)return go(n)
 }
 async function go(n,keep=false){
  if(!result)return
  page=Math.max(1,Math.min(result.count,Math.floor(+n||1)));id('Page').value=page
  if(!keep){
   const coords=Object.entries(result.positions).filter(([,p])=>+p<=page)
   anchor=+(coords.at(-1)?.[0]||0)
   id('Anchor').value=anchor;id('End').value=anchor||1
   slot=null;id('Target').value='';id('Action').value='after';action()
  }
  highlight()
  const k=++version
  id('Img').hidden=true;id('Empty').hidden=false;id('Empty').textContent='加载第 '+page+' 页…'
  try{
   const blob=await api('volume/page',{key:result.key,page},true)
   if(version!==k)return
   URL.revokeObjectURL(url);url=URL.createObjectURL(blob)
   id('Img').src=url;id('Img').hidden=false;id('Empty').hidden=true;id('Paper').scrollTop=0
  }catch(err){if(version===k)id('Empty').textContent=err.message}
 }
 function move(step){go(page+step)}
 function zoom(){const wide=id('Paper').classList.toggle('wide');id('Zoom').textContent=wide?'适合整页':'适合宽度'}
 function pick(v){
  if(!result)return
  id('Target').value=v;slot=list().find(x=>x.page===+v)
  anchor=v===''?1:+v;id('Anchor').value=anchor;id('End').value=anchor||1
  id('Action').value=slot?'replace':'after';action()
  return go(result.positions[anchor]||1,true)
 }
 function action(){
  const replace=id('Action').value==='replace'
  id('Through').hidden=!replace||!!slot?.mixed
  id('Anchor').min=replace?1:0
  id('Anchor').readOnly=!!slot;id('End').readOnly=!!slot
  id('Help').textContent=slot?.mixed&&replace?'保留上方工程云截图，替换本页及下页的社保证明。':slot?'请核对 '+slot.label+' 的姓名和近半年社保月份。':replace?'按原卷页码替换，移除补件即可恢复。':'从 1 开始计页。填 0 可插入封面。'
 }
 function changeAnchor(){
  if(!result)return
  anchor=Math.max(0,Math.min(result.baseCount,Math.floor(+id('Anchor').value||0)))
  id('Anchor').value=anchor;id('End').value=anchor||1;id('Target').value='';slot=null;action()
  return go(result.positions[anchor]||1,true)
 }
 function choose(){if(result)id('Files').click();else note('请先完成排版或切换模式',true)}
 function add(files){
  if(!result||!files.length)return
  const replace=id('Action').value==='replace'
  const start=+id('Anchor').value, end=+id('End').value
  if(start<0||start>result.baseCount||!Number.isInteger(start)||(replace&&(start===0||end<start||!Number.isInteger(end)||end>result.baseCount)))return note('请检查当前原卷的起止页码',true)
  const mixed=slot?.mixed&&replace
  run(async()=>{
   const candidate=items.slice()
   for(const [i,file] of files.entries()){
    if(file.size>220*1024**2)throw Error('单份材料请控制在 220 MB 以内')
    note('正在导入 '+file.name)
    const proof=await api('volume/upload',file)
    if(candidate.some(x=>x.key===proof.key))throw Error('相同附件已在卷中，请核对插入位置')
    candidate.push({...proof,page:start,end,mode:replace&&!i?(mixed?'social':'replace'):'after'})
   }
   await build(candidate,-1,true)
  })
 }
 function remove(i){run(()=>build(items.filter((_,k)=>k!==i),attachmentPage(i)||1,true))}
 function firm(register){
  if(!result)return
  const i=+id('Anchor').value
  if(!confirm(register?'将样卷中的企业资质和营业执照存为本机固定证照，供昆仑其他项目选择。是否更新？':'请核实证照有效期。是否在第 '+i+' 页后插入固定证照？'))return
  run(async()=>{
   const proof=await api('volume/firm',{company:owner.d.company,token:register?book.token:null})
   if(!proof.key)throw Error('请先从同项目样卷登记固定证照，或直接拖入原件')
  if(register)note('已保存 '+proof.count+' 页证照。请核对企业资料范围。')
   else await build([...items,{...proof,page:i,mode:'after'}],-1,true)
  })
 }
 function exportAll(){if(result)run(async()=>{
   const d=owner.d
   if(!await TenderLayout.preflight(owner))return note('已取消导出，可返回正文核对格式。')
   if(typeof Evidence!=='undefined'){
    note('正在核对本卷附件…')
    const r=await api('evidence/audit',{company:d.company,source:d.tenderVersion,tender:d.tender,chapters:d.chapters,pins:d.pins,roster:d.roster,text:d.out,rich:mode==='bound'?'':d.rich_out,evidence:d.evidence,items})
    const warnings=[...(result.fallback||[]).map(s=>s+' 的对应标题已变化，暂排卷末'),...r.problems,...r.cards.flatMap(c=>c.notes.map(t=>c.name+' · '+t))]
    if((r.missing||warnings.length)&&!confirm('尚有 '+r.missing+' 项未关联，另有 '+warnings.length+' 条核对提醒。'+(mode==='bound'?'样卷中原有扫描件需另查。':'')+'\n'+warnings.slice(0,3).join('\n')+'\n仍要导出审阅稿吗？取消后可点“选材核对”。'))return note('已取消导出，请打开选材核对查看。')
   }
   note('正在导出…');await download('volume/pdf',{key:result.key},owner.title+' · '+result.count+'页.pdf');note('已生成整卷 PDF，请核对后使用。')})}
 function importLayout(file){
  if(!file||!confirm('将采用同一项目样卷中的报价、日期、人员和证明重新编排。当前正文及补件清单会保存为历史版本。是否继续？'))return
  run(async()=>{
   if(file.size>220*1024**2)throw Error('单份样卷请控制在 220 MB 以内')
   note('正在核对同项目样卷、报价和表格…')
   const layout=await api('volume/layout',file)
   const d=owner.d
   const r=await api('business/write',{...d,...layout})
   await persistStudio()
   const prior=owner.d
   owner.d={...prior,out:r.text,book:r.book};delete owner.d.rich_out;delete owner.d.supplements
   try{await persistStudio()}catch(err){owner.d=prior;throw err}
   drawStep();book=r.book;mode='bound';setTimeout(init,0)
  })
 }
 return {open,close,showPlace,place,move,zoom,go,tabs,action,anchor:changeAnchor,pick,choose,remove,locate,download:exportAll,importLayout,switchMode,firm}
})()
