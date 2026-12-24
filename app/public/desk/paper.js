// Electron does not implement window.prompt. Restore the editor selection when the modal closes.
function deskPrompt(label,value=''){
 const previous=document.activeElement,selection=getSelection()
 const range=selection.rangeCount?selection.getRangeAt(0).cloneRange():null
 const dialog=document.createElement('dialog')
 dialog.style.cssText='width:min(424px,94vw);padding:22px 24px;border:none;border-radius:14px;background:white;box-shadow:0 16px 52px #12284526'
 dialog.innerHTML='<form method="dialog"><label style="display:block;margin:0 0 14px;white-space:pre-line;font-weight:600" for="deskPromptValue"></label><input id="deskPromptValue" autofocus autocomplete="off"><div class="actions" style="justify-content:flex-end;margin-top:20px"><button type="button" class="btn">取消</button><button value="ok" class="primary">确定</button></div></form>'
 dialog.querySelector('label').textContent=label
 const input=dialog.querySelector('input')
 input.value=value
 dialog.querySelector('.btn').onclick=()=>dialog.close()
 document.body.append(dialog)
 return new Promise(resolve=>{
  dialog.onclose=()=>{
   const result=dialog.returnValue==='ok'?input.value:null
   dialog.remove()
   if(previous?.isConnected)previous.focus({preventScroll:true})
   if(range?.commonAncestorContainer.isConnected){selection.removeAllRanges();selection.addRange(range)}
   resolve(result)
  }
  dialog.showModal();input.select()
 })
}
// 每段独立存储。共享端只接收文本、段落和字符属性，绝不执行文档里的 HTML。
const Paper=(()=>{
 const header='KL-PAPER-1\n'
 const enc=v=>String(v??'').replace(/[&<>"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]))
 let root,tree,bar,notify,range,locked,selected='',composing=false,layouts=[]
 const families=['宋体','黑体','仿宋','楷体','仿宋_GB2312','楷体_GB2312','微软雅黑','Arial']
 const canPrintSize=v=>Number.isFinite(v)&&v>=8&&v<=96
 const sizes=[10,12,14,16,18,21,24,28,32,36]
 const blockTags=/^(H[1-9]|DIV|P|LI|UL|OL|BLOCKQUOTE|TABLE)$/
 function runs(node,style={},dst=[]){
  for(const x of node.childNodes){
   if(x.nodeType===3){
    if(x.data)dst.push({t:x.data.replace(/\u00a0/g,' '),...style})
    continue
   }
   if(x.nodeType!==1)continue
   if(x.classList.contains('printSplit')||x.classList.contains('formWrap'))continue
   if(x.tagName==='IMG'&&x.src.startsWith('data:image/jpeg;base64,')){
    dst.push({t:'',jpeg:x.src.split(',')[1],cm:Number(x.dataset.cm)||12});continue
   }
   if(x.tagName==='BR'){if(x.nextSibling)dst.push({t:'\n'});continue}
   const m={...style},s=x.style
   if(/^(B|STRONG)$/.test(x.tagName)||s.fontWeight==='bold'||Number(s.fontWeight)>=600)m.b=1
   if(/^(I|EM)$/.test(x.tagName)||s.fontStyle==='italic')m.i=1
   if(x.tagName==='U'||s.textDecoration.includes('underline'))m.u=1
   if(['S','STRIKE'].includes(x.tagName)||s.textDecoration.includes('line-through'))m.s=1
   const name=(s.fontFamily||x.face||'').replace(/["']/g,'')
   if(families.includes(name))m.f=name
   if(s.fontSize.endsWith('px'))m.z=parseFloat(s.fontSize)
   if(s.color||x.color)m.c=s.color||x.color
   if(s.backgroundColor)m.bg=s.backgroundColor
   if(blockTags.test(x.tagName)&&dst.length)dst.push({t:'\n'})
   runs(x,m,dst)
  }
  return dst
 }
 // The editor displays extra rows only while paginated. Collapse them back
 // into the original cells before measuring, editing structure or saving.
 function layoutRows(table,cuts=[]){
  const selection=getSelection()
  const focus=selection?.isCollapsed&&table.contains(selection.focusNode)?selection.focusNode:null
  let saved
  if(focus){
   const cell=(focus.nodeType===1?focus:focus.parentElement).closest('td')
   if(cell){
    const r=document.createRange();r.selectNodeContents(cell);r.setEnd(focus,selection.focusOffset)
    let offset=r.toString().length,row=cell.parentElement
    while(row.dataset.continuation&&row.previousElementSibling){
     row=row.previousElementSibling;offset+=row.cells[cell.cellIndex].textContent.length
    }
    saved={row,column:cell.cellIndex,offset}
   }
  }
  let head
  for(const row of [...table.rows]){
   if(!row.dataset.continuation||!head||head.cells.length!==row.cells.length){head=row;continue}
   for(const cell of row.cells)head.cells[cell.cellIndex].append(...cell.childNodes)
   row.remove()
  }
  const originals=[...table.rows]
  for(const [i,columns] of cuts){
   const row=originals[i]
   if(!row)continue
   // Work backwards so offsets always refer to the original cell.
   for(let part=Math.max(...columns.map(a=>a.length))-1;part>=0;part--){
    const tail=row.cloneNode(false)
    tail.dataset.continuation='1'
    for(const [k,cell] of [...row.cells].entries()){
     const next=cell.cloneNode(false)
     tail.append(next)
     let offset=columns[k][part]
     if(!offset)continue
     const walk=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT)
     for(let t=walk.nextNode();t;t=walk.nextNode()){
      if(offset>t.length){offset-=t.length;continue}
      const range=document.createRange()
      range.selectNodeContents(cell);range.setStart(t,offset)
      next.append(range.extractContents());break
     }
    }
    row.after(tail)
   }
  }
  if(saved){
   let {row,column,offset}=saved
   do{
    const walk=document.createTreeWalker(row.cells[column],NodeFilter.SHOW_TEXT)
    for(let t=walk.nextNode();t;t=walk.nextNode()){
     if(offset<=t.length){selection.collapse(t,offset);return}
     offset-=t.length
    }
    row=row.nextElementSibling
   }while(row?.dataset.continuation)
  }
 }
 function blocks(){
  const order=logicalNodes()
  let list=[]
  function add(x){
   if(x.nodeType===3){list.push({k:'p',r:[{t:x.data}]});return}
   if(x.nodeType===1&&x.querySelector('table')&&x.tagName!=='TABLE'){
    Array.from(x.childNodes).forEach(add);return
   }
   if(x.nodeType!==1)return
   if(x.proofPage){list.push({...x.proofPage});return}
   if(x.tagName==='FIGURE'&&x.querySelector('img')){
    const img=x.querySelector('img')
    list.push({k:'photo',jpeg:img.src.split(',')[1],caption:img.alt})
   }else if(x.tagName==='TABLE'){
    const logical=x.querySelector('[data-continuation]')?x.cloneNode(true):x
    if(logical!==x)layoutRows(logical)
    list.push({k:'table',rows:Array.from(logical.rows,y=>Array.from(y.cells,z=>runs(z))),...(x.gridInfo?{grid:x.gridInfo}:{}),...x.printStyle})
   }else if(['OL','UL'].includes(x.tagName))Array.from(x.children).forEach(add)
   else{
    let v={k:/^H[1-9]$/.test(x.tagName)?x.tagName.toLowerCase():'p',r:runs(x)}
    if(x.dataset.pageBreak)v.breakBefore=true
    if(x.dataset.tenderStyle){
     v.fmt=JSON.parse(x.dataset.tenderStyle)
     if(v.fmt.wrapAt&&v.r.every(run=>Object.keys(run).length===1&&'t' in run))v.r=[{t:v.r.map(run=>run.t).join('')}]
     if(x.style.lineHeight)delete v.fmt.line
     if(x.style.fontSize)v.fmt.pt=Math.round(parseFloat(x.style.fontSize)*1.5)/2
    }
    if(x.dataset.omit)v.omitFromContents=true
    if(x.dataset.flowHeading&&v.k.startsWith('h'))v.flowHeading=true
    if(x===contents&&x.dataset.depth){v.depth=+x.dataset.depth;if(x.dataset.extra)v.extra=true}
    if(x.classList.contains('contentsLine')){
     v.tocLevel=+x.dataset.level
     if(x.dataset.separate)v.separate=true
     else v.target=order.indexOf(x.targetHeading)
    }
    if(x.tagName==='LI')v.r.unshift({t:'• '})
    if(x.style.textAlign)v.a=x.style.textAlign
    if(x.style.lineHeight)v.l=x.style.lineHeight
    if(x.style.marginLeft)v.m=parseInt(x.style.marginLeft)
    if(x.style.fontFamily)v.f=x.style.fontFamily.replace(/["']/g,'')
    if(x.style.fontSize)v.z=parseFloat(x.style.fontSize)
    list.push(v)
   }
  }
  order.forEach(add)
  if(list.length&&Object.keys(sheet).length)list[0].pageOptions=sheet
  return list
 }
 function serialize(){return header+blocks().map(x=>JSON.stringify(x)).join('\n')}
 function fromText(value){
  let parts=[]
  if(value.startsWith(header)){
   try{return value.slice(header.length).split('\n').filter(Boolean).map(x=>JSON.parse(x))}catch{}
  }
  for(let line of value.split(/\r?\n/)){
   if(/^\|.+\|$/.test(line.trim())){
    if(/^\|[-:| ]+\|$/.test(line.trim())&&line.includes('-'))continue
    if(parts.at(-1)?.k!=='table')parts.push({k:'table',rows:[]})
    parts.at(-1).rows.push(line.trim().slice(1,-1).split('|').map(x=>[{t:x.trim()}]))
   }else{
    const m=line.match(/^(#{1,9})\s+/)
    parts.push({k:m?'h'+m[1].length:'p',r:line.slice(m?.[0].length||0).split('**').map((t,i)=>i%2?{t,b:1}:{t})})
   }
  }
  return parts
 }
 function plain(value){
  return fromText(value).map(b=>b.k==='photo'?'〔证明图片〕'+b.caption:b.k==='table'?b.rows.map(r=>'|'+r.map(c=>c.map(x=>x.jpeg?'〔图片〕':x.t).join('')).join('|')+'|').join('\n'):(b.k[0]==='h'?'#'.repeat(Number(b.k[1]))+' ':'')+b.r.map(x=>x.jpeg?'〔图片〕':x.t).join('')).join('\n')
 }
 function putRuns(node,rs){
  for(let x of rs){
   if(x.jpeg){node.append(inlineImage(x.jpeg,x.cm));continue}
   if(!x.t)continue
   if(!x.b&&!x.i&&!x.u&&!x.s&&!x.f&&!x.z&&!x.c&&!x.bg){
    node.append(document.createTextNode(x.t));continue
   }
   let span=document.createElement('span')
   span.textContent=x.t
   let s=span.style
   if(x.b)s.fontWeight='bold'
   if(x.i)s.fontStyle='italic'
   if(x.u||x.s)s.textDecoration=[x.u?'underline':'',x.s?'line-through':''].join(' ').trim()
   if(families.includes(x.f))s.fontFamily=x.f
   if(canPrintSize(x.z))s.fontSize=x.z+'px'
   if(x.c)s.color=x.c
   if(x.bg)s.backgroundColor=x.bg
   node.append(span.style.cssText?span:document.createTextNode(x.t))
  }
  if(!node.firstChild)node.append(document.createElement('br'))
 }
 function logicalNodes(){
  const nodes=Array.from(root.childNodes)
  for(const t of root.querySelectorAll('table')){
   if(t.afterText?.length&&nodes.includes(t)&&t.afterText.every(n=>nodes.includes(n)&&nodes.indexOf(n)>nodes.indexOf(t))){
    nodes.splice(nodes.indexOf(t),1);nodes.splice(nodes.indexOf(t.afterText.at(-1))+1,0,t)
   }
  }
  return nodes
 }
 function locate(i){
  for(const n of logicalNodes()){
   const rows=n.tagName==='TABLE'?[...n.rows].filter(r=>!r.dataset.continuation):null
   const size=rows?rows.length:1
   if(i<size)return rows?rows[i]:n
   i-=size
  }
 }
 function applyGrid(t,g){
  if(!g?.widths?.length||t.rows.length!==g.n||[...t.rows].some(r=>r.cells.length!==g.widths.length))return
  if(!g.widths.every(x=>Number.isFinite(x)&&x>0&&x<=100))return
  const group=document.createElement('colgroup')
  for(const x of g.widths){const col=document.createElement('col');col.style.width=x+'%';group.append(col)}
  t.prepend(group);t.classList.add('layoutGrid')
  for(const span of g.merges||[]){
   if(!Array.isArray(span)||span.length!==4||!span.every(Number.isInteger))continue
   const [i,j,r,c]=span
   if(i<0||j<0||r<1||c<1||i+r>t.rows.length||j+c>g.widths.length)continue
   const cell=t.rows[i].cells[j],slots=[]
   for(let y=i;y<i+r;y++)for(let x=j;x<j+c;x++)if(y!==i||x!==j)slots.push(t.rows[y].cells[x])
   if(slots.some(x=>x.textContent))continue
   cell.rowSpan=r;cell.colSpan=c
   slots.forEach(x=>x.classList.add('covered'))
  }
  for(const cell of t.querySelectorAll('td'))cell.classList.toggle('longText',cell.textContent.length>30)
  t.gridInfo=g
 }
 function adorn(list){
  layouts=list
  if(!root)return
  const tables=[...root.querySelectorAll('table')]
  tables.forEach((t,i)=>{
   const g=list[i]
   if(!t.gridInfo&&g&&g.head.every((x,j)=>t.rows[0]?.cells[j]?.textContent===x))applyGrid(t,g)
   if(!t.afterText&&t.textContent.includes('监理费用合计')&&t.textContent.includes('人数A')){
    let n=t.previousElementSibling,after=[]
    while(n?.tagName==='P'&&after.length<10){after.unshift(n);n=n.previousElementSibling}
    if(n?.textContent.includes('监理费用构成明细表')&&after.some(x=>x.textContent.includes('投标人：'))){
     t.afterText=after;after[0].before(t)
    }
   }
  })
  if(tables.length&&root.firstElementChild?.textContent==='二、投标函'){
   for(const h of root.querySelectorAll('h1,h2')){
    h.classList.toggle('formBreak',/^附件[二三四五六七八九十]$/.test(h.textContent))
    h.classList.toggle('formTitle',/^（[一二三四五六七八九十]+）/.test(h.textContent))
   }
   for(const p of root.querySelectorAll('p'))p.classList.toggle('signature',/^(投标人：|法定代表人：|\d{4}年\d+月\d+日$)/.test(p.textContent))
  }
 }
 function patch(i,col,value,expected){
  const n=locate(i),target=col<0?n:n?.cells?.[col]
  if(!target||target.classList?.contains('covered'))throw Error('找不到对应字段，请重新打开文档')
  const old=target.innerHTML
  const fragments=runs(target),text=fragments.map(r=>r.t).join('')
  let start=0,end=0
  while(start<Math.min(value.length,text.length)&&value[start]===text[start])start++
  while(end<Math.min(value.length,text.length)-start&&value.at(-1-end)===text.at(-1-end))end++
  const replaced=[]
  let pos=0,inserted=false
  for(const r of fragments){
   const next=pos+r.t.length
   if(pos<start)replaced.push({...r,t:r.t.slice(0,start-pos)})
   if(!inserted&&(next>start||next===text.length)){
    replaced.push({...r,t:value.slice(start,value.length-end)})
    inserted=true
   }
   if(next>text.length-end)replaced.push({...r,t:r.t.slice(Math.max(0,text.length-end-pos))})
   pos=next
  }
  target.replaceChildren()
  putRuns(target,inserted?replaced:[{t:value}])
  if(plain(serialize())!==expected){target.innerHTML=old;throw Error('正文格式已变化，请在正文编辑中修改')}
  change()
 }
 // 正文保存逐页图片引用，避免每次键入和自动保存传输整卷的图像数据。
 let pictureObserver
 function proofFigure(b){
  const node=document.createElement('figure'),img=document.createElement('img')
  const caption=document.createElement('figcaption'),retry=document.createElement('button')
  node.contentEditable='false';node.className='proofPicture'
  node.proofPage={k:'photo',caption:b.caption,proofKey:b.proofKey,proofPage:b.proofPage}
  caption.textContent=img.alt=b.caption
  img.draggable=false
  retry.type='button';retry.textContent='正在读取证明图片…'
  node.append(img,caption,retry)
  node.loadPicture=async()=>{
   if(node.loading||!node.isConnected||img.naturalWidth)return
   node.loading=true;retry.disabled=true
   try{
    const file=await (root.id==='writer'?api('volume/photo',{key:b.proofKey,page:b.proofPage},true):teamPicture(b))
    if(!node.isConnected)return
    const src=URL.createObjectURL(file)
    try{img.src=src;await img.decode()}finally{URL.revokeObjectURL(src)}
    retry.hidden=true
   }catch{
    retry.textContent='证明图片读取失败，点击重试';retry.disabled=false
   }finally{node.loading=false}
  }
  retry.onclick=node.loadPicture
  pictureObserver.observe(node)
  return node
 }
 function renderForm(elem,b){
  const f=b.fmt
  if(!f)return
  elem.classList.add('tenderForm')
  if(f.sheet)elem.dataset.sheet=JSON.stringify(f.sheet)
  if(f.page)elem.title='参照招标原件第 '+f.page+' 页'
  const style=elem.style
  if(Number.isFinite(f.left))style.setProperty('--form-left',(f.left-(f.sheet?.left||26)*72/25.4)+'pt')
  if(b.k==='table'){
   elem.printStyle.fmt=f
   if(f.form==='cardFrames')elem.classList.add('cardFrames')
   if(f.bold)style.fontWeight='bold'
   if(families.includes(b.f))style.fontFamily=elem.printStyle.f=b.f
   if(Number.isFinite(f.width))style.width=f.width+'pt'
   for(const tr of elem.rows){
    const i=tr.rowIndex,pt=f.rowPts?.[i]||f.rowPts?.at(-1)||f.pt||12
    tr.style.fontSize=pt+'pt'
    tr.style.lineHeight=f.line?f.line+'pt':f.multiple||((Math.round(pt*(f.form==='staff'?11.6:12.5))/10)+'pt')
    const h=f.heights?.[i]||f.heights?.at(-1)
    if(h)tr.style.height=h+'pt'
    for(const cell of tr.cells)if(/^[0-9-]+$/.test(cell.textContent))cell.style.fontFamily='Times New Roman,serif'
   }
  }else{
   elem.dataset.tenderStyle=JSON.stringify(f)
   if(Number.isFinite(f.right))style.marginRight=(f.right-(f.sheet?.right||26)*72/25.4)+'pt'
   style.fontWeight=f.bold?'bold':'normal'
   if(Number.isFinite(f.indent))style.textIndent=f.indent+'pt'
   if(Number.isFinite(f.before))style.paddingTop=f.before+'pt'
   if(Number.isFinite(f.after))style.paddingBottom=f.after+'pt'
   if(f.line)style.setProperty('--form-line',Number(f.line)+'pt')
   if(f.wrapAt&&elem.childNodes.length===1&&elem.firstChild.nodeType===3&&elem.firstChild.length>f.wrapAt){
    const br=document.createElement('br');br.className='formWrap'
    elem.firstChild.splitText(f.wrapAt).before(br)
   }
  }
 }
 function render(value){
  if(!root)return
  const focus=inside(),pos=cursor(),scroll=root.parentElement.scrollTop
  range=null;selected=''
  let buf=document.createDocumentFragment()
  pictureObserver?.disconnect()
  pictureObserver=new IntersectionObserver(changes=>{
   for(const x of changes)if(x.isIntersecting)x.target.loadPicture()
  },{rootMargin:'1600px 0px'})
  const data=fromText(value||'')
  sheet=data[0]?.pageOptions||{}
  root.dataset.pageOptions=JSON.stringify(sheet)
  for(const b of data){
   if(b.k==='photo'&&b.proofKey){buf.append(proofFigure(b));continue}
   let elem=document.createElement(/^(h[1-9]|table)$/.test(b.k)?b.k:'p')
   if(b.k==='photo'){
    elem=document.createElement('figure')
    elem.contentEditable='false'
    const img=document.createElement('img'),label=document.createElement('figcaption')
    img.alt=label.textContent=b.caption;img.src='data:image/jpeg;base64,'+b.jpeg
    elem.append(img,label)
   }else if(b.k==='table'){
    for(let row of b.rows){
     let tr=elem.insertRow()
     for(let cell of row)putRuns(tr.insertCell(),cell)
    }
    elem.printStyle={}
    if(['center','left','right','justify'].includes(b.a))elem.printStyle.a=b.a
    if(+b.l>=1&&+b.l<=4)elem.printStyle.l=+b.l
    if(canPrintSize(b.z))elem.printStyle.z=b.z
    if(b.grid)applyGrid(elem,b.grid)
   }else{
    if(b.tocLevel)elem=tocLine(b.r.map(r=>r.t).join(''),b.tocLevel,b.separate)
    else putRuns(elem,b.r)
    if(b.flowHeading)elem.dataset.flowHeading='1'
    if(b.omitFromContents)elem.dataset.omit='1'
    if(b.depth&&elem.matches(heading)){elem.dataset.depth=b.depth;if(b.extra)elem.dataset.extra='1'}
    if(b.breakBefore)elem.dataset.pageBreak='1'
    if(b.a)elem.style.textAlign=b.a
    if(b.l)elem.style.lineHeight=b.l
    if(b.m)elem.style.marginLeft=Math.min(200,b.m)+'px'
    if(families.includes(b.f))elem.style.fontFamily=b.f
    if(canPrintSize(b.z))elem.style.fontSize=b.z+'px'
   }
   renderForm(elem,b)
   buf.append(elem)
  }
  root.replaceChildren(buf)
  contents=root.querySelector('[data-depth]')
  if(contents){outlineDepth=+contents.dataset.depth;directoryExtra=!!contents.dataset.extra;refreshContents()}
  adorn(layouts)
  if(focus)restore(pos)
  if(scroll)root.parentElement.scrollTop=scroll
  updateTree()
 }
 function inside(){const s=getSelection();return root&&s.rangeCount&&root.contains(s.anchorNode)&&root.contains(s.focusNode)}
 function cursor(){
  if(!inside())return 0
  let r=document.createRange();r.selectNodeContents(root);r.setEnd(getSelection().focusNode,getSelection().focusOffset);return r.toString().length
 }
 function restore(n){
  let walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),x
  while(x=walk.nextNode()){
   if(n<=x.length){getSelection().collapse(x,n);return}
   n-=x.length
  }
 }
 function remember(){if(root?.isConnected&&inside()){range=getSelection().getRangeAt(0).cloneRange();selected=range.toString()}}
 document.addEventListener('selectionchange',()=>{remember();syncStyle()})
 function focus(){
  root.focus()
  let s=getSelection()
  if(range&&root.contains(range.commonAncestorContainer)){s.removeAllRanges();s.addRange(range)}
  else if(!inside()){s.selectAllChildren(root);s.collapseToEnd()}
 }
 function updateTree(){
  let nodes=Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,h7,h8,h9'))
  tree.innerHTML=nodes.map((n,i)=>`<button title="${enc(n.textContent)}" style="padding-left:${10+12*(Number(n.tagName[1])-1)}px" data-jump="${i}">${enc(n.textContent||'未命名章节')}</button>`).join('')||'<small>设置标题后，目录会自动生成</small>'
  if(typeof Chapters!=='undefined')Chapters.bindEditor(tree)
  tree.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{if(!locked){root.focus({preventScroll:true});getSelection().collapse(nodes[i],0)}nodes[i].scrollIntoView({block:'start'});tree.querySelector('.now')?.classList.remove('now');btn.classList.add('now')})
  refreshProofs()
 }
 function refreshProofs(){
  tree.querySelectorAll('.jumpPicture').forEach(link=>link.remove())
  let anchor=null
  const buttons=tree.querySelectorAll('button[data-jump]')
  let headingIndex=0
  for(const node of root.children){
   if(node.matches('h1,h2,h3,h4,h5,h6,h7,h8,h9'))anchor=buttons[headingIndex++]
   if(!node.proofPage||node.proofPage.proofPage!==1)continue
   const a=document.createElement('a')
   a.className='jumpPicture';a.tabIndex=0;a.setAttribute('role','button')
   a.title=node.proofPage.caption
   const name=a.title.replace(/^Z\d+ /,'').replace(/ · 第 1 \/ (\d+) 页$/,'（$1 页）')
   a.textContent=name.length>27?name.slice(0,10)+'…'+name.slice(-16):name
   a.dataset.printNo=node.dataset.paperPage||''
   a.onclick=()=>{
    node.loadPicture();node.scrollIntoView({block:'start'})
    tree.querySelector('.viewingPicture')?.classList.remove('viewingPicture')
    a.classList.add('viewingPicture')
    if(root.id==='writer')document.getElementById('stepContent').classList.remove('showLeft')
   }
   a.onkeydown=ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();a.click()}}
   if(anchor)anchor.after(a);else tree.append(a)
   anchor=a
  }
 }
 function change(){
  if(locked||composing)return
  refreshContents();updateTree();remember();notify(serialize())
 }
 async function command(name,value){
  if(locked)return
  if(['undo','redo'].includes(name)&&pasteUndo(name==='redo'))return
  focus()
  const el=getSelection().anchorNode
  const n=el?.nodeType===1?el:el?.parentNode
  const block=n?.closest('h1,h2,h3,h4,h5,h6,h7,h8,h9,p,div,li,td')
  const cell=n?.closest('td')
  const exec=(key,v)=>document.execCommand(key,false,v)
  if(name==='newPage')return pageBreak()
  if(name==='formatBlock')return selectStyle(value)
  if(name==='line'||name==='size'||name==='font'){
   let key=name==='line'?'lineHeight':name==='size'?'fontSize':'fontFamily'
   let val=name==='size'?({19:18.6667,21:21.3333,17:17.3333,15:14.6667,33:33.3333}[value]||value)+'px':value
   if(name!=='line'&&!getSelection().isCollapsed){
    const r=getSelection().getRangeAt(0)
    if(block?.contains(r.startContainer)&&block.contains(r.endContainer)&&block!==root){
     let span=document.createElement('span');span.style[key]=val;span.append(r.extractContents())
     span.querySelectorAll('*').forEach(x=>x.style[key]='')
     r.insertNode(span);r.selectNodeContents(span)
    }else for(const x of root.children)if(r.intersectsNode(x))x.style[key]=val
   }else if(block&&block!==root){
    block.style[key]=val
    if(name!=='line')for(const x of block.querySelectorAll('span,font'))x.style[key]=''
   }
  }else if(name==='table'){
   const dim=(await deskPrompt('输入行数和列数，例如 4×3','4×3'))?.match(/^(\d+)\s*[xX×*]\s*(\d+)$/)
   if(!dim||+dim[1]<1||+dim[2]<1||+dim[1]>60||+dim[2]>16)return
   if(cell)return
   focus()
   exec('insertHTML','<table><tbody>'+('<tr>'+'<td><br></td>'.repeat(+dim[2])+'</tr>').repeat(+dim[1])+'</tbody></table><p><br></p>')
  }else if(['row','col','rmrow','rmcol'].includes(name)){
   if(!cell){alert('请先点选表格中的单元格');return}
   const table=cell.closest('table'),j=cell.cellIndex
   let tr=cell.parentNode
   while(tr.dataset.continuation&&tr.previousElementSibling)tr=tr.previousElementSibling
   layoutRows(table)
   if(table.gridInfo&&table.printStyle?.fmt?.form==='plain'&&['row','rmrow'].includes(name)){
    const g=table.gridInfo,f=table.printStyle.fmt,n=tr.rowIndex
    if(name==='row'){
     const copy=table.rows[Math.max(1,n)]?.cloneNode(true)
     if(!copy)return
     for(const td of copy.cells)td.innerHTML='<br>'
     copy.removeAttribute('data-paper-page');copy.style.removeProperty('--rowTop')
     tr.after(copy)
     for(const arr of [f.heights,f.rowPts])arr.splice(n+1,0,arr[Math.max(1,n)]||arr.at(-1))
    }else{
     if(!n||table.rows.length<=2)return report('请保留表头和至少一行数据')
     table.deleteRow(n)
     for(const arr of [f.heights,f.rowPts])arr.splice(n,1)
    }
    g.n=table.rows.length
    change();return
   }
   if(table.gridInfo){
    if(!confirm('改变表格结构将拆开合并单元格并转为正文重排，是否继续？'))return
    table.querySelector('colgroup')?.remove();delete table.gridInfo
    if(table.printStyle?.fmt){
     delete table.printStyle.fmt
     table.classList.remove('tenderForm','cardFrames')
     table.style.width='';table.removeAttribute('title')
     for(const row of table.rows){row.style.fontSize='';row.style.height='';row.style.lineHeight=''}
    }
    table.querySelectorAll('td').forEach(n=>{n.colSpan=1;n.rowSpan=1;n.classList.remove('covered')})
   }
   if(name==='row'){
    const a=table.insertRow(tr.rowIndex+1)
    for(let i=0;i<tr.cells.length;i++)a.insertCell().innerHTML='<br>'
   }
   if(name==='col')for(const y of table.rows)y.insertCell(j+1).innerHTML='<br>'
   if(name==='rmrow'&&table.rows.length>1)table.deleteRow(tr.rowIndex)
   if(name==='rmcol'&&tr.cells.length>1)for(const y of table.rows)y.deleteCell(j)
  }else if(name==='indent' || name==='outdent'){
   if(block&&block!==root)block.style.marginLeft=Math.max(0,(parseInt(block.style.marginLeft)||0)+(name==='indent'?32:-32))+'px'
  }else if(name==='list')exec('insertText','• ')
  else if(name==='formatBlock'&&cell)return
  else exec(name,value)
  change()
 }
 function inlineImage(jpeg,cm){
  const img=document.createElement('img')
  img.className='pastedImage';img.alt='粘贴图片'
  img.src='data:image/jpeg;base64,'+jpeg
  img.dataset.cm=Math.min(15.5,Math.max(.3,Number(cm)||12))
  img.style.width=img.dataset.cm+'cm'
  return img
 }
 function report(s){if(typeof toast==='function')toast(s);else if(typeof message==='function')message(s)}
 async function compress(file){
  const img=new Image(),url=URL.createObjectURL(file)
  try{
   img.src=url
   await img.decode()
   const w=img.naturalWidth,h=img.naturalHeight
   if(!w||!h)throw Error()
   const scale=Math.min(1,1600/Math.max(w,h)),canvas=document.createElement('canvas')
   canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale))
   const ctx=canvas.getContext('2d')
   ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height)
   ctx.imageSmoothingQuality='high';ctx.drawImage(img,0,0,canvas.width,canvas.height)
   return inlineImage(canvas.toDataURL('image/jpeg',.91).split(',')[1],Math.min(w*2.54/96,20*w/h,15.5))
  }catch{throw Error('图片无法读取，请复制 PNG、JPEG 或 WebP 图片再试')}
  finally{URL.revokeObjectURL(url)}
 }
 async function images(files){
  if(locked||!files.length)return
  const editor=root
  focus()
  if(!inside())return report('请先在正文中点击要插图的位置')
  const at=getSelection().getRangeAt(0).cloneRange()
  try{
   const html=[]
   for(const file of files){
    const img=await compress(file)
    html.push(img.outerHTML)
   }
   if(locked||root!==editor||!editor.isConnected||!editor.contains(at.startContainer))return
   editor.focus({preventScroll:true})
   const sel=getSelection();sel.removeAllRanges();sel.addRange(at)
   if(at.startContainer===root)html.splice(0,html.length,'<p>'+html.join('')+'</p>')
   if(!document.execCommand('insertHTML',false,html.join('')))throw Error('请点击正文段落或表格单元格，再粘贴图片')
   remember()
   if(!composing)change()
  }catch(err){report(err.message)}
 }
 // The clipboard carries only a lookup key. Never deserialize rich content
 // supplied by another program or paste pagination spacers into the document.
 const clipType='application/x-kunlun-paper'
 let localCopy=null,pasteHistory=null
 function fullSelection(){
  if(!inside()||getSelection().isCollapsed)return false
  const r=getSelection().getRangeAt(0)
  if(!r.intersectsNode(root.firstChild)||!r.intersectsNode(root.lastChild))return false
  const edge=document.createRange()
  edge.selectNodeContents(root);edge.setEnd(r.startContainer,r.startOffset)
  if(edge.toString()||edge.cloneContents().querySelector('img'))return false
  edge.selectNodeContents(root);edge.setStart(r.endContainer,r.endOffset)
  return !edge.toString()&&!edge.cloneContents().querySelector('img')
 }
 function copyDocument(ev){
  if(!ev.clipboardData||!fullSelection()||root.querySelector('.proofPicture'))return
  const rich=serialize(),id=crypto.randomUUID()
  ev.clipboardData.setData('text/plain',plain(rich))
  ev.clipboardData.setData(clipType,id)
  localCopy={id,rich}
  ev.preventDefault()
 }
 function pasteUndo(redo){
  if(!pasteHistory||pasteHistory.undone!==redo)return false
  const {before,after}=pasteHistory
  if(serialize()!==(redo?before:after))return false
  render(redo?after:before);pasteHistory.undone=!redo;change()
  return true
 }
 function batchPaste(data){
  if(!inside()||composing||root.querySelector('.proofPicture'))return false
  const text=data.getData('text/plain')
  const cached=localCopy&&data.getData(clipType)===localCopy.id
  if(!cached&&(text.length<1000||!text.includes('\n')))return false
  if(cached&&!text.includes('\n')&&root.textContent&&!fullSelection())return false
  const sel=getSelection(),r=sel.getRangeAt(0)
  const empty=!root.textContent.trim()&&!root.querySelector('table,img,figure')
  const whole=empty||fullSelection()
  let block=r.startContainer
  while(block!==root&&block.parentNode!==root)block=block.parentNode
  const append=r.collapsed&&block===root&&r.startOffset===root.childNodes.length
  if(!whole&&!append&&(!r.collapsed||!block.matches?.('p,div')||block===root||block.querySelector('img,table')))return false
  const before=serialize()
  if(cached&&whole){
   render(localCopy.rich)
   sel.selectAllChildren(root);sel.collapseToEnd()
  }else{
   const lines=text.replace(/\r\n?/g,'\n').split('\n')
   const fragment=document.createDocumentFragment()
   let last
   if(!whole&&!append){
    const tail=document.createRange()
    tail.selectNodeContents(block);tail.setStart(r.startContainer,r.startOffset)
    const rest=tail.extractContents()
    if(!block.textContent)block.replaceChildren()
    block.append(document.createTextNode(lines.shift()))
    last=document.createElement('p');last.append(document.createTextNode(lines.pop()||''),rest)
   }
   for(const line of lines){
    const p=document.createElement('p')
    p.append(line?document.createTextNode(line):document.createElement('br'))
    fragment.append(p)
   }
   if(last)fragment.append(last)
   const end=fragment.lastChild
   if(whole){root.replaceChildren(fragment);contents=null}
   else if(append)root.append(fragment)
   else block.after(fragment)
   sel.collapse(end,1)
  }
  change()
  pasteHistory={before,after:serialize(),undone:false}
  return true
 }
 function paste(ev){
  ev.preventDefault()
  if(locked)return
  const data=ev.clipboardData
  const files=[...data.files].filter(x=>x.type.startsWith('image/'))
  if(!files.length)for(const item of data.items||[]){
   if(item.kind==='file'&&item.type.startsWith('image/')){
    const file=item.getAsFile()
    if(file)files.push(file)
   }
  }
  if(files.length)return images(files)
  if(batchPaste(data))return
  const html=data.getData('text/html')
  if(/<img\b/i.test(html)){
   const tpl=document.createElement('template')
   tpl.innerHTML=html
   for(const el of tpl.content.querySelectorAll('img')){
    const m=el.getAttribute('src')?.match(/^data:(image\/(?:png|jpe?g|webp|gif|bmp));base64,([\w+/=\s]+)$/i)
    if(m)try{files.push(new Blob([Uint8Array.from(atob(m[2]),c=>c.charCodeAt(0))],{type:m[1]}))}catch{}
   }
   if(files.length)return images(files)
   if(!data.getData('text/plain'))return report('没有复制到图片内容，请用“复制图片”或截图粘贴')
  }
  const t=data.getData('text/plain')
  if(t){remember();command('insertText',t)}
 }
 function pageBreak(){
  if(locked||composing)return
  focus()
  if(!inside())return
  const sel=getSelection(),r=sel.getRangeAt(0)
  let p=r.startContainer
  while(p&&p!==root&&p.parentNode!==root)p=p.parentNode
  if(!p||p===root||!p.matches?.('p,h1,h2,h3,h4,h5,h6,h7,h8,h9,div'))return report('请把光标放在表格外的正文段落中')
  const before=document.createRange();before.selectNodeContents(p);before.setEnd(r.startContainer,r.startOffset)
  if(before.toString()||before.cloneContents().querySelector('img')){
   if(!sel.isCollapsed)sel.collapseToStart()
   document.execCommand('insertParagraph')
   p=sel.anchorNode
   while(p&&p!==root&&p.parentNode!==root)p=p.parentNode
   if(!p||p===root)return
   p.dataset.pageBreak='1'
  }else if(p.dataset.pageBreak)delete p.dataset.pageBreak
  else if(p.previousElementSibling)p.dataset.pageBreak='1'
  change()
 }
 const heading='h1,h2,h3,h4,h5,h6,h7,h8,h9'
 const clean=x=>x?.textContent.replace(/\s/g,'')||''
 let contents,outlineDepth=1,directoryExtra=false
 function tocLine(s,level,separate){
  const p=document.createElement('p')
  p.className='contentsLine';p.contentEditable='false'
  p.dataset.level=level;p.style.marginLeft=(level-1)*24+'px'
  p.style.fontFamily='宋体';p.style.fontSize=level===1?'19px':'16px';p.style.lineHeight=level===1?'1.7':'1.35'
  const title=document.createElement('span');title.textContent=s;p.append(title)
  if(separate){p.dataset.separate='1';p.dataset.folio='另册'}
  return p
 }
 function refreshContents(){
  if(!contents||!root.contains(contents))return
  const heads=Array.from(root.querySelectorAll(heading)).filter(h=>h!==contents&&!h.dataset.omit&&h.tagName[1]<=outlineDepth&&clean(h)&&
   !['投标文件','投标书','商务标','随卷证明材料索引','目录'].includes(clean(h)))
  const rows=heads.map(h=>({s:h.textContent.trim(),level:+h.tagName[1],dest:h}))
  if(directoryExtra&&!heads.some(h=>/^八、/.test(clean(h)))){
   const i=rows.findIndex(r=>/^九、/.test(r.s))
   rows.splice(i<0?rows.length:i,0,{s:'八、监理大纲',level:1,separate:true})
  }
  const prior=[...root.querySelectorAll(':scope > .contentsLine')]
  const same=prior.length===rows.length&&rows.every((r,i)=>prior[i].textContent===r.s&&+prior[i].dataset.level===r.level&&!!prior[i].dataset.separate===!!r.separate)
  if(!same)prior.forEach(p=>p.remove())
  let anchor=contents
  for(const [i,r] of rows.entries()){
   const line=same?prior[i]:tocLine(r.s,r.level,r.separate)
   line.targetHeading=r.dest
   if(!same)anchor.after(line)
   anchor=line
  }
  contents.dataset.depth=outlineDepth
  if(directoryExtra)contents.dataset.extra='1'
 }
 function styleParagraph(p,type,keepFlow=false){
  const original=p.tagName.toLowerCase()
  if(original!==type){
   const next=document.createElement(type)
   if(p.dataset.pageBreak)next.dataset.pageBreak='1'
   next.append(...p.childNodes);p.replaceWith(next);p=next
  }
  const level=Number(type[1])||0
  if(p.dataset.tenderStyle){
   p.classList.remove('tenderForm');delete p.dataset.tenderStyle
   p.style.textIndent='';p.style.fontWeight='';p.style.marginRight='';p.removeAttribute('title')
   p.querySelector('.formWrap')?.remove()
  }
  if(keepFlow&&level)p.dataset.flowHeading='1'
  if(!level)delete p.dataset.flowHeading
  p.style.fontFamily='宋体';p.style.fontSize=[16,21,19,17,16,16,16,16,16,16][level]+'px'
  p.style.lineHeight=level?'1.4':'1.5'
  p.style.textAlign=level===2?'center':'left'
  for(const x of p.querySelectorAll('span,font,b,strong')){
   x.style.fontSize='';x.style.fontFamily='';x.style.fontWeight='';x.style.color=''
   if(x.matches('b,strong,font'))x.replaceWith(...x.childNodes)
  }
  return p
 }
 function selectStyle(type){
  if(!/^(p|h[1-9])$/.test(type)||!inside())return
  const sel=getSelection(),r=sel.getRangeAt(0)
  const list=Array.from(root.children).filter(n=>n.matches('p,div,h1,h2,h3,h4,h5,h6,h7,h8,h9')&&!n.matches('.contentsLine')&&n!==contents&&r.intersectsNode(n))
  if(!list.length)return report('请点击要设置样式的正文段落')
  const local=document.createRange()
  local.selectNodeContents(list[0])
  if(list[0].contains(r.startContainer))local.setEnd(r.startContainer,r.startOffset)
  let offset=local.toString().length
  const empty=sel.isCollapsed
  const updated=list.map(p=>styleParagraph(p,type,p.tagName==='P'||p.dataset.flowHeading))
  if(empty){
   const walk=document.createTreeWalker(updated[0],NodeFilter.SHOW_TEXT)
   let t
   while((t=walk.nextNode())&&offset>t.length)offset-=t.length
   sel.collapse(t||updated[0],t?offset:0)
  }
  else{r.setStart(updated[0],0);r.setEndAfter(updated.at(-1));sel.removeAllRanges();sel.addRange(r)}
  change();syncStyle()
 }
 function syncStyle(){
  if(!root?.isConnected||!inside())return
  const anchor=getSelection().focusNode
  const n=anchor.nodeType===1?anchor:anchor.parentElement
  const block=n.closest('p,h1,h2,h3,h4,h5,h6,h7,h8,h9,td,div')
  const type=block?.matches(heading)?block.tagName.toLowerCase():'p'
  for(const a of bar.querySelectorAll('[data-style]'))a.classList.toggle('chosen',a.dataset.style===type)
  const style=getComputedStyle(n)
  const choose=(k,v)=>{
   const s=bar.querySelector('[data-cmd="'+k+'"]')
   if(!s||document.activeElement===s)return
   if(Array.from(s.options).some(o=>o.value===String(v)))s.value=v
  }
  choose('formatBlock',type);choose('font',style.fontFamily.split(',')[0].replace(/["']/g,''));choose('size',Math.round(parseFloat(style.fontSize)))
  const line=bar.querySelector('[data-cmd=line]')
  if(line&&block&&document.activeElement!==line){
   const pt=block.style.getPropertyValue('--form-line')
   const fixed=pt&&!block.style.lineHeight
   const extra=line.querySelector('[data-fixed]')
   if(fixed){
    const option=extra||new Option();option.dataset.fixed='1';option.disabled=true
    option.text=pt.replace('pt',' 磅');option.value='fixed'
    if(!extra)line.add(option)
    line.value='fixed'
   }else{
    extra?.remove()
    choose('line',block.style.lineHeight||1.5)
   }
  }
  for(const x of bar.querySelectorAll('button[data-cmd]')){
   if(['bold','italic','underline','strikeThrough','justifyLeft','justifyCenter','justifyRight'].includes(x.dataset.cmd))
    x.classList.toggle('chosen',document.queryCommandState(x.dataset.cmd))
  }
 }
 function setupContents(d){
  const h=[...root.querySelectorAll(heading)].find(n=>clean(n)==='目录')
  if(!h||d.book)return false
  const t=h.nextElementSibling
  const legacy=t?.tagName==='TABLE'&&t.rows.length===16&&[...t.rows].every(x=>x.cells.length===2)&&
    !t.querySelector('img')&&(!clean(t)||(clean(t.rows[0])==='章节内容'&&clean(t).includes('投标函及投标函附录')&&clean(t).includes('技术标另编')))
  if(!legacy&&!h.dataset.depth&&!t?.classList.contains('contentsLine'))return false
  contents=h;outlineDepth=+h.dataset.depth||1
  directoryExtra=!!h.dataset.extra||/八、\s*监理大纲\s*九、/.test(d.tender||'')
  if(legacy){
   t.remove()
   for(const x of Array.from(root.children)){
    if(x.matches('h1,h2')&&x!==h&&x!==root.firstElementChild)styleParagraph(x,x.tagName.toLowerCase())
    else if(x.tagName==='P'&&['（一）投标函','（一）基本情况表'].includes(clean(x)))styleParagraph(x,'h2',true)
   }
  }
  refreshContents();updateTree()
  const pick=bar.querySelector('[data-depth]')
  if(pick)pick.value=outlineDepth
  return legacy
 }
 function insertContents(){
  if(!contents||!root.contains(contents)){
   const h=[...root.querySelectorAll(heading)].find(n=>clean(n)==='目录')
   if(h&&h.nextElementSibling&&!h.nextElementSibling.matches(heading))return report('已有手工目录，已保留原文。请先移除原目录内容再生成。')
   contents=h||document.createElement('h1')
   if(!h){
    contents.textContent='目　录';contents.style.textAlign='center';contents.style.fontFamily='宋体';contents.style.fontSize='21px'
    const first=[...root.querySelectorAll(heading)].find(n=>!['投标文件','商务标','投标书'].includes(clean(n)))
    if(first)first.before(contents);else root.prepend(contents)
   }
  }
  change();contents.scrollIntoView({block:'start'})
 }
 let sheet={},brush=null,undoSet=null
 function checkpoint(before){
  change()
  undoSet={before,after:serialize()}
 }
 function restoreBatch(){
  if(!undoSet||serialize()!==undoSet.after)return report('后续内容已变化，不能直接还原')
  const {before}=undoSet;undoSet=null;render(before);change()
 }
 async function replaceText(){
  focus()
  const search=await deskPrompt('查找文字',selected)
  if(!search)return
  const value=await deskPrompt('替换为（留空为删除）')
  if(value===null)return
  focus()
  const r=getSelection().getRangeAt(0),walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),targets=[]
  let n,count=0
  while(n=walker.nextNode()){
   if(n.parentElement.closest('figure,.contentsLine,.printSplit,.formWrap')||!n.data.includes(search))continue
   if(!r.collapsed&&!r.intersectsNode(n))continue
   const a=!r.collapsed&&r.startContainer===n?r.startOffset:0,b=!r.collapsed&&r.endContainer===n?r.endOffset:n.length
   const parts=n.data.slice(a,b).split(search)
   if(parts.length>1){count+=parts.length-1;targets.push([n,n.data.slice(0,a)+parts.join(value)+n.data.slice(b)])}
  }
  if(!count)return report('没有找到同一格式内的匹配文字')
  if(!confirm((r.collapsed?'全文':'选区')+'共 '+count+' 处，确认替换？'))return
  const before=serialize()
  for(const [node,s] of targets)node.data=s
  checkpoint(before)
 }
 function paint(){
  focus()
  const n=getSelection().anchorNode,p=(n.nodeType===1?n:n.parentElement).closest(heading+',p')
  if(!p||p.closest('.contentsLine'))return report('请点击正文段落')
  if(!brush){
   const style=getComputedStyle(p)
   brush={fontFamily:style.fontFamily.split(',')[0],fontSize:style.fontSize,textAlign:style.textAlign,lineHeight:String(parseFloat(style.lineHeight)/parseFloat(style.fontSize)||1.5)}
   return report('已复制段落格式，点击目标段落后再点格式刷')
  }
  const before=serialize();Object.assign(p.style,brush);brush=null;checkpoint(before)
 }
 async function pageOptions(){
  const current={...JSON.parse(root.querySelector('[data-sheet]')?.dataset.sheet||'{}'),...sheet}
  const edges=['top','bottom','left','right']
  const values=await deskPrompt('上、下、左、右页边距（毫米，5 至 50）',edges.map((k,i)=>current[k]||[25,25,26,26][i]).join(','))
  if(!values)return
  const sizes=values.split(/[,，\s]+/).map(Number)
  if(sizes.length!==4||sizes.some(x=>!(x>=5&&x<=50)))return report('请输入四个有效页边距')
  const header=await deskPrompt('页眉文字',current.header||''),footer=await deskPrompt('页脚文字，使用 {页码} 插入自动页码',current.footer??'{页码}')
  if(header===null||footer===null)return
  const before=serialize()
  sheet={...current,header,footer,...Object.fromEntries(edges.map((k,i)=>[k,sizes[i]]))}
  root.dataset.pageOptions=JSON.stringify(sheet);checkpoint(before)
 }
 async function tableOptions(){
  focus()
  const n=getSelection().anchorNode,t=(n.nodeType===1?n:n.parentElement).closest('table')
  if(!t)return report('请在目标表格内点击')
  layoutRows(t)
  const cols=t.rows[0].cells.length,f=t.printStyle?.fmt||{}
  const raw=await deskPrompt('各列宽度比例，用逗号分隔',(t.gridInfo?.widths||Array(cols).fill(1)).join(','))
  if(!raw)return
  const widths=raw.split(/[,，\s]+/).map(Number),total=widths.reduce((a,b)=>a+b,0)
  if(widths.length!==cols||!Number.isFinite(total)||widths.some(x=>x<=0))return report('列宽与表格不匹配')
  const h=Number(await deskPrompt('最小行高（磅）',f.heights?.[0]||22))
  if(!(h>=1&&h<=690))return
  const before=serialize()
  t.querySelector('colgroup')?.remove()
  applyGrid(t,{...t.gridInfo,n:t.rows.length,widths:widths.map(x=>100*x/total)})
  t.printStyle??={}
  t.printStyle.fmt={...f,headers:confirm('跨页重复首行表头？')?1:0,heights:Array(t.rows.length).fill(h)}
  for(const row of t.rows)row.style.height=h+'pt'
  checkpoint(before)
 }
 async function pictureOptions(img){
  if(locked||!img.matches('img.pastedImage'))return
  await img.decode()
  const w=img.naturalWidth,h=img.naturalHeight
  const src=document.createElement('canvas');src.width=w;src.height=h
  const ctx=src.getContext('2d');ctx.drawImage(img,0,0)
  const px=ctx.getImageData(0,0,w,h).data
  let l=w,t=h,r=0,b=0,edges=0,ink=0
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const i=4*(y*w+x)
   if(px[i]+px[i+1]+px[i+2]<690){
    ink++;l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y)
    if(x&&Math.abs(px[i+1]-px[i-3])>40)edges++
   }
  }
  const dpi=Math.round(w*2.54/Number(img.dataset.cm))
  const raw=await deskPrompt(w+' × '+h+' · '+dpi+' DPI '+(dpi<150||!ink||edges/ink<.01?'可能模糊，请核对':'')+'\n旋转角度、JPEG 质量（1–100）、显示宽度（厘米）', '0,93,'+img.dataset.cm)
  if(!raw)return
  const [angle,quality,cm]=raw.split(/[,，\s]+/).map(Number)
  if(!Number.isFinite(angle)||!(quality>=1&&quality<=100&&cm>0&&cm<=15.5))return report('请核对参数')
  if(!ink||!confirm('自动裁掉周围白边？')){l=t=0;r=w-1;b=h-1}
  const a=angle*Math.PI/180,sw=r-l+1,sh=b-t+1,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a))
  const out=document.createElement('canvas');out.width=Math.ceil(sw*c+sh*s);out.height=Math.ceil(sh*c+sw*s)
  const g=out.getContext('2d');g.fillStyle='white';g.fillRect(0,0,out.width,out.height)
  g.translate(out.width/2,out.height/2);g.rotate(a);g.drawImage(src,l,t,sw,sh,-sw/2,-sh/2,sw,sh)
  if(!root.contains(img)||locked)return
  const before=serialize(),jpeg=out.toDataURL('image/jpeg',quality/100).split(',')[1]
  if(!jpeg)return report('浏览器无法处理此图片尺寸')
  img.replaceWith(inlineImage(jpeg,cm));checkpoint(before)
 }
 function ribbon(){
  const wrap=document.createElement('div');wrap.className='officeTools'
  const row=document.createElement('div');row.className='officeRow'
  const tabs=document.createElement('div');tabs.className='officeTabs'
  const groups={}
  for(const title of ['开始','插入','引用','视图']){
   const btn=document.createElement('button');btn.type='button';btn.textContent=title;tabs.append(btn)
   const g=document.createElement('div');g.className='officeGroup';g.hidden=true;groups[title]=g;row.append(g)
   btn.onclick=()=>{for(const b of tabs.children)b.classList.toggle('chosen',b===btn);for(const x of row.children)x.hidden=x!==g}
  }
  for(const x of Array.from(bar.children)){
   if(x.tagName==='I'||x.dataset.cmd==='more'){x.remove();continue}
   if(x.type==='file')continue
   const k=x.dataset.cmd
   if(k==='formatBlock')x.hidden=true
   if(k==='undo'||k==='redo'){tabs.insertBefore(x,tabs.querySelector('button:not([data-cmd])'));continue}
   if(k==='size')x.replaceChildren(...[[33,'25 磅'],[32,'小一'],[28,'二号'],[24,'小二'],[21,'三号'],[20,'小三'],[19,'四号'],[18,'13.5 磅'],[17,'13 磅'],[16,'小四'],[15,'11 磅'],[14,'五号'],[12,'小五']].map(([v,l])=>new Option(l,v,false,v===16)))
   groups[['grid','picture','newPage'].includes(k)?'插入':'开始'].append(x)
  }
  const action=(g,label,fn)=>{
   const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;g.append(b);return b
  }
  const more=document.createElement('select')
  more.setAttribute('aria-label','高级标题')
  more.add(new Option('高级标题',''))
  for(let i=5;i<=9;i++)more.add(new Option('标题 '+i,'h'+i))
  more.onchange=()=>{if(more.value)command('formatBlock',more.value);more.value=''}
  groups['开始'].append(more)
  action(groups['开始'],'查找替换',replaceText)
  action(groups['开始'],'格式刷',paint)
  action(groups['开始'],'撤回批改',restoreBatch)
  action(groups['视图'],'页面设置',pageOptions)
  action(groups['插入'],'表格属性',tableOptions)
  action(groups['插入'],'图片处理',()=>report('双击粘贴的图片可旋转、去白边和调整质量。证明原件保持原样'))
  const styles=document.createElement('div');styles.className='styleGallery';groups['开始'].prepend(styles)
  for(const [k,label]of [['p','正文'],['h1','标题 1'],['h2','标题 2'],['h3','标题 3'],['h4','标题 4']]){
   const b=action(styles,label,()=>command('formatBlock',k));b.dataset.style=k
   b.title=label+' · 宋体 '+({h1:'三号 加粗 居左',h2:'四号 加粗 居中',h3:'13 磅 加粗 居左',h4:'小四 加粗 居左',p:'小四'})[k]
  }
  const ref=groups['引用']
  action(ref,'插入 / 更新目录',insertContents)
  const select=document.createElement('select');select.dataset.depth='1';select.setAttribute('aria-label','目录显示级别')
  for(let i=1;i<=9;i++)select.add(new Option(i===1?'仅一级标题':'显示到 '+i+' 级',i))
  select.onchange=()=>{outlineDepth=+select.value;insertContents()}
  ref.append(select)
  const help=document.createElement('small');help.textContent='修改正文标题后自动更新，点击目录项跳转';ref.append(help)
  const view=groups['视图']
  action(view,'文档导航',()=>root.closest('.desk').classList.toggle('hideOutline'))
  action(view,'专注写作',()=>root.closest('.desk').classList.toggle('focusDraft'))
  action(view,'分页预览',()=>$('goLayout')?.click())
  bar.addEventListener('mousedown',e=>{if(e.target.closest('button'))e.preventDefault()})
  wrap.append(tabs,row);bar.prepend(wrap);bar.classList.add('officeBar')
  tabs.querySelectorAll('button:not([data-cmd])')[0].click()
 }
 function mount(id,toolbar,outline,value,onchange,ro=false){
  root=document.getElementById(id);tree=document.getElementById(outline);bar=document.getElementById(toolbar);notify=onchange
  range=null;composing=false;layouts=[];contents=null;outlineDepth=1;directoryExtra=false;bar.classList.remove('officeBar')
  const button=(n,t,c)=>`<button title="${t}" aria-label="${t}" type="button" data-cmd="${n}">${c}</button>`
  const select=(name,items)=>`<select aria-label="${name}" data-cmd="${name}">${items.map(([a,b])=>`<option value="${a}">${b}</option>`).join('')}</select>`
  bar.innerHTML=button('more','展开或收起工具栏','···')+button('undo','撤销','↶')+button('redo','重做','↷')+button('removeFormat','清除字符格式','Tx')+'<i></i>'+
   select('formatBlock',[['p','正文'],['h1','标题 1'],['h2','标题 2'],['h3','标题 3'],['h4','标题 4']])+
   select('font',families.map(x=>[x,x]))+select('size',[[16,'小四'],[12,'小五'],[14,'五号'],[18,'四号'],[21,'三号'],[24,'小二'],[28,'二号'],[32,'小一']])+
   select('line',[[1.5,'1.5 倍'],[1,'单倍'],[1.75,'1.75 倍'],[2,'2 倍']])+'<i></i>'+
   button('bold','加粗','<b>B</b>')+button('italic','斜体','<em>I</em>')+button('underline','下划线','<u>U</u>')+button('strikeThrough','删除线','<s>S</s>')+
   '<label title="字体颜色">A<input type="color" data-cmd="foreColor" value="#162744"></label><label title="高亮颜色">✎<input type="color" data-cmd="hiliteColor" value="#ffeb94"></label><i></i>'+
   button('justifyLeft','左对齐','左')+button('justifyCenter','居中','中')+button('justifyRight','右对齐','右')+button('list','项目符号','•≡')+button('indent','增加缩进','⇥')+button('outdent','减少缩进','⇤')+
   button('newPage','插入或取消段前分页（Ctrl+Enter）','分页')+button('picture','选择图片或在正文中按 Ctrl+V','图片')+
   select('grid',[['','表格'],['table','插入表格'],['row','下方插入行'],['col','右侧插入列'],['rmrow','删除当前行'],['rmcol','删除当前列']])
  bar.querySelectorAll('button').forEach(x=>{x.onmousedown=ev=>ev.preventDefault();x.onclick=()=>x.dataset.cmd==='more'?bar.classList.toggle('unfolded'):command(x.dataset.cmd)})
  bar.querySelectorAll('select,input').forEach(x=>{x.onchange=()=>{const k=x.dataset.cmd;if(k==='grid'){if(x.value)command(x.value);x.selectedIndex=0}else command(k,x.value)}})
  const picker=document.createElement('input');picker.type='file';picker.hidden=true;picker.accept='image/png,image/jpeg,image/webp,image/gif,image/bmp';picker.multiple=true
  bar.append(picker)
  picker.onchange=()=>{images([...picker.files]);picker.value=''}
  bar.querySelector('[data-cmd=picture]').onclick=()=>picker.click()
  if(id==='writer')ribbon()
  root.addEventListener('click',ev=>{
   const item=ev.target.closest('.contentsLine')
   if(item){
    ev.preventDefault()
    if(item.targetHeading){
     root.focus({preventScroll:true});getSelection().collapse(item.targetHeading,0)
     item.targetHeading.scrollIntoView({block:'start'})
    }else report('监理大纲单独编制，不在商务标内')
   }
  })
  // The clipboard token survives switching drafts in this window. Undo history belongs to one draft.
  pasteHistory=null
  root.oncopy=copyDocument
  root.onpaste=paste
  root.ondrop=ev=>ev.preventDefault()
  root.oncompositionstart=()=>composing=true
  root.oncompositionend=()=>{composing=false;change()}
  root.onbeforeinput=ev=>{
   if(!root.querySelector('.proofPicture')||!ev.cancelable)return
   const sel=getSelection()
   if(!sel.rangeCount||!inside())return
   const r=sel.getRangeAt(0)
   if(!r.collapsed&&Array.from(root.querySelectorAll('.proofPicture')).some(n=>r.intersectsNode(n))
     ||r.collapsed&&r.startContainer===root&&ev.inputType.startsWith('delete')&&
       root.childNodes[r.startOffset-(ev.inputType.endsWith('Backward')?1:0)]?.proofPage){
    ev.preventDefault();report('所选范围包含证明原件。请在「选材核对」的随卷文件中移除或替换。')
   }
  }
  root.oninput=ev=>{
   if(ev.inputType==='insertParagraph'){
    const node=getSelection().anchorNode
    const p=(node?.nodeType===1?node:node?.parentElement)?.closest('[data-page-break]')
    if(p?.previousElementSibling?.dataset.pageBreak)delete p.dataset.pageBreak
   }
   change()
  }
  root.onkeydown=ev=>{
   // Chromium's contenteditable deletion walks and reflows thousands of blocks.
   // Only replace an entire editable document, with one reversible snapshot.
   if(!locked&&!composing&&!ev.isComposing&&!ev.defaultPrevented&&ev.cancelable&&
      !ev.shiftKey&&!ev.altKey&&!ev.ctrlKey&&!ev.metaKey&&(ev.key==='Backspace'||ev.key==='Delete')&&
      root.childElementCount>=500&&fullSelection()&&!root.querySelector('.proofPicture')){
    ev.preventDefault()
    const before=serialize()
    getSelection().removeAllRanges()
    render(header+JSON.stringify({k:'p',r:[],pageOptions:sheet}))
    getSelection().collapse(root.firstChild||root,0)
    pasteHistory={before,after:serialize(),undone:false}
    change()
    return
   }
   if(!locked&&(ev.ctrlKey||ev.metaKey)&&!ev.altKey&&/^Key[ZY]$/.test(ev.code)&&pasteUndo(ev.code==='KeyY'||ev.shiftKey)){
    ev.preventDefault();return
   }
   if((ev.ctrlKey||ev.metaKey)&&ev.altKey&&/^Digit[0-9]$/.test(ev.code)&&!locked){
    ev.preventDefault();command('formatBlock',ev.code==='Digit0'?'p':'h'+ev.code.at(-1));return
   }
   if(ev.key==='Enter'&&(ev.ctrlKey||ev.metaKey)&&!locked){ev.preventDefault();pageBreak();return}
   if(ev.key==='Tab'&&!locked){
    const n=getSelection().anchorNode,cell=(n?.nodeType===1?n:n?.parentElement)?.closest('td')
    if(!cell)return
    const cells=Array.from(cell.closest('table').querySelectorAll('td:not(.covered)')),dest=cells[cells.indexOf(cell)+(ev.shiftKey?-1:1)]
    if(dest){ev.preventDefault();getSelection().selectAllChildren(dest)}
   }
  }
  brush=undoSet=null;root.ondblclick=ev=>pictureOptions(ev.target)
  readOnly(ro);render(value)
 }
 function readOnly(v){locked=v;if(root.contentEditable!==String(!v))root.contentEditable=String(!v);bar.hidden=v}
 function insertTable(rows){
  if(locked)return
  focus()
  let n=getSelection().anchorNode
  const cell=(n?.nodeType===1?n:n?.parentElement)?.closest('td')
  const table='<table><tbody>'+rows.map((r,i)=>'<tr>'+r.map(x=>'<td>'+(i?enc(x):'<b>'+enc(x)+'</b>')+'</td>').join('')+'</tr>').join('')+'</tbody></table><p><br></p>'
  if(cell){
   const r=document.createRange();r.setStartAfter(cell.closest('table'));r.collapse(true);getSelection().removeAllRanges();getSelection().addRange(r)
  }
  document.execCommand('insertHTML',false,table);change()
 }
 function insertPhoto(jpeg,caption){
  if(locked)return false
  focus()
  const el=getSelection().anchorNode
  let block=el?.nodeType===1?el:el?.parentElement
  while(block&&block!==root&&block.parentElement!==root)block=block.parentElement
  const fig=document.createElement('figure')
  fig.contentEditable='false'
  const img=document.createElement('img'),label=document.createElement('figcaption')
  img.src='data:image/jpeg;base64,'+jpeg;img.alt=label.textContent=caption
  fig.append(img,label)
  if(block&&block!==root)block.after(fig);else root.append(fig)
  if(!fig.nextSibling)fig.insertAdjacentHTML('afterend','<p><br></p>')
  getSelection().collapse(fig.nextSibling,0);change();return true
 }
 return {layoutRows,checkpoint,changed:change,refreshProofs,setupContents,logicalNodes,fromText,mount,insertPhoto,insertTable,readOnly,render,plain,serialize,patch,at:locate,layouts:adorn,insert:t=>command('insertText',t),selection:()=>selected,composing:()=>composing,header}
})()
