import {captureText,type PageText} from './review/snapshot';
import {PDFDocument} from 'pdf-lib';
import html2canvas from 'html2canvas';
import {pagination,attachments} from './pagination';
import {readValue,put,type Fields} from './records';

let active:{key:string;bytes:Uint8Array}|undefined;
const cache=new Map<number,Blob>();
let lastPrint:{signature:string;key:string;toc:(string|number)[][];inserted:(string|number)[][];count:number}|undefined;
const millimeters=72/25.4;
async function addImage(pdf:PDFDocument,bytes:Uint8Array,png=false,letter=false){
  const img=png?await pdf.embedPng(bytes):await pdf.embedJpg(bytes);
  const width=letter?612:210*millimeters,height=letter?792:297*millimeters;
  const page=pdf.addPage([width,height]);
  const ratio=Math.min(width/img.width,height/img.height);
  page.drawImage(img,{x:(width-img.width*ratio)/2,y:(height-img.height*ratio)/2,width:img.width*ratio,height:img.height*ratio});
}
async function insert(pdf:PDFDocument,item:Fields){
  const entry=await readValue<{file:File}>('files',item.key);
  if(!entry)throw Error('本机未找到补件 '+item.name);
  const f=entry.file;
  if(/\.pdf$/i.test(f.name)){
    const original=await PDFDocument.load(await f.arrayBuffer());
    const pages=await pdf.copyPages(original,original.getPageIndices());
    for(const page of pages)pdf.addPage(page);
  }else if(/\.webp$/i.test(f.name)){
    const image=await createImageBitmap(f),canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    canvas.getContext('2d')!.drawImage(image,0,0);image.close();
    await addImage(pdf,Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),c=>c.charCodeAt(0)),true);
  }else await addImage(pdf,new Uint8Array(await f.arrayBuffer()),/\.png$/i.test(f.name));
}
export async function buildVolume(p:Fields){
  if(p.token){
    const {exportSample}=await import('./sample');
    const {view,bytes}=await exportSample(p,insert);
    const key=crypto.randomUUID();
    active={key,bytes};cache.clear();
    return {...view,toc:view.toc.filter(t=>!view.inserted.includes(t)),key,anchors:{},fallback:[]};
  }
  const live=await (window as any).flushPages();
  const stack=document.querySelector<HTMLElement>('.printStack');
  if(!stack)throw Error('请切换至分页预览后再组卷。');
  const cards=[...stack.querySelectorAll<HTMLElement>('.printCard:not(.inlineProof)')];
  if(!cards.length)throw Error('正在生成分页，请稍后重新组卷。');
  const doc=await PDFDocument.create();
  doc.setTitle(p.name||'商务标');
  const titles=[...stack.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6,h7,h8,h9')];
  const anchors=live.anchors;
  const {positions,fallback,order}=attachments(p.items||[],cards.length,anchors);
  const signature=JSON.stringify([p.name,p.items||[],stack.querySelector('#writer')?.outerHTML,live.marks]);
  const common={positions,anchors,body:live.body as string[],order,baseCount:cards.length,fallback};
  if(lastPrint?.signature===signature&&lastPrint.key===active?.key){
    const {key,toc,inserted,count}=lastPrint;
    return {...common,key,toc,inserted,count};
  }
  const checkCanceled=()=>{if(p.signal?.aborted)throw Error('已取消送审，正文已保留。')};
  const inserted:(string|number)[][]=[];
  // Each html2canvas call clones the document. Capture up to four adjacent
  // sheets together, without spanning inserts, replacements or page-size changes.
  const scale=1.7;
  const width=stack.offsetWidth;
  for(let i=0;i<order.length;){
    checkCanceled();
    const n=order[i];
    if(typeof n!=='number'){
      inserted.push([1,n.name,doc.getPageCount()+1]);
      await insert(doc,n);
      i++;
      continue;
    }
    const first=cards[n-1],height=first.offsetHeight,top=first.offsetTop;
    let length=1;
    while(length<4&&order[i+length]===n+length){
      const next=cards[n+length-1];
      const span=next.offsetTop+height-top;
      if(next.offsetHeight!==height||span*scale>8000||span*width*scale*scale>12500000)break;
      length++;
    }
    p.progress?.(n,cards.length);
    const canvas=await html2canvas(stack,{x:0,y:top,width,height:cards[n+length-2].offsetTop+height-top,
      backgroundColor:'#fff',scale,logging:false,useCORS:false,
      ignoreElements:el=>el.classList.contains('klVol')||el.classList.contains('native-root')});
    const sheet=length===1?canvas:document.createElement('canvas');
    try{
      if(length>1){sheet.width=canvas.width;sheet.height=Math.floor(height*scale)}
      for(let j=0;j<length;j++){
        checkCanceled();
        if(j)p.progress?.(n+j,cards.length);
        if(length>1){
          const y=Math.round((cards[n+j-1].offsetTop-top)*scale);
          sheet.getContext('2d')!.drawImage(canvas,0,y,sheet.width,sheet.height,0,0,sheet.width,sheet.height);
        }
        const bytes=await new Promise<Blob>((resolve,reject)=>sheet.toBlob(b=>b?resolve(b):reject(Error('正文导出失败')),'image/jpeg',.94));
        checkCanceled();
        await addImage(doc,new Uint8Array(await bytes.arrayBuffer()),false,width===816);
      }
    }finally{
      sheet.width=sheet.height=0;
      canvas.width=canvas.height=0;
    }
    i+=length;
  }
  const key=crypto.randomUUID();
  checkCanceled();
  const bytes=await doc.save();
  checkCanceled();
  active={key,bytes};cache.clear();
  const toc=titles.map(h=>[Number(h.tagName.slice(1)),h.innerText,positions[Number(h.dataset.paperPage)||1]]);
  const count=doc.getPageCount();
  lastPrint={signature,key,toc,inserted,count};
  return {...common,inserted,toc,count,key};
}
export async function volumeFile(p:Fields,download:boolean){
  if(!active||active.key!==p.key)throw Error('本次组卷预览已更新，请重新打开。');
  if(download)return new Blob([active.bytes.slice()],{type:'application/pdf'});
  if(cache.has(p.page))return cache.get(p.page)!;
  const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  const doc=await pdf.getDocument({data:active.bytes.slice()}).promise;
  try{
    const sheet=await doc.getPage(p.page),viewport=sheet.getViewport({scale:1.7});
    const canvas=document.createElement('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
    await sheet.render({canvas,viewport}).promise;
    const image=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('预览失败')),'image/jpeg',.94));
    if(cache.size>8)cache.clear();
    cache.set(p.page,image);return image;
  }finally{await doc.destroy()}
}

async function supplementText(item:Fields):Promise<string[]>{
  const entry=await readValue<{file:File}>('files',item.key);
  if(!entry)throw Error('本机未找到补件 '+item.name);
  const pages=Array<string>(item.count).fill('');
  if(!/\.pdf$/i.test(entry.file.name))return pages;
  const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  const doc=await pdf.getDocument({data:await entry.file.arrayBuffer()}).promise;
  try{
    for(let i=0;i<doc.numPages;i++){
      const sheet=await doc.getPage(i+1);
      pages[i]=(await sheet.getTextContent()).items.map(row=>'str' in row?row.str+(row.hasEOL?'\n':''):'').join('');
    }
  }finally{await doc.destroy()}
  return pages;
}

export async function submitReview(p:Fields){
  const pages:string[]=[],name=(p.name||'标书')+'-送审.pdf';
  const embedded=new Map<string,string[]>();
  let coordinates:Record<number,PageText>={};
  let fallback:string[]=[],file:File|undefined;
  if(p.textOnly){
    if(p.token||p.items?.length||!document.querySelector('.printStack #writer'))throw Error('请切换到分页正文或使用 PDF 送审。');
    const live=await (window as any).flushPages();
    pages.push(...live.body);
  }else if(p.token||document.querySelector('.printStack #writer')){
    const v=await buildVolume(p);
    const pdf=await volumeFile({key:v.key},true);
    file=new File([pdf],name,{type:'application/pdf'});
    fallback=v.fallback;
    if('pages' in v){
      const lines=p.text.split('\n');
      for(const page of v.pages){
        if(page.source)pages.push(lines.slice(page.lines[0],page.lines[0]+page.lines[1]).join('\n'));
        else{
          if(!embedded.has(page.key))embedded.set(page.key,await supplementText(p.items.find((x:Fields)=>x.key===page.key)));
          pages.push(embedded.get(page.key)![page.page-1]);
        }
      }
    }else{
      coordinates=captureText(v.order);
      for(const n of v.order)pages.push(...(typeof n==='number'?[v.body[n-1]]:await supplementText(n)));
    }
    if(pages.length!==v.count)throw Error('附件页数有变化，请重新核对组卷。');
  }else{
    // The review side panel edits a text copy, without the live paper surface.
    const v=pagination(p);
    for(const n of v.order)pages.push(...(typeof n==='number'?[v.body[n-1]]:await supplementText(n)));
    fallback=v.fallback;
  }
  if(!pages.some(s=>s.trim()))throw Error('未读到可审核的文字，请导入带文字的送审文件。');
  const text=pages.map((s,i)=>'【第'+(i+1)+'页】\n'+s).join('\n');
  const version=file?crypto.randomUUID():undefined;
  if(file&&version)await put('files',version,{file,text,snapshot:true,coordinates});
  return {textOnly:!!p.textOnly,name:file?name:(p.name||'标书')+'-送审文字',version,text,count:pages.length,fallback,imagePages:pages.filter(s=>s.trim().length<8).length};
}
