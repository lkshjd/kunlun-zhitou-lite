import {readValue,put,type Fields} from './records';
import {PDFDocument} from 'pdf-lib';
import type {PDFDocumentProxy} from 'pdfjs-dist';

type Field={line:number;col:number;rects:number[][];original:string};
type Page={source:number;lines:[number,number];w:number;h:number;fields:Field[];name:string};
type Sample={file:File;pages:Page[];toc:[number,string,number][];text:string;grids:Fields[]};
const header=/^(?:附件[一二三四五六七八九十\d]+|第[一二三四五六七八九十\d]+[章节]|[一二三四五六七八九十]+、)/;
async function open(file:File){
  const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  return pdf.getDocument({data:await file.arrayBuffer()}).promise;
}
export async function sample(token:string){
  const r=await readValue<Sample>('files',token);
  if(!r?.pages)throw Error('本机未找到对应样卷。');
  return r;
}
export async function loadLayout(file:File,company:string){
  const pdf=await open(file),token=crypto.randomUUID();
  const pages:Page[]=[],lines:string[]=[],toc:Sample['toc']=[],slots:Fields[]=[],grids:Fields[]=[];
  try{
    for(let n=1;n<=pdf.numPages;n++){
      const page=await pdf.getPage(n),v=page.getViewport({scale:1}),offset=lines.length;
      const fields:Field[]=[];
      const text=await page.getTextContent();
      for(const run of text.items){
        if(!('str' in run)||!run.str.trim())continue;
        const s=run.str.trim().replace(/[|\r\n]/g,' ').replace(/^#+\s*/,'');
        if(!s)continue;
        const [x,y]=v.convertToViewportPoint(run.transform[4],run.transform[5]);
        const h=run.height||12;
        const heading=header.test(s)&&s.length<=52;
        if(heading)toc.push([1,s,n]);
        if(!v.rotation&&run.width>0&&h>0)fields.push({line:lines.length-offset,col:-1,original:s,rects:[[x,y-h,x+run.width,y+h*.18]]});
        lines.push((heading?'# ':'')+s);
      }
      // Adjacent text runs at repeated column positions form editable table cells.
      const rows:Field[][]=[];
      for(const field of fields){
        const [x,y]=field.rects[0],last=rows.at(-1)?.at(-1);
        if(last&&Math.abs(last.rects[0][1]-y)<3&&x-last.rects[0][2]>6&&field.line===last.line+1)
          rows.at(-1)!.push(field);
        else rows.push([field]);
      }
      const tableRows=new Map<number,Field[]>();
      for(let i=0;i<rows.length;){
        const head=rows[i];let j=i+1;
        if(head.length>1)while(j<rows.length&&rows[j].length===head.length&&
          rows[j].every((cell,c)=>Math.abs(cell.rects[0][0]-head[c].rects[0][0])<20))j++;
        if(j>i+1){
          grids.push({n:j-i,head:head.map(x=>x.original),widths:head.map(()=>100/head.length)});
          for(const row of rows.slice(i,j))tableRows.set(row[0].line,row);
        }
        i=j;
      }
      if(tableRows.size){
        const raw=lines.splice(offset);
        const byLine=new Map(fields.map(x=>[x.line,x]));
        for(let i=0;i<raw.length;){
          const row=tableRows.get(i),next=lines.length-offset;
          if(row){
            row.forEach((field,col)=>{field.line=next;field.col=col});
            lines.push('|'+row.map(f=>f.original).join('|')+'|');i+=row.length;
          }else{
            const field=byLine.get(i);
            if(field)field.line=next;
            lines.push(raw[i++]);
          }
        }
      }
      const name=lines[offset]?.replace(/^#+\s*/,'')||'原件第 '+n+' 页';
      if(/社保|社会保险/.test(name))slots.push({page:n,label:name});
      if(lines.length===offset)lines.push('〔扫描件第 '+n+' 页〕');
      pages.push({source:n,w:v.width,h:v.height,name,lines:[offset,lines.length-offset],fields});
    }
  }finally{await pdf.destroy()}
  const text=lines.join('\n');
  if(company&&!text.replace(/\s/g,'').includes(company.replace(/\s/g,''))&&
      !confirm('无法从样卷文字中确认投标单位。已核对该文件属于当前项目和投标单位吗？'))throw Error('已取消导入。');
  if(!toc.length)for(const page of pages)toc.push([1,page.name,page.source]);
  await put('files',token,{file,pages,toc,text,grids});
  return {sampleToken:token,book:{token,toc,slots,tables:grids.length}};
}
export async function sampleIndex(p:Fields){
  const r=await sample(p.token),pages:Fields[]=[],positions:Fields={},inserted:Sample['toc']=[];
  const lines=p.text.split('\n');
  if(lines.length!==r.text.split('\n').length)throw Error('正文段落已增减，请在组卷中使用“编辑正文重排”。');
  const removed=new Set<number>();
  for(const a of p.items)if(a.mode==='replace')for(let i=a.page;i<=a.end;i++)removed.add(i);
  for(let i=0;i<=r.pages.length;i++){
    if(i){
      positions[i]=pages.length+1;
      if(!removed.has(i))pages.push(r.pages[i-1]);
    }
    for(const a of p.items){
      if((a.mode==='replace'?a.page-1:a.tail?r.pages.length:a.page)!==i)continue;
      inserted.push([1,a.name,pages.length+1]);
      for(let k=1;k<=a.count;k++)pages.push({name:a.name,source:0,lines:[0,0],key:a.key,page:k});
    }
  }
  const toc=r.toc.map(([l,t,n])=>[l,t,positions[n]] as [number,string,number]);
  return {pages,positions,baseCount:r.pages.length,count:pages.length,inserted,toc:[...toc,...inserted].sort((a,b)=>a[2]-b[2]),fingerprint:p.token};
}
export async function paintSample(pdf:PDFDocumentProxy,page:Page,lines:string[]){
  const sheet=await pdf.getPage(page.source),viewport=sheet.getViewport({scale:2});
  const canvas=document.createElement('canvas');canvas.width=viewport.width;canvas.height=viewport.height;
  const ctx=canvas.getContext('2d')!;
  await sheet.render({canvas,viewport}).promise;
  ctx.scale(2,2);
  for(const field of page.fields){
    const value=field.col<0?lines[field.line]?.replace(/^#{1,9}\s+/,''):lines[field.line]?.split('|')[field.col+1];
    if(value==null||value===field.original)continue;
    const [x,y,right,bottom]=field.rects[0],size=(bottom-y)/1.18;
    ctx.fillStyle='#fff';ctx.fillRect(x,y,right-x,bottom-y);
    ctx.fillStyle='#111';ctx.font=size+'px SimSun, serif';ctx.fillText(value,x,y+size,right-x);
  }
  return canvas;
}
export async function sampleSheet(p:Fields){
  const view=await sampleIndex({...p,text:(await sample(p.token)).text}),page=view.pages[p.page-1];
  if(!page.source){
    const {materials}=await import('./localMaterials');
    const blob=await materials('volume/attachment',{key:page.key,page:page.page},0,'') as Blob;
    const image=await createImageBitmap(blob),canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;canvas.getContext('2d')!.drawImage(image,0,0);image.close();
    return {image:canvas.toDataURL().split(',')[1],w:595,h:595*canvas.height/canvas.width,fields:[]};
  }
  const pdf=await open((await sample(p.token)).file);
  try{
    const canvas=await paintSample(pdf,page as Page,p.lines);
    return {...page,image:canvas.toDataURL().split(',')[1]};
  }finally{await pdf.destroy()}
}
export async function exportSample(p:Fields,insert:(pdf:PDFDocument,item:Fields)=>Promise<void>){
  const r=await sample(p.token),view=await sampleIndex(p);
  const pdf=await PDFDocument.create(),original=await PDFDocument.load(await r.file.arrayBuffer());
  const text=p.text.split('\n'),source=r.text.split('\n');
  const input=await open(r.file);
  try{
    for(const page of view.pages){
      if(!page.source){
        if(page.page===1)await insert(pdf,p.items.find((a:Fields)=>a.key===page.key));
        continue;
      }
      const [off,count]=page.lines,lines=text.slice(off,off+count);
      if(lines.every((line:string,i:number)=>line===source[off+i])){
        const [copy]=await pdf.copyPages(original,[page.source-1]);pdf.addPage(copy);
      }else{
        if(!page.fields.length)throw Error('扫描页已变动，请使用正文重排。');
        const canvas=await paintSample(input,page as Page,lines);
        const image=await pdf.embedPng(canvas.toDataURL());
        pdf.addPage([page.w,page.h]).drawImage(image,{x:0,y:0,width:page.w,height:page.h});
      }
    }
    return {view,bytes:await pdf.save()};
  }finally{await input.destroy()}
}
export async function firm(p:Fields){
  const id='firm:'+p.company;
  if(!p.token)return await readValue('prefs',id)||{};
  const r=await sample(p.token);
  const choices=r.pages.filter(page=>/营业执照|企业资质证书/.test(page.name)&&!/身份证|社保/.test(page.name));
  if(!choices.length)throw Error('未识别到独立证照页，请在组卷中手动上传经核实的证照。');
  const pages=choices.map(x=>x.source);
  if(!confirm('请核实第 '+pages.join('、')+' 页仅包含本企业营业执照或资质证书，确认保存这些完整页面？'))throw Error('已取消保存。');
  const out=await PDFDocument.create(),src=await PDFDocument.load(await r.file.arrayBuffer());
  for(const page of await out.copyPages(src,pages.map(n=>n-1)))out.addPage(page);
  const key=crypto.randomUUID(),name='企业资质和营业执照.pdf',count=pages.length;
  await put('files',key,{file:new File([(await out.save()).slice()],name,{type:'application/pdf'}),count});
  await put('prefs',id,{key,name,count});return {key,name,count};
}
