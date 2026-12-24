const hashPages={'#settings':'系统设置','#projects':'项目管理','#staff':'人员推荐','#home':'工作台','#technical':'技术标编写','#credit':'资信库','#library':'知识库','#review':'标书审核','#archive':'成果档案'}
Object.assign(hashPages,{'#agents':'智能体中心','#enterprise':'企业经营','#supervision':'监理工作台','#knowledge':'知识管家','#graph':'知识图谱','#people':'人员与业绩','#resources':'企业知识库','#ask':'问答','#standards':'工标查询','#parse':'招标解析','#price':'报价测算','#opportunities':'投标机会','#plan-review':'监理规划审核','#solution-review':'方案审查','#rules-review':'监理细则审核','#contract-review':'合同审查','#compare':'文件查重','#plan':'监理规划','#rules':'监理细则','#office':'办公写作','#new-bid':'商务标','#new-technical':'技术方案'})
const studioHash=n=>Object.keys(hashPages).find(k=>hashPages[k]===n)||''
const bidNav=[['商务标编写','file-pen-line'],['技术标编写','notebook-pen'],['资信库','library-big'],['知识库','database']]
const menus=[
 ['首页','工作台',['工作台','项目管理','企业经营','监理工作台','成果档案','系统设置']],
 ['知识门户','知识管家',['知识管家','知识图谱','人员与业绩']],
 ['企业知识库','企业知识库',['企业知识库']],
 ['专家问答','问答',['问答','智能体中心','办公写作']],
 ['AI工标库','工标查询',['工标查询']],
 ['AI智能编标','商务标编写',[...bidNav.map(x=>x[0]),'商务标','技术方案','人员推荐','招标解析','报价测算','投标机会']],
 ['AI方案审查','标书审核',['标书审核','监理规划审核','监理细则审核','方案审查','合同审查','文件查重']]
]
let autosaveTimer,studio=null,jobLock=false,dirty=false,cardPage=1,librarySeq=0,tableType='',catName=''
const navTo=n=>'go('+str(n)+')'
function shell(){
 Trace.dispose()
 document.body.classList.remove('writing')
 document.getElementById('reviewDesk')?.remove()
 const group=menus.find(a=>a[2].includes(page))||menus[0]
 let list=group===menus[5]?bidNav:group[2].map(n=>[n,nav.find(a=>a[0]===n)?.[1]||'file-check-2'])
 if(group===menus[0])list=[...list,['监理规划','notebook-pen'],['监理细则','clipboard-list']]
 $('top').innerHTML=`<button id="mobile" onclick="mobile(true)">${I('menu')}</button><button class="brand" onclick="go('商务标编写')"><img src="./desk/logo.svg">昆仑智投</button><select class="phoneNav" aria-label="业务导航" onchange="go(this.value)">${menus.map(m=>'<option value="'+e(m[1])+'" '+(m===group?'selected':'')+'>'+e(m[0])+'</option>').join('')}</select><nav>${menus.map(a=>btn(a[0],navTo(a[1]),'',a===group?'current':'')).join('')}</nav><span class="grow"></span>${btn('项目协作',"go('项目管理')",'users-round','desktop')+btn('系统设置',"go('系统设置')",'settings','desktop')}<button class="which" onclick="chooseProject()"><span class="ellipsis">${e(active()?.name||'选择项目')}</span>${I('chevron-down')}</button>`
 $('sidebar').innerHTML='<div class="navs">'+list.map(([n,i])=>btn(n,navTo(n),i,page===n?'on':'')).join('')+'</div><div class="bottom">'+(group===menus[5]?['人员推荐','招标解析','报价测算','投标机会','成果档案'].map(n=>btn(n,navTo(n),nav.find(a=>a[0]===n)[1],page===n?'on':'')).join(''):'')+btn('项目管理',navTo('项目管理'),'folder-kanban')+btn('系统设置',navTo('系统设置'),'settings','smallOnly')+'</div>'
 main.className=''
 const shortcuts=$('sidebar').querySelector('.bottom')
 const seen=new Set(list.map(x=>x[0]))
 for(const b of shortcuts.querySelectorAll('button'))if(seen.has(b.textContent.trim()))b.remove()
 if(group===menus[5])shortcuts.insertAdjacentHTML('afterbegin',btn('切换项目','chooseProject()','folder-kanban','smallOnly'))
 $('top').querySelector('.which').addEventListener('contextmenu',ev=>{ev.preventDefault();localTools()})
 $('mobile').setAttribute('aria-label','展开导航')
 $('top').querySelector('.which').title=active()?.name||'选择项目'
 $('sidebar').querySelectorAll('button.on').forEach(b=>b.setAttribute('aria-current','page'))
 requestAnimationFrame(()=>$('top')?.querySelector('nav .current')?.scrollIntoView({block:'nearest',inline:'nearest'}))
}
const listMode=()=>page==='商务标编写'?'商务标':'技术方案'
const listName=m=>m==='商务标'?'商务标编写':'技术标编写'
const bidLabel=m=>m==='商务标'?'商务标':'技术标'
function table(headers,body){
 return `<div class="scrollGrid"><table class="gridTable"><thead><tr>${headers.map(h=>'<th>'+e(h)+'</th>').join('')}</tr></thead><tbody>${body}</tbody></table></div>`
}
async function bidList(){
 let id=serial;await refresh();if(id!==serial)return
 main.className='listMain'
 main.innerHTML=`<div class="between listActions"><form class="row" onsubmit="event.preventDefault();displayBids(1)"><select id="searchType">${opts(['标书名称','责任部门','创建人'])}</select><input id="bidQuery" placeholder="请输入关键字查找"><button title="搜索">${I('search')}</button>${link('高级搜索 ⌄',"$('moreFilter').hidden=!$('moreFilter').hidden")}</form><div class="row">${btn('新增',navTo(listMode()),'plus','primary')+btn('项目管理',navTo('项目管理'))}</div></div>
 <div id="moreFilter" hidden><div class="row"><select id="bidState" onchange="displayBids(1)">${opts(['全部状态','编写设置','招文解析完成','目录待确认','正文编写中','正文已保存'])}</select><select id="bidPid" onchange="displayBids(1)"><option value="">全部项目</option>${S.records.filter(x=>x.kind==='project').map(x=>`<option value="${x.id}">${e(x.name)}</option>`).join('')}</select>${link('重置','bidList()')}</div></div><div id="bidTable"></div>`
 if(page==='商务标编写')main.insertAdjacentHTML('afterbegin',AutoBid.entries())
 displayBids(1)
}
function displayBids(p){
 let q=get('bidQuery').trim().toLowerCase(),m=listMode()
 let data=S.records.filter(x=>x.kind==='doc'&&x.mode===m).map(x=>({...x,author:x.author||'项目负责人',dept:x.dept||'—',state:x.written?'正文已保存':(['','编写设置','招文解析完成','目录待确认','正文编写中'][x.step]||'编写设置')}))
 data=data.filter(x=>[x.name,x.dept,x.author][$('searchType').selectedIndex].toLowerCase().includes(q)&&(!$('bidState').selectedIndex||get('bidState')===x.state)&&(!get('bidPid')||x.project===Number(get('bidPid'))))
 cardPage=p
 const rows=data.slice((p-1)*30,p*30).map(x=>`<tr><td>${link(x.name,'openDoc('+x.id+')')}</td><td><span class="${x.written?'good':'draft'}">● ${e(x.state)}</span></td><td>${e(x.dept)}</td><td>${e(x.author)}</td><td>${e(x.created?.slice(0,16))}</td><td>${e(x.stamp.slice(0,16))}</td><td>${link('修改','openDoc('+x.id+')')}${x.project?link('协作','teamOpen('+x.project+','+x.id+')'):''}</td></tr>`).join('')
 $('bidTable').innerHTML=table(['标书名称','编写状态','责任部门','创建人','创建时间','修改时间','操作'],rows)+(rows?'':`<div class="noBids">${I('file-pen-line')}<h3>${q||$('bidState').selectedIndex||get('bidPid')?'未找到匹配标书':'还没有'+bidLabel(m)}</h3><p>从招标文件开始，解析要求、确认目录，再编写正文。</p>${btn('新增'+bidLabel(m),navTo(m),'plus','primary')}</div>`)+`<div class="pages">共 ${data.length} 条　${p>1?link('上一页','displayBids('+(p-1)+')'):''} ${tag(p)} ${data.length>30*p?link('下一页','displayBids('+(p+1)+')'):''}　30 条/页</div>`
}
const creditTabs={e:'公司基本信息',q:'公司资质',s:'人员信息',c:'人员证书',p:'项目业绩',a:'获奖荣誉'}
async function libraryTable(){
 const credit=page==='资信库',seq=++librarySeq
 tableType=credit?'e':'f';catName=''
 main.className='libMain'
 main.innerHTML=`<div class="catalog"><input id="treeSearch" placeholder="输入关键字查询" oninput="for(const b of $('catTree').children)b.hidden=!b.innerText.includes(this.value)"><div id="catTree"></div></div><div class="libRight"><div id="libTabs" class="libTabs"></div><div id="libraryBody"></div></div>`
 const groups=credit?(await api('browse',{type:'e'})).items.map(x=>[x.name,x.id]):[['全部文件',''],...S.counts.categories.map(x=>[x[0]+' ('+fmt(x[1])+')',x[0]])]
 if(seq!==librarySeq||!$('catTree'))return
 $('catTree').innerHTML=groups.map(([n,k],i)=>btn(n,'catName='+str(k)+';libTab(tableType);this.parentNode.querySelector(".on")?.classList.remove("on");this.classList.add("on")','folder-open',i?'':'on')).join('')
 catName=groups[0]?.[1]||''
 libTab(tableType)
}
async function libTab(k){
 tableType=k
 const tabs=page==='资信库'?creditTabs:{f:'知识库',t:'标书模板',u:'新增资料'}
 $('libTabs').innerHTML=Object.entries(tabs).map(([key,label])=>btn(label,'libTab('+str(key)+')','',k===key?'current':'')).join('')
 let dest=$('libraryBody')
 if(k==='e'){
  if(!catName){dest.innerHTML=empty('暂无公司档案');return}
  const selected=catName,a=(await api('detail',{id:selected})).nodes[0]
  if(!dest.isConnected||selected!==catName||k!==tableType)return
  dest.innerHTML='<div class="between"><h3>公司基本信息</h3>'+btn('项目选用','pin('+str(a.id)+',this)','plus')+'</div><div class="companyFacts">'+[['公司名称',a.name],['法定代表人',a.fields.legal_representative],['注册地址',a.fields.address],['邮政编码',a.fields.postal_code],['企业网站',a.fields.website],['来源编号',a.fields.source_file_id]].map(([n,v])=>'<div><span>'+n+'</span><b>'+e(v||'—')+'</b></div>').join('')+'</div><small>原库档案只读 · 其他标签页展示全库台账</small>'
  return
 }
 dest.innerHTML=`<form class="between listActions" onsubmit="event.preventDefault();libRows(0)"><input placeholder="按名称或关键词查找" id="libQ"><button class="btn">${I('search')}查询</button><span class="grow"></span>${btn('已选材料','chosen()','clipboard-list')+(page==='知识库'?btn('文件上传','newResource()','plus','primary'):btn('人员推荐',navTo('人员推荐'),'users-round','primary'))}</form><div id="libRows"></div>`
 libRows(0)
}
async function libRows(offset){
 const k=tableType,q=get('libQ'),el=$('libRows'),seq=++librarySeq
 el.innerHTML='<div class="loading">读取资料</div>'
 const r=k==='u'?{items:await api('resources',{q,project})}:k==='f'&&q?{items:await api('search',{q,cat:catName,project})}:await api('browse',{type:k,cat:catName,q,offset})
 if(seq!==librarySeq||!el.isConnected)return
 const html=r.items.map(x=>`<tr><td>${I('file-text')}${link(x.name,(x.fields?.source_file_id||x.id.startsWith('f')?'Original.open(':'detail(')+str(x.id)+')')}</td><td>${e(x.fields?.category||x.kind)}</td><td>${e(k==='f'&&x.fields?.size?fmt(Math.ceil(x.fields.size/1024))+' KB':brief(x).slice(0,80)||x.method||'—')}</td><td>${e(x.id)}</td><td>${link('详情','recordInfo('+str(x.id)+')')+link(pins().includes(x.id)?'已选':'选用','pin('+str(x.id)+',this)')}</td></tr>`).join('')
 el.innerHTML=table([k==='f'?'文件名称':'名称','分类',k==='f'?'文件大小 / 来源':'关联信息','编号','操作'],html)+(html?'':empty('没有匹配资料'))+`<div class="pages">${offset?link('上一页','libRows('+(offset-30)+')'):''} 第 ${offset/30+1} 页 ${r.more?link('下一页','libRows('+(offset+30)+')'):''}</div>`
}


const stepNames=['编写设置','招标文件解析','目录生成与确认','正文编写']
function leaveStudio(){
 if(jobLock){toast('请等待当前操作完成');return false}
 if(dirty&&!confirm('有未保存的修改，确定要离开吗？'))return false
 clearTimeout(autosaveTimer);Sheets.close();LivePages.close();studio=null;dirty=false;return true
}
window.addEventListener('beforeunload',ev=>{if(studio&&(dirty||jobLock)){ev.preventDefault();ev.returnValue=true}})
function markDirty(){
 dirty=true;clearTimeout(autosaveTimer)
 const s=studio
 if($('savedMark'))$('savedMark').textContent='未保存'
 if(!s?.id||s.step!==4||s.stale)return
 const run=async()=>{
  if(s!==studio||s.step!==4||!dirty)return
  if(jobLock||Paper.composing()){autosaveTimer=setTimeout(run,1000);return}
  jobLock=true
  if($('savedMark'))$('savedMark').textContent='保存中…'
  try{await persistStudio()}
  catch(err){
   if($('savedMark'))$('savedMark').textContent='未保存'
   s.stale=true
   toast(err.message+' 可先导出 Word 保留当前稿。')
  }finally{jobLock=false}
 }
 autosaveTimer=setTimeout(run,2200)
}
// 兼容旧服务或旧草稿中的目录页。只处理可在正文顺序重现、没有编辑或选材的空目录。
function restoreFormOutline(d){
 const a=d.chapters||[]
 if(d.out||d.fallback||d.formatKind||a.length<4||a.some(x=>x.sourceLine||!x.source||x.manual||x.mode||x.ids?.length))return
 const key=s=>s.replace(/\s/g,'')
 const j=a.findIndex((x,i)=>i>=2&&key(x.title)===key(a[0].title))
 if(j<2)return
 const prefix=a.slice(0,j)
 if(new Set(prefix.map(x=>key(x.title))).size<2||prefix.some(x=>!/^\s*\d{0,4}\s*$/.test(x.body||'')))return
 let cursor=j
 for(const x of prefix){
  while(cursor<a.length&&key(a[cursor].title)!==key(x.title))cursor++
  if(cursor++>=a.length)return
 }
 const lines=d.tender.split('\n'),out=[]
 const label=s=>key(s).replace(/^#+/,'').replace(/^(?:[一二三四五六七八九十百]+、|[（(][一二三四五六七八九十百]+[）)]|\d+[.．、])/,'')
 let start=lines.findLastIndex(s=>key(s)==='目录'),inside=false
 if(start<0)return
 for(const x of prefix){
  while(++start<lines.length&&label(lines[start])!==key(x.title)){}
  if(start>=lines.length)return
 }
 for(const old of a.slice(j)){
  const x={...old}
  while(++start<lines.length&&label(lines[start])!==key(x.title)){}
  if(start>=lines.length)return
  x.sourceLine=start+1
  const raw=lines[start].trim()
  if(x.level===3&&x.title.endsWith('如')&&/^下[：:]/.test(x.body)&&out.length){
   out.at(-1).body+='\n'+raw+'\n'+x.body
   continue
  }
  if(x.title==='资格审查资料')inside=true
  else if(inside&&/基本情况表|财务状况|类似项目|正在监理|人员汇总表|人员简历表/.test(x.title))x.level=2
  else if(x.level===1)inside=false
  const n=raw.match(/^(\d+[.．])/)
  if(n&&x.level===3){
   x.fixedNumber=n[1]
   if(out.at(-1)?.level===1||/^\d+[.．]$/.test(out.at(-1)?.fixedNumber||''))x.level=2
  }
  const pieces=x.body.split(/\n(近年发生的诉讼及仲裁情况|拟投入本项目的主要试验检测仪器设备表)\n/)
  x.body=pieces[0];out.push(x)
  for(let i=1;i<pieces.length;i+=2){
   const sourceLine=lines.findIndex((s,k)=>k>start&&s.trim()===pieces[i])+1
   out.push({title:pieces[i],level:2,sourceLine,body:pieces[i+1],source:true,ids:[]})
  }
 }
 d.chapters=out
 d.outline=out.map(x=>x.title).join('\n')
}

// 使用招文正文，避免把“答疑文件正文”等文件名写进标书。
function tenderNames(text){
 const source=String(text||'').slice(0,120000).split(/\r?\n/).map(s=>s.trim().replace(/^#+\s+/,''))
 const names={project:new Set(),lot:new Set(),engineering:new Set()}
 const tidy=s=>s.replace(/\s+/g,' ').replace(/(?<=[\u3400-\u9fff（）()\d]) (?=[\u3400-\u9fff（）()\d])/g,'').replace(/[。；;]+$/,'').trim()
 function valid(s){
  return s.length>=4&&s.length<=160&&!/^(项目所在地|工程地点|项目地址|建设单位|委托人名称|合同价格|工作内容|建设规模|工程规模|项目编号|监理服务期限|项目概况)$/.test(s)&&!/[(（][^）)]*$/.test(s)&&!/[_＿]{2}|[:：。；;|]|\.{3}|…|^(?:详见|见|同上|按招标|请|填写|本项目为|以.+为准)|投标人须知|招标文件|项目名称|标段名称|【第\d+页】/.test(s)
 }
 for(let i=0;i<source.length;i++){
  const line=source[i].replace(/^(?:\d+(?:\.\d+)*[、.]?|[一二三四五六七八九十]+、)\s*/,'')
  const m=line.match(/^(?:招标\s*)?(项\s*目|工\s*程|标\s*段)\s*名\s*称(?:\s*[:：|\t]\s*|\s+|$)(.*)$/)
  if(!m)continue
  let raw=m[2].split(/\s*(?:标段名称|项目编号|招标编号|招标人|建设地点)\s*[:：]|[|\t]/)[0]
  let next=i+1
  while(next<source.length&&!source[next])next++
  if(!raw&&source[next]&&!/^\d+\.\d/.test(source[next])&&(/[:：]$/.test(line)||/(工程|项目|标段|建设|施工|监理|采购)$/.test(source[next])))raw=source[next]
  else if(raw&&(/[(（][^）)]*$/.test(raw)||/^(?:监理|施工|设计|工程|项目|标段|[（(][^）)]{1,16}[）)])$/.test(source[next]||'')))raw+=source[next]||''
  const value=tidy(raw)
  const kind=m[1].replace(/\s/g,'')
  if(valid(value))names[kind==='标段'?'lot':kind==='工程'?'engineering':'project'].add(value)
 }
 const projects=[...names.project],lots=[...names.lot]
 if(!projects.length&&!lots.length&&names.engineering.size===1)projects.push(...names.engineering)
 if(!projects.length&&!lots.length){
  const cover=source.slice(0,22).join('\n').replace(/^【第1页】\s*/,'').split(/【第2页】|招\s*标\s*编\s*号|招\s*标\s*人\s*[:：]/)[0]
  const match=cover.match(/(?:^|\n)([^\n]{1,100}(?:\n[^\n]{1,80})?)\s*[（(]项目名称[）)]/)||
   cover.match(/(?:^|\n)([^\n]{4,120}?)\s*(?:监理|施工|设计)?招\s*标\s*文\s*件/)
  if(match){
   const name=tidy(match[1])
   if(valid(name))projects.push(name)
  }
 }
 return {projects,lots}
}
function syncTenderTitle(reload=false){
 const s=studio,box=$('tenderNames'),field=document.querySelector('#stepContent [data-key="title"]')
 if(!commercial()||!box||!field)return
 if(reload||!s.names)s.names=tenderNames(s.d.tender)
 const {projects,lots}=s.names
 const choices=projects.length?projects:lots
 const suggested=choices.length===1?choices[0]:''
 if(reload&&!s.titleEdited){
  s.title=suggested||(s.project===project&&active()?.name)||''
  field.value=s.title
  s.d.detectedTitle=s.title
 }
 box.replaceChildren()
 if(!s.d.tender.trim())return
 if(!choices.length){box.textContent='未能识别项目名称，请对照招标文件填写。';return}
 const items=[...new Set([...projects,...lots])]
 if(items.includes(s.title))box.append(s.titleEdited?'已选择或编辑名称。':'已从招标文件自动填入，可修改。')
 else if(choices.length>1)box.append('招标文件包含多个名称，请选择。')
 for(const name of items){
  if(name===s.title)continue
  const b=document.createElement('button')
  b.type='button';b.className='link'
  b.textContent=(projects.includes(name)?'使用项目名称 · ':'使用标段名称 · ')+name
  b.onclick=()=>{field.value=name;s.title=name;s.titleEdited=false;s.d.detectedTitle=name;syncTenderTitle();markDirty()}
  box.append(b)
 }
}

async function proofBody(d,items){
 if(d.book||!d.rich_out?.startsWith(Paper.header))return d.rich_out
 const rich=d.rich_out
 const result=await api('volume/embed',{rich,items})
 if(d.rich_out!==rich)throw Error('正文有修改，请重新选择材料')
 return result.rich
}
function showProofBody(d,rich){
 if(!rich||rich===d.rich_out)return
 d.rich_out=rich;d.out=Paper.plain(rich)
 if(studio?.d===d&&studio.step===4&&$('writer')){
  Paper.render(rich);wordCount();LivePages.refresh()
 }
}
async function startStudio(mode,doc={},role='',preview=''){
 const seq=serial,d=doc.data||{}
 const [proj,companies,profile]=await Promise.all([project?api('read',{id:project}):{data:{}},api('browse',{type:'e'}),
  mode==='商务标'?api('bidder/profile',{project}).catch(()=>null):null])
 if(seq!==serial)return
 selectedChapter=0;formUndo=[];formRedo=[]
 const title=doc.name||active()?.name||''
 const tender=d.tender??proj.data.tender??''
 const source=tender&&tender===proj.data.tender&&!d.tenderVersion?fileInfo(proj.data,'tender'):fileInfo(d,'tender')
 studio={mode,id:doc.id||0,rev:doc.rev||0,project,title,companies:companies.items.map(x=>x.name),step:d.out?4:d.step||1,
  d:{...d,mode,role:role||d.role||'',tender,tenderName:source.name||d.tenderName,tenderVersion:source.version,bid:d.bid||'',question:d.question??proj.data.facts??'',out:d.out||'',dept:d.dept||'',author:d.author||'项目负责人',company:d.company||profile?.facts?.bidder_name||companies.items[0]?.name||'',chapters:d.chapters?.length?d.chapters:(d.out||d.outline?(d.outline||S.plans[mode].split('|').join('\n')).split('\n').filter(Boolean).map(title=>({title,level:1,ids:[]})):[]),analysis:d.analysis||{},pins:d.pins||[...pins()]}}
 if(mode==="商务标"){
  restoreFormOutline(studio.d)
  const data=studio.d,items=data.supplements?.flow||[]
  if(!data.book&&data.rich_out&&items.some(x=>x.mode==='after'&&(x.tail||x.sectionEnd))&&!data.rich_out.includes('"proofKey"')){
   main.innerHTML='<div class="loading">正在把已选 PDF 和证照逐页插入正文…</div>'
   try{
    const rich=await proofBody(data,items)
    if(seq!==serial)return
    data.rich_out=rich;data.out=Paper.plain(rich)
   }catch(err){if(seq!==serial)return;toast('正文插图未完成。'+err.message)}
  }
 }
 studio.titleEdited=!!doc.name&&d.detectedTitle!==doc.name
 dirty=!!(d.roster&&!doc.id)
 document.body.classList.add('writing')
 main.className='studio';drawStep()
 if(preview&&studio.step===4&&!/^(?:edit|page-\d+|proof-\d+)$/.test(preview)){
  if(preview==='volume'&&commercial())Volume.open()
  else if(['bid','tender'].includes(preview))Original.attachment(preview)
  else Original.open(preview)
 }
}
function drawStep(){
 Trace.dispose();LivePages.close()
 Sheets.close()
 Original.close()
 const {mode,step,d,title,id}=studio
 const auto=d.creation==='auto'&&step===1
 const steps=(auto?['编写设置','确认推荐方案','生成与审核']:stepNames).map((n,i)=>`<span class="${i+1<=step?'reached':''}"><i>${i+1<step?'✓':i+1}</i>${n}</span>`).join('')
 const back=btn('返回列表',navTo(listName(mode)),'chevron-left','compact')
 const save=btn('保存','saveStudio()','save','btn compact')
 const historyBtn=id?btn('历史版本','studioVersions()','history','compact'):''
 const share=project?btn('共同编辑','shareStudio()','users-round','compact'):''
 main.innerHTML=`<div class="stepBar">${back}${tag(bidLabel(mode))}${commercial()?btn('原生装配','DeskTools.business()','layers','btn compact'):'<button type="button" data-native-tech class="btn compact" onclick="DeskTools.technical()">技术标工具</button>'}${step===4?`<b class="grow ellipsis">${e(title)}</b>${historyBtn}<small id="savedMark">${dirty?'未保存':'已保存'}</small><small id="wc"></small>${btn('编写目录','toStep(3)','panel-left','compact')+(commercial()?btn('送审','reviewStudio()','shield-check','compact'):btn('文字送审','reviewStudio(true)','shield-check','compact')+btn('PDF 送审','reviewStudio()','','compact'))+share+save+(commercial()?btn('选材核对','openEvidence()','file-search','compact')+btn(!d.book&&d.supplements?.flow?.length?'导出 Word':'正文 Word','studioExport()','','btn compact')+btn('组卷与补件','Volume.open()','paperclip','primary compact'):btn('原生导出','DeskTools.exportNative()','download','primary compact')+btn('格式导出','studioExport()','','btn compact'))}`:`<div class="steps">${steps}</div>`}</div>
 <div id="stepContent"></div>${step<4?`<footer class="stepFoot">${step>1?btn('上一步','toStep('+(step-1)+')')+(commercial()?'':btn('参考资料','pickChapter(-1)','paperclip','compact')):''}<small id="savedMark">${dirty?'未保存':id?'已保存':''}</small><span class="grow"></span>${commercial()&&step===3?(d.formatKind==='supervision-10'?'<label class="row">报价（元）<input type="number" step="1" min="1" data-key="price" onchange="studio.d.price=this.value;markDirty()" value="'+e(d.price)+'"></label>':'')+'<label class="row">落款日期<input type="date" data-key="signDate" onchange="studio.d.signDate=this.value;markDirty()" value="'+e(d.signDate)+'"></label>':''}${commercial()&&step===3?btn('选材核对','openEvidence()','file-search','compact'):''}${(step===3||step===2&&!commercial())?'<label class="chk modelSwitch" title="启用后，生成时会发送招文和选定素材给配置的模型"><input type="checkbox" onchange="studio.ai=this.checked;if(studio.step===3)Chapters.draw()" '+((studio.ai?'checked ':'')+(modelConfigured()?'':'disabled'))+'>启用模型</label>':''}${d.out?btn('返回现有正文','toStep(4)'):''}${save+(auto?btn('解析并匹配材料','AutoBid.prepare()','sparkles','primary'):btn(['','下一步','生成目录',d.out?'重新编写正文':'编写正文'][step],'advance()','','primary'))}</footer>`:''}`
 if(step===4){
  const bar=main.querySelector('.stepBar')
  bar.querySelector('b').title='双击进入本地'+(commercial()?'装配':'章节编辑器')
  bar.querySelector('b').ondblclick=()=>desktopDesk.open(studio.mode,studio.project)
  for(const b of bar.querySelectorAll('button')){
   if(['历史版本','编写目录','送审','共同编辑'].includes(b.textContent.trim()))b.classList.add('moreAction')
  }
  if(d.mode==='商务标')bar.querySelector('b').insertAdjacentHTML('afterend',btn('最终预检','Suite.check()','','compact')+btn('企业标书库','Suite.library()','','moreAction compact'))
  if(d.creation==='generated')bar.querySelector('b').insertAdjacentHTML('afterend',btn('逐条响应','AutoBid.review()','list-checks','compact')+btn('整卷检查','AutoBid.check()','shield-check','compact'))
  const more=document.createElement('button')
  more.className='moreActions compact'
  more.textContent='更多'
  more.setAttribute('aria-expanded','false')
  more.onclick=()=>{
   const expanded=bar.classList.toggle('expanded')
   more.textContent=expanded?'收起':'更多'
   more.setAttribute('aria-expanded',String(expanded))
  }
  bar.querySelector('b').after(more)
 }
 if(!commercial())DeskTools.syncHint(studio)
 const body=$('stepContent')
 body.oninput=ev=>{if(ev.target.matches('[data-key]')){let k=ev.target.dataset.key;if(k==='title'){
   studio.title=ev.target.value
   studio.titleEdited=!!studio.title.trim()
   delete d.detectedTitle
   syncTenderTitle()
  }else{
   if(commercial()&&['bid','tender'].includes(k)&&TenderLayout.changed(k,ev.target.value,'',true)){
    const input=ev.target,pos=input.selectionStart
    if(!TenderLayout.replace(k,input.value,'','',true)){input.value=d[k];return}
    const next=$(k+'Text');next.closest('details').open=true;next.focus();next.setSelectionRange(pos,pos)
    return
   }
   d[k]=ev.target.value
   if(k==="company"&&commercial()){delete d.fixedSelection;FixedMaterials.refresh()}
   if(k==='tender')syncTenderTitle(true)
   if(k==='tender'||k==='bid'){
    if(commercial())TenderLayout.changedText(k)
    studio.failed?.delete(k);delete d[k+'Name'];delete d[k+'Version']
    if(d.files)delete d.files[k]
    $(k+'File').textContent=d[k]?'已修改文本 · '+fmt(d[k].length)+' 字':'点击或拖拽上传文件'
   }
  }
  markDirty()}}
 if(step===1){
  const drop=(k,name)=>`<div><label>${name}</label><div class="drop" ondragover="event.preventDefault()" ondrop="event.preventDefault();studioUpload('${k}',event.dataTransfer.files[0])">
   ${I('file-stack')}<button type="button" class="link" onclick="studio.d['${k}']?Original.attachment('${k}'):$('${k}Pick').click()" id="${k}File">${e(d[k+'Name']||(d[k]?'已带入 '+fmt(d[k].length)+' 字':'点击或拖拽上传文件'))}</button><small>支持 Word、PDF、Excel、PPTX、TXT、图片</small>
   <input hidden type="file" id="${k}Pick" onchange="studioUpload('${k}',this.files[0]);this.value=''"><div class="actions">${btn('上传文件',"$('"+k+"Pick').click()",'arrow-up','primary compact')+btn('从已有文档选择','reuseStudio('+str(k)+')','','btn compact')}</div></div>
   <details><summary>粘贴或查看文本</summary><textarea id="${k}Text" data-key="${k}" rows="6">${e(d[k])}</textarea></details></div>`
  body.innerHTML=`<div class="setup"><h3>基本信息</h3><label>项目名称</label><input data-key="title" value="${e(title)}" placeholder="输入项目或标段名称">
   ${commercial()?'<div id="tenderNames" aria-live="polite"></div>':''}
   <div class="fields"><div><label>投标公司</label><input list="companies" data-key="company" value="${e(d.company)}"><datalist id="companies">${opts(studio.companies)}</datalist></div><div><label>责任部门</label><input data-key="dept" value="${e(d.dept)}" placeholder="输入责任部门"></div></div>
   <div class="fields"><div><label>所属项目</label><select id="bind" onchange="bindProject(this.value)" ${id?'disabled':''}><option value="0">${id?'默认工作区':'新建同名项目'}</option>${S.records.filter(x=>x.kind==='project').map(x=>`<option value="${x.id}" ${studio.project===x.id?'selected':''}>${e(x.name)}</option>`).join('')}</select></div><div><label>创建人</label><input data-key="author" value="${e(d.author)}"></div></div>
   <h3>上传文件</h3><div class="fields">${drop('tender','招标文件')+drop('bid','招标附件（选填）')}</div>
   <label>编制要求及项目事实</label><textarea data-key="question" rows="3">${e(d.question)}</textarea>
   ${auto?AutoBid.setup(d):''}
   ${!commercial()?`<h3>技术标编写策略</h3><div class="fields"><div><label>目录编写方式</label><select data-key="outlineMode">${[['free','自由生成'],['aligned','对齐评分项'],['manual','手动创建']].map(([k,t])=>'<option value="'+k+'" '+(d.outlineMode===k?'selected':'')+'>'+t+'</option>').join('')}</select></div>
    <div><label>投标文件篇幅（页）</label><input type="number" min="0" max="4000" data-key="targetPages" placeholder="0 为自由篇幅，招文上限优先" value="${e(d.targetPages)}"></div>
    <div><label>页数上限</label><input type="number" min="1" max="4000" data-key="maxPages" placeholder="按招文要求填写" value="${e(d.maxPages)}"></div>
    <div><label>写作篇幅</label><select data-key="length">${['concise','standard','detailed'].map((k,i)=>'<option value="'+k+'" '+((d.length||'standard')===k?'selected':'')+'>'+['精简','标准','详尽'][i]+'</option>').join('')}</select></div>
    <div><label>解析范围</label><select data-key="analysisMode"><option value="key">关键项</option><option value="full" ${d.analysisMode==='full'?'selected':''}>全部解析项</option></select></div>
    <div><label>表格生成设置</label><select data-key="tables">${['none','light','moderate'].map((k,i)=>'<option value="'+k+'" '+((d.tables||'moderate')===k?'selected':'')+'>'+['无','少量','适中'][i]+'</option>').join('')}</select></div></div>
    <label>技术标评审方式</label><select data-key="bidMode">${opts(['按招文识别','明标','暗标','混合'],d.bidMode)}</select>
    <label>技术标样稿（选填）</label>
    <input hidden type="file" id="templatePick" accept=".docx" onchange="loadTechnicalTemplate(this)">
    <div class="row">${btn(d.template?'更换样稿':'导入 DOCX 样稿',"$('templatePick').click()",'paperclip','btn compact')}
    ${d.template?`<button class="link grow ellipsis" onclick="Original.file(studio.d.template.name,studio.d.template.version,'')">${e(d.template.name)}</button>
    <span>${e(d.template.chapters)} 章 · ${e(d.template.sections)} 节 · ${e(d.template.contents)} 段可参考正文</span>
    ${btn('移除','delete studio.d.template;markDirty();drawStep()','','compact')}`:''}</div>
    <small>启用模型后，将发送样稿目录、行文特征及匹配章节的文字。请先检查旧项目名称、单位和个人信息。</small>
    <p>${btn('选择参考素材','pickChapter(-1)','paperclip','btn compact')}</p><small>启用模型后使用 Windows 版解析、目录及正文流程。关闭时从招文提取大纲或建立本地目录。</small>`:''}
   <label class="chk"><input type="checkbox" onchange="studio.ai=this.checked"   ${studio.ai?'checked':''} ${modelConfigured()?'':'disabled'}>启用模型 · ${e(modelConfigured()?S.localModel.model:'模型配置未完成，使用本地条款解析和资料摘编')}</label><small>勾选后，生成时将招文和选定资料发送给所配置的模型。</small>
   ${d.roster?'<details open><summary>已核实团队与证明索引</summary><textarea data-key="roster" rows="6">'+e(d.roster)+'</textarea></details>':''}</div>`
  if(commercial()){TenderLayout.setup();FixedMaterials.mount()}
  if(commercial())syncTenderTitle(!studio.names&&!studio.id&&!!d.tender&&!studio.titleEdited)
 }else if(step===4)writeDesk()
 else{
  body.innerHTML='<div class="comparePane"><div class="original" id="sourceArea"></div><div class="interpreted" id="rightPane"></div></div>'
  Trace.studioView()
  if(step===3)Chapters.draw()
 }
}
async function bindProject(id){
 const s=studio
 if(!confirm('切换项目将载入对应的招标依据、项目事实和选材，清除本次编写内容，是否继续？')){$('bind').value=s.project;return}
 project=+id;localStorage.klproject=id
 await startStudio(s.mode,{data:{creation:s.d.creation}})
}
function setInput(k,text,name,version=""){
 if(commercial()&&studio.d[k]===text&&(studio.d[k+"Version"]||"")===(version||"")){studio.failed?.delete(k);$(k+"File").textContent=name;return}
 if(commercial()&&TenderLayout.changed(k,text,version))return TenderLayout.replace(k,text,name,version)
 const d=studio.d
 studio.failed?.delete(k)
 if(d.files)delete d.files[k]
 d[k+'Version']=version;d[k]=text;d[k+'Name']=name
 $(k+'Text').value=text
 $(k+'File').textContent=name+' · '+fmt(text.length)+' 字'
 if(k==='tender')syncTenderTitle(true)
 if(commercial())TenderLayout.changedText(k,true)
 markDirty()
}
async function studioUpload(k,file){
 if(!file)return
 await studioJob('正在读取文件',async()=>{
  const s=studio,old=s.d[k]
  try{
   const r=await api('parse-original',file)
   if(studio!==s)return
   if(old!==s.d[k])throw Error('解析期间原文已修改')
   setInput(k,r.text,file.name,r.originalVersion)
   if(r.notes?.length)toast(r.notes.join(' '))
  }catch(err){
   ;(s.failed??=new Set()).add(k)
   $(k+'File').textContent=file.name+' 导入失败，请重试'
   throw Error(err instanceof TypeError?'连接中断，请重新导入文件':err.message)
  }
 })
}
function reuseStudio(k){
 popup('选择已有文档',S.records.filter(x=>x.kind==='doc'||x.kind==='project').map(x=>btn(x.name+' · '+(x.mode||'项目依据'),'pullInput('+str(k)+','+x.id+')','file-text','line')).join('')||empty('还没有保存的文档'))
}
async function pullInput(k,id){
 const r=await api('read',{id}),d=r.data,v=k==='tender'?(d.tender||d.out):(d.out||d.bid||d.tender)
 if(!v)return toast('没有可以带入的内容')
 const key=v===d.tender?'tender':v===d.bid?'bid':'out'
 const src=fileInfo(d,key)
 setInput(k,v,src.name||d[key+'Name']||r.name,src.version);modal.close()
}
async function loadTechnicalTemplate(input){
 const f=input.files[0],s=studio
 if(!f)return
 input.value=''
 await studioJob('正在读取模板目录、行文风格和章节正文',async()=>{
  if(!/\.docx$/i.test(f.name))throw Error('请使用 DOCX 样稿')
  const {originalVersion:version}=await api('parse-original',f)
  const t=await api('technical/template',{template:{name:f.name,version}})
  if(studio!==s)return
  studio.d.template=t
  markDirty()
  drawStep()
  toast('已载入样稿。启用模型后将参考目录、写作风格和对应章节。')
 })
}
async function studioJob(label,fn){
 if(jobLock)return
 jobLock=true;$('busy').hidden=false;$('busy').textContent=label
 try{return await fn()}catch(err){toast(err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));return false}finally{jobLock=false;$('busy').hidden=true}
}
async function persistStudio(){
 const s=studio,d=s.d
 if(s.failed?.size)throw Error('请先处理导入失败的文件')
 if(!s.title.trim())throw Error('请填写标书名称')

 if(!s.project&&!s.id){
  const a=await api('save',{kind:'project',name:s.title,data:{facts:d.question,tender:d.tender,tenderVersion:d.tenderVersion,tenderName:d.tenderName,status:'编制'}})
  s.project=project=a.id;localStorage.klproject=project
  pinMap[project]=[...d.pins];localStorage.klpins=JSON.stringify(pinMap)
 }
 const data={...d,step:s.step,outline:d.chapters.map(v=>v.title).join('\n')}
 dirty=false
 try{
  const a=await api('save',{name:s.title,kind:'doc',project:s.project,id:s.id,rev:s.rev,data})
  s.id=a.id;s.rev=a.rev;s.stale=false;s.sync=a.sync;d.nativeRevision=a.nativeRevision
  if(s===studio&&!location.hash.startsWith('#doc-'))history.replaceState(null,'','#doc-'+s.id)
  if(s.step!==4)await refresh()
  if(!dirty&&$('savedMark'))$('savedMark').textContent='已保存'
  if(!commercial())DeskTools.syncHint(s)
 }catch(err){dirty=true;throw err}
 return true
}
function saveStudio(){return studioJob('保存中',async()=>{await persistStudio();if(!dirty&&studio.step!==4)drawStep();toast(studio.sync&&studio.sync.kind!=='synced'?'已保存草稿。'+studio.sync.message:'已保存到项目成果');return true})}
function toStep(k){if(jobLock)return toast('正在保存，请稍候');studio.step=k;drawStep()}
function retainStaffProofs(d,text){
 // 只保留当前正文中仍然存在、且新章节仍对应同一人和同一证号的图片。
 if(!d.rich_out||d.book||!d.company||!d.tenderVersion||d.evidence?.company!==d.company||d.evidence.source!==d.tenderVersion)return
 const old=Paper.fromText(d.rich_out),next=Paper.fromText(text)
 let count=0
 for(const ch of d.chapters){
  const v=ch.staffEvidence
  if(!v?.name||!v.certNo||!Array.isArray(v.proofIds)||!ch.title.includes(v.name))continue
  const match=b=>b.k.startsWith('h')&&b.r.map(x=>x.t).join('').endsWith(ch.title)
  if(next.filter(match).length!==1||old.filter(match).length!==1)continue
  const part=blocks=>{
   const pos=blocks.findIndex(match)
   let end=pos+1
   while(end<blocks.length&&!blocks[end].k.startsWith('h'))end++
   return {body:blocks.slice(pos,end),end}
  }
  const before=part(old),after=part(next)
  if(![before,after].every(x=>x.body.some(b=>b.k==='table'&&b.rows.some(row=>row.some(cell=>cell.map(y=>y.t).join('').includes(v.certNo))))))continue
  const kept=before.body.filter(b=>b.k==='photo'&&b.caption.includes(v.name)&&v.proofIds.some((n,i)=>b.caption.endsWith('f'+n)&&b.caption.includes(v.labels[i])))
  count+=kept.length;next.splice(after.end,0,...kept)
 }
 if(count)return Paper.header+next.map(b=>JSON.stringify(b)).join('\n')
}
function openEvidence(){
 if(typeof Evidence==='undefined')return toast('当前服务尚未更新，请通过启动昆仑智投打开新版。')
 Evidence.open()
}
function advance(){
 if(studio.failed?.size)return toast('有文件导入失败，请重新导入或手工更正原文')
 const s=studio,d=s.d
 if(!s.title.trim())return toast('请填写标书名称')
 if(!d.tender.trim())return toast('请先导入或粘贴招标文件')
 if(!commercial())try{desktopDesk.technicalPrefs(d)}catch(err){return toast(err.message)}
 if(s.step===3&&d.out&&!confirm(d.book?'重新编写会创建正文草稿，原版和补件将保留在历史版本。只改文字请选“返回现有正文”。是否重新编写？':commercial()?'重新编写会保留卷末材料，并尝试保留当前招标版本中同名同证号的人员证明。其他正文图片和页码补件只保留在历史版本。是否继续？':'将按目录重新编写，现有正文会保存为历史版本。是否继续？'))return
 studioJob(s.step===1?'正在解析招标文件':s.step===2?'准备目录':'正在分章编写',async()=>{

  if(!commercial()&&s.ai&&s.step>1&&!Object.keys(d.analysis.tasks||{}).length&&(s.step===2||d.chapters.some(Chapters.modelNeeded))){
   Object.assign(d.analysis,await api('technical/analysis',{...Chapters.params(),useAI:true,cfg}))
   markDirty()
  }
  if(!commercial()&&s.ai&&s.step>1&&Object.values(d.analysis.tasks||{}).some(v=>v.status==='error')&&!confirm('有解析项失败，请在解析页重试。继续将只使用已有结果，是否继续？'))return
  if(s.step===1){
   if(d.chapters.length&&!confirm('重新解析会重建目录和材料选择，是否继续？'))return
   d.analysis=await api('run',{...Chapters.params(),mode:'招标解析',role:'',technical:!commercial(),useAI:!!s.ai,cfg:s.ai?cfg:{}})
   if(!commercial()){delete d.desktopContext;d.chapters=[];formUndo=[];formRedo=[];selectedChapter=0}
   if(commercial()){
    const form=await api('business/form',{tender:d.tender,bid:d.bid,company:d.company})
    restoreFormOutline(Object.assign(form,{tender:d.tender}))
    delete d.formatKind;delete d.supervision;delete d.price
    Object.assign(d,form)
    selectedChapter=0;formUndo=[];formRedo=[]
   }
   s.step=2
  }else if(s.step===2){
   if(!commercial()&&!d.chapters.length)Object.assign(d,await api('technical/outline',{...Chapters.params(),useAI:!!s.ai,cfg:s.ai?cfg:{}}))
   s.step=3
  }else{
   if(!d.chapters.length||d.chapters.some(x=>!x.title.trim()))throw Error('请填写各章节标题')
   if(d.out)await persistStudio()
   if(!s.ai&&d.chapters.some(Chapters.modelNeeded))throw Error('请勾选底部的启用模型，或选择本地编写方式')
   const r=commercial()?await api('business/write',{...d,name:s.title,chapters:numbered(),useAI:!!s.ai,cfg:s.ai?cfg:{}}):await api('run',{...Chapters.params(),chapters:d.chapters,useAI:!!s.ai,cfg:s.ai?cfg:{}})
   const retained=commercial()&&retainStaffProofs(d,r.rich||r.text)
   const formatted=r.rich;delete r.rich
   if(commercial()){
    const tail=(d.supplements?.flow||[]).filter(it=>it.tail&&it.mode==='after')
    delete d.book
    d.tenderLayout=r.tenderLayout;delete r.tenderLayout
    d.supplements=r.fixedFlow?{flow:r.fixedFlow}:tail.length?{flow:tail}:{}
    if(r.fixedSelection)d.fixedSelection=r.fixedSelection
    delete r.fixedSelection;delete r.fixedFlow
   }
   d.out=r.text+(!commercial()&&d.roster&&r.bidMode!=='混合'&&!desktopDesk.requiresBlind(d)?'\n\n'+d.roster:'');delete d.rich_out;delete r.text;delete r.section;d.result=r;s.step=4
   if(retained||formatted){d.rich_out=retained||formatted;d.out=Paper.plain(d.rich_out)}
  }
  dirty=true;await persistStudio().finally(drawStep)
 })
}
function drawChapters(){Chapters.draw()}

const mats={q:'企业资质',s:'人员信息',p:'项目业绩',money:'财务信息',f:'其他材料',c:'人员证书',a:'获奖',u:'新增资料'}
let picker,materialRequest=0
function pickChapter(i,override){
 const x=override||studio.d.chapters[i]
 picker={i,ids:[...(x?x.ids:studio.d.pins)],type:commercial()?(/人员|简历/.test(x?.title)?'s':/业绩|项目情况/.test(x?.title)?'p':/财务/.test(x?.title)?'money':'q'):'f'}
 popup(x?'编写设置 · '+x.title:'参考资料',`${x?Chapters.settings(x):''}<div id="chooseMats">
 <div class="libTabs">${Object.entries(mats).map(([k,v])=>btn(v,'matLoad('+str(k)+',0)','','compact')).join('')}</div>
 <form class="row" onsubmit="event.preventDefault();matLoad(picker.type,0)"><input id="matQ" placeholder="按材料名称检索"><button class="btn">查询</button></form>
 <div class="pickColumns"><div id="materialRows"></div><div id="pickedMats"></div></div></div>`,btn('取消','modal.close()')+btn(i===-2?'生成预览':'保存设置','saveMaterials()','','primary'))
 if(x)Chapters.switchMethod()
 matLoad(picker.type,0);chosenMats()
}
async function materialList(k,q,offset){
 if(k==='money')return api('browse',{type:'f',q:q||'财务',offset,cat:'商务资料'})
 if(k==='u')return {items:await api('resources',{q,project})}
 if(k==='f'&&q)return {items:await api('search',{q,project})}
 return api('browse',{type:k,q,offset})
}
async function matLoad(k,offset){
 const id=++materialRequest;picker.type=k
 modal.querySelectorAll('.libTabs button').forEach(x=>x.classList.toggle('current',x.innerText===mats[k]))
 const dst=$('materialRows')
 dst.innerHTML='<div class="loading">查询中</div>'
 const r=await materialList(k,get('matQ'),offset)
 if(id!==materialRequest)return
 dst.innerHTML=r.items.map(x=>`<label class="row"><input type="checkbox" value="${e(x.id)}" onchange="toggleMat(this.value)" ${picker.ids.includes(x.id)?'checked':''}><span>${e(x.name)}<small>${e(brief(x).slice(0,52))}</small></span></label>`).join('')||empty('没有匹配材料')
 dst.innerHTML+=(offset?link('上一页','matLoad(picker.type,'+(offset-30)+')'):'')+(r.more?link('下一页','matLoad(picker.type,'+(offset+30)+')'):'')
}
async function chosenMats(){
 const dest=$('pickedMats'),ids=picker.ids
 dest.innerHTML='<b>已选材料（'+ids.length+' / 25）</b>'+(!ids.length?'<p class="empty">从左侧勾选本章需要的材料</p>':'')
 let data=await Promise.all(ids.map(x=>api('detail',{id:x})))
 if(ids!==picker.ids||!dest.isConnected)return
 dest.innerHTML+=data.map((x,i)=>'<div class="materialChoice">'+btn('↑','orderMaterial('+i+',-1)','','compact')+btn('↓','orderMaterial('+i+',1)','','compact')+btn(x.nodes[0].name,'toggleMat('+str(x.nodes[0].id)+')','x','line')+'</div>').join('')
}
function toggleMat(id){
 picker.ids=picker.ids.includes(id)?picker.ids.filter(x=>x!==id):[...picker.ids,id]
 modal.querySelectorAll('#materialRows input').forEach(x=>x.checked=picker.ids.includes(x.value));chosenMats()
}
function orderMaterial(i,delta){
 const a=[...picker.ids],j=i+delta
 if(j<0||j>=a.length)return
 ;[a[i],a[j]]=[a[j],a[i]];picker.ids=a;chosenMats()
}
async function saveMaterials(){
 try{
  if(picker.ids.length>25)throw Error('请最多选择 25 项材料')
  if(picker.i===-2)return await Chapters.draft()
  if(picker.i===-1)studio.d.pins=picker.ids
  else{
   const fields=Chapters.read()
   rememberForm();selectedChapter=picker.i
   Object.assign(studio.d.chapters[picker.i],fields)
  }
  modal.close();markDirty();if(studio.step===3)Chapters.draw()
 }catch(err){$('modalmsg').textContent=err.message}
}
async function studioVersions(){
 const r=await api('read',{id:studio.id})
 popup('历史版本',r.history.map(v=>btn(v.stamp+'　版本 '+v.id,'versionPreview('+v.id+')','history','line')).join('')||empty('暂无历史版本'))
}
async function versionPreview(version){
 const r=await api('read',{id:studio.id,version})
 popup('历史正文','<div class="pre">'+e(r.data.out||'该版本尚无正文')+'</div>',btn('返回','studioVersions()')+(r.data.out?btn('恢复为新版本','restoreStudio('+version+')','','primary'):''))
}
async function restoreStudio(version){
 if(jobLock)return toast('请等待当前保存完成')
 if(!confirm('将恢复该版本的正文、编写设置及补件清单。当前稿会保存在历史版本，是否继续？'))return
 const r=await api('read',{id:studio.id,version})
 if(dirty&&!await saveStudio())return
 const {id,rev,title,mode}=studio
 modal.close()
 await startStudio(mode,{id,rev,name:title,data:r.data})
 if(studio?.id===id){markDirty();await saveStudio()}
}
async function reviewStudio(textOnly){
 if((dirty||!studio.id)&&!await saveStudio())return
 const d=studio.d,doc=studio.id,mode=studio.mode,title=studio.title
 if(textOnly&&(commercial()||d.book||d.supplements?.flow?.length))return toast('含附件的标书请使用 PDF 送审')
 const packet=await studioJob(textOnly?'正在提取各页正文…':'正在生成带页码的送审文件…',async()=>{
  const ctrl=new AbortController(),busy=$('busy')
  const progress=(page,count)=>{
   if(ctrl.signal.aborted)return
   const stop=document.createElement('button')
   stop.type='button';stop.className='btn compact';stop.textContent='取消送审'
   stop.onclick=()=>{ctrl.abort();busy.textContent='正在取消，已保存的正文将保留…'}
   busy.replaceChildren('正在生成 PDF 第 '+page+' / '+count+' 页',stop)
  }
  return api('review/submit',{textOnly,signal:ctrl.signal,progress,name:title,text:d.out,tender:d.tender,company:d.company,
   rich:d.book?undefined:d.rich_out||Paper.serialize(),token:d.book?.token,items:d.supplements?.[d.book?'bound':'flow']||[]})
 })
 if(!packet||dirty)return
 const {text,...info}=packet
 go('标书审核',{doc:{data:{tender:d.tender,tenderName:d.tenderName,tenderVersion:d.tenderVersion,bid:text,files:{bid:{...info,appendix:mode==='商务标'?AutoBid.appendix(d):undefined,sourceDoc:doc,sourceRev:studio.rev}},scope:mode==='商务标'?'business':'technical'}}})
}
async function studioExport(choice){
 if(!commercial()&&desktopDesk.requiresBlind(studio.d))return DeskTools.exportNative()
 const d=studio.d,items=d.supplements?.flow||[]
 if(choice==null&&!d.book&&items.length){
  popup('导出 Word','<p>本稿已选 '+items.length+' 组附件，共 '+items.reduce((n,x)=>n+x.count,0)+' 页。整卷 Word 保留正文和表格编辑功能，证明材料按清单顺序附在文末。</p><p class="hint">Word 或 WPS 打开后可能重新分页。需要固定页码时，请从组卷与补件导出整卷 PDF。</p>',
    btn('不含选材证明页','modal.close();studioExport(false)','','btn')+btn('整卷 Word（含附件）','modal.close();studioExport(true)','','primary'))
  return
 }
 if(commercial()&&!await TenderLayout.preflight(studio))return
 const request={name:studio.title,text:d.out,rich:d.rich_out||Paper.serialize(),paged:!d.book,items,withAttachments:!!choice,withoutProofs:choice===false}
 return studioJob('正在导出 Word…',()=>download('export',request,studio.title+(choice?' · 含附件':'')+'.docx'))
}
async function shareStudio(){
 if((dirty||!studio.id)&&!await saveStudio())return
 teamOpen(studio.project,studio.id)
}
function writeDesk(){
 const d=studio.d
 $('stepContent').innerHTML=`<div class="desk"><div class="bar" id="paperBar"></div><aside class="toc"><h3>文档目录</h3><div class="rewriteRow">${btn('本章编写','Chapters.rewrite()','sparkles','btn compact')}<button hidden id="revertBranch" onclick="Chapters.undo()">撤销本次</button></div><div id="toc"></div></aside>
 <div class="sheet"><div class="pageBody" id="writer" role="textbox" aria-label="标书正文" aria-multiline="true" spellcheck="false"></div></div>
 <aside class="helper"><div class="libTabs" id="helperTabs"></div><div id="helperContent"></div></aside></div>`
 Paper.mount('writer','paperBar','toc',d.rich_out||d.out,rich=>{d.rich_out=rich;d.out=Paper.plain(rich);markDirty();wordCount();LivePages.change()})
 wordCount()
 if(commercial()){
  if(Paper.setupContents(d)){
   d.rich_out=Paper.serialize();d.out=Paper.plain(d.rich_out);wordCount()
  }
  Sheets.mount()
  let last=''
  function follow(title){
   const [k,q]=Sheets.hint(title)
   const key=k+q
   if(key===last&&$('asideQ')&&!$('asideQ').dataset.manual&&studio.materialType===k)return
   last=key
   assistantTab(k==='f'?'知识库':'资信库',k,q)
  }
  if(!document.querySelector('.desk').hidden)follow($('writer').querySelector('h1,h2')?.textContent||'')
  studio.recommend=follow
  $('toc').onclick=ev=>{
   const b=ev.target.closest('button')
   if(b){follow(b.title);$('stepContent').classList.remove('showLeft')}
  }
  $('writer').addEventListener('click',ev=>{
   if(ev.target.closest('.proofPicture'))return
   if(!$('asideQ')||$('asideQ').dataset.manual)return
   let x=ev.target
   while(x&&x.parentElement!==$('writer'))x=x.parentElement
   while(x&&!x.matches('h1,h2,h3,h4,h5,h6,h7,h8,h9'))x=x.previousElementSibling
   if(x)follow(x.textContent)
  })
 }else assistantTab('招文解析')
 LivePages.mount(studio)
}
function wordCount(){$('wc').innerText='共 '+fmt(studio.d.out.replace(/\s/g,'').length)+' 字'}
function assistantTab(n,initial='',query=''){
 const d=studio.d
 if(n==='AI 智能推荐')return Smart.open()
 $('helperTabs').innerHTML=[...(commercial()?['AI 智能推荐']:[]),'资信库','知识库','AI 对话','招文解析','招标附件','招标文件'].map(x=>btn(x,'assistantTab('+str(x)+')','',n===x?'current':'')).join('')
 const box=$('helperContent')
 if(n==='招标附件'||n==='招标文件'){
  const k=n==='招标文件'?'tender':'bid'
  box.innerHTML=d[k]?btn('查看原件','Original.attachment('+str(k)+')','file-text','btn compact')+'<div class="formatted">'+e(d[k])+'</div>':empty('尚未添加'+n)
  if(d[k])Original.attachment(k,$('toc').querySelector('.now')?.title||'')
 }
 else if(n==='招文解析'){
  box.innerHTML=`<div class="formatted">${e(n==='招文解析'?d.analysis.text||'请在编写设置中解析招标文件':d.tender||'暂无原文').replace(/^#+ (.*)$/gm,'<h3>$1</h3>')}</div>`
 }else if(n==='AI 对话'){
  box.innerHTML=`<h3>标书编写助手</h3><p>选择正文中的一段文字，再输入要求。${cfg.model?'将发送选段及本项目资料给已配置模型。':'当前使用本地检索，改写与扩写需在系统设置中配置模型。'}</p>
  <div class="actions">${['润色','扩写','缩写','核对依据'].map(t=>link(t,"$('askText').value="+str(t))).join('')}</div>
  <textarea id="askText" rows="4" placeholder="询问当前文档或输入修改要求"></textarea>${btn('生成建议','askStudio()','sparkles','primary compact')}<div id="suggestion"></div>`
 }else{
  const types=n==='资信库'?['q','s','p','money','c','a']:['f','u']
  box.innerHTML=`<div class="libTabs">${types.map(k=>btn(mats[k],'asideSearch('+str(k)+')','','compact')).join('')}</div><form class="row" onsubmit="event.preventDefault();asideSearch()"><input id="asideQ" placeholder="输入关键词"><button title="查询">${I('search')}</button></form><small>先在正文或表格中定位光标，再插入资料。</small>${n==='资信库'?btn('批量填表','startBatch()','file-spreadsheet','btn compact fillBtn'):''}<div id="asideItems"></div>`
  $('asideQ').value=query
  $('asideQ').oninput=ev=>{ev.target.dataset.manual=ev.target.value.trim()?'1':'';materialRequest++}
  asideSearch(initial||types[0])
 }
}
async function asideSearch(k=studio.materialType,offset=0){
 studio.materialType=k
 if(document.querySelector('.fillBtn'))document.querySelector('.fillBtn').hidden=!fillFields[k]
 const el=$('asideItems'),id=++materialRequest
 document.querySelectorAll('#helperContent .libTabs button').forEach(x=>x.classList.toggle('current',x.innerText===mats[k]))
 el.innerHTML='<div class="loading">读取资料</div>'
 const query=get('asideQ').trim()
 const r=await materialList(k,query,offset)
 if(id!==materialRequest||!el.isConnected)return
 if(k==='f'&&query){
  const seen=new Set()
  r.items=r.items.filter(x=>{
   if(!x.id.startsWith('f')||/^(?:~\$|\.~lock\.)|\.(zip|rar|7z|db|exe|tmp)$/i.test(x.name))return false
   const key=x.name.replace(/\s/g,'').toLowerCase()+'|'+(x.fields?.size||'')
   if(seen.has(key))return false
   seen.add(key);return true
  })
  const subject=$('toc').querySelector('.now')?.title?.replace(/^[（(][^）)]+[）)]/,'')
  const rank=x=>(subject&&x.name.includes(subject)?2:0)+Number(x.name.includes(query))
  r.items.sort((a,b)=>rank(b)-rank(a))
 }
 el.innerHTML=r.items.map(x=>{
  const open='Original.open('+str(x.id)+')'
  return `<div class="matter">${btn(x.name,open,'','sourceLink')}${x.sourceName?btn(x.sourceName,open,'','sourceName'):''}<small>${e(brief(x).slice(0,80))}</small><div>${link('查看原件',open)+link('详情','recordInfo('+str(x.id)+')')+link('插入名称','Paper.insert('+str(x.name)+')')+link('插入资料','insertRef('+str(x.id)+')')}</div></div>`
 }).join('')||empty('未找到相关资料')
 el.innerHTML+=(offset?link('上一页','asideSearch(studio.materialType,'+(offset-30)+')'):'')+(r.more?link('下一页','asideSearch(studio.materialType,'+(offset+30)+')'):'')
}
async function insertRef(id){
 const owner=studio,writer=$('writer')
 const g=await api('detail',{id}),a=g.nodes[0]
 if(owner!==studio||!writer?.isConnected)return
 const text=[a.name,brief(a),g.pages?.[0]?.body?.slice(0,1200),'〔'+id+'〕'].filter(Boolean).join('　')
 if(studio?.step===4)Paper.insert(text)
}
async function askStudio(){
 let question=get('askText'),sel=Paper.selection(),el=$('suggestion')
 if(!question)return toast('请填写要求')
 el.innerHTML='<div class="loading">整理建议</div>'
 const r=await api('run',{mode:'问答',name:studio.title,question,query:sel.slice(0,100)||question,bid:sel||studio.d.out.slice(0,5000),tender:studio.d.tender,project,pins:studio.d.pins,cfg,useAI:!!cfg.model})
 el.innerHTML=area('建议稿','suggestedText',r.text.replace(/^## 模型分析\s*/,'').split('## 检索参考目录')[0],'',12)+btn('替换选段或插入光标处',"Paper.insert(get('suggestedText'))",'pencil','btn compact')
}
function reviewSplit(){Trace.review()}

const fillFields={
 q:[['名称','name'],['资质等级','level'],['发证机关','issuer'],['有效期','expiry_date']],
 c:[['姓名','owner'],['证书名称','name'],['专业','major'],['有效期','expiry_date']],
 s:[['人员姓名','name'],['岗位','position'],['证书线索','certs']],
 p:[['项目名称','name'],['工程类型','project_type'],['合同金额','contract_amount'],['结束日期','end_date']],
 a:[['荣誉','name'],['等级','award_level'],['日期','award_date']]
}
let batch=new Map(),batchRows=[]
function startBatch(){
 const k=studio.materialType
 if(!fillFields[k])return
 batch=new Map()
 popup('批量填表 · '+mats[k],`<p class="hint">从台账选择材料，在光标处插入可编辑的汇总表。缺少的字段会标记为待核实，请在提交前逐条核对原件。</p>
 <form class="row" onsubmit="event.preventDefault();batchList(0)"><input id="batchQ" placeholder="输入关键词" value="${e(get('asideQ'))}"><button class="btn">查询</button></form><div id="batchList"></div><h3 id="batchCount">已选择 0 项</h3><div id="batchPreview"></div>`,btn('取消','modal.close()')+btn('插入汇总表','applyBatch()','file-spreadsheet','primary'))
 batchList(0)
}
async function batchList(offset){
 let el=$('batchList'),seq=++materialRequest
 const list=await materialList(studio.materialType,get('batchQ'),offset)
 if(seq!==materialRequest)return
 batchRows=list.items
 el.innerHTML='<div class="evidence">'+list.items.map((x,i)=>`<label class="row"><input type="checkbox" ${batch.has(x.id)?'checked':''} onchange="batchChange(${i},this)"><span>${e(x.name)}　<small>${e(brief(x))}</small></span></label>`).join('')+'</div>'+(offset?link('上一页','batchList('+(offset-30)+')'):'')+(list.more?link('下一页','batchList('+(offset+30)+')'):'')
}
function batchData(){
 const cols=fillFields[studio.materialType]
 return [['序号',...cols.map(x=>x[0]),'编号'],...Array.from(batch.values()).map((x,i)=>[String(i+1),...cols.map(([label,k])=>{
 const v=x[k]??x.fields?.[k]
 return (Array.isArray(v)?v.join('、'):v===0?'0':String(v??''))||'待核实'
 }),x.id])]
}
function batchChange(i,input){
 const x=batchRows[i]
 if(input.checked)batch.set(x.id,x);else batch.delete(x.id)
 $('batchCount').innerText='已选择 '+batch.size+' 项'
 const [head,...rows]=batchData()
 $('batchPreview').innerHTML=table(head,rows.map(r=>'<tr>'+r.map(v=>'<td>'+e(v)+'</td>').join('')+'</tr>').join(''))
}
function applyBatch(){
 if(!batch.size)return toast('请先选择材料')
 if(batch.size>60)return toast('单表最多 60 项，请分批插入')
 modal.close()
 Paper.insertTable(batchData())
}


const commercial=()=>studio?.mode==='商务标'
let selectedChapter=0,formUndo=[],formRedo=[]
function chineseNumber(n){
 const digits='〇一二三四五六七八九'
 if(n<10)return digits[n]
 if(n>=100)return String(n)
 return (n>=20?digits[Math.floor(n/10)]:'')+'十'+(n%10?digits[n%10]:'')
}
function numbered(){
 const nums=[0,0,0]
 return studio.d.chapters.map(x=>{
  const j=x.level-1
  nums[j]++;nums.fill(0,j+1)
  x.number=x.fixedNumber??(j===0?chineseNumber(nums[j])+'、':j===1?'（'+chineseNumber(nums[j])+'）':nums[j]+'. ')
  return x
 })
}
function businessTree(){Chapters.draw()}
function rememberForm(){
 formUndo.push(structuredClone(studio.d.chapters));if(formUndo.length>12)formUndo.shift()
 formRedo=[];markDirty()
}
function undoChapter(redo=false){
 const from=redo?formRedo:formUndo,to=redo?formUndo:formRedo
 if(!from.length)return
 to.push(studio.d.chapters);studio.d.chapters=from.pop();markDirty();businessTree()
}
function editForm(i,newEntry=false,level=1){
 const x=newEntry?{title:'',body:'',level}:studio.d.chapters[i]
 popup(newEntry?'新增章节':'修改章节与投标格式',field('章节名称','formTitle',x.title)+`<label>目录级别</label><select id="formLevel">${[1,2,3].map(n=>`<option value="${n}" ${n===x.level?'selected':''}>${n} 级</option>`).join('')}</select>`+area(commercial()?'投标格式 · 表格用竖线分列':'编写要求','formBody',commercial()?x.body:x.hint,commercial()?'粘贴本章要求的格式或表格':'说明本章的范围和响应重点',commercial()?10:5),btn('取消','modal.close()')+btn('保存','commitForm('+i+','+newEntry+')','','primary'))
}
function appendForm(child){
 const a=studio.d.chapters,n=selectedChapter,l=a[n]?.level||1
 let j=n+1
 if(child&&a.length&&l>=3)return toast('当前目录最多三级')
 while(a[j]&&a[j].level>l)j++
 editForm(Math.min(j,a.length),true,a.length&&child?Math.min(l+1,3):l)
}
function commitForm(i,newEntry){
 const title=get('formTitle').trim()
 if(!title)return toast('请填写章节名称')
 const a=studio.d.chapters,l=+get('formLevel')
 if(l>1+(a[i-1]?.level||0))return $('modalmsg').textContent='上方缺少父目录，不能跳级'
 const old=a[i]?.level,delta=l-old
 let end=i+1
 if(!newEntry)while(a[end]?.level>old)end++
 if(!newEntry&&a.slice(i+1,end).some(v=>v.level+delta>3))return $('modalmsg').textContent='子目录将超过三级'
 rememberForm()
 if(newEntry)a.splice(i,0,{ids:[]})
 else for(let j=i+1;j<end;j++)a[j].level+=delta
 Object.assign(a[i],{title,[commercial()?'body':'hint']:get('formBody'),level:l})
 modal.close();selectedChapter=i;businessTree()
}
function deleteForm(){
 const a=studio.d.chapters,i=selectedChapter
 if(!a[i])return
 let end=i+1
 while(a[end]?.level>a[i].level)end++
 if(!confirm('移除「'+a[i].title+'」及下属目录，共 '+(end-i)+' 节？'))return
 rememberForm();a.splice(i,end-i);businessTree()
}
