const $=id=>document.getElementById(id),main=$('main'),modal=$('dialog')
const e=x=>String(x??'').replace(/[&<>"']/g,v=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[v]))
const I=n=>`<svg aria-hidden="true" class="ic"><use href="#i-${n}"/></svg>`
const box=(n,i=0)=>`<span class="ico" style="--c:${colors[i%colors.length]}">${I(n)}</span>`
const colors=['#2767ef','#0eaa96','#8258e5','#ef9443','#569bdc','#dd688e']
const fmt=x=>Number(x).toLocaleString('zh-CN'),get=k=>$(k)?.value||'',opts=(xs,v)=>xs.map(x=>`<option ${v===x?'selected':''}>${e(x)}</option>`).join('')
const btn=(t,fn,icon='',cl='btn')=>`<button type="button" class="${cl}" onclick="${e(fn)}">${icon?I(icon):''}${e(t)}</button>`
const link=(t,f)=>btn(t,f,'','link compact'),str=x=>JSON.stringify(x)
const tag=(t,cl='')=>`<span class="tag ${cl}">${e(t)}</span>`
const empty=t=>`<div class="empty">${I('folder-open')}${e(t)}</div>`
const head=(t,d,b='')=>`<div class="between head"><div><h1>${e(t)}</h1><p>${e(d)}</p></div>${b}</div>`
const field=(label,id,value='',ph='',type='text')=>`<label for="${id}">${e(label)}</label><input id="${id}" type="${type}" value="${e(value)}" placeholder="${e(ph)}">`
const area=(label,id,value='',ph='',rows=5)=>`<label for="${id}">${e(label)}</label><textarea rows="${rows}" id="${id}" placeholder="${e(ph)}">${e(value)}</textarea>`
const sessionDrafts=new Map()
const nav=[['工作台','layout-dashboard'],['项目管理','folder-kanban'],['智能体中心','bot'],['企业经营','chart-column-big'],['投标编制'],['投标机会','flag'],['招标解析','file-search'],['技术方案','file-pen-line'],['商务标','briefcase-business'],['人员推荐','users-round'],['报价测算','calculator'],['审核与监理'],['标书审核','shield-check'],['文件查重','files'],['监理工作台','hard-hat'],['企业资源'],['知识管家','library-big'],['企业知识库','book-marked'],['人员与业绩','users-round'],['知识图谱','network'],['成果档案','folder-open']]
const tools=[['招标解析','提取条款与评分点','file-search'],['技术方案','编排目录与正文','file-pen-line'],['商务标','选配人员和证明','briefcase-business'],['标书审核','核对响应与风险','shield-check']]
let recordRev=0,projectRev=0,taskRev=0
let S,page='工作台',project=Number(localStorage.klproject||0),pinMap=JSON.parse(localStorage.klpins||'{}'),cfg={},timer,serial=0,activeDoc={},wizard={},customRole='',recordId=0
function modelConfigured(){
 const saved=S?.localModel
 return !!(saved?.url&&saved.model&&(saved.hasKey||saved.hasPool))
}
function pins(){return pinMap[project]||[]}
function active(){return S.records.find(a=>a.id===project)}
function toast(t){clearTimeout(timer);if(modal.open){let b=$('modalmsg');if(b)b.innerText=t;return}$('toast').innerText=t;timer=setTimeout(()=>$('toast').innerText='',3200)}
function popup(title,html,buttons=''){modal.innerHTML=`<div class="between"><h2>${e(title)}</h2>${btn('','modal.close()','x','')}</div><div class="drawer">${html}</div><div id="modalmsg" class="link"></div>${buttons?'<div class="foot">'+buttons+'</div>':''}`;if(!modal.open)modal.showModal()}
function mobile(yes){document.body.classList.toggle('open',yes)}
// The host owns persistence and all service access. No prototype HTTP client.
async function api(route,p={},binary=false,role){
 return window.desktopDesk.call(route,p,{project,page,role,company:studio?.d.company,studio:studio?.project||project})
}
window.addEventListener('unhandledrejection',ev=>{toast(ev.reason?.message||'操作失败');$('busy').hidden=true})
async function refresh(){S=await api('state');if(project&&!active())project=0}
function go(n,opts={}){
 if(!Trace.canLeave())return
 if(studio&&!leaveStudio())return
 if(activeRun!==null){$('busy').hidden=true;activeRun=null}
 if(typeof Original!=='undefined')Original.close()
 const hash=opts.doc?.id?'#doc-'+opts.doc.id+(opts.preview?'-'+opts.preview:''):studioHash(n)
 if(location.hash!==hash)history.replaceState(null,'',location.pathname+location.search+hash)
 if(page==='人员推荐'&&$('staffTender'))keepStaff()
 if($('out')&&$('dn')&&page===main.dataset.mode&&Number(main.dataset.project)===project){
   sessionDrafts.set(project+'|'+page,{id:recordId,rev:recordRev,name:get('dn'),data:{...collect(),out:get('out'),result:activeDoc}})
 }
 if(!opts.doc&&!opts.role&&sessionDrafts.has(project+'|'+n))opts.doc=sessionDrafts.get(project+'|'+n)
 main.dataset.mode='';main.dataset.project=''
 if(modal.open)modal.close()
 page=n;serial++;mobile(false);shell();window.scrollTo(0,0);document.title=n+' · 昆仑智投本地版 · 编审工作台'
 const fn={'工作台':home,'人员推荐':staffApp,'项目管理':projects,'系统设置':settings,'知识管家':knowledge,'企业知识库':resources,'企业经营':operations,'人员与业绩':()=>browse(opts.kind||'s'),'智能体中心':agents,'监理工作台':supervise,'知识图谱':graph,'成果档案':archives}[n]
 if(['商务标编写','技术标编写'].includes(n))bidList()
 else if(['商务标','技术方案'].includes(n))return startStudio(n,opts.doc,opts.role,opts.preview)
 else if(['资信库','知识库'].includes(n))libraryTable()
 else if(fn)fn(opts);else editor(n,opts)
}
function home(){
 const c=S.counts,hr=new Date().getHours()
 const greeting=hr<6?'你好':hr<12?'上午好':hr<14?'中午好':hr<18?'下午好':'晚上好'
 const stats=[['文件总量',c.file_inventory,'files',"go('知识管家')"],['企业人员',c.staff,'users-round',"browse('s')"],['人员证书',c.staff_certificate,'badge-check',"browse('c')"],['项目业绩',c.project_performance,'building-2',"browse('p')"]]
 let dist=c.categories.slice(0,4);dist.push(['其余分类',c.file_inventory-dist.reduce((s,a)=>s+a[1],0)])
 main.innerHTML=`<div class="hero"><h1>${greeting}，欢迎使用昆仑智投</h1><p>检索企业知识，核对投标要求，编制工程文件</p>
 <form class="omni" onsubmit="event.preventDefault();go('知识管家',{q:get('query')})">${I('sparkles')}<input id="query" aria-label="全库检索" autocomplete="off" placeholder="搜索项目、人员、证书或工程资料…"><button class="primary">${I('search')} 检索</button></form>
 <div class="suggest"><span>试试搜索</span>${['监理规划','注册监理工程师','安全专项方案','业绩证明'].map(x=>btn(x,"go('知识管家',{q:"+str(x)+"})",'','')).join('')}</div></div>
 <div class="between blockHead"><h2>常用工具</h2>${link('全部智能体  →',"go('智能体中心')")}</div><div class="tools">${tools.map(([n,d,i],j)=>`<button class="tool" onclick="go('${n}')">${box(i,j)}<div><b>${n}</b><small>${d}</small></div>${I('chevron-right')}</button>`).join('')}</div>
 <div class="between blockHead"><h2>企业知识资产</h2><small>只读快照 · ${S.date}</small></div>
 <div class="stats">${stats.map(([n,k,i,f],j)=>`<button class="stat" onclick="${e(f)}">${box(i,[0,2,3,1][j])}<div><small>${n}</small><b>${fmt(k)}</b></div></button>`).join('')}</div>
 <div class="split"><section><div class="between"><h2>知识库精选入口</h2>${link('浏览资料  →',"go('知识管家')")}</div>${[['技术资料','book-open',0],['合同范本','scroll-text',1],['公司资质','badge-check',2],['商务资料','briefcase-business',3]].map(([n,i,j])=>`<button class="line" onclick="go('知识管家',{cat:'${n}'})"><div class="file">${box(i,j)}<b>${n}</b></div><small>${fmt(c.categories.find(x=>x[0]===n)?.[1]||0)} 份</small>${I('chevron-right')}</button>`).join('')}</section>
 <section><div class="between"><h2>资料分布</h2>${tag('文件分类','grey')}</div><div class="distributionBar">${dist.map(([n,k],i)=>`<div style="background:${colors[i]};flex:${k}"></div>`).join('')}</div>${dist.map(([n,k],i)=>`<button class="legend" onclick="go('知识管家',{cat:'${i==4?'':n}'})"><i style="background:${colors[i]}"></i>${n}<b>${fmt(k)}</b><span>${(c.file_inventory?k*100/c.file_inventory:0).toFixed(1)}%</span></button>`).join('')}</section></div>`
}
function searchForm(f,v,ph='输入关键词检索'){
 return `<form class="row" onsubmit="event.preventDefault();${e(f)}"><input id="query" value="${e(v)}" placeholder="${ph}"><button class="primary">${I('search')} 搜索</button></form>`
}
function knowledge({q='',cat=''}={}){
 main.innerHTML=head('知识管家','文件名、正文、OCR 与向量联合检索，打开结果可查看出处。',btn('知识问答',"go('问答')",'sparkles','primary'))+`<div class="box">${searchForm("lookup(0)",q)}<div class="actions" style="margin-top:12px"><select style="width:175px" id="cat" onchange="lookup(0)">${opts(['全部分类',...S.counts.categories.map(a=>a[0])],cat)}</select>${tag(S.es?'Elasticsearch 已连接':'本地全文检索','mint')}${tag(S.vectors?'向量检索':'向量构建中')}${link('工标查询',"go('工标查询')")}${link('模板库',"browse('t')")}</div></div><section id="results"></section>`;lookup(0)
}
function brief(a){return [a.owner,...(a.certs||[]),...Object.entries(a.fields||{}).filter(([k,v])=>!['source_file_id','verified','content_template','size','page_count','parsed_status'].includes(k)&&v).map(x=>String(x[1]))].join(' · ')}
function row(a){
 return `<div class="result"><div class="between"><div class="grow">${tag(a.kind)} ${btn(a.name,'detail('+str(a.id)+')','','name')}</div>${btn(pins().includes(a.id)?'已选':'选用','pin('+str(a.id)+',this)','',pins().includes(a.id)?'compact on':'compact btn')}</div>${a.snippet?'<p>'+e(a.snippet)+(a.path?'<details><summary>证据关系</summary><div class="pre">'+e(a.path)+'</div></details>':'')+'</p>':''}<small>${e([a.id,a.method,brief(a),a.page?'记录页 '+a.page:'',a.fields?.verified===0?'待核验':''].filter(Boolean).join(' · '))}</small></div>`
}
let libtype='s'
async function lookup(offset=0){
 let el=$('results'), q=get('query').trim(), cat=get('cat'),id=++serial
 if(cat==='全部分类')cat=''
 el.innerHTML='<div class="loading">正在检索</div>'
 let isKB=page==='知识管家',res=isKB&&q?{items:await api('search',{q,cat,project})}:await api('browse',{q,cat,type:isKB?'f':libtype,offset})
 if(id!==serial)return
 el.innerHTML=`<div class="between"><h2>${e(q?'检索结果':cat||'资料列表')}</h2><small>${isKB&&q?'相关度排序 · 最多 30 条':'第 '+(1+offset/30)+' 页'}</small></div>`+(res.items.map(row).join('')||empty('没有找到匹配记录，请缩短关键词或切换分类'))+`<div class="actions">${offset?link('上一页','lookup('+(offset-30)+')'):''}${res.more?link('下一页','lookup('+(offset+30)+')'):''}</div>`
}
function browse(k){
 if(page!=='人员与业绩')return go('人员与业绩',{kind:k})
 history.replaceState(null,'','#people-'+k)
 modal.close();libtype=k;page='人员与业绩';shell();window.scrollTo(0,0)
 main.innerHTML=head('人员与业绩','根据档案和证明来源选材。证书状态、期限和项目金额请按原件复核。',btn('已选 '+pins().length+' 项','chosen()','clipboard-list')+btn('维护台账','DeskTools.registry()','file-pen-line'))+`<div class="tabs">${Object.entries({s:'企业人员',c:'人员证书',p:'项目业绩',q:'企业资质',a:'获奖荣誉',e:'企业档案',t:'标书模板'}).map(([id,t])=>btn(t,"browse('"+id+"')",'',id===k?'on':'')).join('')}</div><div class="box">${searchForm('lookup(0)','',k==='c'?'输入姓名、专业或证书名称':'按名称搜索')}</div><section id="results"></section>`
 main.querySelector('.head .btn').id='pinTotal';lookup()
}
function pin(id,el){
 let set=new Set(pins());if(!set.has(id)&&set.size>=25)return toast("单次最多选用 25 份材料");if(set.has(id))set.delete(id);else set.add(id)
 pinMap[project]=[...set];localStorage.klpins=JSON.stringify(pinMap)
 if(el){el.innerText=set.has(id)?'已选':'选用';el.classList.toggle('on',set.has(id))}
 if($('picked'))$('picked').innerText='已选 '+pins().length+' 项'
 if($('pinTotal'))$('pinTotal').lastChild.textContent='已选 '+pins().length+' 项'
 toast((active()?.name||'默认工作区')+' · 已选 '+set.size+' 项')
}
async function chosen(){
 const all=await Promise.all(pins().map(id=>api('detail',{id})))
 popup('项目选材',all.map(g=>row(g.nodes[0])).join('')||empty('尚未选材，前往资料库添加'),btn('前往选材',"browse('s')")+btn('编制商务标',"go('商务标')",'','primary'))
}


const names={position:'岗位',major:'专业',level:'等级',expiry_date:'到期日期',issuer:'发证机构',project_type:'项目类型',category:'类别',start_date:'开始日期',end_date:'结束日期',contract_amount:'合同金额',role:'角色',award_level:'奖励等级',award_date:'获奖日期',section_code:'章节编号',content_template:'模板内容',ext:'格式',page_count:'页数',parsed_status:'解析状态',size:'字节数',source_file_id:'来源编号'}
async function download(route,p,name){
 let u=URL.createObjectURL(await api(route,p,true)),a=document.createElement('a');a.href=u;a.download=name.replace(/[\\/:*?"<>|]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(u),6000)
}
function detail(id){
 return /^[fu]/.test(id)?Original.open(id):recordInfo(id)
}
async function recordInfo(id,loaded){
 let g=loaded||await api('detail',{id}),a=g.nodes[0];if(!a)return toast('未找到原始记录')
 let info=Object.entries(a.fields).filter(([k,v])=>names[k]).map(([k,v])=>`<div><small>${names[k]}</small>　${e(v??'未记录')}</div>`).join('')
 popup('资料详情 · '+id,`<h3 style="margin:12px 0;overflow-wrap:anywhere">${e(a.name)}</h3>${a.fields.verified===0?tag('待核验','gold'):''}<div class="hint pre">${info||e(a.kind)}</div>${g.pages?.length?'<h3>正文摘录</h3><div class="pre">'+e(g.pages.map(x=>'〔记录页 '+x.page+'〕\n'+x.body).join('\n\n'))+'</div>':id.startsWith('f')?'<p>仅有文件信息，未找到可读正文。</p>':''}<h3 style="margin-top:14px">关联记录</h3>${g.nodes.slice(1).map(x=>btn((x.id.startsWith('f')?'查看原件 · ':x.kind+' · ')+x.name,'detail('+str(x.id)+')','chevron-right','line')).join('')||'<small>暂无关联</small>'}`,(id.startsWith('f')||g.source||a.fields.source_file_id?btn('查看原件','Original.open('+str(id)+')','file-text'):'')+(g.local?btn('下载原件','download("source",{id:'+Number(id.slice(1))+'},'+str(a.name)+')','download'):'')+btn('查看关系','showGraph('+str(id)+')','network')+btn(pins().includes(id)?'取消选用':'项目选用','pin('+str(id)+',this)','plus','primary'))
}
function graph(){
 main.innerHTML=head('知识图谱','沿人员、证书、企业、业绩及证明文件查看两层关系。')+`<div class="box">${searchForm("graphSearch()", '', '输入人员、证书、项目名称或资料编号')}</div><section id="results">${empty('搜索并选择关系起点，或从资料详情中查看关系')}</section>`
}
async function graphSearch(){
 let q=get('query').trim();if(/^[uespcqfat]\d+$/.test(q))return showGraph(q)
 if(!q)return toast('请输入需要查询的名称或资料编号')
 const target=$('results')
 const rows=await api('search',{q,project})
 if(!target.isConnected||q!==get('query').trim())return
 target.innerHTML=rows.map(a=>btn(a.kind+' · '+a.name,'showGraph('+str(a.id)+')','network','line')).join('')||empty('没有匹配结果')
}
async function showGraph(id){
 go('知识图谱');if(page!=='知识图谱')return;$('query').value=id;let g=await api('detail',{id})
 if(page!=='知识图谱'||!$('results')||get('query')!==id)return
 if(!g.nodes.length)return $('results').innerHTML=empty('记录不存在')
 let map=Object.fromEntries(g.nodes.map(a=>[a.id,a]))
 if(!map[id])return $('results').innerHTML=empty('找不到这条记录')
 let ht=`<div class="between"><h2>${e(map[id].name)}</h2>${link('原始记录','detail('+str(id)+')')}</div><div class="hint">选中节点可继续展开。关系来自资料库原始字段，缺失关系不自动推定。</div>`
 $('results').innerHTML=ht+diagram(g)+(g.edges.map(([u,r,v])=>`<div class="line">${btn(map[u].kind+' · '+map[u].name,'showGraph('+str(u)+')','','grow')}${tag(r+' →','mint')}${btn(map[v].kind+' · '+map[v].name,'showGraph('+str(v)+')','','grow')}${btn('','detail('+str(v)+')','arrow-up-right','')}</div>`).join('')||empty('暂无关联'))
}
function chooseProject(){
 popup('切换工作项目',btn('默认工作区','selectProject(0)','folder-open','line')+S.records.filter(r=>r.kind==='project').map(r=>btn(r.name,'selectProject('+r.id+')','folder-kanban','line')).join(''),btn('本地工具','localTools()','settings','btn')+btn('新建项目','newProject()','plus','primary'))
}
async function selectProject(id){
 if(!Trace.canLeave())return
 if(main.dataset.mode===page&&$('dn')&&$('out')){
  sessionDrafts.set(project+'|'+page,{id:recordId,rev:recordRev,name:get('dn'),data:{...collect(),out:get('out'),result:activeDoc}})
  main.dataset.mode=''
 }
 await api('activate',{id});project=id;localStorage.klproject=id;go('项目管理')
}
async function newProject(id=0){
 const r=id?await api('read',{id}):{data:{}}
 projectRev=r.rev||0;popup(id?'编辑项目':'新建项目',field('项目名称','pn',r.name,'输入工程或标段名称')+field('截止日期','pd',r.data.deadline,'','date')+`<label>阶段</label><select id="ps">${opts(['跟进','编制','审核','已投标','已归档'],r.data.status)}</select>`+area('项目事实与编制要求','pf',r.data.facts,'区域、范围、计划工期、招标人等')+fileArea('项目招标依据','pt',r.data.tender||''),btn('保存并进入','saveProject('+id+')','save','primary'))
 $('pt').dataset.forProject=id
 bindFile('pt',fileInfo(r.data,'tender'))
}
async function saveProject(id){
 if($('ptfile').disabled)return toast('请等文件解析完成再保存')
 let res=await api('save',{id,rev:projectRev,kind:'project',name:get('pn'),data:{status:get('ps'),deadline:get('pd'),facts:get('pf'),tender:get('pt'),...sourceInfo('pt')}})
 await refresh();selectProject(res.id)
}
async function projects(){
 await refresh();if(page!=='项目管理')return;
 const list=S.records.filter(x=>x.kind==='project')
 main.innerHTML=head('项目管理','在项目卡片点「邀请与协作」，让同事一起编写、分派任务和审阅。',btn('新建项目','newProject()','plus','primary'))+`<div class="grid">${list.map(a=>`<div class="box">${tag(a.status)} ${a.shared?tag('协作中 · '+a.shared+' 份有效邀请','mint'):''}<h3>${e(a.name)}</h3><small>截止日期　${e(a.deadline||'未设置')}</small><div class="actions">${a.id===project?tag('当前项目','mint'):btn('进入','selectProject('+a.id+')') }${link('编辑','newProject('+a.id+')')+link('历史','showHistory('+a.id+')')+btn('邀请与协作','teamOpen('+a.id+')','users-round','btn compact')}</div></div>`).join('')}</div>`+(!list.length?'<div class="box">'+empty('尚未创建项目。新建后，编制和审核会自动带入项目依据。')+'</div>':'')+`<section><div class="between"><h2>${e(active()?.name||'默认工作区')}</h2>${link('项目选材（'+pins().length+'）','chosen()')}</div><div class="actions" style="margin:18px 0">${tools.map(([n,d,i])=>btn(n,'go('+str(n)+')',i)).join('')}${btn('任务跟踪','task()','plus')+(project?btn('项目协作','teamOpen(project)','users-round','primary'):'')}</div>${recordRows(S.records.filter(r=>['task','doc'].includes(r.kind)&&r.project===project))}</section>`
}
async function task(id=0){
 let r=id?await api('read',{id}):{data:{}}
 taskRev=r.rev||0;popup('项目任务',field('任务','tn',r.name)+field('负责人','to',r.data.owner)+field('到期日期','td',r.data.deadline,'','date')+`<label>处理状态</label><select id="ts">${opts(['待处理','进行中','已完成'],r.data.status)}</select>`,btn('保存','saveTask('+id+')','save','primary'))
}
async function saveTask(id){
 await api('save',{id,rev:taskRev,kind:'task',project,name:get('tn'),data:{status:get('ts'),owner:get('to'),deadline:get('td')}});modal.close();await refresh();projects()
}
function recordRows(rows){
 return rows.map(a=>`<button class="line" onclick="${a.kind==='task'?'task':'openDoc'}(${a.id})">${box(a.kind==='task'?'clipboard-list':'file-text',a.kind==='task'?1:0)}<span class="grow ellipsis">${e(a.name)}</span>${tag(a.mode||a.status)}<small class="desktop">${e(a.deadline||a.stamp)}</small>${I('chevron-right')}</button>`).join('')||empty('暂无记录')
}
async function archives(){
 await refresh();if(page!=='成果档案')return;
 main.innerHTML=head('成果档案','已保存的文档、历史版本与审核结果。')+`<div class="box"><input placeholder="搜索名称或类型" oninput="filterArchive(this.value)"><div id="records"></div></div>`;filterArchive('')
}
function filterArchive(q){$('records').innerHTML=recordRows(S.records.filter(x=>x.kind==='doc'&&(x.name+x.mode).includes(q)))}
async function openDoc(id,version=0,preview=''){
 const a=await api('read',{id,version});project=a.project;localStorage.klproject=project;if(a.data.mode==='人员配置表'){teamOpen(project,id);return}return go(a.data.mode||'办公写作',{doc:a,preview})
}
function supervise(){
 main.innerHTML=head('监理工作台','从项目事实、专业要求和选用资料出发，分章编制或对照原文审查。')+cards(['监理规划','监理规划审核','监理细则','监理细则审核','方案审查','工标查询'])
}
function cards(xs){return '<div class="grid">'+xs.map((n,i)=>`<div class="box">${box(['file-pen-line','shield-check','scroll-text','book-open-check'][i%4],i)}<h3>${n}</h3><p class="muted">${e(S.agents[n])}</p>${btn('进入工作区','go('+str(n)+')','arrow-up-right','link')}</div>`).join('')+'</div>'}
function agents(){
 main.innerHTML=head('智能体中心','选择业务流程，可设置专属角色与工作要求。',btn('配置智能体','configAgent()','plus','primary'))+`<div class="actions">${S.records.filter(r=>r.kind==='agent').map(a=>btn(a.name,'loadAgent('+a.id+')','bot')).join('')}</div><br>`+cards(Object.keys(S.agents))
}
function configAgent(){popup('配置智能体',field('名称','an')+`<label>基础流程</label><select id="am">${opts(Object.keys(S.agents))}</select>`+area('工作要求（连接模型后生效）','ar'),btn('保存','saveAgent()','save','primary'))}
async function saveAgent(){await api('save',{name:get('an'),kind:'agent',data:{mode:get('am'),role:get('ar')}});modal.close();await refresh();agents()}
async function loadAgent(id){let a=await api('read',{id});go(a.data.mode,{role:a.data.role})}
function settings(){
 let c=S.counts
 main.innerHTML=head('系统设置','模型配置与本地知识服务。','<div class="actions">'+link('高级设置',"desktopDesk.open('系统设置')")+btn('刷新状态','refresh().then(settings)','refresh-cw')+'</div>')+`<div class="fields"><div class="box"><h2>模型服务</h2><div class="hint">默认使用本地规则和资料检索。启用模型后会向所选服务发送任务文本和检索片段。应用后保存到本机，服务地址变更时需重新填写密钥。</div>${S.localModel?.provider?'<div class="actions">'+tag('DeepSeek · 本机已配置','mint')+link('使用 Flash','chooseDeepSeek(false)')+link('使用 Pro','chooseDeepSeek(true)')+'</div>':''}<select aria-label="已保存模型" onchange="applyProfile(this.value)"><option value="">选择已保存的模型</option>${profiles.map((x,i)=>'<option value="'+i+'">'+e(x.model)+'</option>').join('')}</select>${field('服务地址（兼容 OpenAI）','url',cfg.url,'https://…/v1')}${field('模型名称','model',cfg.model,'填写模型标识') }${field('API 密钥','key',cfg.key,S.localModel.hasKey&&cfg.url===S.localModel.url?'已配置，留空保留原密钥':'本地模型可留空','password')}<br><br><div class="actions">${btn('应用设置','applyDesktopConfig()','save','primary')}${btn('测试连接','testCfg()')+link('记住地址与模型名','storeProfile()')}</div></div><div class="box"><h2>知识服务</h2>${[['数据源',S.source],['刷新时间',S.date],['Elasticsearch',S.es?'已连接':'未启用'],['本地向量',S.vectors?'已配置 · BGE 中文':'未配置'],['正文入库文件',fmt(c.full)],['正文及 OCR 片段',fmt(c.parts)],['知识图谱关系',fmt(c.edges)]].map(([k,v])=>`<div class="between line"><span>${k}</span><b>${v}</b></div>`).join('')}<p class="hint">${S.stale?'源库已有更新，重启服务将重新生成快照。':'文件清单包括仅有文件名的记录。项目和文档版本分开存储。'}</p></div></div>`
 void serviceStatus()
}
async function serviceStatus(){
 const box=$('main').querySelector('.fields .box:last-child')
 if(!box)return
 const rows=box.querySelectorAll('.between.line')
 const update=(i,label,value)=>{
  rows[i].firstElementChild.textContent=label
  rows[i].lastElementChild.textContent=value
 }
 update(0,'企业知识库','正在检查…')
 update(2,'原件索引','正在检查…')
 update(3,'本地向量',S.vectors?'可调用 · BGE 中文':'未配置')
 update(4,'正文入库文件','—')
 update(5,'OCR 完成文件','—')
 update(6,'原件清单','—')
 box.querySelector('.hint').textContent='企业知识库独立运行。原件清单与 OCR 统计由本地原件索引提供。'
 const result=await api('service-status')
 if(!box.isConnected)return
 update(0,'企业知识库',result.resources==null?'未连接':'已连接 · '+result.resources+(result.resources===40?'+':'')+' 条可见资料')
 update(2,'原件索引',result.index?'已连接':'未连接')
 for(const [i,name,field] of [[4,'正文入库文件','documents_parsed'],[5,'OCR 完成文件','ocr_done'],[6,'原件清单','files']]){
  if(result.stats?.[field]!=null)update(i,name,fmt(result.stats[field]))
 }
}
function chooseDeepSeek(pro){
 cfg={...S.localModel,model:pro?'deepseek-v4-pro':'deepseek-flash'}
 settings()
}
function setCfg(){
 cfg={url:get('url').trim().replace(/\/+$/,''),model:get('model').trim(),key:get('key').trim()}
 if(!cfg.key&&cfg.url===S.localModel?.url&&['deepseek-flash','deepseek-v4-pro'].includes(cfg.model))cfg.provider='deepseek'

}
async function applyDesktopConfig(){
  setCfg();await api('config/save',{cfg});await refresh();cfg={...S.localModel};settings();toast('已保存本机模型配置')
}
async function testCfg(){setCfg();toast(await api('model',{cfg}))}


function fileArea(label,id,v=''){
 return `<div class="between"><label for="${id}">${label}</label><div class="row"><button class="link compact" onclick="savedInputs('${id}')">成果档案</button><button class="link compact" onclick="$('${id}file').click()">${I('paperclip')}导入文件</button></div></div><input hidden type=file id="${id}file" accept=".pdf,.doc,.docx,.wps,.xls,.xlsx,.txt,.md,.csv,.pptx,.jpg,.jpeg,.png,.webp,.bmp" onchange="uploadFile(this,'${id}')"><small id="${id}status"></small><button type="button" class="link compact" id="${id}Original" hidden>查看原件</button><textarea rows="5" id="${id}" placeholder="粘贴文字或导入 PDF、Word、Excel、图片…">${e(v)}</textarea>`
}
function fileInfo(data,key){
 return data[key+'Version']?{version:data[key+'Version'],name:data[key+'Name']}:data.files?.[key]||{}
}
function bindFile(id,info={}){
 const target=$(id),button=$(id+'Original')
 if(!target||!button)return
 target.fileInfo=info;target.importFailed=false
 button.hidden=!(info.name&&info.version)
 button.onclick=()=>Original.file(info.name,info.version,target.value)
 if(!button.hidden)$(id+'status').textContent=info.name
 target.oninput=()=>{
  if(target.fileInfo?.version||target.fileInfo?.sourceDoc)$(id+'status').textContent='文字已修改，重新导入可关联原件'
  if(target.importFailed){target.importFailed=false;$(id+'status').textContent='已改用手动输入的文字'}
  target.fileInfo={};button.hidden=true
  if(id==='tender'&&page==='标书审核'&&wizard.bid?.appendix)wizard.bid={...wizard.bid,appendix:undefined}
  if(['bid','tender','other'].includes(id))delete wizard[id]
 }
}
function sourceInfo(id='tender'){
 const file=$(id)?.fileInfo
 return file?.version?{tenderVersion:file.version,tenderName:file.name}:{}
}
async function uploadFile(el,id){
 let file=el.files[0];if(!file)return
 const status=$(id+'status'),target=$(id)
 const previous=target.value
 status.innerText='正在解析 '+file.name+' …';el.disabled=true
 try{
 const r=await api(id==='raw'?'knowledge-import':'parse-original',file,false,page==='标书审核'&&['tender','bid'].includes(id)?id:undefined)
 if(page==='标书审核'&&r.originalVersion&&/\.(docx?|xlsx?)$/i.test(file.name)){
  try{
   const result=await api('source/pages',{version:r.originalVersion,name:file.name})
   if(result.text.replace(/【第\d+页】/g,'').trim())r.text=result.text
  }catch{r.notes.push('未能读取排版页码，请按原句核实。')}
 }
 if(target!==$(id))return
 if(target.value!==previous){status.innerText='解析期间内容已更改，已保留正在编辑的文字';return}
 target.value=r.text
 invalidateReport()
 const info={pics:r.pics,meta:r.meta,name:file.name,version:r.originalVersion}
 if(['bid','tender','other'].includes(id))wizard[id]=info
 if(id==='staffTender'){staleStaff();plan.tender=r.text;if(plan.roles.length)toast('招标原文已替换，请重新提取或核对现有条件')}
 if(id==='raw'&&!get('rn'))$('rn').value=file.name
 if(id==='supp'&&!get('suppName'))$('suppName').value=file.name
 bindFile(id,info)
 status.innerText=file.name+' · '+fmt(r.text.length)+' 字 '+r.notes.join(' ')
 }catch(err){
  if(target!==$(id)||target.value!==previous)return
  target.importFailed=true
  invalidateReport()
  status.innerText=err.message+(previous?' 已保留原文。':'')+' 请重新导入或手动编辑后再运行。'
 }finally{el.disabled=false;el.value=''}
}
async function editor(mode,opt){
 const doc=opt.doc||{},d=doc.data||{},pid=serial;recordId=doc.id||0;recordRev=doc.rev||0;wizard={...d.files};customRole=opt.role||d.role||''
 const plan=S.plans[mode],check=mode.includes('审'),dup=mode==='文件查重',ask=['问答','工标查询'].includes(mode),money=mode==='报价测算'
 const proj=project?(await api('read',{id:project})).data:{}
 if(pid!==serial)return
 main.dataset.mode=mode;main.dataset.project=project
 let fields=money?`<div class="fields">${field('最高限价（元）','limit',d.limit,'','number')}${field('下浮率（%）','rate',d.rate??0,'','number')}${field('人工费用（元）','staff',d.staff,'','number')}${field('其他已知成本（元）','cost',d.cost,'','number')}</div>`:
 (ask?'':fileArea(dup?'招标原文（选填，用于排除共用内容）':mode==='投标机会'?'招标公告':'项目依据 / 招标文件','tender',d.tender??proj.tender??''))+
 ((check||dup||plan||mode==='招标解析')?fileArea(mode==='招标解析'?'招标附件或补遗（选填）':dup?'对比文档 A':check?'待审文件':'补充资料（选填）','bid',d.bid):'')+
 (dup?fileArea('对比文档 B','other',d.other):'')+
 (mode==='标书审核'?'<label>审核范围</label><select id="scope">'+['全本','技术标','商务标'].map((n,i)=>'<option '+(d.scope===['all','technical','business'][i]?'selected':'')+'>'+n+'</option>').join('')+'</select>':'')+
 (dup?'':area(ask?'输入你的问题':'任务要求 / 项目事实','question',d.question??(ask?'':proj.facts??''),ask?'例如：监理规划中的质量控制措施有哪些？':'可补充范围、专业、工期等信息',ask?6:3))+
 (plan?area('章节目录 · 每行一章','outline',d.outline??plan.replaceAll('|','\n'),'章节名称',5):'')
 const review=mode==='标书审核'
 const modelHint=review&&!modelConfigured()?'未完成模型配置，仅使用本地规则':cfg.model||'需先到系统设置配置'
 let action=review?'开始本地审核':money?'计算报价':dup?'开始对比':ask?'查询知识库':check?'开始审核':plan?'编制初稿':'开始解析'
 main.innerHTML=head(mode,S.agents[mode]||(dup?'对照目录、正文句、图片指纹和文件属性。':'按同一下浮率计算报价和大写金额。'),btn('成果档案',"go('成果档案')",'folder-open'))+`<div class="double"><div class="box"><div class="between"><h2>任务资料</h2><button class="link" id="picked" onclick="chosen()">已选 ${pins().length} 项</button></div>${fields}
 ${!dup&&!money?`<details><summary>知识检索与角色设置</summary>${field('补充检索关键词','query2',d.query,'默认按任务检索') }${area('模型工作要求','role',customRole||S.agents[mode],'',3)}</details><div class="hint"><label class="chk"><input id="useAI" type="checkbox" ${review&&!modelConfigured()?'disabled':''}>启用模型 · ${e(modelHint)}</label>${review?'<span id="auditMode"></span>':'关闭时使用本地检索、规则及原文摘编。'}</div>`:''}
 <div class="actions" style="margin-top:16px">${btn(action,'runTask()','sparkles','primary') }${btn('保存草稿','saveDoc()','save')}</div></div>
 <div class="box"><div class="between"><h2>工作成果</h2>${active()?.shared?tag('保存后项目成员可见','gold'):''}<div class="actions">${link('保存版本','saveDoc()')+(project?link('共同编辑','collaborate()'):'') }${btn('导出 Word','docx()','download','btn compact')}</div></div>
 ${field('文档名称','dn',doc.name||((active()?.name||'')+mode))}<div id="versions"></div>
 <label class="between">可编辑正文 ${link('复制正文','copyOut()')}</label><textarea class="resultText" id="out" placeholder="运行后在此编辑、复核或导出。">${e(d.out)}</textarea>
 <div class="actions" id="next" style="margin-top:10px"></div><div id="sources"></div></div></div>`
 for(const key of ['tender','bid','other']){
  if(!$(key))continue
  let file=fileInfo(d,key)
  if(key==='tender'&&!file.version&&get(key)&&get(key)===proj.tender)file=fileInfo(proj,key)
  if(file.version||file.meta||file.pics||file.sourceDoc)wizard[key]=file
  bindFile(key,file)
 }
 if(money){
  for(const key of ['limit','rate','staff','cost']){$(key).min='0';$(key).step='any';$(key).inputMode='decimal'}
  $('limit').min='0.01'
 }
 activeDoc=d.result||{};showResult();if(mode==='商务标')showRoster(d.roster||'')
 if(mode==='标书审核'){
  const submit=main.querySelector('button[onclick="runTask()"]')
  const describeMode=()=>{
   const ai=$('useAI').checked
   submit.innerHTML=I(ai?'sparkles':'shield-check')+(ai?'开始模型复核':'开始本地审核')
   $('auditMode').textContent=ai?'会向已配置的模型服务发送审核材料，可能产生费用。':'在本机核对导入的原件文字或粘贴正文，不调用外部模型。图片和签章请查看原件。'
  }
  $('useAI').addEventListener('change',describeMode)
  describeMode()
  const info=wizard.bid
  if(info?.count)$('bidstatus').textContent=(info.textOnly?'仅审核正文文字，不含图像和版式。原件复核请使用 PDF 送审。':'')+info.name+' · '+info.count+' 页'+(info.imagePages?' · '+info.imagePages+' 页文字不足，须看原件':'')+(info.fallback?.length?' · 部分补件位置需复核':'')
  $('scope').insertAdjacentHTML('afterend','<details class="checkOptions"><summary>模型复核选项（可选）</summary><button class="btn compact" onclick="desktopDesk.open(\'原件审核\')">打开原件模型审核（可能外发）</button>'+['废标项','实质性响应','评分点覆盖','错别字','逻辑谬误'].map((v,i)=>{const key=['rejection','substantive','scoring','typo','logic'][i]+'Check';return '<label class="chk"><input type="checkbox" value="'+key+'" '+(!d.checks||d.checks.includes(key)?'checked':'')+'>'+v+'</label>'}).join('')+'<small>需勾选启用模型，原件复核会使用项目招文和待审原件（含送审 PDF），文字评分会发送相关文字。关闭时仍执行本地风险审查与评分点覆盖检查。</small></details>')
  $('scope').insertAdjacentHTML('afterend','<div class="actions"><button type="button" class="btn compact" id="deskRules" onclick="DeskTools.editRules()"></button><small>用于原件模型复核</small></div>')
  DeskTools.rules(d.ruleKeys)

  if(d.out&&!activeDoc.stale)reviewSplit()
  if(d.out&&activeDoc.stale)toast('已变更送审内容，当前为历史结果，请重新审核')
 }
 if(isReport())for(const el of main.querySelectorAll('#tender,#bid,#other,#scope,#question,#query2,#role,#useAI,.checkOptions input')){
  el.addEventListener('input',invalidateReport)
 }
 if(doc.history?.length)$('versions').innerHTML=`<label>版本记录</label><select onchange="openDoc(${doc.id},Number(this.value))"><option value="0">当前版本 · ${doc.stamp}</option>${doc.history.map(a=>`<option value="${a.id}">${a.stamp} · 历史版 ${a.id}</option>`).join('')}</select>`
}
function collect(){
 return {mode:page,ruleKeys:page==='标书审核'?DeskTools.selected():[],checks:[...document.querySelectorAll('.checkOptions input:checked')].map(n=>n.value),roster:get('roster'),project,question:get('question'),query:get('query2'),bid:get('bid'),tender:get('tender'),...sourceInfo(),other:get('other'),scope:['all','technical','business'][$('scope')?.selectedIndex||0],role:get('role'),name:active()?.name||get('dn'),outline:get('outline'),limit:get('limit'),rate:get('rate'),staff:get('staff'),cost:get('cost'),pins:pins(),files:{...wizard}}
}
function isReport(){return page.includes('审')||page==='文件查重'}
function repeatHint(){return page==='文件查重'?'请重新对比':'请重新审核'}
function invalidateReport(){
 if(!isReport()||activeDoc.stale)return
 activeDoc.stale=true
 if(get('out'))showResult()
}
function importBlocked(){
 return ['tender','bid','other'].some(k=>$(k)?.importFailed)
}
function reportBlocked(){
 if(!isReport())return false
 if(main.querySelector('input[type=file]:disabled')||activeRun!==null){toast('请等待当前任务完成');return true}
 if(activeDoc.stale||$('draftHint')?.textContent||importBlocked()){
  toast('当前为历史结果，'+repeatHint());return true
 }
 return false
}
let activeRun=null
async function runTask(){
 if(activeRun!==null)return toast('任务正在处理，请勿重复提交。')
 const p=collect(),id=serial,useAI=$('useAI')?.checked
 const localReview=page==='标书审核'&&!useAI
 if(page==='标书审核'&&useAI&&!modelConfigured())return toast('模型配置未完成，请关闭模型后使用本地审核')
 if(main.querySelector('input[type=file]:disabled'))return toast('请等待文件解析完成')
 if(importBlocked())return toast('文件导入失败，请重新导入或手动编辑后再运行')
 if(page==='文件查重'&&(!p.bid||!p.other))return toast('请导入两份文件')
 if(useAI&&!cfg.model)return toast('请先到系统设置配置模型')
 const submit=main.querySelector('button[onclick="runTask()"]')
 activeRun=id
 if(submit){submit.disabled=true;submit.setAttribute('aria-busy','true')}
 $('busy').innerText=useAI?'模型处理中，请保留此页…':'正在处理资料…';$('busy').hidden=false
 try{
 const result=localReview?await api('review/local',p):
  await api('run',{...p,useAI,cfg:useAI?cfg:{},ma:wizard.bid,mb:wizard.other})
 if(id!==serial)return
 if(isReport()){
  const cur=collect()
  if(importBlocked()||useAI!==$('useAI')?.checked||
    ['tender','bid','other','question','query','role','checks','scope','ruleKeys','files'].some(k=>JSON.stringify(p[k])!==JSON.stringify(cur[k])))return toast('输入已更新，'+repeatHint())
 }
 $('out').value=result.text+(p.roster?'\n\n'+p.roster:'');delete result.text;activeDoc=result
 showResult();if(page==='标书审核')reviewSplit();if(page==='招标解析')Trace.parseView();toast('处理完成，请复核并保存')
 }catch(err){if(id===serial)toast(err.message)}finally{
  if(activeRun===id){activeRun=null;$('busy').hidden=true}
  if(submit){submit.disabled=false;submit.removeAttribute('aria-busy')}
 }
}
function showResult(){
 $('sources').innerHTML=(activeDoc.rules?.length?`<details><summary>原文逐项复核（${activeDoc.rules.length}）</summary><div class="evidence">${activeDoc.rules.map((r,i)=>`<label><input type="checkbox" ${r.done?'checked':''} onchange="activeDoc.rules[${i}].done=this.checked">${e(r.group+' · '+r.quote)}</label>`).join('')}</div></details>`:'')+(activeDoc.refs?.length?`<details open><summary>参考资料与出处（${activeDoc.refs.length}）</summary><div class="evidence">${activeDoc.refs.map(row).join('')}</div></details>`:'')
 let target={'技术方案':'标书审核','商务标':'标书审核','监理规划':'监理规划审核','监理细则':'监理细则审核'}[page]
 $('next').innerHTML=target?link('带入'+target,'carry('+str(target)+')'):page==='招标解析'?['技术方案','商务标','标书审核'].map(n=>link('带入'+n,'carry('+str(n)+')')).join(''):''
 if(['招标解析','投标机会'].includes(page)&&get('tender'))$('next').innerHTML+=link('设为项目依据','addToProject()')
 if(['招标解析','商务标','投标机会'].includes(page))$('next').innerHTML+=btn('人员推荐与组队','suggested()','users-round','btn compact')
 if(['技术方案','商务标','监理规划','监理细则','办公写作'].includes(page))$('next').innerHTML+=link('AI 改写与校审','polish()')
 if(get('out')&&isReport()&&activeDoc.stale)$('next').innerHTML+='<strong role="status">上次报告 · 输入已变更，'+repeatHint()+'</strong>'
 else if(get('out')&&page==='标书审核')$('next').innerHTML+=link('打开原文对照','Trace.review()')
 if(get('out')&&page==='招标解析')$('next').innerHTML+=link('打开原文对照','Trace.parseView()')
 if(activeDoc.limits?.length)$('next').innerHTML+=link('选择限价测算','limits()')
}
function limits(){popup('按原文选择限价',activeDoc.limits.map(x=>btn(fmt(x.amount)+' 元 · '+x.quote.slice(0,65),'go("报价测算",{doc:{data:{limit:'+Number(x.amount)+'}}})','','line')).join(''))}
function carry(target){
 const fromTender=page==='招标解析',withAppendix=fromTender&&['商务标','技术方案'].includes(target)
 const data={tender:get('tender'),...sourceInfo(),bid:withAppendix?get('bid'):fromTender?'':get('out'),question:get('question')}
 if(withAppendix&&wizard.bid?.version)Object.assign(data,{bidName:wizard.bid.name,bidVersion:wizard.bid.version})
 if(fromTender&&target==='商务标')data.creation='auto'
 go(target,{doc:{data}})
}
async function saveDoc(){
 const editor=$('out'),data={...collect(),out:get('out'),result:activeDoc}
 if(editor.saving)throw Error('正在保存，请稍候')
 if(main.querySelector('input[type=file]:disabled'))throw Error('文件正在解析，请稍候')
 editor.saving=true
 try{
  const r=await api('save',{name:get('dn'),kind:'doc',data,project,id:recordId,rev:recordRev})
  if(!editor.isConnected) return
  recordId=r.id;recordRev=r.rev
  history.replaceState(null,'','#doc-'+r.id)
  await refresh()
  if(editor.isConnected)toast('已保存至成果档案')
 }finally{editor.saving=false}
}
function docx(){if(reportBlocked())return;if(!get('out'))return toast('请先生成或填写正文');download('export',{text:get('out'),name:get('dn')},(get('dn')||'工作成果')+'.docx')}
async function copyOut(){if(reportBlocked())return;await navigator.clipboard.writeText(get('out'));toast('已复制')}
function routePage(){
 const tab=location.hash.match(/^#people-([scpqate])$/)
 if(tab)return go('人员与业绩',{kind:tab[1]})
 const view=location.hash.match(/^#doc-(\d+)(?:-(tender|bid|volume|edit|page-\d+|proof-\d+|[fqscpa]\d+))?$/)
 if(view&&S.records.some(r=>r.kind==='doc'&&r.id===+view[1]))return openDoc(+view[1],0,view[2])
 go(hashPages[location.hash]||'商务标编写')
}
window.addEventListener('hashchange',()=>{if(S)routePage()})
refresh().then(()=>{
 window.dispatchEvent(new Event('kunlun:ready'))
 cfg={...S.localModel}
 project=localStorage.klproject==='0'?0:S.current
 return routePage()
}).catch(err=>{
 main.textContent=err.message
 const retry=document.createElement('button')
 retry.className='primary';retry.textContent='重新加载并重试';retry.onclick=()=>location.reload()
 main.append(document.createElement('br'),retry)
})


function savedInputs(id){
 const target=$(id)
 const scope=id==='pt'?Number(target.dataset.forProject):project
 const entries=S.records.filter(r=>r.kind==='doc'&&r.project===scope)
 const content=entries.map(r=>btn(r.name+' · '+r.stamp,'reuseDoc('+r.id+','+str(id)+')','file-text','line')).join('')||empty('该项目还没有保存过文档')
 if(!modal.contains(target))return popup('带入项目文档',content)
 const previous=$('inlineArchive')
 if(previous){previous.remove();return}
 const panel=document.createElement('div');panel.id='inlineArchive';panel.className='hint'
 panel.innerHTML='<div class="between"><b>带入项目文档</b>'+link('收起',"$('inlineArchive').remove()")+'</div>'+content
 target.before(panel)
}
async function reuseDoc(i,k){
 const target=$(k)
 const r=await api('read',{id:i}),a=r.data
 if(!target?.isConnected)return
 const v=['tender','staffTender','pt'].includes(k)?(a.tender||a.out):(a.out||a.bid||a.tender)
 if(!v)return toast('此文档没有可带入的内容')
 const source=page==='标书审核'&&k==='bid'&&v===a.out&&['商务标','技术方案'].includes(a.mode)&&r.project===project?{sourceDoc:r.id,sourceRev:r.rev}:fileInfo(a,v===a.tender?'tender':v===a.bid?'bid':'out')
 if(['bid','tender','other'].includes(k))wizard[k]=source
 invalidateReport()
 if(k==='tender'&&page==='标书审核'&&wizard.bid?.appendix)wizard.bid={...wizard.bid,appendix:undefined}
 $(k).value=v;bindFile(k,source)
 if(k==='staffTender'){staleStaff();plan.tender=v}
 $(k+'status').innerText='已带入 '+r.name
 if(modal.contains(target))$('inlineArchive')?.remove()
 else modal.close()
}
let tenderTarget
async function addToProject(){
 tenderTarget=project?await api('read',{id:project}):{data:{status:'跟进'}}

 let kind=project?'保存到当前项目':'以此新建项目'
 popup(kind,field('项目名称','projname',active()?.name||get('out').match(/项目名称　(.+)/)?.[1]||'')+'<p class="hint">将当前招标正文设为项目依据，原版本保存在项目历史中。</p>'+(tenderTarget.data.tender&&tenderTarget.data.tender!==get('tender')?area('即将替换的现有招标依据，请核对成员的修改','currentBasis',tenderTarget.data.tender):''),btn('保存','applyTender()','save','primary'))
}
async function applyTender(){
 if($('currentBasis')&&!confirm('确认替换整个项目的招标依据？'))return
 const oldProject=tenderTarget;const r=oldProject.data
 delete r.rich_tender;delete r.tenderName;delete r.tenderVersion
 const obj=await api('save',{id:project,rev:oldProject.rev||0,kind:'project',name:get('projname'),data:{...r,tender:get('tender'),...sourceInfo()}})
 const old=pins()
 project=obj.id;localStorage.klproject=project
 if(!pinMap[project]){pinMap[project]=[...old];localStorage.klpins=JSON.stringify(pinMap)}
 await refresh();modal.close();shell();toast('项目依据已保存')
}
function suggested(){go('人员推荐',{tender:get('tender'),source:$('tender')?.fileInfo})}
function diagram(g){
 const map=Object.fromEntries(g.nodes.map(a=>[a.id,a])),root=g.nodes[0].id
 const one=g.edges.filter(([a,r,b])=>a===root||b===root).map(([u,r,v])=>[u===root?v:u,r])
 let second=(id)=>g.edges.filter(([u,r,v])=>u!==root&&v!==root&&(u===id||v===id)).map(([u,r,v])=>[u===id?v:u,r])
 let slots=one.map(([a,r])=>({a,r,ch:second(a)}))
 let total=slots.reduce((s,v)=>s+Math.max(1,v.ch.length),0)
 if(!total)return ''
 let h=total*65+24,lines='',nodes='',offset=12
 function card(id,x,y,i){
   let a=map[id]
   nodes+=`<g role="button" style="cursor:pointer" onclick="showGraph('${id}')"><title>${e(a.name)}</title><rect rx="9" x="${x}" y="${y-24}" width="198" height="48" stroke="${colors[i]}" fill="${i===0?colors[0]:'#fff'}"/><text x="${x+12}" y="${y-5}" font-size="11" fill="${i===0?'#dbe9ff':colors[i]}">${a.kind} · ${id}</text><text x="${x+12}" y="${y+13}" font-size="13" fill="${i===0?'white':'#182743'}">${e(a.name.slice(0,12))}${a.name.length>12?'…':''}</text></g>`
 }
 function edge(x,y,z,r){lines+=`<path d="M${x} ${y} C ${x+58} ${y} ${x+32} ${z} ${x+90} ${z}" fill="none" stroke="#97b5eb"/><text x="${x+52}" y="${z-6}" text-anchor="middle" font-size="11" fill="#657ca7">${e(r)}</text>`}
 card(root,8,h/2,0)
 slots.forEach(({a,r,ch})=>{
   let span=Math.max(1,ch.length)*65,y=offset+span/2
   edge(206,h/2,y,r);card(a,296,y,1)
   ch.forEach(([b,t],j)=>{let z=offset+(j+.5)*65;edge(494,y,z,t);card(b,584,z,2)})
   offset+=span
 })
 return `<div style="overflow:auto;max-height:490px;background:#f6f9ff;border-radius:12px"><svg viewBox="0 0 795 ${h}" style="width:100%;min-width:710px;display:block">${lines}${nodes}</svg></div>`
}

function resources(){
 main.innerHTML=head('企业知识库','将规范、制度、案例与专家问答加入共享库，或仅供当前项目检索。',btn('新增资料','newResource()','plus','primary'))+`<div class="box">${searchForm('listResources()','','搜索已添加的资料')}<select style="max-width:220px;margin-top:12px" id="rk" onchange="listResources()">${opts(['全部分类',...kinds])}</select></div><section id="results"></section>`;listResources()
}
const kinds=['工标规范','企业制度','典型案例','专家问答','项目档案','商务证明','合同范本','项目模板']
function newResource(){
 popup('新增企业知识',field('资料标题','rn','','请包含文件编号及版本日期')+`<div class="fields"><div><label>分类</label><select id="rc">${opts(kinds,get('rk'))}</select></div><div><label>使用范围</label><select id="rp"><option value="0">企业共享</option>${project?'<option value="'+project+'">仅当前项目</option>':''}</select></div></div>`+fileArea('资料内容','raw'),btn('添加并索引','saveResource()','plus','primary'))
}
let savingResource=false
async function saveResource(){
 if(savingResource)return
 if($('rawfile').disabled)return toast('请等待资料解析完成')
 const raw=$('raw'),button=modal.querySelector('button[onclick="saveResource()"]')
 savingResource=true
 if(button)button.disabled=true
 try{
  await api('add',{name:get('rn'),body:get('raw'),source:raw.fileInfo,category:get('rc'),project:Number(get('rp'))})
  if(raw.isConnected&&modal.open){modal.close();go('企业知识库')}
  toast('资料已添加到独立知识库')
 }catch(error){toast(error.message)}finally{savingResource=false;if(button)button.disabled=false}
}
async function listResources(retry=false){
 const el=$('results'),id=++serial
 el.innerHTML='<div class="loading">正在检索资料…</div>'
 let result
 try{result=await api('knowledge/list',{q:get('query'),category:get('rk')==='全部分类'?'':get('rk'),project,retry})}
 catch(error){if(el.isConnected&&id===serial)el.innerHTML=empty(error.message)+btn('重新连接','listResources(true)','refresh-cw');return}
 const {items,offline}=result
 if(!el.isConnected||id!==serial)return
 const notice=offline?'<div class="hint between" role="status">企业知识库离线。暂时仅显示原件索引和常驻台账，分类筛选不生效。'+btn('重新连接','listResources(true)','refresh-cw','btn')+'</div>':''
 el.innerHTML=notice+(items.map(row).join('')||empty(offline?'没有可用的本机记录。':'尚无匹配的增量资料，可导入项目文件或前往知识管家检索原库。'))
}
async function operations(){
 main.innerHTML=head('企业经营','查看证照台账、到期线索及业绩数据完整度。')+'<div class="loading">正在计算</div>'
 const r=await api('operations')
 if(page!=='企业经营')return
 main.innerHTML=head('企业经营','按原库到期日期计算。缺日期的记录需另核原件，台账条数不代表有效人员数。',btn('查阅台账',"browse('c')",'users-round'))+`<div class="stats">${['证书条目','待核对日期','日期已过','90 天内到期'].map((a,i)=>`<div class="stat row">${box(['badge-check','history','flag','clock-3'][i],i)}<div><small>${a}</small><b>${fmt(r.summary[[0,2,3,4][i]]||0)}</b></div></div>`).join('')}</div><div class="split"><section><h2>近期到期 · 最早 30 条</h2>${r.expiring.map(([id,n,c,d])=>btn(n+'　'+c+'　'+d,'detail("c'+id+'")','calendar-days','line')).join('')||empty('未检出有可用日期且近期到期的记录')}</section><section><h2>证书类型 · 前十</h2>${r.certs.map(([n,v])=>`<div class="between line"><span>${e(n)}</span><b>${fmt(v)}</b></div>`).join('')}</section></div><section><h2>项目业绩字段覆盖</h2><div class="actions">${['业绩总数','含金额','含结束日期','有来源文件编号'].map((n,i)=>tag(n+'　'+fmt(r.coverage[i]),'grey')).join('')}</div></section>`
}
const profiles=JSON.parse(localStorage.klModels||'[]')
function storeProfile(){
 setCfg()
 if(!cfg.model||!cfg.url)return toast('填写模型名称及地址')
 const arr=profiles.filter(x=>x.model!==cfg.model||x.url!==cfg.url)
 profiles.splice(0,profiles.length,{model:cfg.model,url:cfg.url},...arr)
 localStorage.klModels=JSON.stringify(profiles);settings()
}
function applyProfile(i){
 if(!profiles[i])return
 cfg={...profiles[i],key:''};if(cfg.url===S.localModel?.url)cfg.provider='deepseek';settings()
}
function showHistory(id){
 api('read',{id}).then(a=>popup('项目版本',a.history.map(r=>btn(r.stamp+'　查看项目依据','readVersion('+id+','+r.id+')','history','line')).join('')||empty('无历史版本')))
}
async function readVersion(id,version){
 let r=await api('read',{id,version})
 popup('历史项目依据',area('项目事实','factPreview',r.data.facts||'')+area('原招标依据','tenderPreview',r.data.tender||'','',12))
}


function polish(){
 if(!get('out'))return toast('请先生成或输入正文')
 if(!cfg.model)return toast('请先在系统设置配置模型，切换页面会暂存编辑内容')
 popup('AI 改写与校审',`<label>编辑动作</label><select id="action">${opts(['校核事实与逻辑','润色','精简','扩写','统一项目称谓'])}</select>${area('附加要求','need','','保留原有数据和依据编号')}<div id="proposal"></div>`,btn('生成建议','suggestEdit()','sparkles','primary'))
}
let proposal=''
async function suggestEdit(){
 const action=get('action')
 $('proposal').innerHTML='<div class="loading">生成修改建议</div>'
 try{
   let r=await api('run',{mode:'问答',role:'你是项目文件编辑。对待审文档执行'+action+'。'+(action.includes('校核')?'列出问题、依据、建议。':'仅返回修改后的完整正文，保留原有标题、金额和时间，不能填补未知项目数据。'),question:get('need')||action,tender:get('tender'),bid:get('out'),project,pins:pins(),useAI:true,cfg,query:get('query2')||page})
   proposal=r.text.replace(/^## 模型分析\s*/,'').split('## 检索参考目录')[0]
   if($('proposal'))$('proposal').innerHTML=area('编辑建议','editedProposal',proposal,'',10)+btn('复制建议',"navigator.clipboard.writeText(get('editedProposal'));toast('已复制')",'copy')+(action.includes('校核')?'':btn('保存当前版本并应用建议','acceptEdit()','check','primary'))
 }catch(err){if($('proposal'))$('proposal').innerText=err.message}
}
async function acceptEdit(){await saveDoc();$('out').value=get('editedProposal');modal.close();toast('已保留原稿，新稿可继续编辑')}


function teamOpen(id,topic='facts'){
 if(!id)return toast('请先选择项目')
 if(document.getElementById('localTeam'))return
 const frame=document.createElement('iframe')
 frame.id='localTeam';frame.title='昆仑智投 · 项目协作'
 frame.src='./desk/team.html?project='+Number(id)+'&topic='+encodeURIComponent(topic)
 document.body.appendChild(frame)
}
async function closeTeam(){
 const frame=$('localTeam')
 if(!frame)return
 const current=studio,docId=current?.id||recordId
 frame.remove()
 await refresh()
 if(current&&current.id&&!dirty){
   const record=await api('read',{id:current.id})
   if(studio===current&&record.rev!==current.rev)await openDoc(current.id,0,'edit')
 }else if(page==='项目管理')await projects()
 else if(!current&&docId&&$('out'))await openDoc(docId)
}
async function collaborate(){await saveDoc();teamOpen(project,recordId)}
window.desktopDesk.bidderProject=()=>S?(studio?.project??project):undefined
window.desktopDesk.refresh=async()=>{await refresh();if(studio&&!commercial())await DeskTools.syncHint(studio,true);if(!studio&&!$('out'))routePage()}

function localTools(){
 const names=['原件审核','系统设置','常驻台账','历史项目','原件索引','任务控制台','投标人资料']
 if(project)names.unshift('商务标','技术方案')
 popup('本地工具',names.map(n=>btn(n,"modal.close();desktopDesk.open("+str(n)+",project)",'chevron-right','line')).join(''))
}

window.layoutPaperRows=(table,cuts)=>Paper.layoutRows(table,cuts)
window.PaperNodes=()=>Paper.logicalNodes()
window.flushPages=()=>LivePages.flush()
window.editorBlocks=value=>Paper.fromText(value)
window.editorPlain=value=>Paper.plain(value)

window.editorPlain=value=>Paper.plain(value)
