// The editor remains a single contenteditable. Sheet borders, printed page
// numbers and gaps never become part of the saved document.
const LivePages=(()=>{
 let active
 function mount(owner){
  const root=$('writer'),panel=root.parentElement
  const stack=document.createElement('div'),paper=document.createElement('div')
  panel.classList.add('pagedEditor')
  stack.className='printStack';paper.className='printSheets';paper.setAttribute('aria-hidden','true')
  panel.prepend(stack);stack.append(paper,root)
  const info=document.createElement('div')
  info.className='liveInfo'
  info.innerHTML='<button type="button" id="currentPrintPage" title="跳到正文页"></button><span id="printState" role="status"></span>'
  const mode=$('stepContent').querySelector('.pageMode')
  if(mode){
   mode.querySelector('.modeHint').after(info)
  }else $('paperBar').append(info)
  const counter=info.firstChild,status=info.lastChild
  let serial=0,timer,running=false,pending=false,top=[],current=1,last,frame
  // 证明原页放在可编辑节点以外，按整卷页码预留空间，保存正文时不会重复写入。
  let observer,attachments=[],renderedItems='',clean=false
  const edits=new MutationObserver(()=>{clean=false})
  const track=()=>edits.observe(root,{childList:true,subtree:true,characterData:true,attributes:true})
  const picker=document.createElement('select')
  picker.id='inlineProofList';picker.hidden=true;picker.setAttribute('aria-label','跳转到已选附件')
  info.append(picker)
  let requested=Number(location.hash.match(/-proof-(\d+)$/)?.[1])||0
  function jump(num){
   const node=num?root.querySelector('figure.proofPicture[data-paper-page="'+Number(num)+'"]'):root.querySelector('figure.proofPicture')
   if(node){
    if(!last&&num)requested=num
    node.loadPicture();node.scrollIntoView({block:'start'})
    const link=$('toc').querySelector('.jumpPicture[data-print-no="'+node.dataset.paperPage+'"]')
    if(link){
     $('toc').querySelector('.viewingPicture')?.classList.remove('viewingPicture')
     link.classList.add('viewingPicture');link.scrollIntoView({block:'nearest'})
    }
   }else{
    const card=attachments.find(a=>!num||a.number===Number(num))
    if(card)panel.scrollTop=card.y
   }
  }
  picker.onchange=()=>{jump(+picker.value);picker.selectedIndex=0}
  const alive=()=>root.isConnected&&owner===studio
  const valid=()=>alive()&&root.clientWidth>0
  const content=()=>owner.d.rich_out||Paper.serialize()
  const items=()=>owner.d.supplements?.flow||[]
  function showNumber(){
   if(!last||!valid())return
   const cursor=panel.scrollTop+panel.clientHeight*.5
   const proof=attachments.find(a=>a.y<=cursor&&cursor<a.y+1149)
   if(proof){counter.textContent='附件 · 整卷 '+proof.number+' / '+last.total;return}
   current=1
   while(current<top.length&&top[current]<=cursor)current++
   counter.textContent='正文 '+current+' / '+last.count+(last.total!==last.count?'　整卷 '+last.positions[current]+' / '+last.total:'')
  }
  counter.onclick=async()=>{
   if(!last)return
   const n=Number(await deskPrompt('跳到正文第几页（1–'+last.count+'）',current))
   if(Number.isInteger(n)&&n>=1&&n<=top.length)panel.scrollTop=top[n-1]
  }
  panel.addEventListener('scroll',()=>{
   cancelAnimationFrame(frame);frame=requestAnimationFrame(showNumber)
  },{passive:true})
  function split(node,offset){
   const walk=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
   let t
   while(t=walk.nextNode()){
    if(offset<=t.length){
     const gap=document.createElement('span')
     gap.className='printSplit';gap.contentEditable='false';gap.setAttribute('aria-hidden','true')
     if(offset===t.length)t.after(gap)
     else t.splitText(offset).before(gap)
     return gap
    }
    offset-=t.length
   }
  }
  function dispose(){
   observer?.disconnect()
   for(const a of attachments)if(a.url)URL.revokeObjectURL(a.url)
   attachments=[]
  }
  async function showProof(a){
   if(a.loading||a.url||!a.card.isConnected)return
   a.loading=true
   try{
    const blob=await api('volume/attachment',{key:a.src.key,page:a.src.page},true)
    if(!alive()||!a.card.isConnected)return
    const img=document.createElement('img')
    a.url=URL.createObjectURL(blob)
    img.src=a.url;img.alt=a.src.name+' 第 '+a.src.page+' 页'
    a.card.querySelector('.proofLoad')?.remove()
    a.card.append(img)
   }catch{
    const retry=a.card.querySelector('.proofLoad')
    if(retry){retry.textContent='原件读取失败，点击重试';retry.onclick=()=>showProof(a)}
   }finally{a.loading=false}
  }
  function paint(data){
   edits.disconnect();clean=false
   const sel=getSelection()
   const caret=sel.rangeCount&&root.contains(sel.focusNode)?sel.getRangeAt(0).cloneRange():null
   caret?.collapse(false)
   const oldY=caret?.getBoundingClientRect().top
   const reference=oldY>panel.getBoundingClientRect().top&&oldY<panel.getBoundingClientRect().bottom
   const prev=panel.scrollTop
   root.querySelectorAll('.printSplit').forEach(x=>x.remove())
   // Splits can come from native Enter, which duplicates a styled paragraph.
   for(const n of root.querySelectorAll('[style*="--gap"]'))n.style.removeProperty('--gap')
   for(const n of root.querySelectorAll('[data-paper-page]')){
    delete n.dataset.paperPage
    n.style.removeProperty('--gap')
    n.style.removeProperty('--rowTop')
    n.style.removeProperty('--rowHeight')
    delete n.dataset.printRef
   }
   for(const t of root.querySelectorAll('table')){
    t.classList.remove('splitTable','printedIndex','printedList')
    t.style.removeProperty('--tableSpace')
   }
   const nodes=Paper.logicalNodes()
   nodes.forEach((node,i)=>{
    if(node.nodeType===1)node.toggleAttribute('data-empty-tail',i>=data.emptyTail)
    if(node.tagName==='TABLE'&&(data.rowCuts?.[i]||node.querySelector('[data-continuation]')))Paper.layoutRows(node,data.rowCuts?.[i])
   })
   const pageSettings=nodes.find(n=>n.dataset?.sheet)?.dataset.sheet
   const size={...JSON.parse(pageSettings||'{}'),...JSON.parse(root.dataset.pageOptions||'{}')}
   const sheetHeight=size.size==='Letter'?1056:1123
   stack.style.width=(size.size==='Letter'?816:794)+'px'
   const left=(size.left||26)*96/25.4,right=(size.right||26)*96/25.4
   root.style.paddingLeft=left+'px';root.style.paddingRight=right+'px'
   root.style.setProperty('--proof-height',Math.min(844,sheetHeight-((size.top||25)+(size.bottom||25))*96/25.4-62)+'px')
   const pages=Array.from({length:data.count},()=>[])

   for(const [i,row,num,y,offset] of data.marks){
    const block=nodes[i]
    if(!block||block.nodeType!==1)continue
    let n=block
    if(n.classList.contains('contentsLine')&&!n.dataset.separate)n.dataset.folio=data.refs?.[i]?.[0]||''
    if(block.tagName==='TABLE'){
     const style=block.printStyle||{}
     block.style.setProperty('--table-size',(style.z|| (block.rows[0]?.cells.length>=5?12:16))+'px')
     block.style.setProperty('--table-align',style.a||'center')
     n=block.rows[row]
     if(!n)continue
     if(data.refs?.[i]){
      block.classList.add(block.rows[0].cells.length===2?'printedIndex':'printedList')
      n.dataset.printRef=data.refs[i][row]??''
     }
    }
    if(offset)n=split(n,offset)
    if(!n)continue
    n.dataset.paperPage=num
    pages[num-1].push({n,y})
    if(n.tagName==='FIGURE'&&!n.proofPage){
     const pair=pages[num-1].filter(e=>e.n.tagName==='FIGURE'&&!e.n.proofPage)
     n.classList.remove('pairFront','pairBack','duo')
     if(pair.length===2){
      const a=pair[0].n
      if(a.querySelector('img').alt.includes('身份证')){
       a.classList.add('pairFront');n.classList.add('pairBack')
      }else{a.classList.add('duo');n.classList.add('duo')}
     }
    }

   }
   Paper.refreshProofs()
   const outline=$('toc').querySelectorAll('button[data-jump]')
   root.querySelectorAll('h1,h2,h3,h4,h5,h6,h7,h8,h9').forEach((h,i)=>{
    if(outline[i]&&h.dataset.paperPage){
     outline[i].dataset.printNo=data.positions[h.dataset.paperPage]
     outline[i].setAttribute('aria-label',h.textContent+'，整卷第 '+outline[i].dataset.printNo+' 页')
    }
   })
   for(const entries of pages){
    entries.forEach(({n,y},index)=>{
     if(n.tagName!=='TR')return
     const next=entries[index+1]
     if(!n.closest('table').printStyle?.fmt&&next?.n.tagName==='TR'&&next.n.closest('table')===n.closest('table')){
      n.style.setProperty('--rowHeight',Math.max(0,(next.y-y)*4/3)+'px')
     }
     if(index===0&&n.rowIndex)n.closest('table').classList.add('splitTable')
    })
   }
   const base=root.getBoundingClientRect().top
   const loc=n=>n.getBoundingClientRect().top-base
   // Read the browser's actual font metrics once before applying spacing.
   const starts=pages.map(a=>a.length?Math.min(...a.map(e=>loc(e.n))):null)
   const gaps=[],cards=document.createDocumentFragment()
   let end=0,added=0
   top=[]
   dispose()
   const pictures=root.querySelectorAll('figure.proofPicture')
   const total=pictures.length+Object.keys(data.inserts||{}).length
   picker.replaceChildren(new Option('证明图片 · '+total+' 张',''))
   for(const fig of pictures){
    const page=+fig.dataset.paperPage
    if(page)picker.add(new Option('第 '+data.positions[page]+' 页　'+fig.proofPage.caption,String(page)))
   }
   const options=new Set()
   function insertProof(number){
    const src=data.inserts?.[number]
    if(!src)return
    const card=document.createElement('div'),caption=document.createElement('span'),loading=document.createElement('button')
    card.className='printCard inlineProof';card.style.top=end+'px';card.style.height='1123px'
    card.dataset.whole=number
    caption.textContent='整卷第 '+number+' 页　·　'+src.name.replace(/\.pdf$/i,'')+'　·　原件第 '+src.page+' 页'
    loading.type='button';loading.className='proofLoad';loading.textContent='正在读取附件…'
    card.append(caption,loading);cards.append(card)
    if(!options.has(src.key)||src.page===1)picker.add(new Option('第 '+number+' 页　'+src.name,String(number)))
    options.add(src.key)
    attachments.push({card,number,src,y:end})
    end+=1149
   }
   for(let n=1;n<data.positions[1];n++)insertProof(n)
   pages.forEach((a,j)=>{
    const start=starts[j],no=j+1,whole=data.positions[no]
    const first=a.find(e=>loc(e.n)===start)
    let sheetTop=end
    if(first){
     const padding=first.y*4/3
     const space=Math.max(0,sheetTop+padding-start-added)
     const node=first.n.tagName==='TR'&&!first.n.rowIndex?first.n.closest('table'):first.n
     gaps.push([node,space])
     added+=space
     for(const e of a.slice(1)){
      if(e.n.tagName==='TR'&&e.n.rowIndex||e.n.classList.contains('pairBack'))continue
      const extra=Math.max(0,sheetTop+e.y*4/3-loc(e.n)-added)
      const target=e.n.tagName==='TR'?e.n.closest('table'):e.n
      if(extra){gaps.push([target,extra]);added+=extra}
     }
    }
    const bottom=sheetTop+sheetHeight
    const card=document.createElement('div')
    card.className='printCard'
    card.style.top=sheetTop+'px';card.style.height=(bottom-sheetTop)+'px'
    const header=document.createElement('span'),footer=document.createElement('small')
    header.textContent='正文第 '+no+' 页'+(data.total===data.count?'':'   ·   整卷第 '+whole+' 页')
    if(size.header)header.textContent=size.header
    const count=(data.positions[no+1]??data.total+1)-whole-1
    footer.textContent=count>0?'本页后附 '+count+' 页材料　·　整卷第 '+(whole+1)+'–'+(whole+count)+' 页':'—  '+no+'  —'
    if(size.footer!==undefined)footer.textContent=size.footer.replaceAll('{页码}',String(no))
    card.append(header,footer)
    if(first?.n.tagName==='TR'&&first.n.rowIndex){
     const table=first.n.closest('table'),head=table.rows[0]
     const repeated=['序号','编号','章节','项目','项目或指标','核对项目','核对范围','事项','需附资料']
     if(table.printStyle?.fmt?.headers??repeated.includes(head.cells[0]?.textContent.trim())){
      const copy=table.cloneNode(false)
      copy.className='pageRepeat'+(table.printStyle?.fmt?' tenderForm':'')
      const cols=table.querySelector('colgroup')
      if(cols)copy.append(cols.cloneNode(true))
      const rows=Math.max(1,...Array.from(head.cells,c=>c.rowSpan))
      for(let k=0;k<rows&&k<table.rows.length;k++)copy.append(table.rows[k].cloneNode(true))
      copy.style.top=Math.max(49,first.y*4/3-head.getBoundingClientRect().height*rows)+'px'
      card.append(copy)
     }
    }
    cards.append(card)
    top.push(sheetTop);end=bottom+26
    for(let k=1;k<=count;k++)insertProof(whole+k)
   })
   for(const [n,space] of gaps){
    if(n.tagName==='TR'){
     const table=n.closest('table')
     const sum=space+(parseFloat(table.style.getPropertyValue('--tableSpace'))||0)
     table.style.setProperty('--tableSpace',sum+'px')
     for(const row of Array.from(table.rows).slice(n.rowIndex))row.style.setProperty('--rowTop',sum+'px')
     continue
    }
    n.style.setProperty('--gap',space+'px')
    if(n.tagName==='TABLE')n.dataset.paperPage=n.rows[0].dataset.paperPage
   }
   paper.replaceChildren(cards)
   picker.hidden=!total
   paper.setAttribute('aria-hidden',String(!attachments.length))
   observer=new IntersectionObserver(changes=>{
    for(const x of changes){
     const a=attachments.find(v=>v.card===x.target)
     if(!a)continue
     if(x.isIntersecting)showProof(a)
     else if(a.url){
      URL.revokeObjectURL(a.url);a.url=null
      const loading=document.createElement('button')
      loading.type='button';loading.className='proofLoad';loading.textContent='正在读取附件…'
      a.card.querySelector('img')?.replaceWith(loading)
     }
    }
   },{root:panel,rootMargin:'1250px 0px'})
   for(const a of attachments)observer.observe(a.card)
   stack.style.minHeight=end+'px'
   last=data
   renderedItems=JSON.stringify(items());clean=true;track()
   if(reference)panel.scrollTop=prev+caret.getBoundingClientRect().top-oldY
   else if(prev)panel.scrollTop=prev
   showNumber()
   status.textContent=data.warning?'附件需核对':'已分页'
   status.title=data.warning||'分页预览和整卷 PDF 使用当前页码'
   status.dataset.state=data.warning?'warning':'ready'
   if(requested){jump(requested);requested=0}
  }
  async function load(){
   if(!alive())return
   if(running){pending=true;return}
   if(Paper.composing()){timer=setTimeout(load,400);return}
   if(!valid())return
   const token=serial
   running=true;pending=false
   try{
    await document.fonts.ready
    await Promise.all(Array.from(root.querySelectorAll('img:not(.proofPicture img)'),img=>img.decode().catch(()=>{})))
    if(token!==serial||!valid())return
    if(Paper.composing()){schedule();return}
    const data=await api('volume/pagination',{rich:content(),items:items()})
    if(token===serial&&valid())paint(data)
   }catch(err){
    if(token===serial&&alive()){
     status.textContent='分页失败 · 点击重试';status.title=err.message;status.dataset.state='warning'
    }
   }finally{running=false;if(pending){pending=false;load()}}
  }
  function schedule(ms=750){
   if(!alive())return
   clean=false;serial++;clearTimeout(timer)
   status.dataset.state='busy';status.textContent='正在排版…'
   timer=setTimeout(load,ms)
  }
  status.onclick=()=>schedule(0)
  async function flush(){
   if(!valid()||Paper.composing())throw Error('请完成当前输入后再进行排版。')
   clearTimeout(timer);pending=false
   const token=++serial
   if(edits.takeRecords().length)clean=false
   if(clean&&last&&renderedItems===JSON.stringify(items())&&document.fonts.status==='loaded')return last
   await document.fonts.ready
   await Promise.all(Array.from(root.querySelectorAll('img:not(.proofPicture img)'),img=>img.decode().catch(()=>{})))
   const data=await api('volume/pagination',{rich:content(),items:items()})
   if(!valid()||token!==serial)throw Error('正文已更改，请重新预览。')
   paint(data)
   return data
  }
  active?.dispose();active={schedule,root,dispose:()=>{serial++;clearTimeout(timer);cancelAnimationFrame(frame);edits.disconnect();dispose()},jump,flush}
  schedule(0)
 }
 return {mount,flush:()=>active?.flush(),jump:num=>active?.jump(num),change:()=>active?.schedule(),refresh:()=>active?.schedule(0),close:()=>{active?.dispose();active=null}}
})()
