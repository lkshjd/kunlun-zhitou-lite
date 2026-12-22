// 版式编辑直接操作原卷段落或单元格，原始证明图片保留在本机。
const Sheets=(()=>{
 let current
 function layoutReport(r){
  const list=items=>'<ul>'+items.map(v=>'<li>'+e(v)+'</li>').join('')+'</ul>'
  const source=studio.d.formSource==='bid'?'bid':'tender'
  const jump=(k,n)=>'modal.close();Original.attachment('+str(k)+',"",'+Number(n)+')'
  const rules=[...(r.instructions||[]),...r.rules].map(x=>'<p>'+(x.page?link((x.source==='bid'?'附件':'主文件')+'第 '+x.page+' 页',jump(x.source||'tender',x.page))+' ':'')+e(x.text)+'</p>').join('')
  const pages=r.pages.map(n=>btn('第 '+n+' 页',jump(source,n),'','btn compact')).join('')
  const styles=(r.styles||[]).map(t=>'<p>'+link('第 '+t.page+' 页',jump(source,t.page))+'　'+e(t.text)+'</p>').join('')
  const grids=r.tables.map(t=>'第 '+t.page+' 页　'+t.rows+' 行 × '+t.columns+' 列　合并 '+t.merges+' 处')
  popup('商务标排版依据','<section class="tenderReport"><p>'+e(r.source||'招标文件')+'</p>'+
   TenderLayout.summary(r)+'<h3>明确的商务排版要求</h3>'+(rules||'<p>未识别到可直接套用的商务排版条款。请核对招标原文。</p>')+
   '<h3>原件测量结果</h3><p>匹配 '+r.paragraphs+' 个段落和标题，恢复 '+r.tables.length+' 张表格。点击页码对照原件。</p>'+
   '<div class="formatSources">'+pages+'</div>'+list(grids)+
   (styles?'<details><summary>查看各页字体、字号和行距</summary>'+styles+'</details>':'')+
   '<p>字号、行距和缩进由原件估算。表格可随内容增高，缺少原字体时预览可能换行。请在分页预览中检查签章和跨页表格。</p>'+
   (r.warnings.length?'<h3>需要核对</h3>'+list(r.warnings):'')+
   (r.unmatched.length?'<details><summary>'+r.unmatched.length+' 个章节未匹配到独立样表</summary>'+list(r.unmatched)+'</details>':'')+'</section>',
   btn('返回正文','modal.close()','','btn primary'))
 }
 function mount(){
  const host=$('stepContent'),desk=host.querySelector('.desk'),owner=studio,d=owner.d
  if(!desk||!commercial())return
  const book=d.book,stack=[],future=[]
  const stage=document.createElement('div')
  stage.className='pageStudio';stage.hidden=true;host.append(stage)
  const top=document.createElement('div')
  top.className='pageMode'
  top.innerHTML='<button id="goLayout">'+(book?'版式编辑':'分页预览')+'</button><button id="goFlow">正文编辑</button>'
  host.prepend(top)
  host.classList.add('hasSheets')
  top.insertAdjacentHTML('beforeend','<span class="modeHint"></span><div class="grow"></div><button id="sideLeft">目录</button><button id="sideRight">资料</button>')
  $('sideLeft').insertAdjacentHTML('beforebegin','<button id="smOpen" onclick="Smart.open()">'+I('sparkles')+'智能推荐</button>')
  if(!book){
   $('smOpen').insertAdjacentHTML('beforebegin','<button id="formatTender" title="读取招标样表并另存排版副本">按招标原格式排版</button>')
   $('formatTender').insertAdjacentHTML('beforebegin','<button id="checkLayout">格式复核</button><button id="layoutSettings">格式设置</button>')
   $('smOpen').insertAdjacentHTML('beforebegin','<button id="fixedManage">企业固定材料</button>')
   $('fixedManage').onclick=()=>FixedMaterials.open()
   $('checkLayout').onclick=()=>TenderLayout.audit(owner)
   $('layoutSettings').onclick=()=>TenderLayout.settings(owner)
   $('formatTender').onclick=async()=>{
    if((dirty||!owner.id)&&!await saveStudio())return
    const r=await studioJob('正在核对商务条款、测量招标原表并另存副本…',()=>api('business/reformat',{doc:owner.id,rev:owner.rev}))
    if(!r||studio!==owner||dirty)return
    await refresh();await openDoc(r.id,0,'edit')
    if(studio?.id===r.id)layoutReport(r.report)
   }
   if(d.tenderLayout){
    $('formatTender').insertAdjacentHTML('afterend','<button id="tenderReport">排版依据</button>')
    $('tenderReport').onclick=()=>layoutReport(d.tenderLayout)
   }
  }
  if(!book&&d.supplements?.flow?.length)$('smOpen').insertAdjacentHTML('beforebegin','<button id="refillSelected" onclick="Smart.refill()" title="从卷内的已选原件补齐空白单元格，另存新稿">按已选材料补填</button>')
  stage.innerHTML=`<aside class="sheetNav"><div class="navHeader"><strong>文档目录</strong><small id="navCount"></small></div><input id="navFilter" type="search" placeholder="查找章节或页码" aria-label="筛选目录"><div id="pageLinks"></div></aside>
   <div class="pageMiddle">
    <div class="pageControls">
     <button id="sheetPrev" title="上一页" aria-label="上一页">${I('chevron-left')}</button>
     <input type="number" id="sheetNumber" aria-label="跳转页码" min="1" value="1"><span id="sheetTotal"></span>
     <button id="sheetNext" title="下一页" aria-label="下一页">${I('chevron-right')}</button>
     <i></i><button id="zoomLess" aria-label="缩小">−</button>
     <select id="sheetScale" aria-label="页面缩放"><option value="1">100%</option><option value="fit">整页</option><option value="width">页宽</option></select>
     <button id="zoomMore" aria-label="放大">＋</button>
     ${book?'<i></i><button id="layoutUndo" title="撤销版式修改" disabled>撤销</button><button id="layoutRedo" title="重做版式修改" disabled>重做</button>':''}
    </div>
    <div class="pageViewport" tabindex="0" aria-label="分页文档"><div id="sheetFrame"></div></div>
    <div class="sheetStatus"><span id="sheetMessage" role="status"></span><button class="link" id="currentProof">本页补件</button></div>
   </div>
   <aside class="sheetDetails"><div class="navHeader"><strong>当前章节</strong><span id="kindTag"></span></div>
    <div id="pageSupport"></div><h3>关联资料</h3><div id="pageAdvice"></div>
    <button class="btn" id="sourceLink">对照招标文件原件</button></aside>`
  let idx,page=1,data,serialNo=0,zoom='1',url='',items='',ready=false,edit=null,loading=false,gridTask
  const viewport=stage.querySelector('.pageViewport'),frame=$('sheetFrame')
  const alive=()=>owner===studio&&stage.isConnected
  const msg=(text,err=false)=>{if(alive()){$('sheetMessage').textContent=text;$('sheetMessage').classList.toggle('problem',err)}}
  const proofs=()=>d.supplements?.[book?'bound':'flow']||[]
  const format=(n)=>idx?.pages[n-1]
  const info=()=>({company:d.company,token:book?.token,items:proofs()})
  function toolbar(active){
   if(!alive())return
   $('goLayout').classList.toggle('active',active)
   $('goFlow').classList.toggle('active',!active)
   desk.inert=active;stage.hidden=!active
   top.querySelector('.modeHint').textContent=active?(book?'点击原页文字或表格修改，扫描件可在本页补换。':'预览按导出文件分页。返回正文可继续编写。'):'可修改段落、格式和表格结构。'+(book?'增删段落后请使用正文重排。':'')
   host.classList.remove('showLeft','showRight')
   host.classList.toggle('inLayout',active)
  }
  function route(){
   if(!owner.id||!alive())return
   const hash='#doc-'+owner.id+(stage.hidden?'-edit':'-page-'+page)
   if(location.hash!==hash)history.replaceState(null,'',location.pathname+location.search+hash)
  }
  const heading=n=>idx.toc.filter(x=>x[2]<=n).at(-1)?.[1]||'投标文件'
  function gotoBody(){
   Original.close();serialNo++;loading=false
   if(edit?.open)edit.close()
   toolbar(false);route();LivePages.refresh()
   const base=format(page)?.lines?.[0]
   const title=idx?heading(page):''
   const name=(!book&&idx?.inserted?.some(m=>m[1]===title))?idx.bodyNav?.filter(m=>m[2]<=page).at(-1)?.[1]||title:title
   if(!name)owner.recommend?.($('writer').querySelector('h1,h2')?.textContent||'')
   if(name){
    const dst=book&&Number.isInteger(base)?Paper.at(base):Array.from($('writer').querySelectorAll('h1,h2,h3,h4,h5,h6,h7,h8,h9')).find(x=>x.textContent===name)
    owner.recommend?.(name)
    if(dst){
     dst.scrollIntoView({block:'start'})
     const candidates=[...$('toc').querySelectorAll('button')]
     const item=candidates.find(x=>x.title===name)||candidates.find(x=>x.title.startsWith(name))
     candidates.forEach(x=>x.classList.toggle('now',x===item))
     if(item)item.scrollIntoView({block:'center'})
    }
   }
  }
  async function grids(){
   if(!book)return
   try{
    gridTask=gridTask||api('volume/grids',{token:book.token})
    const list=await gridTask
    if(alive())Paper.layouts(list)
   }catch(err){if(alive())toast('表格版式读取失败，请检查本机样卷')}
  }
  function nav(){
   const q=$('navFilter').value.trim().toLowerCase()
   $('pageLinks').innerHTML=idx.toc.filter(([l,h,n])=>!q||h.toLowerCase().includes(q)||String(n).includes(q)).map(([l,h,n])=>`<button style="--level:${Math.min(4,l)}" data-no="${n}" title="${e(h)}"><span>${e(h)}</span><small>${n}</small></button>`).join('')||empty(q?'没有匹配章节':'输入页码定位')
   markPage()
  }
  function markPage(){
   const buttons=[...$('pageLinks').querySelectorAll('button')]
   const b=buttons.filter(x=>+x.dataset.no<=page).at(-1)
   buttons.forEach(x=>x.classList.toggle('now',x===b))
   if(b){
    const panel=$('pageLinks')
    if(b.offsetTop<panel.scrollTop||b.offsetTop+b.offsetHeight>panel.scrollTop+panel.clientHeight)
      panel.scrollTop=b.offsetTop-panel.clientHeight*.38
   }
  }
  function fit(){
   if(!alive()||stage.hidden||!data)return
   const max=viewport.clientWidth-26,normal=data.w*96/72
   const w=zoom==='fit'?Math.min(max,(viewport.clientHeight-30)*data.w/data.h):zoom==='width'?max:Math.min(max,normal)*(+zoom)
   frame.style.width=Math.max(90,w)+'px'
   frame.style.aspectRatio=data.w+'/'+data.h
  }
  function scale(k){
   const next=Math.min(2.5,Math.max(.5,(Number(zoom)||1)+k))
   const sel=$('sheetScale')
   if(![...sel.options].some(o=>o.value===String(next)))sel.add(new Option(Math.round(next*100)+'%',String(next)))
   zoom=sel.value=String(next);fit()
  }
  function contextForPage(){
   const n=format(page).source
   const slot=book?.slots.find(x=>x.page===n)
   const title=heading(page)
   const bill=title.includes('费用')||title.includes('监理投标书')
   const {supervision:f={}}=d
   const row=(a,v)=>v?`<div><small>${a}</small><b>${e(v)}</b></div>`:''
   const price=d.out.match(/小写：(\d+)元/)?.[1]
   const days=d.out.match(/总工期：(\d+)天/)?.[1]
   const costs=d.out.split('\n').find(x=>x.startsWith('|')&&x.includes('监理费用合计'))?.split('|').filter(Boolean).at(-1)
   const content=slot?row('社保证明',slot.label)+row('材料要求',f.months||'按招标要求')+row('所在原页',n):bill?row('报价',price&&fmt(price)+' 元')+row('工期',days&&days+' 天')+row('最高限价',f.ceiling)+row('费用表合计',costs&&/^\d+$/.test(costs)?fmt(costs)+' 元':''):row('项目企业',d.company)+row('标段',f.lot)
   const descriptor=format(page).name||title
   $('pageSupport').innerHTML=`<h3>${e(descriptor)}</h3><div class="sheetFacts">${content}</div>`+(bill&&price&&costs&&price!==costs?'<p class="sheetWarning">费用表合计与投标报价不一致，请复核。</p>':'')
   const hits=book?.toc?.filter(([l,h,i])=>i<=n&&l===1)||[]
   const group=hits.at(-1)?.[1]||''
   const matches=pattern=>idx.toc.find(x=>pattern.test(x[1]))
   const dest=bill?[matches(/监理投标书/),matches(/监理费用构成/),matches(/人员配备|监理员配备/)]:slot?[matches(/项目总监理工程师情况/),matches(/监理员配备/),matches(/授权委托书/)]:[matches(/投标人基本情况/),matches(/企业资质证书$/),matches(/营业执照$/)]
   let shortcuts=dest.filter(x=>x&&x[2]!==page)
   if(/附件八|附件九|附件六|附件四/.test(group)&&!slot)shortcuts=idx.toc.filter(([l,t,i])=>i>page&&l>=2).slice(0,3)
   const auto=hint(title,group)
   $('pageAdvice').innerHTML=shortcuts.map(([l,h,i])=>`<button data-no="${i}"><span>${e(h)}</span><small>${i} 页</small></button>`).join('')+`<button id="browseChapter" class="link">查找${e(auto[1]||mats[auto[0]])} ${I('chevron-right')}</button>`
   $('browseChapter').onclick=()=>{gotoBody();assistantTab(auto[0]==='f'?'知识库':'资信库',...auto);host.classList.add('showRight')}
   $('kindTag').textContent=!book?'打印预览':!n?'补充材料':data.fields.length?(data.scans?'图文页':'可编辑'):'扫描件'
  }
  function display(rendered,reset=true){
   data=rendered;frame.replaceChildren()
   const img=new Image();img.alt='第 '+page+' 页';img.draggable=false
   img.src=rendered.image?'data:image/png;base64,'+rendered.image:url
   frame.append(img)
   for(const ref of (idx.links||[]).filter(x=>x.page===page)){
    const link=document.createElement('button')
    const [x,y,u,v]=ref.rect
    link.className='sheetIndexLink';link.type='button'
    link.title=ref.title+' · 第 '+ref.target+' 页'
    link.setAttribute('aria-label','跳至'+link.title)
    link.style.cssText='left:'+x*100+'%;top:'+y*100+'%;width:'+(u-x)*100+'%;height:'+(v-y)*100+'%'
    link.onclick=()=>go(ref.target)
    frame.append(link)
   }
   for(const [j,f] of data.fields.entries()){
    const tap=document.createElement('button')
    tap.type='button';tap.className='editableZone'
    tap.setAttribute('aria-label',(f.col>=0?'修改表格单元格':'修改文字')+' '+f.value.slice(0,42))
    tap.title=f.col>=0?'点击修改此单元格':'点击修改此段文字'
    for(const [x,y,x1,y1] of f.rects){
     const z=document.createElement('span')
     z.style.cssText='left:'+x/data.w*100+'%;top:'+y/data.h*100+'%;width:'+(x1-x)/data.w*100+'%;height:'+(y1-y)/data.h*100+'%'
     tap.append(z)
    }
    tap.onclick=()=>editBlock(j)
    tap.onfocus=()=>{const r=tap.firstChild.getBoundingClientRect(),v=viewport.getBoundingClientRect();if(r.top<v.top||r.top>v.bottom)viewport.scrollTop+=r.top-v.top-v.height*.3}
    frame.append(tap)
   }
   fit()
   if(reset)viewport.scrollTop=0
   contextForPage()
   msg(!book?'按整卷 PDF 分页预览':data.fields.length?'本页可编辑 '+data.fields.length+' 处'+(data.scans?'，含 '+data.scans+' 张原图':''):'此页为证明材料，可通过本页补件更新')
   frame.classList.remove('isBusy')
  }
  function linesAt(n,body=d.out){
   const [off,count]=format(n).lines
   return body.split('\n').slice(off,off+count)
  }
  async function render(n,body=d.out){
   if(!book){
    const blob=await api('volume/page',{key:idx.key,page:n},true)
    const u=URL.createObjectURL(blob),im=new Image();im.src=u;await im.decode()
    return {src:u,w:im.width*842/im.height,h:842,fields:[]}
   }
   const lines=linesAt(n,body)
   const r=await api('volume/sheet',{...info(),fingerprint:idx.fingerprint,page:n,lines})
   for(const f of r.fields)f.value=f.col>=0?lines[f.line].split('|')[f.col+1]:lines[f.line].replace(/^#{1,9} /,'')
   return r
  }
  async function go(n){
   if(!ready||!idx||!alive())return
   const k=++serialNo
   page=Math.max(1,Math.min(idx.count,Math.floor(+n||1)))
   $('sheetNumber').value=page;$('sheetPrev').disabled=page<=1;$('sheetNext').disabled=page>=idx.count
   host.classList.remove('showLeft','showRight')
   markPage();route()
   loading=true;msg('正在读取第 '+page+' 页…');frame.classList.add('isBusy')
   try{
    const r=await render(page)
    if(!alive()||serialNo!==k){if(r.src)URL.revokeObjectURL(r.src);return}
    if(r.src){URL.revokeObjectURL(url);url=r.src}
    display(r)
   }catch(err){
    if(serialNo===k&&alive()){data=null;frame.replaceChildren();frame.classList.remove('isBusy');msg(err.message,true);$('pageSupport').textContent=err.message;$('pageAdvice').replaceChildren()}
   }finally{if(k===serialNo)loading=false}
  }
  function adjust(field,value){
   const a=d.out.split('\n'),i=format(page).lines[0]+field.line
   if(field.col<0)a[i]=(a[i].match(/^#{1,9} /)?.[0]||'')+value
   else{const cells=a[i].split('|');cells[field.col+1]=value;a[i]=cells.join('|')}
   return a.join('\n')
  }
  async function commit(field,value){
   if(!value.trim()&&field.col===-1)throw Error('请保留段落内容，需要删段落时请进入正文编辑')
   if(/[\n\r|]/.test(value))throw Error('原版每次修改一段或一个单元格，不能插入换行或竖线')
   const next=adjust(field,value),line=format(page).lines[0]+field.line
   const visible=await render(page,next)
   if(!alive()||jobLock)throw Error('正在保存，请稍候重试')
   Paper.patch(line,field.col,value,next)
   display(visible,false)
   msg('修改已应用，整卷导出将使用此版面')
  }
  function historyButtons(){
   $('layoutUndo').disabled=!stack.length
   $('layoutRedo').disabled=!future.length
  }
  async function undo(redo){
   if(loading||jobLock)return
   const from=redo?future:stack,to=redo?stack:future,x=from.at(-1)
   if(!x)return
   if(page!==x.page)await go(x.page)
   if(!alive()||!data||page!==x.page||loading)return
   try{
    loading=true;host.inert=true
    await commit(x.field,redo?x.after:x.before);to.push(from.pop());historyButtons()
   }catch(err){msg(err.message,true)}
   finally{loading=false;host.inert=false}
  }
  function editBlock(i){
   if(loading||jobLock)return
   const f=data.fields[i],isCell=f.col>=0
   edit=document.createElement('dialog');edit.className='sheetChange'
   edit.innerHTML=`<h2>${isCell?'修改单元格':'修改段落'}</h2><small>第 ${page} 页　${e(heading(page))}</small>
   <label for="changeValue">${isCell?'单元格内容':'段落内容'}</label>
   <textarea rows="${isCell&&f.value.length<30?2:6}" id="changeValue" maxlength="4000"></textarea>
   <small>文字会在原位置排版。按 Ctrl + Enter 应用。</small><p role="alert"></p>
   <div class="foot"><button class="btn">取消</button><button class="primary">应用修改</button></div>`
   document.body.append(edit)
   const area=$('changeValue'),apply=edit.querySelector('.primary')
   area.value=f.value
   edit.onclose=ev=>ev.target.remove()
   edit.querySelector('.btn').onclick=()=>edit.close()
   edit.oncancel=ev=>{if(apply.disabled)ev.preventDefault()}
   area.onkeydown=ev=>{if((ev.ctrlKey||ev.metaKey)&&ev.key==='Enter'){ev.preventDefault();apply.click()}}
   apply.onclick=async()=>{
    if(f.value===area.value)return edit.close()
    apply.disabled=true;edit.querySelector('.btn').disabled=true;area.readOnly=true
    try{
     const after=area.value
     await commit(f,after);stack.push({field:f,before:f.value,after,page});future.length=0;historyButtons();edit.close()
    }catch(err){edit.querySelector('p').textContent=err.message}
    finally{apply.disabled=false;edit.querySelector('.btn').disabled=false;area.readOnly=false}
   }
   edit.showModal();area.select()
  }
  async function layout(at=page,title=''){
   if(!alive())return
   Original.close();toolbar(true)
   const k=++serialNo;ready=false
   frame.replaceChildren();msg('正在定位页面…')
   try{
    let next
    if(book)next=await api('volume/index',{...info(),text:d.out,tender:d.tender})
    else{
     next=await api('volume/build',{text:d.out,rich:d.rich_out||Paper.serialize(),name:owner.title,items:proofs()})
     const source=new Map(Object.entries(next.positions).map(([raw,display])=>[+display,+raw]))
     next.pages=Array.from({length:next.count},(_,i)=>({source:source.get(i+1)||0}))
     next.bodyNav=next.toc
     next.toc=[...next.toc,...next.inserted].sort((a,b)=>a[2]-b[2])
    }
    if(!alive()||k!==serialNo)return
    idx=next;ready=true;items=JSON.stringify(proofs())
    $('sheetTotal').textContent='/ '+idx.count
    $('sheetNumber').max=idx.count
    $('navCount').textContent=idx.toc.length+' 项'
    const selected=title&&idx.toc.find(x=>x[1]===title)
    nav();await go(selected?.[2]||at)
   }catch(err){
    if(alive()&&k===serialNo){gotoBody();toast(err.message)}
   }
  }
  function originPage(){
   if(!ready||!idx||stage.hidden)return 0
   return format(page).source||+Object.keys(idx.positions).filter(k=>idx.positions[k]<=page).at(-1)||0
  }
  current={layout,originPage,previewPage:()=>ready&&!stage.hidden&&!book?page:0,
   onClose:()=>{if(alive()&&items!==JSON.stringify(proofs())&&!stage.hidden){stack.length=0;future.length=0;if(book)historyButtons();layout(page)}},
   close:()=>{serialNo++;ro.disconnect();URL.revokeObjectURL(url);if(edit?.open)edit.close()}}
  let fitRequest
  const ro=new ResizeObserver(()=>{
   cancelAnimationFrame(fitRequest)
   fitRequest=requestAnimationFrame(fit)
  })
  ro.observe(viewport)
  $('goFlow').onclick=()=>{if(!stage.hidden){gotoBody();stack.length=0;future.length=0;if(book)historyButtons()}}
  $('goLayout').onclick=()=>{
   if(!stage.hidden)return
   const pos=$('toc').querySelector('.now')?.title
   layout(page,pos)
  }
  $('sideLeft').onclick=()=>{
   host.classList.remove('showRight')
   if(host.classList.toggle('showLeft')){
    if(!stage.hidden)markPage()
    else $('toc').querySelector('.now')?.scrollIntoView({block:'center'})
   }
  }
  $('sideRight').onclick=()=>{host.classList.remove('showLeft');host.classList.toggle('showRight')}
  $('sheetNumber').onchange=ev=>go(ev.target.value)
  $('sheetNumber').onkeydown=ev=>{if(ev.key==='Enter')ev.target.blur()}
  $('sheetScale').onchange=ev=>{zoom=ev.target.value;fit()}
  $('sheetPrev').onclick=()=>go(page-1);$('sheetNext').onclick=()=>go(page+1)
  $('zoomLess').onclick=()=>scale(-.25);$('zoomMore').onclick=()=>scale(.25)
  $('navFilter').oninput=nav
  $('pageLinks').onclick=$('pageAdvice').onclick=ev=>{const b=ev.target.closest('[data-no]');if(b)go(b.dataset.no)}
  $('sourceLink').onclick=()=>Original.attachment('tender',idx?heading(page):'')
  $('currentProof').onclick=()=>Volume.open(originPage())
  if(book){$('layoutUndo').onclick=()=>undo(false);$('layoutRedo').onclick=()=>undo(true)}
  viewport.onkeydown=ev=>{if(['ArrowRight','ArrowLeft'].includes(ev.key))go(page+(ev.key==='ArrowRight'?1:-1))}
  grids()
  const match=location.hash.match(/-page-(\d+)$/)
  if((book&&!location.hash.endsWith('-edit'))||match)layout(Number(match?.[1]||1))
  else toolbar(false)
 }
 function hint(title,group=''){
  if(/社保/.test(title))return ['f','社保']
  if(/财务|审计/.test(title))return ['money','财务']
  if(/简历|人员|监理员|总监|专业监理/.test(title)||/附件[四六]/.test(group))return ['s','']
  if(/类似|业绩|相近工程/.test(title)||group==='附件九')return ['p','']
  if(/获奖/.test(title))return ['a','']
  if(/费用|报价/.test(title))return ['f','监理费用']
  if(/仪器|设备/.test(title))return ['f','仪器']
  if(/营业执照/.test(title))return ['f','营业执照']
  if(/资质/.test(title))return ['q','工程监理']
  if(/投标书|投标函/.test(title))return ['f','监理投标书']
  return ['q','']
 }
 function close(){current?.close();current=null}
 return {mount,hint,close,origin:()=>current?.originPage()||0,previewPage:()=>current?.previewPage()||0,refresh:()=>{current?.onClose();LivePages.refresh()}}
})()
