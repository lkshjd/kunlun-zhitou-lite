// 仅本机编辑器。候选档案与正式名单隔离，所有关联随当前文档保存。
const Evidence=(()=>{
 let stopScan=false,perf={},checks={},win,owner,data,tab,focusKey,mode,locked=false,query='',who='',state,items,returnTo
 const el=id=>win.querySelector('#ev'+id)
 const say=(msg,bad=false)=>{el('Note').textContent=msg;el('Note').classList.toggle('bad',bad)}
 function open(selectedMode='',after=null){
  if(locked||jobLock||win?.open)return
  owner=studio
  const d=owner.d
  mode=selectedMode||(d.book?'bound':'flow');returnTo=after
  state=structuredClone(d.evidence||{projects:[],people:[],company:d.company,source:d.tenderVersion})
  items=structuredClone(d.supplements?.[mode]||[])
  tab='audit';perf={};checks={};query='';who='';focusKey='';data=null
  win=document.createElement('dialog');win.className='evWindow'
  win.innerHTML=`<header><div><h2>选材与附件核对</h2><small>${e(owner.title)} · ${mode==='bound'?'原版组卷':'正文重排'}</small></div><button id="evExit" aria-label="关闭">${I('x')}</button></header>
    <nav id="evTabs"></nav><div class="evPanel" id="evPanel"><p>正在整理原件目录…</p></div>
    <footer><span id="evNote" role="status"></span><button hidden id="evStop" class="compact">停止识别</button><button id="evExport" class="compact">导出核对清单</button><button id="evView" class="primary compact">查看整卷</button></footer>`
  document.body.append(win);win.showModal()
  el('Exit').onclick=()=>win.close()
  el('Stop').onclick=()=>{stopScan=true;el('Stop').disabled=true;say('当前批次完成后停止。')}
  el('Export').onclick=exportChecks
  el('View').hidden=owner.step!==4
  el('View').onclick=()=>{returnTo=returnTo||(()=>Volume.open());win.close()}
  win.oncancel=ev=>{if(locked)ev.preventDefault()}
  win.onclose=()=>{win.remove();if(returnTo&&owner===studio)returnTo()}
  run(reload)
 }
 async function run(task){
  if(locked)return
  locked=true;win.classList.add('fetching');el('Panel').inert=true;el('Exit').disabled=el('View').disabled=true
  try{await task()}catch(err){say(err.message,true)}
  finally{locked=false;win.classList.remove('fetching');el('Panel').inert=false;el('Exit').disabled=el('View').disabled=false}
 }
 async function reload(){
  const d=owner.d
  say('正在核对目录和卷内附件…')
  data=await api('evidence/audit',{company:d.company,source:d.tenderVersion,tender:[d.tender,d.bid].filter(Boolean).join('\n'),
   chapters:d.chapters,pins:d.pins,roster:d.roster,text:d.out,rich:mode==='bound'?'':d.rich_out,
   evidence:state,items,search:query,personSearch:who})
  draw()
  say('只核对文件是否入卷。原件内容、资格和得分仍需复核。'+(mode==='bound'?' 原版样卷内的扫描件另行核对。':''))
 }
 async function save(nextState,nextItems){
  if(owner!==studio)throw Error('已切换文档，请重新打开')
  const d=owner.d,old=d.evidence,previous=d.supplements,wasDirty=dirty
  const [priorRich,priorText]=[d.rich_out,d.out]
  const rich=mode==='flow'?await proofBody(d,nextItems):null
  if(rich){d.rich_out=rich;d.out=Paper.plain(rich)}
  d.evidence=nextState;d.supplements={...previous,[mode]:nextItems}
  try{await persistStudio()}catch(err){d.evidence=old;d.supplements=previous;d.rich_out=priorRich;d.out=priorText;dirty=wasDirty;throw err}
  if(rich&&rich!==priorRich&&owner.step===4){Paper.render(rich);wordCount();Sheets.refresh()}
  state=nextState;items=nextItems
  await reload();say('已保存到当前文档，未更改人员或业绩资格。')
 }
 const missing=c=>c.slots.filter(x=>x.required&&!x.included.length)
 const action=(text,cmd,cls='compact')=>btn(text,'Evidence.'+cmd,'',cls)
 function draw(){
  const people=data.cards.filter(c=>c.target.startsWith('s'))
  el('Tabs').innerHTML=[['audit','附件核对'],['projects','业绩筛选'],['performance','业绩取证'],['staff','人员证明'],['idcheck','身份证核对'],['files','随卷文件 '+items.length]].map(([id,label])=>action(label,'switchTo('+str(id)+')',tab===id?'active':'')).join('')
  let html=''
  if(tab==='performance')html=performancePanel()
  else if(tab==='idcheck')html=identityTable(people)
  else if(tab==='projects'){
   const r=data.criteria
   html=`<h3>企业业绩候选</h3><p>${e(r.quote||'未识别到明确的类似项目定义，请输入工程类别或项目名称。')}</p>
   <p>${e(r.period?.replace(/投标人的业绩\([0-9.]+\)/g,'').replace(/[(（]/g,'，').replace(/[,，]以合同/g,'，以合同'))}${r.period?'。':''} 目录年份仅供排序，签约日期、工程等级、标段及单位须看原件。完工和在建分开核对。</p>
   <form id="evSearch"><input aria-label="业绩关键词" placeholder="项目名、地名或工程类型，多词用空格分隔" value="${e(query)}"><button class="primary">筛选</button></form>
   <p>找到 ${data.total} 组线索，显示前 ${data.candidates.length} 组。优先展示关联了堤防等级原页、证明种类较多的近期工程。</p>`
   html+=data.candidates.map((g,i)=>{
    const exists=state.projects.some(p=>p.code===g.code)
    return `<article><div><b>${e(g.name)}</b><small>${e(g.year||'年份不详')} ${g.older?'· 年份较早':''} · ${g.count} 份目录记录 · ${e(g.kinds.join('、')||'类别未明')}${g.levels?.length?' · 已选原页线索 '+e(g.levels.join('、')):''}</small></div>${action(exists?'核对材料':'选为候选','selectProject('+i+')')}</article>`
   }).join('')
  }else if(tab==='files'){
   html='<h3>随卷文件</h3><p>移除文件只影响这份商务标，原始资料库保持不变。可在附件核对中给已有附件指定用途。</p>'
   html+=items.map((it,i)=>`<article><div><b>${e(it.name)}</b><small>${it.count} 页 · ${e((it.evidenceLinks||[]).map(x=>(data.cards.find(c=>c.target===x.target)?.name||'已移出')+' / '+x.kind).join('、')||'未指定用途')}</small></div>${it.evidenceLinks?.length?action('解除关联','unlink('+i+')'):''}${action('移除','remove('+i+')')}</article>`).join('')||empty('尚无补件')
  }else{
   const staff=tab==='staff'
   const cards=staff?people:data.cards
   if(staff)html=`<form id="evSearch"><input aria-label="人员姓名" placeholder="搜索姓名或人员编号，加入核对清单" value="${e(who)}"><button class="primary">查找人员</button></form><p>选入人员只用于核对附件，正式名单由人员推荐页单独确认。目录同名的原件请先核验身份。</p>`+
    (who?data.people.map(a=>action(a.name+' · s'+a.id,'person('+a.id+')')).join('')||empty('未找到人员'):'')
   else html=`<div class="evStats"><b>${people.length} 名人员</b><b>${state.projects.length} 项候选业绩</b><b>${data.missing} 项未关联</b></div>
    <p>按人和工程分别统计。未关联表示没有对应材料记录，已关联也需核对证面和有效期。</p>
    ${data.problems.map(t=>'<p class="evWarn">'+e(t)+'</p>').join('')}`
   if(!cards.length)html+=empty('可按姓名查找人员')
   if(!cards.some(c=>c.target===focusKey))focusKey=cards[0]?.target
   if(cards.length){
    const cur=cards.find(c=>c.target===focusKey)
    html+='<div class="evSplit"><aside>'+cards.map(c=>`<button data-ev-target="${e(c.target)}" class="${c===cur?'active':''}"><b>${e(c.name)}</b><small>${e(c.subtitle)} · 缺 ${missing(c).length} 类</small></button>`).join('')+'</aside><section>'+detail(cur)+'</section></div>'
   }
  }
  const panel=el('Panel')
  panel.innerHTML=html;panel.scrollTop=0
  const side=panel.querySelector('aside'),current=side?.querySelector('.active')
  if(current){side.scrollTop=current.offsetTop-side.clientHeight/2;side.scrollLeft=current.offsetLeft-side.clientWidth/2}
  for(const b of panel.querySelectorAll('[data-ev-target]'))b.onclick=()=>{focusKey=b.dataset.evTarget;draw()}
  if(el('Search'))el('Search').onsubmit=ev=>{ev.preventDefault();const q=ev.target.querySelector('input').value.trim();if(tab==='projects')query=q;else who=q;run(reload)}
  for(const drop of panel.querySelectorAll('.evDrop')){
   drop.ondragover=ev=>{ev.preventDefault();drop.classList.add('drag')}
   drop.ondragleave=()=>drop.classList.remove('drag')
   drop.ondrop=ev=>{ev.preventDefault();drop.classList.remove('drag');attach(+drop.dataset.i,[...ev.dataTransfer.files])}
   drop.querySelector('input').onchange=ev=>attach(+drop.dataset.i,[...ev.target.files])
  }
 }
 function performancePanel(){
  const cards=data.cards.filter(c=>c.target!=='company')
  if(!cards.length)return empty('请先从业绩筛选或人员证明选入核对对象')
  if(!cards.some(c=>c.target===focusKey))focusKey=cards.find(c=>c.target.startsWith('p:'))?.target||cards[0].target
  const cur=cards.find(c=>c.target===focusKey),person=focusKey.startsWith('s')
  const proof=cur.slots.find(s=>s.kind==='个人业绩')?.included.length
  const checked=items.filter(x=>x.evidenceLinks?.some(t=>t.target===focusKey&&['合同','中标通知书','验收证明','个人业绩','等级依据','评价材料'].includes(t.kind)))
  const result=perf[focusKey]
  const gaps=cards.flatMap(c=>missing(c).filter(x=>['中标通知书','合同','验收证明','个人业绩'].includes(x.kind)))
  const needs=missing(cur).filter(x=>['中标通知书','合同','验收证明','个人业绩'].includes(x.kind)).map(x=>x.kind)
  let html='<div class="evPerf"><div class="evTitle"><select id="evSubject" aria-label="业绩复核对象" onchange="Evidence.subject(this.value)">'+
    [...cards].sort((a,b)=>a.target[0].localeCompare(b.target[0])).map(c=>'<option value="'+e(c.target)+'" '+(cur===c?'selected':'')+'>'+e(c.name+' · '+c.subtitle)+'</option>').join('')+
    '</select>'+action('查找原件','findProofs()','primary compact')+action('附件明细','detailsFor()')+'</div>'
  html+='<div class="evStats"><b>'+cards.filter(c=>c.target.startsWith('p:')).length+' 个工程</b><b>'+cards.filter(c=>c.target.startsWith('s')&&c.slots.some(x=>x.kind==='个人业绩'&&x.included.length)).length+' 人已关联履历材料</b><b>'+gaps.length+' 项业绩材料需核对</b></div>'
  html+='<p>'+e(needs.length?'尚未关联 '+needs.join('、'):'已关联材料，请核实原页、标段和日期')+'。'+(person?'履历和总监评分业绩分开复核。':'合同期限不能证明当前仍在施工。')+'</p>'
  for(const s of cur.notes.filter(n=>/业绩|总监|履约/.test(n)))html+='<p class="evWarn">'+e(s)+'</p>'
  for(const a of checked){
   const v=a.performanceCheck
   const links=v?v.pages.map(n=>btn('第 '+n+' 页'+(v.features?.[n]?.length?' · '+v.features[n].join('、'):''),'Original.open("f'+Number(v.file)+'",true,'+Number(n)+')','','link compact')).join(''):''
   html+='<div class="evSource"><span>'+e(a.name)+(v?'<small>原件 f'+Number(v.file)+'</small><div class="evPageLinks">'+links+'</div>':'')+'</span></div>'
  }
  if(person&&proof&&mode==='flow'&&owner.d.rich_out){
   html+='<details><summary>将已核对的经历填入空白简历表</summary><div class="evFields">'+
    ['时间或证明日期','项目名称','任职或约定岗位','委托人'].map((label,i)=>'<label>'+label+'<input maxlength="150" id="evEntry'+i+'"></label>').join('')+'</div>'+
    action('填入简历并保存','fillResume()')+'</details>'
  }
  if(!result)return html+'<p>点击“查找原件”检索合同、中标、验收和关联材料。文件名仅供定位。</p></div>'
  const picked=result.current
  if(picked){
   const scan=result.scan
   html+='<div class="evTitle"><b>'+e(picked.label)+'</b>'+action('返回原件列表','backToFiles()')+'</div>'
   html+='<p>共 '+scan.total+' 页。'+(picked.private?'劳动合同请只看原件，遮去无关私人信息后从附件明细上传摘页。':'本机逐页识别，仅显示分类线索。勾选需要入卷的原页，核对后指定用途。')+'</p>'
   html+='<div class="evPageGrid">'+scan.rows.map(x=>'<label class="'+(x.tags.length?'evHit':'')+'">'+
    (picked.private?'':'<input type="checkbox" class="evProofPage" value="'+x.page+'" '+(result.pages.has(x.page)?'checked':'')+' onchange="Evidence.pickPage(this)">')+
    '<span>第 '+x.page+' 页<small>'+e(x.tags.join(' · ')||'查看原文')+'</small></span>'+btn('原页','Original.open("f'+Number(picked.file)+'",true,'+x.page+')','','link compact')+'</label>').join('')+'</div>'
   const last=scan.rows.at(-1).page
   html+='<div class="evTitle"><span>跳至</span><input type="number" min="1" max="'+scan.total+'" value="'+scan.rows[0].page+'" aria-label="起始页" id="evStart">'+action('从此页识别','scanFrom()')+(last<scan.total?action('继续识别','scanFrom('+(last+1)+')'):'')+(!picked.private&&scan.total>8?action('扫描全卷找关键页','findPages()'):'')+'<small id="evPicked">选中 '+result.pages.size+' 页</small></div>'
   if(!picked.private){
    const options=person?['个人业绩']:['中标通知书','合同','验收证明','等级依据','评价材料']
    html+='<div class="evKinds">'+options.map(k=>'<label><input type="checkbox" class="evProofKind" value="'+k+'" '+(result.kinds.has(k)?'checked':'')+' onchange="Evidence.pickKind(this)">'+k+'</label>').join('')+action('按原页加入卷末','includePages()','primary compact')+'</div>'
   }
  }else{
   html+='<p>'+result.files.length+' 份线索。近似名称可能包含其他标段，请按原件核对。</p>'
   html+=result.files.map((f,i)=>'<article><div><b>'+e(f.label)+'</b><small>f'+f.file+' · '+e(f.reason)+'</small></div>'+btn('看原件','Original.open("f'+f.file+'",true,'+Number(f.page)+')','','link compact')+action(f.private?'逐页核对':'识别原页','scanFile('+i+')')+'</article>').join('')||empty('没有匹配的原件，可在附件明细中导入已核对的证明')
  }
  return html+'</div>'
 }
 function subject(id){focusKey=id;tab='performance';draw()}
 function detailsFor(){tab='audit';draw()}
 const proofApi=p=>api('evidence/performance',{company:owner.d.company,target:focusKey,...p})
 function findProofs(){run(async()=>{
  say('检索工程和人员的关联材料…')
  perf[focusKey]=await proofApi({})
  draw();say('先看原件，再选择入卷页。')
 })}
 function scanFile(i,start){
  const result=perf[focusKey],f=result.files[i]
  run(async()=>{
   say('正在本机识别原页，每批最多 8 页…')
   const scan=await proofApi({file:f.file,start:start||f.page})
   if(f!==result.current||scan.version!==result.scan?.version){result.pages=new Set();result.kinds=new Set()}
   Object.assign(result,{current:f,scan});draw()
   say('已读取第 '+scan.rows[0].page+' 至 '+scan.rows.at(-1).page+' 页。')
  })
 }
 function findPages(){run(async()=>{
  const r=perf[focusKey],total=r.scan.total,found=[]
  if(total>300&&!confirm('原件有 '+total+' 页，长时间识别可随时停止。开始扫描？'))return
  stopScan=false;el('Stop').hidden=false;el('Stop').disabled=false
  let end=0
  try{
   for(let start=1;start<=total&&!stopScan;start+=8){
    say('正在核对原件第 '+start+'–'+Math.min(start+7,total)+' 页，共 '+total+' 页。')
    const chunk=await proofApi({file:r.current.file,start})
    if(chunk.version!==r.scan.version)throw Error('原件版本变化，请重新选择。')
    found.push(...chunk.rows.filter(x=>x.tags.length||r.pages.has(x.page)))
    end=chunk.rows.at(-1).page
   }
  }finally{el('Stop').hidden=true}
  if(found.length){r.scan={...r.scan,rows:found};draw()}
  say('已识别 '+end+' 页，发现 '+found.filter(x=>x.tags.length).length+' 页线索。可输入页码查看其余页面。')
 })}
 function scanFrom(n){const r=perf[focusKey];scanFile(r.files.indexOf(r.current),n||+el('Start').value)}
 function backToFiles(){perf[focusKey].current=null;draw()}
 function pickPage(input){
  const pages=perf[focusKey].pages
  input.checked?pages.add(+input.value):pages.delete(+input.value)
  el('Picked').textContent='选中 '+pages.size+' 页'
 }
 function pickKind(input){
  const ks=perf[focusKey].kinds
  input.checked?ks.add(input.value):ks.delete(input.value)
 }
 function includePages(){
  const r=perf[focusKey],pages=[...r.pages].sort((a,b)=>a-b),kinds=[...r.kinds]
  if(!kinds.length||!pages.length)return say('请选择原页和材料用途',true)
  const c=data.cards.find(v=>v.target===focusKey)
  if(!confirm('已核实 '+c.name+' 的单位、标段或任职和日期，确认将第 '+pages.join('、')+' 页作为'+kinds.join('、')+'随卷共享？'))return
  run(async()=>{
   const proof=await proofApi({add:true,file:r.current.file,version:r.scan.version,confirmed:true,pages,kinds})
   await append([proof]);r.pages.clear();r.kinds.clear();r.current=null;draw()
  })
 }
 function fillResume(){
  const fields=[0,1,2,3].map(i=>el('Entry'+i).value.trim())
  if(!fields.every(Boolean))return say('请填写四项已核实的履历信息',true)
  if(!confirm('已比对任职证明，确认写入该人员空白简历并保存？'))return
  run(async()=>{
   if(!owner.id||dirty)await persistStudio()
   const a=await api('evidence/resume',{doc:owner.id,rev:owner.rev,sid:+focusKey.slice(1),fields})
   const d=owner.d,ch=d.chapters[a.index]
   const previous=[d.rich_out,d.out,ch.body]
   d.rich_out=a.rich;d.out=Paper.plain(a.rich);ch.body=a.body
   try{await persistStudio()}catch(err){[d.rich_out,d.out,ch.body]=previous;throw err}
   if(owner.step===4)drawStep()
   await reload();say('已填入简历表，并同步到章节。')
  })
 }
 function identityTable(people){
  const block=people.map(c=>{
   const id=c.target,slot=c.slots.find(v=>v.kind==='身份证')
   const included=slot?.included.length
   const proof=items.find(v=>v.identityCheck&&v.evidenceLinks?.some(t=>t.target===id&&t.kind==='身份证'))
   const current=checks[id],last=state.identityReviews?.[id]
   const result=included?proof?.identityCheck:current
   const match=!included&&current?.matched
   const reason=current?.reason||(last?.name===c.name?last.reason:'')
   const mark=included?'已入卷':match?'可加入':reason?'需人工处理':'未核对'
   const message=result?.end?'有效期 '+result.start+' 至 '+result.end:
    included?'已有关联文件，保留原件':reason||'核对姓名、证号、正反面和有效期'
   return `<article class="evIdRow">
     <label>${match?'<input type="checkbox" class="evCheckedId" value="'+id+'" checked>':''}<b>${e(c.name)}</b></label>
     <div><strong class="${included||match?'evOk':'evMiss'}">${mark}</strong><small>${e(message)}</small></div>
     ${result?.file?btn('看身份证',"Original.open('f"+Number(result.file)+"',true)",'','link compact'):''}
     ${result?.reference?btn('比对证书',"Original.open('f"+Number(result.reference)+"',true)",'','link compact'):''}
     ${action('材料明细','personFiles('+str(id)+')')}
   </article>`
  }).join('')
  const n=people.filter(c=>missing(c).some(s=>s.kind==='身份证')).length
  const ready=people.filter(c=>checks[c.target]?.matched&&missing(c).some(s=>s.kind==='身份证')).length
  return `<div class="evIdHead"><div><h3>身份证核对</h3><small>已入卷 ${people.length-n} 人 · 未关联 ${n} 人</small></div>
     ${n?action('核对未关联人员','scanIds()','primary compact'):''}
     ${ready?action('将选中证件加入卷末','addIds()','primary compact'):''}</div>
    <p>在本机读取身份证，与本人其他证照交叉比对。以今天和项目截止日中较晚的日期核对有效期。仅对本次扫描中匹配的原件提供批量加入选项，请核对证面与用途。</p>
    ${block||empty('请先在人员证明中选入人员')}
    <p>未通过的材料可在材料明细中查看或拖入新版。号码及识别原文不写入核对清单。</p>`
 }
 function personFiles(id){focusKey=id;tab='staff';draw();const c=data.cards.find(c=>c.target===id)
  const i=c?.slots.findIndex(v=>v.kind==='身份证')
  const detail=el('Panel').querySelectorAll('details')[i]
  if(detail){detail.open=true;detail.scrollIntoView({block:'nearest'})}
 }
 function scanIds(){run(async()=>{
  if(!owner.id||dirty)await persistStudio()
  const list=data.cards.filter(c=>c.target.startsWith('s')&&missing(c).some(s=>s.kind==='身份证'))
  checks={}
  for(const [i,c] of list.entries()){
   say('本机核对 '+(i+1)+' / '+list.length+' · '+c.name)
   checks[c.target]=await api('evidence/identity',{doc:owner.id,rev:owner.rev,sid:+c.target.slice(1),mode})
   draw()
  }
  const matched=Object.values(checks).filter(x=>x.matched).length
  say('匹配 '+matched+' 人，需人工处理 '+(list.length-matched)+' 人。请检查原件后加入卷末。')
 })}
 function addIds(){
  const ids=[...el('Panel').querySelectorAll('.evCheckedId:checked')].map(x=>x.value)
  if(!ids.length)return say('请选择需要加入的身份证',true)
  if(!confirm('将 '+ids.map(id=>checks[id].name).join('、')+' 的身份证正反面加入本标书卷末？请确认用途及项目共享范围。'))return
  run(async()=>{
   const proofs=[],next=structuredClone(state)
   next.identityReviews??={}
   for(const [id,x] of Object.entries(checks)){
    if(!x.matched)next.identityReviews[id]={name:x.name,asOf:x.asOf,reason:x.reason}
    else delete next.identityReviews[id]
   }
   for(const id of ids){
    const x=checks[id]
    say('正在校验原件版本并加入 '+x.name+' 的身份证')
    const r=await api('evidence/identity',{doc:owner.id,rev:owner.rev,sid:x.sid,mode,add:true,file:x.file})
    if(!r.proof)throw Error('该证件需要重新核对')
    proofs.push(r.proof)
   }
   await append(proofs,next)
   for(const id of ids)delete checks[id]
   draw()
   say('已在卷末加入 '+ids.length+' 份身份证，并保存核对结果。')
  })
 }
 function exportChecks(){
  if(!data||locked)return
  const rows=[['核对对象','岗位或履约状态','材料类别','卷内关联','文件或图片','库内线索数','提醒']]
  for(const c of data.cards){
   for(const x of c.slots)rows.push([c.name,c.subtitle,x.kind,x.included.length?'已关联':x.required?'未关联':'可选',x.included.join('、'),x.suggestions.length,c.notes.join('。')])
  }
  for(const msg of data.problems)rows.push(['全卷','','','','','',msg])
  for(const f of data.unlinked)rows.push(['其他附件','','','未指定用途',f.name,'',''])
  const cell=value=>{
   let t=String(value).replace(/[\r\n]+/g,' ')
   if(/^[\s]*[=+@-]/.test(t))t="'"+t
   return '"'+t.replace(/"/g,'""')+'"'
  }
  const csv=rows.map(r=>r.map(cell).join(',')).join('\r\n')
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}))
  a.download=owner.title+'-附件核对清单.csv';a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1500)
 }
 function detail(c){
  const index=state.projects.findIndex(x=>'p:'+x.code===c.target)
  const person=state.people.includes(+c.target.slice(1))&&c.target.startsWith('s')
  return `<div class="evTitle"><b>${e(c.name)}</b>${index>=0?'<select aria-label="项目履约状态" onchange="Evidence.status(this.value)">'+opts(['未定','完工','在建'],state.projects[index].status)+'</select>':''}${index>=0||person?action('移出清单','forget()'):''}</div>
    ${c.target!=='company'?action('核对业绩原页','subject('+str(c.target)+')'):''}
    ${c.notes.map(n=>'<p class="evWarn">'+e(n)+'</p>').join('')}
    ${c.slots.map((s,i)=>`<details><summary><strong>${e(s.kind)}</strong><span class="${s.included.length?'evOk':s.required?'evMiss':''}">${s.included.length?'已关联 '+s.included.length:s.required?'未关联':'可选'}</span><small>${s.suggestions.length?'库内线索 '+s.suggestions.length:'手动关联'}</small></summary>
    ${s.included.map(t=>'<p>'+e(t)+'</p>').join('')}
    ${s.suggestions.length?`<div class="evLeads" id="evList${i}">`+s.suggestions.map(x=>`<label><input type="checkbox" value="${x.file}"><span>${e(x.label)}<small>f${x.file} · ${e(x.hints||s.kind)}</small></span>${btn('看原件',"Original.open('f"+x.file+"',true)",'','link compact')}</label>`).join('')+'</div>'+action('将勾选的原件加入卷末','collect('+i+')') :''}
    <label class="evDrop" data-i="${i}">拖入或选择${e(s.kind)} · PDF / 图片<input hidden multiple type="file" accept=".pdf,.jpg,.jpeg,.png,.webp"></label>
    ${items.length?`<div class="evBind"><select aria-label="已入卷的附件" id="evFile${i}"><option value="">选择已有附件</option>${items.map((x,j)=>'<option value="'+j+'">'+e(x.name)+'</option>').join('')}</select>${action('指定用途','bind('+i+')')}</div>`:''}</details>`).join('')}`
 }
 function update(fn){run(async()=>{const next=structuredClone(state);fn(next);await save(next,items)})}
 function selectProject(i){
  const v=data.candidates[i];focusKey='p:'+v.code;tab='audit'
  if(state.projects.some(x=>x.code===v.code))return draw()
  update(s=>s.projects.push({code:v.code,name:v.name,status:'未定'}))
 }
 function person(id){
  focusKey='s'+id;who=''
  if(data.cards.some(c=>c.target===focusKey))return draw()
  update(s=>s.people.push(id))
 }
 function status(value){update(s=>s.projects.find(x=>'p:'+x.code===focusKey).status=value)}
 function forget(){
  if(items.some(x=>x.evidenceLinks?.some(t=>t.target===focusKey)))return say('请先在随卷文件中解除关联，避免留下无归属的附件。',true)
  update(s=>{s.projects=s.projects.filter(x=>'p:'+x.code!==focusKey);s.people=s.people.filter(x=>'s'+x!==focusKey)})
 }
 function linkInfo(i){
  const c=data.cards.find(v=>v.target===focusKey)
  return {target:focusKey,kind:c.slots[i].kind,name:c.name}
 }
 function bind(i){
  const j=el('File'+i).value
  if(!j)return say('请先选择已有附件',true)
  const next=structuredClone(items),link=linkInfo(i)
  if(next[j].performanceCheck&&(link.target!==next[j].performanceCheck.target||!next[j].performanceCheck.kinds.includes(link.kind)))return say('请核实业绩原页，不能改挂其他工程或人员。',true)
  if(next[j].identityCheck&&(link.target!=='s'+next[j].identityCheck.sid||link.kind!=='身份证'))return say('该身份证已核对为其他人或其他用途，不能错挂。',true)
  const links=next[j].evidenceLinks??=[]
  if(links.some(a=>a.target===link.target&&a.kind===link.kind))return say('该文件已关联',true)
  if(confirm('已核对原件属于 '+link.name+' 的'+link.kind+'？')){links.push(link);run(()=>save(state,next))}
 }
 function remove(i){if(confirm('从当前商务标移除 '+items[i].name+'？'))run(()=>save(state,items.filter((_,j)=>i!==j)))}
 function unlink(i){if(confirm('解除此附件的全部用途关联并保留文件？'))run(()=>save(state,items.map((x,j)=>j===i?{...x,evidenceLinks:[]}:x)))}
 async function append(proofs,nextState=state){
  const next=items.slice()
  for(const a of proofs){
   if(next.some(x=>x.key===a.key||(x.sourceFiles?.some(n=>a.sourceFiles?.includes(n))&&(!x.performanceCheck||!a.performanceCheck||x.performanceCheck.pages.some(n=>a.performanceCheck.pages.includes(n))))))throw Error('材料已在卷中，请直接关联已有附件。')
   const subject=a.evidenceLinks?.[0]?.target
   const sectionEnd=subject&&next.find(x=>x.sectionEnd&&x.evidenceLinks?.some(l=>l.target===subject))?.sectionEnd
   next.push({...a,mode:'after',page:0,end:0,tail:true,sectionEnd})
  }
  if(next.length>300)throw Error('最多添加 300 份补件')
  await save(nextState,next)
 }
 function collect(i){
  const link=linkInfo(i)
  const ids=[...el('List'+i).querySelectorAll('input:checked')].map(x=>+x.value)
  if(!ids.length)return say('请勾选已核对的原件',true)
  if(!confirm('已核对 '+link.name+' 的'+link.kind+'？将按勾选列表顺序追加 '+ids.length+' 份原件到本项目，协作成员可能看到材料。'))return
  run(async()=>{say('正在提取原件…');await append([await api('evidence/import',{...link,ids,company:owner.d.company})])})
 }
 function attach(i,files){
  if(!files.length)return
  const link=linkInfo(i)
  if(!confirm('将 '+files.length+' 份文件作为 '+link.name+' 的'+link.kind+' 逐页插入正文？'))return
  run(async()=>{
   const additions=[]
   for(const file of files){
    if(file.size>220*1024**2)throw Error('单份附件不能超过 220 MB')
    additions.push({...await api('volume/upload',file),evidenceLinks:[link]})
   }
   await append(additions)
  })
 }
 return {open,findPages,subject,detailsFor,findProofs,scanFile,scanFrom,backToFiles,pickPage,pickKind,includePages,fillResume,scanIds,addIds,personFiles,switchTo:t=>{if(!locked){tab=t;draw()}},selectProject,person,status,forget,collect,bind,remove,unlink}
})()
