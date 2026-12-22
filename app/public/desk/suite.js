const Suite=(()=>{
 let cycle=0,books=[],rows=[],snapshot='',source,callback
 const bar=(title,fn)=>btn(title,fn,'','compact')
 const counts=c=>Object.entries(c).map(([k,v])=>e(k)+' '+v).join('　')
 const company=()=>studio.d.company
 function library(pick=null,q=''){
  callback=pick
  popup('企业标书库 · '+company(),'<div class="actions"><input id="sq" type="search" placeholder="章节、项目或材料关键词" value="'+e(q)+'"><select aria-label="资料类别" id="sc"><option value="">全部类别</option><option>承诺书</option><option>业绩</option><option>岗位职责与人员</option><option>财务</option><option>设备</option><option>管理制度</option><option>企业资料</option><option>其他</option></select><select id="sr"><option value="">全部结果</option><option>中标</option><option>未中标</option><option>未标记</option></select>'+bar('检索历史稿','Suite.find()')+bar('检索资料库','Suite.documents()')+'</div><details><summary>导入历史稿与识别业绩</summary><p>请核实当前单位。结果未选时按未标记导入。扫描页可查看原件。</p><input id="sb" type="file" accept=".pdf,.doc,.docx">'+bar('导入本机','Suite.upload()')+'<p><select id="jfilter" aria-label="业绩识别状态" onchange="Suite.jobs()"><option value="">全部状态</option><option>缺原件</option><option>待核对</option><option>已提取</option><option>识别失败</option></select>'+bar('业绩识别进度','Suite.jobs()')+bar('启动 / 续跑',"Suite.jobs('start')")+bar('暂停',"Suite.jobs('pause')")+'</p></details><div id="srows"></div>')
  $('sq').onkeydown=ev=>{if(ev.key==='Enter')find()}
  find()
 }
 async function upload(){
  const id=++cycle
  const file=$('sb').files[0]
  if(!file||!company())return toast('请选择文件及单位')
  const out=$('srows');out.textContent='正在本机按页提取…'
  const r=await api('suite/import',{file,company:company(),result:$('sr').value||'未标记'})
  if(id!==cycle||out!==$('srows'))return
  toast('共 '+r.pages+' 页，其中 '+r.textPages+' 页可检索');find()
 }
 async function find(){
  const id=++cycle
  const out=$('srows');out.textContent='检索中…'
  const r=await api('suite/history',{company:company(),q:$('sq').value,category:$('sc').value,result:$('sr').value})
  if(id!==cycle||out!==$('srows'))return
  rows=r.rows;books=r.books
  out.innerHTML='<p>已归档 '+r.books.length+' 本</p>'+r.books.map((x,i)=>'<p>'+e(x.name)+' · '+x.pages+' 页 · '+bar('读取扫描页','Suite.scan('+i+')')+e(x.result)+bar('原件','Original.file('+str(x.name)+','+str(x.version)+',"",1)')+'</p>').join('')+rows.map((x,i)=>'<article class="smCard"><b>'+e(x.kind)+' · '+e(x.heading)+'</b><p>'+e(x.name)+' · '+e(x.result)+'</p>'+bar('第 '+x.page+' 页','Original.file('+str(x.name)+','+str(x.version)+',"",'+x.page+')')+(callback||$('writer')?bar('引用本页文字','Suite.use('+i+')'):'')+'<pre style="white-space:pre-wrap">'+e(x.body)+'</pre></article>').join('')
 }
 async function scan(i){
  const id=++cycle
  const x=books[i],page=Number(await deskPrompt('输入原件页码（1 至 '+x.pages+'）'))
  if(!Number.isInteger(page)||page<1||page>x.pages)return
  const out=$('srows')
  out.textContent='正在本机识别，请稍候…'
  try{
   const r=await api('suite/scan',{company:company(),version:x.version,page})
   if(id!==cycle||out!==$('srows'))return
   rows=[r]
   out.innerHTML=bar('返回检索','Suite.find()')+bar('原件第 '+page+' 页','Original.file('+str(x.name)+','+str(x.version)+',"",'+page+')')+(callback||$('writer')?bar('核对后引用','Suite.use(0)'):'')+'<p>识别文字请逐项对照原件</p><pre style="white-space:pre-wrap">'+e(r.body)+'</pre>'
  }catch(err){out.innerHTML=e(err.message)+bar('返回','Suite.find()')}
 }
 function use(i){
  const x=rows[i]
  if(!confirm('引用前请核对旧项目名称、金额、人名和承诺。继续插入当前页文字？'))return
  modal.close()
  if(callback)callback(x)
  else Paper.insert(x.body)
 }
 async function documents(){
  const id=++cycle
  const out=$('srows');out.textContent='检索中…'
  const r=await api('suite/retrieve',{company:company(),q:$('sq').value})
  if(id!==cycle||out!==$('srows'))return
  out.innerHTML='<p>全库匹配，请核实材料归属</p>'+r.map(x=>'<p>'+e(x.name)+' · '+e(x.method)+(String(x.id).startsWith('f')?bar('查看原件','Original.open('+str(x.id)+',true,'+(x.page||1)+')'):'')+'</p><p>'+e(x.snippet)+'</p>').join('')
 }
 function reading(x){
  const names={type:'工程类别',accepted:'验收日期',fee:'监理费',chief:'总监',owner:'建设单位',start:'开工',end:'完工',quality:'质量',signed:'签约日',amount:'金额',contact:'联系人',phone:'电话',scale:'规模',projectName:'项目名称'}
  return '<details><summary>'+e(x.name)+' · '+e(x.status)+'</summary>'+Object.entries(x.details.fields||{}).map(([k,v])=>{
   const r=x.details.refs?.[k]
   return '<p>'+e(names[k]||k)+'　'+e(v)+(r?bar('原件第 '+r.page+' 页','Original.open('+str('f'+r.file)+',true,'+Number(r.page)+')'):'')+'</p>'
  }).join('')+e(x.details.notes?.join(' '))+'</details>'
 }
 async function jobs(op='status',silent=false){
  const id=++cycle
  const out=$('srows');if(!silent)out.textContent='正在读取进度…'
  const r=await api('suite/index',{company:company(),q:$('sq').value,filter:$('jfilter').value,op})
  if(id!==cycle||out!==$('srows'))return
  if(r.active)setTimeout(()=>{if(id===cycle&&out===$('srows')&&modal.open)jobs('status',true)},5000)
  if(silent&&out.querySelector('details[open]'))return
  out.innerHTML='<h3>'+(r.active?'正在识别':r.paused?'已暂停':'当前未运行')+' '+(r.done||0)+' / '+(r.total||'—')+'</h3><p>'+counts(r.counts)+'　'+e(r.error||r.current)+' '+e(r.progress)+'</p>'+bar('刷新','Suite.jobs()')+r.rows.map(reading).join('')
 }
 async function check(s=studio,exporting=false){
  const current=()=>s.d.rich_out||Paper.serialize()
  const rich=current()
  const r=await api('suite/check',{project:s.project,data:{...s.d,rich_out:rich}})
  if(studio!==s||rich!==current())throw Error('正文已变化，请重新检查')
  const risk=x=>['冲突','缺失','需核对'].includes(x.status)
  if(exporting&&(!r.rows.some(risk)||confirm(counts(r.counts)+'\n'+r.rows.filter(risk).slice(0,5).map(x=>x.name+' · '+x.reason).join('\n')+'\n继续导出审阅稿？取消可查看全部问题。')))return true
  source=s;snapshot=rich
  const order=['冲突','缺失','需核对','已插入','已检查']
  rows=r.rows.sort((a,b)=>order.indexOf(a.status)-order.indexOf(b.status))
  popup('最终预检', '<div class="suiteReport"><p>'+counts(r.counts)+'</p><p>已检查仅代表对应规则已核对，签章及材料真实有效性仍需人工确认。</p>'+rows.map((x,i)=>'<article class="smCard"><b class="'+(risk(x)?'smWarn':'')+'">'+e(x.status)+' · '+e(x.category)+' · '+e(x.name)+'</b><p>'+e(x.reason)+'</p>'+(x.ref?AutoBid.jump(x.ref):'')+(x.title?bar('定位正文','AutoBid.focusTitle('+str(x.title)+')'):'')+(x.fix?bar('确认纠正','Suite.fix('+i+')'):'')+'</article>').join('')+'</div>')
  return false
 }
 function fix(i){
  if(studio!==source||snapshot!==(studio.d.rich_out||Paper.serialize()))return toast('正文已变化，请重新检查')
  const {index,old,new:value}=rows[i].fix,bs=Paper.fromText(snapshot)
  const run=bs[index]?.r?.find(t=>t.t?.includes(old))
  if(!run)return toast('该名称跨格式，请定位后手工修改')
  if(!confirm(old+' → '+value+'，确认修改本处？'))return
  run.t=run.t.replace(old,()=>value)
  modal.close();Paper.render(Paper.header+bs.map(x=>JSON.stringify(x)).join('\n'));Paper.checkpoint(snapshot);check()
 }
 return {library,scan,upload,find,use,documents,jobs,check,fix}
})()
