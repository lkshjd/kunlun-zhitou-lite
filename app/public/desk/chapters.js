// 以连续子树为单位调整层次。目录编辑与正文导航共用落点计算。
function moveBranch(a,from,to,zone,maxLevel=3){
 const end=i=>{let j=i+1;while(j<a.length&&a[j].level>a[i].level)j++;return j}
 if(!a[from]||!a[to]||!['before','after','child'].includes(zone))throw Error('请拖到章节上')
 const stop=end(from)
 if(to>=from&&to<stop)throw Error('不能拖到自身或自己的子级')
 const branch=a.slice(from,stop),delta=a[to].level+(zone==='child'?1:0)-a[from].level
 if(branch.some(x=>x.level+delta>maxLevel))throw Error('移动后超过 '+maxLevel+' 级，请选择其他位置')
 const offset=zone==='before'?to:end(to),index=offset>=stop?offset-branch.length:offset
 const result=a.slice()
 result.splice(from,branch.length)
 result.splice(index,0,...branch.map(x=>({...x,level:x.level+delta})))
 return {result,index,delta,stop,offset}
}
const Chapters=(()=>{
 let folded=new WeakSet(),drag=null,record=null
 const names={free:'AI 自由生成',source:'参考素材生成',manual:'人工编写',credit:'资信填表',local:'本地摘编'}
 const degrees={full:'完全引用',moderate:'适度引用',light:'少量引用'}
 const method=x=>x.mode||(x.manual?'manual':commercial()?'credit':x.ids?.length?'source':studio.ai?'free':'local')
 function grade(x){return method(x)==='source'?degrees[x.degree||'moderate']:names[method(x)]}
 function clear(){
  document.querySelectorAll('[data-drop]').forEach(n=>delete n.dataset.drop)
  drag=null
 }
 function zone(el,ev,editor){
  const rect=el.getBoundingClientRect(),p=(ev.clientY-rect.top)/rect.height
  return !editor&&p>.28&&p<.72&&ev.clientX-rect.left>rect.width*.62?'child':p<.5?'before':'after'
 }
 function wire(panel,rows,move,editor=false){
  rows.forEach((el,i)=>{
   const handle=editor?el:el.querySelector('.grip')
   handle.draggable=true
   // 统一鼠标、触控笔和触摸手势，绕开可编辑页面对原生拖放的拦截。
   handle.style.touchAction=editor?'pan-y':'none'
   handle.onpointerdown=ev=>{
    if(ev.button!==0||!ev.isPrimary||jobLock||Paper.composing()||editor&&ev.pointerType==='touch')return
    const x=ev.clientX,y=ev.clientY
    let key=null,where=null,moved=false
    handle.draggable=false
    handle.setPointerCapture(ev.pointerId)
    function stop(){
     handle.draggable=true;handle.onpointermove=handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=null
     handle.classList.remove('movingBranch');clear()
    }
    handle.onpointermove=event=>{
     if(!moved&&Math.hypot(event.clientX-x,event.clientY-y)<5)return
     moved=true;handle.classList.add('movingBranch')
     const el=document.elementFromPoint(event.clientX,event.clientY)?.closest(editor?'[data-jump]':'.formRow')
     clear();key=rows.indexOf(el)
     if(key<0||key===i)return
     where=zone(el,event,editor);el.dataset.drop=where
     const scroller=editor?panel.closest(".toc"):panel,b=scroller.getBoundingClientRect()
     if(event.clientY<b.top+35)scroller.scrollTop-=22
     if(event.clientY>b.bottom-35)scroller.scrollTop+=22
    }
    handle.onpointercancel=handle.onlostpointercapture=stop
    handle.onpointerup=event=>{
     stop()
     if(!moved)return
     event.preventDefault()
     const block=e=>{e.preventDefault();e.stopImmediatePropagation()}
     handle.addEventListener('click',block,{once:true,capture:true})
     setTimeout(()=>handle.removeEventListener('click',block,true),50)
     if(key>=0&&key!==i&&where)try{move(i,key,where)}catch(ex){toast(ex.message)}
    }
   }
   handle.ondragstart=ev=>{
    if(jobLock||Paper.composing()){ev.preventDefault();return}
    drag={panel,i};ev.dataTransfer.effectAllowed='move';ev.dataTransfer.setData('text/plain',el.title||el.innerText)
   }
   handle.ondragend=clear
   el.ondragover=ev=>{
    if(drag?.panel!==panel)return
    ev.preventDefault();ev.dataTransfer.dropEffect='move'
    panel.querySelectorAll('[data-drop]').forEach(n=>delete n.dataset.drop)
    el.dataset.drop=zone(el,ev,editor)
    const b=panel.getBoundingClientRect()
    if(ev.clientY<b.top+32)panel.scrollTop-=18
    if(ev.clientY>b.bottom-32)panel.scrollTop+=18
   }
   el.ondrop=ev=>{
    if(drag?.panel!==panel)return
    ev.preventDefault();ev.stopPropagation()
    const {i:from}=drag,pos=zone(el,ev,editor);clear()
    if(from!==i)try{move(from,i,pos)}catch(ex){toast(ex.message)}
   }
   handle.onkeydown=ev=>{
    if(ev.altKey&&['ArrowUp','ArrowDown'].includes(ev.key)){
     ev.preventDefault();const up=ev.key==='ArrowUp'
     let j=i+(up?-1:1)
     while(rows[j]&&+rows[j].dataset.level>+el.dataset.level)j+=up?-1:1
     if(rows[j]&&rows[j].dataset.level===el.dataset.level)try{move(i,j,up?'before':'after')}catch(ex){toast(ex.message)}
    }
   }
  })
 }
 function move(from,to,zone){
  const a=studio.d.chapters
  const {result,index}=moveBranch(a,from,to,zone)
  rememberForm()
  if(zone==='child')folded.delete(a[to])
  studio.d.chapters=result;selectedChapter=index;draw()
  document.querySelector('.formRow.tracking .grip')?.focus({preventScroll:true})
 }
 function select(i,locate=true){
  selectedChapter=i
  for(const row of document.querySelectorAll('.formRow'))row.classList.toggle('tracking',+row.dataset.section===i)
  if(locate)Trace.locate(studio.d.chapters[i])
 }
 function fold(i){
  const x=studio.d.chapters[i]
  if(folded.has(x))folded.delete(x);else folded.add(x)
  selectedChapter=i;draw()
 }
 function draw(){
  const biz=commercial(),a=biz?numbered():studio.d.chapters,nums=[]
  selectedChapter=Math.max(0,Math.min(selectedChapter,a.length-1))
  const old=$('rightPane').querySelector('.chapters')?.scrollTop||0
  let hiddenAt=0
  $('rightPane').innerHTML=`<div class="row paneHead businessHead"><b class="grow">目录结构</b>
   <button class="compact" title="撤销" aria-label="撤销" onclick="undoChapter()" ${formUndo.length?'':'disabled'}>↶ 撤销</button>
   <button class="compact" onclick="undoChapter(true)" ${formRedo.length?'':'disabled'}>重做</button>
   ${btn('新增同级','appendForm(false)','plus','compact')+btn('新增子级','appendForm(true)','plus','compact')+btn('','deleteForm()','trash-2','compact')}</div>
   <div class="branchNote">拖动 ⠿ 移动整章，放在行右侧中部可设为子级。${a.some(x=>x.fixedNumber!=null)?'招文指定编号保留。':''}${studio.d.out?'已有正文可在正文左栏直接拖动。':''}</div>
   <div class="chapters businessTree">${a.map((x,i)=>{
    const l=x.level
    if(hiddenAt&&l<=hiddenAt)hiddenAt=0
    const hide=hiddenAt>0,has=a[i+1]?.level>l
    if(!hide&&has&&folded.has(x))hiddenAt=l
    nums.length=l;nums[l-1]=(nums[l-1]||0)+1
    const n=biz?x.number:/^(第[一二三四五六七八九十百\d]+[章节]|[一二三四五六七八九十]+、|\d+(?:\.\d+)+\s)/.test(x.title)?'':nums.join('.')+'　'
    return `<div class="formRow" data-section="${i}" data-level="${l}" ${hide?'hidden':''} style="--level:${l};padding-left:${(l-1)*19+3}px">
     <button class="grip" title="拖动章节 · Alt 加方向键移动" aria-label="拖动${e(x.title)}">⠿</button>
     <button class="branchFold" ${has?'':'disabled'} aria-label="展开或折叠" onclick="Chapters.fold(${i})">${has?folded.has(x)?'▸':'▾':''}</button>
     <button class="grow branchTitle" onclick="Chapters.select(${i})"><span>${e(n+x.title)}</span><small>${grade(x)}${x.ids?.length?' · '+x.ids.length+' 项材料':''}${x.words?' · '+e(x.words)+' 字':''}</small></button>
     ${btn('','editForm('+i+')','pencil','compact')+btn('编写设置','pickChapter('+i+')','','compact formSetting')}</div>`
   }).join('')}</div>`
  const panel=$('rightPane').querySelector('.chapters')
  wire(panel,[...panel.querySelectorAll('.formRow')],move)
  panel.scrollTop=old;select(selectedChapter,false)
  panel.querySelector('.tracking')?.scrollIntoView({block:'nearest'})
 }
 function settings(x){
  const m=method(x)
  return `<div class="methodBar"><div><label for="method">本章编写方式 · AI 参与程度</label><select id="method" onchange="Chapters.switchMethod()">${(commercial()?(picker.i===-2?['free','source','manual']:['credit','free','source','manual']):['free','source','manual','local']).map(k=>`<option value="${k}" ${m===k?'selected':''}>${names[k]}</option>`).join('')}</select></div><div id="wordBox"><label for="words">目标字数</label><input id="words" type="number" min="1" value="${e(x.words)}" placeholder="按篇幅分配"></div></div>
   <div id="degree"><label>引用程度（引用越少，AI 改写越多）</label><div class="choiceRow">${Object.entries(degrees).map(([k,t])=>`<label><input type="radio" name="degree" onchange="Chapters.switchMethod()" value="${k}" ${(x.degree||'moderate')===k?'checked':''}>${t}</label>`).join('')}</div></div>
   <p class="methodHint" id="methodHint"></p>
   <div id="manualBox">${area('本章正文','manualText',x.manualText??x.body,'可留空进入编辑页编写',7)}</div>
   <details id="instructions"><summary>章节说明</summary>${area('编制要求','instruction',x.hint,'补充本章编写要求',3)}</details>
   <div id="excerptBox">${area('引用原文 · 也可在下方勾选资料','excerpt',x.excerpt,'可粘贴指定段落，按所选程度使用',2)}</div>`
 }
 function degree(){return modal.querySelector('input[name=degree]:checked')?.value||'moderate'}
 function switchMethod(){
  const m=get('method'),source=m==='source',model=m==='free'||source&&degree()!=='full'
  $('degree').hidden=!source;$('manualBox').hidden=m!=='manual'
  $('excerptBox').hidden=!source;$('instructions').hidden=!model&&m!=='credit'
  $('wordBox').hidden=!model;$('chooseMats').hidden=!(source||m==='credit')
  $('methodHint').textContent=({free:'按招文、采分点和本章要求撰写，不使用本章勾选材料。要控制 AI 改写程度，请选择「参考素材生成」。',manual:'保留本章输入的文字，不调用模型。',local:'依据招文相近原句摘编，不调用模型。',credit:'保留指定表样，按已选资信记录顺序填表。',source:{full:'不改写。依次插入选中材料的全文文字和粘贴原文，不含原件图片及版式。',moderate:'AI 保留适用的方法和关键表述，按本项目要求适度改写。',light:'AI 仅参考素材中的方法和结构，重新组织正文。'}[degree()]})[m]+(model?' 将发送项目资料至已配置模型。':'')
 }
 function read(){
  const mode=get('method')
  if(mode==='source'&&!picker.ids.length&&!get('excerpt').trim())throw Error('请勾选材料或粘贴原文')
  return {mode,manual:mode==='manual',ids:picker.ids,words:get('words'),hint:get('instruction'),manualText:get('manualText'),excerpt:get('excerpt'),degree:degree()}
 }
 function modelNeeded(x){return method(x)==='free'||method(x)==='source'&&x.degree!=='full'}
 function params(){
  const d=studio.d
  return {name:studio.title,company:d.company,mode:d.mode,question:d.question,project:studio.project,analysis:d.analysis,
   desktopContext:d.desktopContext,template:d.template,tender:d.tender,tenderName:d.tenderName,tenderVersion:d.tenderVersion,bid:d.bid,pins:d.pins,targetPages:d.targetPages,maxPages:d.maxPages,length:d.length,bidMode:d.bidMode,tables:d.tables,outlineMode:d.outlineMode,analysisMode:d.analysisMode}
 }
 function sourceOf(h){
  const key=s=>s.replace(/^[一二三四五六七八九十百]+、|^（[一二三四五六七八九十百]+）|^\d+[\d.]*\s*/,'').replace(/\s/g,'')
  return studio.d.chapters.find(x=>key(x.title)===key(h))||{title:h,level:1,ids:[]}
 }
 function heads(){return [...$('writer').querySelectorAll('h1,h2,h3,h4,h5,h6,h7,h8,h9')]}
 function range(i,branch){
  const all=Paper.fromText(Paper.serialize())
  const indices=all.map((x,j)=>x.k?.[0]==='h'?j:-1).filter(j=>j!==-1)
  const start=indices[i]
  if(start==null||indices.length!==heads().length)throw Error('标题或表格结构已更改，请重新选中标题')
  let j=i+1
  if(branch)while(indices[j]!=null&&all[indices[j]].k>all[start].k)j++
  return {all,start,end:indices[j]??all.length,indices}
 }
 function apply(all,i){
  const rich=Paper.header+all.map(x=>JSON.stringify(x)).join('\n')
  const before=Paper.serialize()
  Paper.render(rich);Paper.changed()
  record={before,after:Paper.serialize(),studio}
  $('revertBranch').hidden=false
  $('toc').querySelectorAll('button')[i]?.click()
 }
 function undo(){
  if(record?.studio!==studio||record.after!==Paper.serialize())return toast('正文已变化，请通过历史版本恢复，避免覆盖后续修改')
  Paper.render(record.before);Paper.changed();record=null;$('revertBranch').hidden=true
 }
 function bindEditor(tree){
  if(!studio||tree.id!=='toc'||!$('writer'))return
  const buttons=[...tree.querySelectorAll('button')],list=heads().map(h=>({level:+h.tagName[1],title:h.textContent.trim()}))
  buttons.forEach((x,i)=>{x.dataset.level=list[i].level;x.classList.add('dragTitle')})
  wire(tree,buttons,(from,to,zone)=>{
   const locked=x=>/^(目\s*录|投标文件|商务标|投标书|投标文件格式)$/.test(x.title)||x.title.endsWith('· 技术方案')
   if(studio.d.book)throw Error('固定版式请在可流式排版的正文稿中调整')
   const {offset,index,stop,delta}=moveBranch(list,from,to,zone,4)
   if(list.slice(from,stop).some(locked)||locked(list[to]))throw Error('请保留封面和自动目录的位置')
   const {all,start,end,indices}=range(from,true)
   const dest=indices[offset]??all.length
   if(dest===end&&delta===0)return
   const part=all.splice(start,end-start)
   for(const x of part)if(x.k[0]==='h')x.k='h'+(+x.k[1]+delta)
   all.splice(dest>=end?dest-part.length:dest,0,...part)
   apply(all,index)
   toast('已移动整章，正文原有编号保留，请核对附件位置')
  },true)
 }
 function rewrite(){
  const current=$('toc').querySelector('.now')
  if(!current)return toast('请先在左侧目录点选要编写的标题')
  const i=+current.dataset.jump
  const {all,start,end}=range(i,false)
  if(all[start].depth||all.slice(start+1,end).some(b=>b.tocLevel))return toast('自动目录请用目录工具更新')
  const x=sourceOf(current.title)
  const original=all.slice(start+1,end)
  const body=Paper.plain(Paper.header+original.map(x=>JSON.stringify(x)).join('\n'))
  const choice={...x,title:current.title,manualText:body,mode:['source','manual','free','local'].includes(x.mode)?x.mode:'free'}
  pickChapter(-2,choice)
  picker.rewrite={i,choice,rich:Paper.serialize()}
 }
 async function draft(){
  const {i,choice,rich}=picker.rewrite
  const chapter={...choice,...read()}
  const ai=modelNeeded(chapter)
  if(ai&&!cfg.model)throw Error('请先在系统设置中配置模型')
  if(chapter.mode==='credit')throw Error('资信填表请用右侧资信库的批量填表功能')
  const previous=picker,control=modal.querySelector('.foot .primary')
  control.disabled=true;control.textContent='生成中…'
  try{
   const r=await api('chapter/write',{...params(),chapter,useAI:ai,cfg:ai?cfg:{}})
   if(!modal.open||previous!==picker)return
   picker.proposal={chapter,rich,i}
   popup('核对本章建议稿','<p>替换仅影响当前标题下到下一个标题前的段落。包含表格或图片时只允许追加。</p>'+area('可继续修改','proposal',r.text,'',13),btn('取消','modal.close()')+btn('追加到本节','Chapters.accept(false)')+btn('替换本节文字','Chapters.accept(true)','','primary'))
  }finally{control.disabled=false;control.textContent='生成预览'}
 }
 function accept(replace){
  const {chapter,rich,i}=picker.proposal
  if(rich!==Paper.serialize())return $('modalmsg').textContent='正文已改变，请重新生成建议稿'
  const {all,start,end}=range(i,false)
  if(replace&&all.slice(start+1,end).some(x=>x.k!=='p'||x.r?.some(r=>r.jpeg)))return $('modalmsg').textContent='本节有表格或图片，请改为追加'
  const s=get('proposal')
  if(!s.trim())return $('modalmsg').textContent='请输入正文'
  all.splice(replace?start+1:end,replace?end-start-1:0,...Paper.fromText(s.replace(/^KL-PAPER-1\n/,'').replace(/^#{1,9}\s+/gm,'')))
  modal.close();apply(all,i)
  const x=sourceOf(chapter.title)
  if(studio.d.chapters.includes(x)){const {title,level,...settings}=chapter;Object.assign(x,settings)}
 }
 return {bindEditor,draw,select,fold,move,settings,switchMethod,read,params,modelNeeded,method,rewrite,draft,accept,undo}
})()
