// 预览独立于正文。切换原件、翻页和关闭都不重新挂载编辑器。
const Original=(()=>{
 let pane=null, request=0, files=[], file, page, zoom, query, holder, fitPage
 const find=s=>pane.querySelector(s)
 const icon=(id,label,fn)=>`<button type="button" title="${label}" aria-label="${label}" onclick="${fn}">${I(id)}</button>`
 // 对照栏改变正文宽度时，重新定位到视口中同一个段落或表格行。
 function keepPosition(desk){
  if(!desk)return ()=>{}
  if(desk.classList.contains('pageStudio')){
   const v=desk.querySelector('.pageViewport'),frame=desk.querySelector('#sheetFrame')
   const ratio=v.scrollTop/Math.max(1,frame.offsetHeight)
   return ()=>requestAnimationFrame(()=>{if(v.isConnected)v.scrollTop=ratio*frame.offsetHeight})
  }
  const sheet=desk.querySelector('.sheet'),root=sheet?.querySelector('#writer')
  if(!root||!sheet.clientHeight)return ()=>{}
  const top=sheet.getBoundingClientRect().top
  function atTop(nodes){
   let lo=0,hi=nodes.length
   while(lo<hi){
    const mid=(lo+hi)>>1
    if(nodes[mid].getBoundingClientRect().bottom<=top)lo=mid+1
    else hi=mid
   }
   return nodes[lo]
  }
  const block=atTop(root.children)
  const item=block?.tagName==='TABLE'?(atTop(block.rows)||block):block
  if(!item)return ()=>{}
  const before=item.getBoundingClientRect().top-top
  return ()=>{
   if(item.isConnected)sheet.scrollTop+=item.getBoundingClientRect().top-sheet.getBoundingClientRect().top-before
  }
 }
 function close(){
  request++
  if(!pane)return
  const parent=pane.parentElement
  const restore=keepPosition(parent)
  parent?.classList.remove('comparing')
  pane.remove()
  restore()
  if(parent?.id==='originalDialog'){parent.close();parent.remove()}
  pane=null;file=null;files=[];page=null
  if(holder?.isConnected)holder.focus({preventScroll:true})
 }
 function show(items,asDialog=false){
  close()
  holder=document.activeElement
  const desk=!asDialog&&document.querySelector('.desk:not([hidden]):has(#writer),.pageStudio:not([hidden])')
  pane=document.createElement('aside')
  pane.className='originalView'
  pane.setAttribute('aria-label','原件预览')
  const restore=keepPosition(desk)
  if(desk){
   desk.closest('.hasSheets')?.classList.remove('showRight','showLeft')
   desk.classList.add('comparing')
   desk.appendChild(pane)
  }else{
   const pop=document.createElement('dialog')
   pop.id='originalDialog'
   pop.addEventListener('cancel',ev=>{ev.preventDefault();close()})
   document.body.appendChild(pop)
   pop.appendChild(pane);pop.showModal()
  }
  files=items
  pane.innerHTML=`<div class="ovHead">
   <div class="ovTitle"><div class="ovCaption"></div>${items.length===1?'<b class="ellipsis" title="'+e(items[0].name)+'">'+e(items[0].name)+'</b>':'<select aria-label="切换原件" onchange="Original.choose(+this.value)">'+items.map((x,i)=>'<option value="'+i+'">'+e(x.name)+'</option>').join('')+'</select>'}</div>
   ${icon('download','下载原件','Original.save()')}${desk?icon('expand','放大预览或返回对照','Original.expand()'):''}${icon('x','关闭原件','Original.close()')}</div>
   <div class="ovBar">
    <div class="ovGroup">${icon('chevron-left','上一页','Original.turn(-1)')}<form onsubmit="event.preventDefault();Original.jump(+this.elements.num.value)"><input name="num" aria-label="页码" inputmode="numeric" autocomplete="off" onclick="this.select()" onchange="Original.jump(+this.value)"></form><span class="ovCount"></span>${icon('chevron-right','下一页','Original.turn(1)')}</div>
    <div class="ovGroup"><button aria-label="缩小" onclick="Original.scale(-.25)">−</button><button class="ovZoom" title="适合宽度" onclick="Original.scale(0)">100%</button><button aria-label="放大" onclick="Original.scale(.25)">＋</button></div>
    ${icon('search','查找原件文字','Original.toggleSearch()')}
    ${desk&&desk.classList.contains('desk')?btn('插入本页','Original.insert()','plus','primary compact ovInsert'):''}
   </div>
   <form hidden class="ovSearch" onsubmit="event.preventDefault();Original.search()"><input type="search" aria-label="查找原件内容" maxlength="80" placeholder="输入原件中的文字"><button>查找</button><span class="ovMatch"></span>${icon('chevron-left','上个匹配页','Original.match(-1)')}${icon('chevron-right','下个匹配页','Original.match(1)')}${icon('x','结束查找','Original.toggleSearch()')}</form>
   <div class="ovCanvas" tabindex="0" aria-label="原件页面"></div><div class="ovStatus" role="status"></div>`
  find('.ovCanvas').onkeydown=ev=>{
   if(['ArrowLeft','ArrowRight','PageUp','PageDown'].includes(ev.key)){
    ev.preventDefault();turn(['ArrowLeft','PageUp'].includes(ev.key)?-1:1)
   }
  }
  restore()
  choose(0)
 }
 function choose(i){
  file=files[i];page=null;zoom=1;query=''
  find('.ovSearch').hidden=true;find('.ovSearch input').value=''
  find('.ovCaption').textContent=file.caption
  fitPage=pane.parentElement.classList.contains('pageStudio')&&$('sheetScale')?.value==='fit'&&innerWidth>940
  find('.ovZoom').textContent=fitPage?'整页':'100%'
  load(file.firstPage||1)
 }
 function scale(delta){
  const visible=find('.ovPaper')
  if(fitPage&&visible)zoom=visible.offsetWidth/Math.max(1,find('.ovCanvas').clientWidth-28)
  fitPage=false
  visible?.classList.remove('wholePage')
  zoom=delta?Math.max(.5,Math.min(3,Math.round((zoom+delta)*100)/100)):1
  find('.ovZoom').textContent=Math.round(zoom*100)+'%'
  const sheet=find('.ovPaper')
  if(sheet)sheet.style.width=zoom*100+'%'
 }
 function status(text){find('.ovStatus').textContent=text}
 function toggleSearch(){
  const form=find('.ovSearch')
  form.hidden=!form.hidden
  if(!form.hidden)find('.ovSearch input').focus()
  else if(query){query='';find('.ovSearch input').value='';load(page?.page||1)}
 }
 function search(){
  query=find('.ovSearch input').value.trim()
  load(query?1:page?.page||1)
 }
 function match(step){
  const a=page?.hits||[]
  if(a.length)load(a[(a.indexOf(page.page)+step+a.length)%a.length])
 }
 function turn(step){if(page)jump(page.page+step)}
 function jump(n){
  if(!page)return
  n=Math.min(page.total,Math.max(1,Math.round(n)||page.page))
  find('[name=num]').value=n
  if(n===page.page)return
  query='';find('.ovSearch input').value=''
  load(n)
 }
 async function load(n){
  const seq=++request, canvas=find('.ovCanvas')
  const valid=()=>seq===request&&canvas.isConnected
  page=null
  find('.ovMatch').textContent=''
  find('[name=num]').value=n;find('.ovCount').textContent='/ …'
  find('.ovBar').querySelectorAll('button,input').forEach(x=>x.disabled=true)
  status('')
  canvas.innerHTML='<div class="loading">正在打开原件</div>'
  try{
   const data=await api('proof',{...file.source,page:n,query,highlight:!query&&n===file.firstPage?file.source.highlight:''})
   if(!valid())return
   page=data
   find('.ovBar').querySelectorAll('button,input').forEach(x=>x.disabled=false)
   find('[aria-label="上一页"]').disabled=data.page===1
   find('[aria-label="下一页"]').disabled=data.page===data.total
   find('[name=num]').value=data.page
   find('.ovCount').textContent='/ '+data.total
   find('.ovMatch').textContent=query?(data.hits.length?data.hits.indexOf(data.page)+1+' / '+data.hits.length+' 页':'无匹配'):''
   if(data.word){
    find('.ovCount').textContent='/ '+data.total+' 块'
    find('.ovMatch').textContent=query?'当前片段匹配 '+data.hits.length+' 处':''
    DeskTools.wordBlocks(canvas,data)
    status('Word 内容块 · 版式和分页请核对下载原件')
    return
   }
   canvas.innerHTML=`<div class="ovPaper" style="width:${zoom*100}%"><img alt="${e(file.name)} 第 ${data.page} 页" src="data:${data.mime||'image/jpeg'};base64,${data.jpeg}">${data.marks.map(([x,y,w,h])=>`<mark style="left:${x*100}%;top:${y*100}%;width:${w*100}%;height:${h*100}%"></mark>`).join('')}</div>`
   canvas.scrollTo(0,0)
   const img=find('img')
   img.decode().then(()=>{
    if(valid()&&fitPage){
     img.parentElement.style.setProperty('--aspect',img.naturalWidth/img.naturalHeight)
     img.parentElement.classList.add('wholePage')
    }
   }).catch(()=>{})
   img.ondblclick=()=>scale(zoom===1 ? .5 : 0)
   if(data.marks.length)img.decode().then(()=>{if(valid())find('mark')?.scrollIntoView({block:'center',inline:'nearest'})}).catch(()=>{})
   status(data.thumbnail?'高清原件不可用，当前为缩略图，仅供预览。':query&&!data.hits.length?'未找到可检索的文字，扫描件请直接翻页核对。':data.converted?'Office 版式预览 · 字体和分页以下载的原件为准':'')
  }catch(err){
   if(!valid())return
   canvas.innerHTML=empty(err.message)+'<div class="ovRetry">'+btn('重新加载','Original.retry()','refresh-cw')+'</div>'
   let text=file.text
   if(!text&&file.source.id){
    const g=await api('detail',{id:'f'+file.source.id})
    text=g.pages?.map(x=>x.body).join('\n')
   }
   if(valid()&&text)canvas.insertAdjacentHTML('beforeend','<div class="ovFallback"><b>仅供参考 · 提取文字，未显示原版</b><p>'+e(text)+'</p></div>')
  }
 }
 function expand(){pane.classList.toggle('expanded')}
 function insert(){
  if(!page||!$('writer'))return
  if(page.word)return status('Word 内容块不能作为原件图片插入。')
  if(page.thumbnail)return status('缩略图不能插入正文，请重新加载高清原件。')
  if(!confirm('将当前页图片插入正文？保存后，受邀项目成员可以查看和导出本页。'))return
  if(!Paper.insertPhoto(page.jpeg,file.name+' · 第 '+page.page+' 页'))return status('当前正文不可编辑，请切换到编辑模式。')
  status('已插入第 '+page.page+' 页')
 }
 async function save(){
  const p=pane
  try{await download('source',file.source,file.name)}catch(err){if(p===pane)status(err.message)}
 }
 function matchingPage(text,title){
  const normalize=s=>s.replace(/\s/g,'').replace(/^(?:[（(][一二三四五六七八九十百\d]+[）)]|[一二三四五六七八九十百\d]+[、.．])/,'')
  const name=normalize(title)
  if(name.length<4)return 1
  let n=1
  for(const line of text.split('\n')){
   const page=line.match(/^\s*【第(\d+)页】/)
   if(page)n=Number(page[1])
   else if(normalize(line)===name)return n
  }
  return 1
 }
 function attachment(k,title='',sourcePage=0){
  const d=studio.d,name=d[k+'Name']||(k==='tender'?'招标文件':'招标附件')
  if(!d[k])return toast('还没有导入该文件')
  const firstPage=sourcePage||(k==='tender'&&title&&/\.pdf$/i.test(name)?matchingPage(d[k],title):1)
  show([{name,firstPage,caption:sourcePage?'排版依据 · 第 '+sourcePage+' 页':firstPage>1?'招标文件 · 匹配章节 '+title:k==='tender'?'招标文件':'招标附件',source:d[k+'Version']?{name,version:d[k+'Version']}:{name,text:d[k]},text:d[k]}])
 }
 async function open(id,dialog=false,firstPage=1){
  const seq=++request
  const g=await api('detail',{id}),a=g.nodes[0]
  if(seq!==request||!a)return
  if(g.source){
   if(!dialog&&modal.open)modal.close()
   return show([{source:g.source,firstPage,name:g.source.name,caption:a.name+' · '+id,text:g.pages?.[0]?.body}],dialog)
  }
  const ids=new Set()
  if(id.startsWith('f'))ids.add(id)
  else{
   if(a.fields.source_file_id)ids.add('f'+a.fields.source_file_id)
   for(const node of g.nodes)if(node.id.startsWith('f'))ids.add(node.id)
   for(const node of g.nodes)if(node.id.startsWith('c')&&node.fields.source_file_id)ids.add('f'+node.fields.source_file_id)
  }
  if(!ids.size)return recordInfo(id,g)
  const items=await Promise.all([...ids].map(async code=>{
   const node=g.nodes.find(x=>x.id===code)||(await api('detail',{id:code})).nodes[0]
   return {source:{id:+code.slice(1)},firstPage,name:node?.name||code,caption:(id===code?'原件':a.name+' · 关联文件')+' · '+code,text:id===code?g.pages?.map(x=>x.body).join('\n'):''}
  }))
  if(seq!==request)return
  if(!dialog&&modal.open)modal.close()
  show(items,dialog)
 }
 document.addEventListener('keydown',ev=>{
  if(ev.key==='Escape'&&pane?.isConnected&&!modal.open){
   ev.preventDefault()
   if(pane.classList.contains('expanded'))expand();else close()
  }
 })
 function filePreview(name,version,text,firstPage=1,highlight=""){
  show([{name,firstPage,caption:'导入原件',source:{name,version,highlight},text}],true)
 }
 return {file:filePreview,open,attachment,close,choose,scale,turn,jump,insert,expand,save,search,match,toggleSearch,retry:()=>load(1)}
})()
