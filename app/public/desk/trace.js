// 原版文件阅读器。页码来自 PDF 或 Office 转换后的实际页面。
const Trace=(()=>{
 const clean=s=>String(s||'').normalize('NFKC').replace(/\s/g,'').toLowerCase()
 const sideName=k=>k==='tender'?'招标文件':k==='appendix'||k==='bid'&&mode!=='review'?'招标附件':'投标文件'
 let current,panes={},dataset,mode,items=[],filter='',area,tabName,active,sourceSequence=0
 // 送审快照与编辑稿分开保留，切换原版时不销毁编辑器和撤销记录。
 let draft=null
 function canLeave(){
  if(draft?.busy){toast('正在处理投标稿，请稍候');return false}
  if(!draft?.dirty)return true
  if(!confirm('投标正文有未保存的修改，确定放弃并离开？'))return false
  draft.dirty=false
  return true
 }
 window.addEventListener('beforeunload',ev=>{
  if(draft?.dirty||draft?.busy){ev.preventDefault();ev.returnValue=true}
 })
 function draftStatus(msg){
  if(!$('draftState'))return
  $('draftState').textContent=msg
  $('draftHint').textContent=draft.dirty?'投标稿未保存 · 右侧为上次审核':activeDoc.stale?'投标稿已保存 · 请重新审核':''
 }
 function locateDraft(it){
  if(!it)return
  const root=$('auditWriter'),r=source('bid')
  if(root.contains(getSelection().anchorNode))getSelection().collapseToEnd()
  const norm=s=>clean(s).replace(/[|｜]/g,'')
  const row=closest(r,it)||it
  const q=norm(row.query||row.quote)
  if(!q)return draftStatus('没有对应原句，请手动核对')
  const blocks=[...root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,h7,h8,h9,td')].filter(n=>!n.closest('[contenteditable=false],.covered'))
  const matches=blocks.filter(n=>norm(n.textContent).includes(q))
  const line=norm(row.quote)
  const exact=matches.filter(n=>line&&norm(n.textContent).includes(line))
  const candidates=exact.length?exact:matches
  const key=exact.length?line:q
  const prior=r.rows.filter(x=>x.line<row.line&&norm(x.quote).includes(key)).length
  const block=candidates[prior]||candidates[0]
  if(!block)return draftStatus('正文未匹配原句，请核对送审原版或附件')
  // 在真实文本节点上选中原句，不向稿件写入高亮标签。
  const walk=document.createTreeWalker(block,NodeFilter.SHOW_TEXT)
  let node,text='',points=[]
  while(node=walk.nextNode()){
   for(let i=0;i<node.length;i++){
    const part=norm(node.data[i])
    text+=part
    for(let j=0;j<part.length;j++)points.push([node,i])
   }
  }
  const i=text.indexOf(q)
  if(i<0)return draftStatus('未匹配到可编辑文字，请核对原版')
  const [last,end]=points[i+q.length-1]
  root.focus({preventScroll:true})
  getSelection().setBaseAndExtent(...points[i],last,end+1)
  block.scrollIntoView({block:'center',inline:'nearest'})
  draftStatus((row.page?'送审第 '+row.page+' 页 · ':'')+(candidates.length>1?'多处匹配，请核对后修改':'已选中对应文字'))
 }
 function displayDraft(it){
  sourceSequence++;current?.observer?.disconnect()
  area.hidden=true
  $('auditEdit').hidden=false
  if(it)locateDraft(it)
 }
 async function edit(){
  if(draft?.ready)return displayDraft()
  if(draft)return
  const info=wizard.bid||{},state=draft={busy:true}
  try{
   let doc=info.sourceDoc?await api('read',{id:info.sourceDoc}):null
   if(state!==draft)return
   if(doc&&(doc.kind!=='doc'||doc.project!==project||doc.rev!==info.sourceRev||!['商务标','技术方案','办公写作'].includes(doc.data.mode)))
    throw Error('源稿版本或所属项目已变化，请从最新稿重新送审')
   if(!doc||doc.data.book){
    if(!confirm('此文件没有可直接编辑的流式源稿。另存文字副本仅保留提取的文字，不含原排版、图片和附件。复审也仅检查副本，是否继续？'))return
    const out=dataset.bid.replace(/^【第\d+页】\s*$/gm,'').trim()
    if(!out)throw Error('未提取到文字，请从可编辑源稿送审')
    doc={name:(info.name||get('dn')).slice(0,150)+' · 审核文字副本',project,data:{mode:'办公写作',out,tender:dataset.tender,...sourceInfo()}}
   }
   state.doc=doc
   const panel=document.createElement('div')
   panel.id='auditEdit'
   panel.innerHTML='<div class="draftActions">'+btn('招标文件','Trace.show("tender")')+btn('送审原版','Trace.show("bid")')+
    '<span class="grow ellipsis"></span>'+btn(doc.id?'保存正文':'另存副本','Trace.commit(false)','','btn compact')+
    btn('保存并复审','Trace.commit(true)','','primary compact')+'</div>'+
    '<div class="bar" id="auditBar"></div><div hidden id="auditTree"></div><small id="draftState" role="status"></small>'+
    '<div class="sheet"><div id="auditWriter" class="pageBody" role="textbox" aria-label="编辑投标正文" aria-multiline="true" spellcheck="false"></div></div>'
   panel.querySelector('span').textContent=doc.name
   panel.querySelector('span').title=doc.name
   area.after(panel)
   Paper.mount('auditWriter','auditBar','auditTree',doc.data.rich_out||doc.data.out,()=>{
    if(state!==draft)return
    state.dirty=true;draftStatus('修改后请保存正文或保存并复审')
   })
   if(doc.data.mode==='商务标')Paper.setupContents(doc.data)
   panel.onkeydown=ev=>{
    if((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='s'){ev.preventDefault();commit(false)}
   }
   state.ready=true
   draftStatus(doc.id?'直接点击正文或表格修改，保存后写入项目源稿':'文字副本 · 不含原排版、图片和附件')
   const r=source('bid')
   displayDraft(r.target?.page===r.page?r.target:r.rows.find(x=>x.page===r.page&&x.key.length>4))
  }catch(err){toast(err.message)}
  finally{
   state.busy=false
   if(state===draft&&!state.ready){draft=null;$('auditEdit')?.remove();area.hidden=false}
  }
 }
 async function commit(recheck){
  const state=draft
  if(!state?.ready||state.busy||Paper.composing())return
  if(!recheck&&!state.dirty&&state.doc.id)return draftStatus('当前正文已保存')
  const doc=state.doc
  state.busy=true
  $('auditEdit').inert=true
  try{
   if(state.dirty||!doc.id){
    const rich=Paper.serialize(),out=Paper.plain(rich)
    if(!out.trim())throw Error('正文为空，未覆盖原稿')
    const data={...doc.data,rich_out:rich,out}
    draftStatus('正在重新生成送审文件并保存…')
    const {text,...info}=await api('review/submit',{name:doc.name,text:out,rich,tender:data.tender,company:data.company,items:data.supplements?.flow||[]})
    const saved=await api('save',{kind:'doc',id:doc.id,rev:doc.rev,project:doc.project,name:doc.name,data})
    Object.assign(doc,saved,{data})
    wizard.bid={...info,appendix:wizard.bid?.appendix,sourceDoc:saved.id,sourceRev:saved.rev}
    $('bid').value=text;bindFile('bid',wizard.bid)
    state.dirty=false;activeDoc.stale=true;showResult()
    $('auditEdit').querySelector('.btn.compact').textContent='保存正文'
    draftStatus('已保存到项目 · 新送审稿 '+info.count+' 页'+(info.fallback?.length?' · 部分补件位置需复核':''))
    refresh().catch(()=>toast('请刷新成果列表'))
   }
   if(recheck){
    draftStatus('正在复审…')
    await runTask()
    if(state===draft)draftStatus('复审未完成，请检查提示后重试')
   }
  }catch(err){draftStatus(err.message);toast(err.message)}
  finally{
   state.busy=false
   if(state===draft)$('auditEdit').inert=false
  }
 }
 function dispose(){
  draft=null
  sourceSequence++
  for(const r of Object.values(panes))r.observer?.disconnect()
  current=null;panes={};dataset=null
 }
 function index(r,text){
  let page=0,rows=[]
  for(const [i,raw] of text.split('\n').entries()){
   let t=raw.trim(),m=t.match(/^(?:【第(\d+)页】|\[原文页 (\d+)\]|<!--\s*page\s+(\d+)\s*-->)$/)
   if(m){page=+(m[1]||m[2]||m[3]);continue}
   if(!t)continue
   rows.push({line:i+1,page,quote:t,key:clean(t)})
  }
  r.rows=rows;r.text=text
 }
 function source(k){
  if(panes[k])return panes[k]
  const data=dataset,info=fileInfo(data,k),raw=data[k]||''
  const r=panes[k]={k,info,raw,page:1,total:1,zoom:100,original:!!(info.name&&info.version),hits:[],hit:0}
  index(r,raw)
  if(r.original&&/\.(docx?|pptx?|xlsx?)$/i.test(info.name)&&!r.rows.some(v=>v.page)){
   r.office=api('source/pages',info).then(v=>{if(v.text.trim())index(r,v.text)}).catch(()=>{r.conversionFailed=true})
  }
  return r
 }
 function hits(r,query){
  const q=clean(query)
  return q?r.rows.filter(x=>x.key.includes(q)):[]
 }
 function closest(r,it){
  let q=it.query||it.quote||''
  if(!q)return null
  let matches=hits(r,q)
  if(!matches.length&&clean(q).length>15){
   for(let part of q.split(/[，。；：、|：\n]/).filter(s=>clean(s).length>=6).sort((a,b)=>b.length-a.length)){
    matches=hits(r,part);if(matches.length){q=part;break}
   }
  }
  if(it.page&&r.original)matches=matches.filter(x=>x.page===it.page)
  const match=matches.find(v=>v.page===it.page&&v.line===it.line)||matches.find(v=>v.page===it.page)||matches.find(v=>v.line===it.line)||matches[0]
  return match?{...match,query:q}:null
 }
 function toolbar(r){
  const opts=r.rows.filter(x=>/^#{1,9}|^第.{1,9}[卷章篇节]|^[一二三四五六七八九十]+、/.test(x.key)&&x.key.length<=60)
  r.nav=opts
  const file=r.info.name||sideName(r.k)
  const sides=mode==='review'?['tender',...(dataset.appendix?['appendix']:[]),'bid']:dataset.bid?['tender','bid']:[]
  const switcher=sides.length?sides.map(k=>btn(sideName(k),'Trace.show('+str(k)+')','',r.k===k?'current':'')).join(''):''
  area.innerHTML=`<div class="libTabs sourceTabs">${switcher}
   ${mode==='review'?btn(draft?.ready?'继续编辑':wizard.bid?.sourceDoc?'编辑投标正文':'编辑文字副本','Trace.edit()','file-pen-line','primary compact'):''}<strong class="grow ellipsis" title="${e(file)}">${e(file)}</strong>
   ${r.original?link(r.plain?'看原版':'文字','Trace.toggle()')+link('下载','Trace.save()'):'<small>文字原文</small>'}</div>
   <div class="traceTools">
    <select aria-label="原文目录" onchange="Trace.nav(this.value);this.value=''"><option value="">目录</option>${opts.map((v,i)=>`<option value="${i}">${e(v.quote.slice(0,50))}</option>`).join('')}</select>
    ${r.original&&!r.plain?`<button aria-label="上一页" onclick="Trace.to(-1)">‹</button><input aria-label="原文页码" id="sourceNo" type="number" min="1" value="${r.page}" onchange="Trace.to(0,this.value)"><span id="sourceTotal">/ …</span><button aria-label="下一页" onclick="Trace.to(1)">›</button>`:''}
    <select aria-label="原文缩放" onchange="Trace.scale(this.value)">${[75,100,125,150,200].map(n=>`<option value="${n}" ${n===r.zoom?'selected':''}>${n}%</option>`).join('')}</select>
    <input id="sourceQuery" placeholder="查找原文" aria-label="查找原文" value="${e(r.search)}" onkeydown="if(event.key==='Enter')Trace.search(event.shiftKey?-1:1)">
    <button aria-label="上一个结果" onclick="Trace.search(-1)">↑</button><button aria-label="下一个结果" onclick="Trace.search(1)">↓</button>
   </div><div class="sourceStatus" id="sourceStatus"></div><article id="srcText" tabindex="0"></article>`
 }
 function status(t){if($('sourceStatus'))$('sourceStatus').textContent=t}
 async function show(k,it,announce=''){
  const r=source(k),seq=++sourceSequence
  current?.observer?.disconnect()
  current=r
  if(r.office)await r.office
  if(seq!==sourceSequence||!area?.isConnected)return
  const chosen=it&&closest(r,it)
  if(it){
   r.target=it.anchor?it:chosen||it
   r.page=chosen?.page||it.page||1
   r.search=r.target.query||it.quote||''
   r.hits=hits(r,r.search);r.hit=Math.max(0,r.hits.findIndex(x=>x.line===r.target.line))
   if(r.plain&&r.original&&!r.conversionFailed)r.plain=false
   if(!it.anchor&&it.line&&/\.docx$/i.test(r.info.name))r.plain=true
  }
  if(draft?.ready){
   $('auditEdit').hidden=true;area.hidden=false
  }
  toolbar(r)
  const box=$('srcText')
  const valid=()=>seq===sourceSequence&&box.isConnected
  if(!r.original||r.plain){
   box.className='traceText';box.style.fontSize=r.zoom*.16+'px'
   const n=r.target?.line
   box.innerHTML=r.text.split('\n').map((v,i)=>i+1===n?'<mark>'+e(v)+'</mark>':e(v)).join('\n')
   box.querySelector('mark')?.scrollIntoView({block:'center'})
   status(announce|| (n?'已定位第 '+n+' 行':r.original?'文字对照 · 可切回原版':'仅有文字记录 · 重新导入文件可看原版'))
   return
  }
  status('正在打开原件…')
  const query=(r.target?.query||r.target?.quote||'').slice(0,140)
  const first=await api('proof',{...r.info,page:r.page,anchor:r.target?.anchor,highlight:query,...(query&&!r.target?.page?{query:query.slice(0,36)}:{})}).catch(()=>null)
  if(!valid())return
  if(!first){
   r.plain=true
   return show(k,null,'无法打开此版本的原件，已显示文字。可下载核对或重新导入。')
  }
  const target=first.page;r.page=target;r.total=first.total
  $('sourceNo').value=target;$('sourceNo').max=r.total;$('sourceTotal').textContent='/ '+r.total
  r.word=!!first.word
  if(first.word){
   box.className='traceText';box.style.fontSize=r.zoom*.16+'px'
   $('sourceTotal').textContent='/ '+r.total+' 块'
   DeskTools.wordBlocks(box,first)
   status('Word 内容块 · 版式和分页以下载的原件为准')
   return
  }
  box.className='tracePaper';box.style.setProperty('--zoom',r.zoom+'%')
  box.innerHTML=Array.from({length:r.total},(_,i)=>`<div data-sheet="${i+1}"><small>第 ${i+1} 页</small></div>`).join('')
  function paint(page,data){
   if(!valid())return
   page.innerHTML=`<img alt="${sideName(k)} 第 ${data.page} 页" src="data:image/jpeg;base64,${data.jpeg}">`+
    data.marks.map(([x,y,w,h])=>`<i style="left:${100*x}%;top:${100*y}%;width:${100*w}%;height:${100*h}%"></i>`).join('')
   const img=page.firstChild
   img.onload=()=>{if(!valid())return;page.style.aspectRatio=img.naturalWidth+'/'+img.naturalHeight
    if(data.page===target&&!r.landed){
     r.landed=true
     const mark=page.querySelector('i')
     box.scrollTop=page.offsetTop+(mark?mark.offsetTop-box.clientHeight*.35:0)
     if(mark)mark.scrollIntoView({block:'center',inline:'nearest'})
    }}
  }
  r.landed=false
  const focus=box.children[target-1]
  paint(focus,first)
  box.scrollTop=focus.offsetTop
  status(announce||((first.converted?'Office 排版预览 · ':'')+(query?(first.marks.length?'已高亮原文':'本页未匹配到文字坐标，请看文字对照'):'原版 · 连续滚动翻页')))
  let pending=0
  const queue=new Set()
  async function load(){
   if(!valid()||pending>=2||!queue.size)return
   const page=queue.values().next().value
   queue.delete(page);pending++
   try{
    const data=await api('proof',{...r.info,page:+page.dataset.sheet})
    if(page.visible)paint(page,data)
   }catch{page.innerHTML='<small>加载失败，请重新跳转到本页</small>'}
   finally{pending--;page.loading=false;load()}
  }
  r.observer=new IntersectionObserver(entries=>{
   for(const {target:p,isIntersecting:on} of entries){
    p.visible=on
    if(p===focus)continue
    if(!on){if(queue.delete(p))p.loading=false;p.replaceChildren()}
    else if(!p.loading&&!p.querySelector('img')){p.loading=true;queue.add(p);load()}
   }
  },{root:box,rootMargin:'480px 0px'})
  for(const page of box.children)r.observer.observe(page)
  box.onscroll=()=>{
   if(!valid())return
   const b=box.getBoundingClientRect(),x=document.elementFromPoint(b.left+b.width*.5,b.top+b.height*.5)?.closest('[data-sheet]')
   if(x&&box.contains(x)){r.page=+x.dataset.sheet;if(document.activeElement!==$('sourceNo'))$('sourceNo').value=r.page}
  }
 }
 function to(delta,num){
  const r=current
  r.page=Math.min(r.total,Math.max(1,num?Number(num):r.page+delta))
  if(r.word)return show(r.k,{anchor:'block:'+r.page,page:r.page})
  const p=$('srcText').children[r.page-1]
  if(p){p.scrollIntoView({block:'start'});$('sourceNo').value=r.page}
 }
 function search(delta){
  const r=current,q=get('sourceQuery').trim()
  if(!q)return
  if(q!==r.search){r.search=q;r.hits=hits(r,q);r.hit=delta<0?r.hits.length-1:0}
  else if(r.hits.length)r.hit=(r.hit+delta+r.hits.length)%r.hits.length
  if(!r.hits.length)return status('未找到原句，可尝试较短的关键词或检查扫描页。')
  const i=r.hit
  show(r.k,{...r.hits[i],query:q},'匹配 '+(i+1)+' / '+r.hits.length)
 }
 function scale(v){
  const r=current;r.zoom=+v
  const b=$('srcText')
  b.style.fontSize=r.zoom*.16+'px';b.style.setProperty('--zoom',v+'%')
  if(r.original&&!r.plain)to(0,r.page)
 }
 function nav(i){if(i!=='')show(current.k,current.nav[i])}
 function save(){download('source',current.info,current.info.name)}
 function toggle(){current.plain=!current.plain;show(current.k)}
 function start(el,d,m){
  dispose();area=el;dataset=d;mode=m
  show('tender')
 }
 let refs=[]
 function ref(k,it,label){
  const id=refs.push({k,it})-1
  return `<button class="refPage" title="${e(it.quote)}" onclick="event.stopPropagation();Trace.open(${id},this)">${e(label|| (it.page?'第 '+it.page+' 页':'第 '+it.line+' 行'))}</button>`
 }
 function open(i,button){
  const v=refs[i];if(!v)return
  const parent=button.closest('.reviewReport,.interpreted')
  parent?.querySelectorAll('.refPage.active').forEach(x=>x.classList.remove('active'))
  button.classList.add('active')
  if(draft?.ready&&v.k==='bid'){
   const r=source('bid')
   r.target=closest(r,v.it)||v.it;r.page=r.target.page||1;r.search=r.target.query||r.target.quote||''
   return displayDraft(v.it)
  }
  show(v.k,v.it)
 }
 function chapterHit(found,x,key){
  return found.find(v=>v.line===x.sourceLine)||found.findLast(v=>v.key===clean((x.number||'')+key))||
   found.findLast(v=>v.key.length<=clean(key).length+12)||found.at(-1)
 }
 function analyse(tab){
  const d=dataset,a=d.analysis||{},biz=d.mode==='商务标'||mode==='parse',rules=a.rules||[],formSide=biz&&d.formSource==='bid'?'bid':'tender',r=source(formSide)
  const sets=biz?{'投标文件组成':[],'项目概况':['项目概况','投标节点','价格条款'],'商务评分标准':['评分办法'],'资格要求':['资格要求'],'否决风险':['否决风险'],'其他条款':['文件格式','变更与补遗','合同条款','质量安全']}:
   {'技术标文件组成':['文件格式'],'项目概况':['项目概况','投标节点'],'技术评分细则':['评分办法'],'服务要求与资源交付':['资格要求','质量安全','合同条款'],'否决风险':['否决风险'],'其他条款':['变更与补遗','价格条款']}
  if(mode==='parse'){
   sets['文件格式']=['文件格式']
   delete sets['投标文件组成']
   sets['评分标准']=sets['商务评分标准']
   delete sets['商务评分标准']
   sets['其他条款']=['变更与补遗','合同条款','质量安全']
  }
  sets['证明材料']=['证明材料']
  sets['解析摘要']=[]
  const names=Object.keys(sets);tab=tab||names[0];tabName=tab
  refs=[];let list=''
  if(tab==='解析摘要')list='<div class="formatted">'+e(a.text||'请重新解析招标文件')+'</div>'
  if(a.parser)list='<p class="hint">招文来源　'+e(a.parser)+'</p>'+list
  const tasks=Object.values(a.tasks||{}).filter(v=>tab==='解析摘要'||({bidMode:0,formatRequirements:0,projectOverview:1,projectInfo:1,techRequirements:2,scoringPoints:2,qualificationReview:3,discardedBids:4})[v.id]===names.indexOf(tab))
  for(const task of tasks){
   list+=`<details class="explanation" open><summary>${e(task.label)} · Windows 版</summary>${task.status==='error'?'<p>未完成，请检查模型配置。</p>':'<div class="formatted">'+e(task.content)+'</div>'}${studio?.ai?link('重新解析此项','Trace.retry('+str(task.id)+')'):''}</details>`
  }
  if(tab===names[0]&&mode!=='parse'){
   const chapters=biz?d.chapters||[]:a.structure||[]
   if(formSide==='bid')list+='<p class="notice">目录与表格取自招标附件，请核对适用版本。</p>'
   if(biz&&d.fallback)list+='<p class="notice">通用目录草稿，请逐项核对原文。</p>'
   list+=chapters.map((x,i)=>{
    const key=x.title.split(' · ')[0]
    const found=hits(r,key),it=chapterHit(found,x,key)
    return `<div class="formItem evidenceRow" data-section="${i}" style="padding-left:${8+(x.level||1)*12}px"><span>${e((x.number||'')+x.title)}</span>${it?ref(formSide,{...it,query:key}):'<small>未定位</small>'}</div>`
   }).join('')
   if(!biz&&!chapters.length){
    for(const v of r.rows.filter(v=>/技术标|技术文件|技术方案|监理大纲|施工组织设计|暗标|编制要求/.test(v.key)).slice(0,40))
     list+=`<div class="result"><p>${e(v.quote)}</p>${ref('tender',v,'定位原文'+(v.page?' · 第 '+v.page+' 页':''))}</div>`
   }
  }
  for(const [i,v] of rules.entries()){
   if(!(v.groups||[v.group]).some(k=>sets[tab].includes(k)))continue
   const side=v.source||'tender',it=v.line?v:closest(source(side),v)
   list+=`<div class="result"><small>${e((v.groups||[v.group]).join(' · '))}</small><p>${e(v.quote)}</p><div class="between">${it?ref(side,it,sideName(side)+(it.page?' · 第 '+it.page+' 页':'')):'<small>未定位</small>'}<label class="chk"><input type="checkbox" ${v.done?'checked':''} onchange="Trace.verify(${i},this.checked)">已核对</label></div></div>`
  }
  $('rightPane').innerHTML=`<div class="libTabs traceTabs">${names.map(z=>btn(z,'Trace.analyse('+str(z)+')','',z===tab?'current':'')).join('')}</div><div class="between traceCount"><b>${e(tab)}</b><span class="grow"></span><span id="refCount">${refs.length} 处引用</span>${refs.length?btn('‹','Trace.next(-1)')+btn('›','Trace.next(1)'):''}</div><div class="reading">${list||empty('未找到对应条款，请在左侧核对原文')}</div>`
  $('rightPane').querySelector('.current')?.scrollIntoView({inline:'nearest',block:'nearest'})
  for(const row of $('rightPane').querySelectorAll('.evidenceRow'))row.onclick=()=>row.querySelector('button')?.click()
 }
 function next(delta){
  const links=[...$('rightPane').querySelectorAll('.refPage')]
  const i=links.findIndex(b=>b.classList.contains('active')),j=i<0?delta<0?links.length-1:0:(i+links.length+delta)%links.length
  links[j].click();links[j].scrollIntoView({block:'nearest'});$('refCount').textContent='引用 '+(j+1)+' / '+links.length
 }
 function verify(i,done){dataset.analysis.rules[i].done=done;if(mode!=='parse')markDirty()}
 async function retry(id){
  studioJob('正在重新解析此项',async()=>{
   const a=await api('technical/analysis',{...Chapters.params(),useAI:true,cfg,analysisMode:'full',taskIds:[id]})
   dataset.analysis.tasks[id]=a.tasks[id];markDirty();analyse(tabName)
  })
 }
 function studioView(){
  start($('sourceArea'),studio.d,'studio')
  if(studio.step===2){
   if(commercial())numbered()
   analyse()
   const r=current
   r.office?.then(()=>{if(current===r&&studio?.step===2)analyse(tabName)})
  }
 }
 function locate(x){
  const side=x.sourceFile==='bid'?'bid':'tender',r=source(side),q=x.title.split(' · ')[0],found=hits(r,q)
  if(!found.length){$('sourceQuery').value=q;return status('未在招文中匹配此标题，可搜索关键词核对。')}
  show(side,{...chapterHit(found,x,q),query:q})
 }
 function parseView(){
  const el=desk('招标文件解析')
  start(el,{tender:get('tender'),bid:get('bid'),files:wizard,analysis:{...activeDoc,text:get('out')}},'parse')
  $('reportRead').outerHTML='<div class="interpreted" id="rightPane"></div>';analyse()
 }
 function desk(title){
  $('reviewDesk')?.remove()
  const box=document.createElement('section');box.id='reviewDesk'
  box.innerHTML=`<div class="original" id="sourceArea"></div><div class="reviewReport"><div class="between reportTop"><h2>${title}</h2>${btn(title==='投标审查结果'?'返回审核设置':'返回编辑','Trace.close()','chevron-left','btn compact')}</div><div id="reportRead"></div></div>`
  document.body.append(box)
  return $('sourceArea')
 }
 function close(){
  if(!canLeave())return
  dispose();$('reviewDesk')?.remove()
  if(page==='标书审核'&&activeDoc.stale)toast('投标正文已保存，右侧为上次报告，请重新审核')
 }


 const labels={fatal:'否决项',serious:'重大问题',normal:'一般问题',tip:'提示',manual:'待复核'}
 const checks={rejectionCheckResult:'废标项检查',substantiveCheckResult:'实质性响应',scoringCheckResult:'评分点覆盖',typoCheckResult:'错别字',logicCheckResult:'逻辑谬误'}
 function review(){
  if(activeDoc.stale)return toast('文件或审核选项已变更，请重新审核后再对照原文')
  const box=desk('投标审查结果')
  if(activeDoc.nativeReport)document.querySelector('#reviewDesk .reportTop').insertAdjacentHTML('afterend',
    '<div class="actions nativeReportActions"><small>最新原件复核报告</small>'+btn('Word',"DeskTools.report('docx')",'download','btn compact')+btn('PDF',"DeskTools.report('pdf')",'download','btn compact')+'</div>')
  document.querySelector('#reviewDesk .reportTop').insertAdjacentHTML('beforeend',btn('导出审核 Word','docx()','download','btn compact'))
  const appendix=wizard.bid?.appendix
  start(box,{tender:get('tender'),bid:get('bid'),appendix:appendix?.text,files:{...wizard,appendix}},'review')
  $('reportRead').insertAdjacentHTML('beforebegin','<small id="draftHint"></small><div id="auditTabs" class="libTabs traceTabs"></div><div id="riskCounts"></div>')
  filter='';report(activeDoc.items?'风险审查':'完整报告')
 }
 function links(v){
  return '<div class="refList"><b>原文定位</b>'+['tender',...(v.locations?.appendix?['appendix']:[]),'bid'].map(k=>{
   let a=v.locations?.[k]||[]
   const badges=a.map(it=>{
    const same=it.page?a.filter(y=>y.page===it.page):[]
    const suffix=same.length>1?' · '+(same.indexOf(it)+1)+'/'+same.length:''
    if(it.label||it.anchor)return ref(k,it,it.label||it.anchor)
    return ref(k,it,(it.related?'相关 · ':'')+(it.page?'第 '+it.page+' 页':'第 '+it.line+' 行')+suffix)
   })
   return `<div><small>${sideName(k)}</small>${badges.length?badges.join(''):'<small>未找到对应原句</small>'}</div>`
  }).join('')+'</div>'
 }
 function row(v,i){
  const score=v.score!=null?`<strong>${e(v.estimated??'待核')} / ${e(v.score)} 分</strong>`:''
  const detail=[['原版位置提示',v.pageHint||v.locationHint],['审查内容',v.basis],['审查分析',v.detail],['投标原句',v.bidEvidence],['人工核对',v.manualConfirmReason],['修改建议',v.suggestion]]
  return `<details class="finding"><summary><span class="severity ${v.severity}">${labels[v.severity]||'核对'}</span><b>${e(v.title)}</b>${score}</summary><div class="findingBody">${detail.filter(pair=>pair[1]).map(([k,t])=>`<h4>${k}</h4><p>${e(t)}</p>`).join('')}${links(v)}</div></details>`
 }
 function modelRows(key){
  return (activeDoc.ai?.groups?.[key]?.findings||[]).map(x=>({
   ...x,title:x.title||x.clause||x.scoringItem||x.wrongText,score:x.fullScore,estimated:x.estimatedScore,
   basis:x.requirement||x.scoringRule||x.responseStatus||x.coverageStatus||checks[key],
   severity:x.needsManualConfirm?'manual':x.severity==='high'?'serious':x.severity==='low'?'tip':'normal',
   detail:[x.scoreBasis,x.reason,x.fallacyReason,x.riskReason].filter(Boolean).join('\n'),
   bidEvidence:x.bidEvidence||x.originalText||x.originalExcerpt,suggestion:x.suggestion||x.correctText}))
 }
 function calibrated(s,grouped){
  let head='<h3>建议得分 · 分册校准</h3>'
  for(const x of s.partStat){
   head+=`<p><b>${e(x.label)}　${e(x.est)} / ${e(x.full)} 分</b>${x.share!=null?'　占总分 '+e(+(x.share*100).toFixed(3))+'%':''}${x.scaled?'<br>分项合计 '+e(x.rawEst)+' / '+e(x.rawFull)+'，已按招标文件折算':''}</p>`
  }
  if(s.scaledFullTotal>0)head+=`<b>已知权重部分折入总分约 ${e(s.scaledEstTotal)} / ${e(s.scaledFullTotal)} 分</b>`
  head+=`<p>${s.sumFull?'得分率 '+e(s.rate)+'% · ':''}已测算 ${e(s.estCount)} 项 · 待确认或开标后测算 ${e(s.pendCount)} 项</p><small>模型测算与文本覆盖校准，仅供复核。请检查分项中是否混入了分册总分。</small>`
  for(const {c,f,locations} of [...s.inRows,...s.outRows]){
   const part={technical:'技术标',business:'商务标',price:'报价',other:'通用'}[c.part]
   const name=c.inScope?part+' · 采分点':'本册不评 · 不计入合计'
   ;(grouped[name]??=[]).push({title:f.scoringItem+' · '+c.status.label,score:c.inScope?c.full:null,estimated:c.est,
    severity:({full:'tip',part:'normal',miss:'serious',manual:'manual'})[c.status.cls],
    basis:f.scoringRule,pageHint:f.pageHint,locationHint:f.locationHint,manualConfirmReason:f.manualConfirmReason,detail:[f._engineOnly?'由评分附表补入':'',c.cal,c.note,f.scoreBasis].filter(Boolean).join('\n'),
    bidEvidence:f.bidEvidence,suggestion:f.suggestion,locations})
  }
  return head
 }
 function report(tab,level=''){
  refs=[];filter=level;items=[]
  const a=activeDoc,body=$('reportRead')
  $('auditTabs').innerHTML=['招文解析','风险审查',...(a.businessChecks?['商务响应']:[]),'智能评分','完整报告'].map(n=>btn(n,'Trace.report('+str(n)+')','',tab===n?'current':'')).join('')
  const grouped=Object.create(null)
  let intro=a.ai?.error?'<p class="notice">'+e(a.ai.error)+'</p>':''
  for(const [k,g] of Object.entries(a.ai?.groups||{}))if(g.status!=='success')intro+='<p class="notice">'+checks[k]+'未完成</p>'
  if(a.parsers)intro+='<p class="hint">招文　'+e(a.parsers.tender)+'　·　投标　'+e(a.parsers.bid)+'</p>'
  if(tab==='风险审查'){
   const dims={form:'形式审查',qualification:'资格审查',responsive:'响应性审查',price:'报价核对',scoring:'评分覆盖',text:'文字与结构',consistency:'一致性',collusion:'雷同风险'}
   if(a.scoreWarning)intro+='<p>'+e(a.scoreWarning)+'</p>'
   for(const it of a.items||[])if(!a.scoreWarning||it.dimension!=='scoring')(grouped[dims[it.dimension]||'其他规则']??=[]).push(it)
   for(const k of Object.keys(checks))if(k!=='scoringCheckResult'&&modelRows(k).length)grouped['模型 · '+checks[k]]=modelRows(k)
   const all=Object.values(grouped).flat()
   $('riskCounts').innerHTML=Object.entries(labels).map(([k,n])=>btn(n+' '+all.filter(x=>x.severity===k).length,'Trace.report("风险审查",'+str(filter===k?'':k)+')','','severity '+k+(filter===k?' selected':''))).join('')
   intro+=a.localOnly?'<small>本地规则审核 · 未调用外部模型。请结合原件核对文字、图片和签章。</small>':'<small>Windows 版规则与模型复核分组展示。标为“相关”的页码仅供核对。</small>'
  }else{
   $('riskCounts').replaceChildren()
   if(tab==='招文解析'){
    if(a.ai?.extraction)intro+='<details class="explanation"><summary>模型提取的无效标与废标条款</summary><div class="formatted">'+e(a.ai.extraction)+'</div></details>'
    for(const v of a.rules||[])(grouped[(v.groups||[v.group]).join(' · ')]??=[]).push({severity:'',title:v.quote,locations:{[v.source==='bid'?'appendix':'tender']:[v]}})
   }else if(tab==='商务响应'){
    intro+='<p class="hint">按当前送审文件重新核对。文字命中不代表资格通过，扫描页请看原件。</p>'
    for(const x of a.businessChecks){
     const locations={tender:[]}
     for(const v of [x.ref,...(x.otherRefs||[])])(locations[v.source==='bid'?'appendix':'tender']??=[]).push(v)
     const q=({'监理服务期限':'监理服务期','报价与限价':'小写','总监执业印章':'执业印章','投标截止时间':'投标截止','兼职限制':'兼职','财务证明':'审计报告','驻场书面承诺':'驻场','在建工程同意书':'参加其他监理工程','企业信用材料':'信用中国','造价资格':'造价工程师','高峰期驻场人数':'高峰期','总监每月驻场':'每月','投标保证金凭证':'投标保证金','企业类似业绩':'工程项目名称','人员证明':'证书名称'})[x.name]||x.name
     const bid=x.match?[{...x.match,related:true}]:hits(source('bid'),q).map(v=>({...v,query:q,related:true}))
     if(!bid.length&&x.name==='监理服务期限')bid.push(...hits(source('bid'),'总工期').map(v=>({...v,query:'总工期',related:true})))
     ;(grouped[x.status]??=[]).push({title:x.name,severity:x.status==='数值不一致'?'serious':'manual',basis:x.ref.quote,suggestion:x.hint,locations:{...locations,bid}})
    }
   }else if(tab==='智能评分'){
    const sheet=a.ai?.scores
    if(a.scoreReport)intro+='<div class="formatted">'+e(a.scoreReport)+'</div>'
    else if(!sheet&&!a.weights?.ok)intro+='<small>本次未获得模型评分。需要评分时请启用模型并勾选「评分点覆盖」。</small>'
    if(sheet)intro+=calibrated(sheet,grouped)
    if(a.scoreWarning)intro+='<p>'+e(a.scoreWarning)+'</p>'
    const w=sheet||a.scoreWarning?{}:a.weights||{}
    if(w.ok)intro+=`<h3>文本覆盖预估　${e(w.estimatedTotal)} / ${e(w.inScopeTotal)} 分</h3><p>只显示本册评分项。主观项须人工评定。</p>`
    for(const v of w.rows||[])if(v.inScope)(grouped[v.part==='technical'?'技术评分':v.part==='business'?'商务评分':'其他评分']??=[]).push({
     ...v,title:v.name,severity:v.subjective?'manual':v.covered?'tip':'normal',detail:v.subjective?'主观项，请核对实际响应深度。':v.covered?'命中相关表述，需核实证据完整性。':'未检出相关表述。',basis:'权重 '+v.weight+'%'+(v.standard?'　'+v.standard:'')})
    if(!sheet&&modelRows('scoringCheckResult').length)grouped['模型 · 评分点覆盖']=modelRows('scoringCheckResult')
   }else{body.innerHTML='<div class="formatted">'+e(get('out'))+'</div>';body.scrollTop=0;return}
  }
  const rendered=Object.entries(grouped).map(([key,group])=>{
   const arr=group.filter(x=>!filter||x.severity===filter)
   if(!arr.length)return ''
   items.push(...arr)
   return `<details class="auditGroup" open><summary>${e(key)} <small>${arr.length} 项</small></summary>${arr.map(row).join('')}</details>`
  }).join('')
  body.innerHTML=intro+(rendered||empty(tab==='智能评分'?'未提取到可测算的本册评分项，需核对评标办法。':'此处暂无条目，请核对原文或重新审核。'))
  body.scrollTop=0
  for(const card of body.querySelectorAll('.finding'))card.addEventListener('toggle',()=>{
   if(!card.open)return
   const link=card.querySelector('.refList div:last-child button')||card.querySelector('.refPage')
   if(link)link.click()
   else status('本项未关联到原句，请手动检索原文。')
  })
 }
 return {edit,commit,canLeave,start,show,studioView,analyse,locate,open,next,verify,retry,parseView,review,report,close,dispose,nav,save,to,search,scale,toggle}
})()
