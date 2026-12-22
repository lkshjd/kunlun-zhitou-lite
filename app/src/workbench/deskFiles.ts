import {normalize,type PageText} from './review/snapshot';
import {sectionBreaks} from './pagination';
import {materials} from './localMaterials';
import {readValue,put,projectUUID,type Fields} from './records';
import {kb} from './knowledgeApi';

type Source={file:File;coordinates?:Record<number,PageText>;text:string;review?:string;role?:'bid'|'tender'};
export async function parseFile(file:File,id:number,role?:'bid'|'tender'){
  const api=window.yibiao!,version=crypto.randomUUID();
  let text='',review:string|undefined,importToken:string|undefined;
  if(/\.xlsx?$/i.test(file.name)){
    const x=await import('xlsx'),book=x.read(await file.arrayBuffer(),{type:'array'});
    text=book.SheetNames.map(n=>n+'\n'+x.utils.sheet_to_csv(book.Sheets[n])).join('\n');
  }else if(/\.(csv|md|txt)$/i.test(file.name))text=await file.text();
  else if(/\.pptx$/i.test(file.name))text=await (await import('./officeInput')).readSlides(file);
  else if(/\.(png|jpe?g|webp|bmp)$/i.test(file.name)){
    text=await (await import('./officeInput')).readImage(file);
  }else{
    if(role&&/\.(pdf|docx)$/i.test(file.name)){
      const r=await api.file.importDocument(undefined,role,true,false,[file]);
      review=r.review_id;
    }
    // The review agent registers a file handle. The tender importer extracts text locally.
    const tender=await api.bidStudio.importTender(projectUUID(id),file);
    if(tender){text=tender.text;importToken=tender.importToken}
  }
  if(!text.trim())throw Error('文件中没有可读正文，请检查文件格式或改用粘贴。');
  await put('files',version,{file,text,review,role,importToken});
  const meta={size:file.size,modified:file.lastModified,type:file.type};
  return {text,originalVersion:version,pics:[],meta,notes:[]};
}
export async function source(p:Fields){
  if(p.version){
    const f=await readValue<Source>('files',p.version);
    if(f)return f.file;
    if(await readValue('prefs','kb:'+p.version))return kb('source',{name:p.name,version:p.version});
  }
  throw Error('无法取得原件，请在原件索引中查看。');
}
const pdfText=new Map<string,Map<number,PageText>>();
async function matches(doc:import('pdfjs-dist').PDFDocumentProxy,p:Fields,page:number,coordinates?:Record<number,PageText>){
  const needle=normalize(p.query||p.highlight||'');
  const hits:number[]=[],marks:number[][]=[];
  if(!needle)return {hits,marks,page};
  if(pdfText.size>=3&&!pdfText.has(p.version))pdfText.delete(pdfText.keys().next().value!);
  const pages=pdfText.get(p.version)||new Map<number,PageText>();
  pdfText.set(p.version,pages);
  if(coordinates)for(const [n,entry] of Object.entries(coordinates))pages.set(+n,entry);
  const from=p.query?1:page,to=p.query?doc.numPages:page;
  for(let n=from;n<=to;n++){
    if(!pages.has(n)){
      const sheet=await doc.getPage(n),v=sheet.getViewport({scale:1});
      const spans:PageText['spans']=[];
      let text='';
      for(const item of (await sheet.getTextContent()).items){
        if(!('str' in item))continue;
        const start=text.length;
        text+=normalize(item.str);
        if(start===text.length)continue;
        const [x,y]=v.convertToViewportPoint(item.transform[4],item.transform[5]);
        spans.push({start,end:text.length,box:[x/v.width,(y-item.height)/v.height,item.width/v.width,item.height*1.2/v.height]});
      }
      pages.set(n,{text,spans});
    }
    if(pages.get(n)!.text.includes(needle))hits.push(n);
  }
  if(p.query&&hits.length&&!hits.includes(page))page=hits[0];
  const data=pages.get(page)!;
  for(let i=data.text.indexOf(needle);i>=0;i=data.text.indexOf(needle,i+needle.length)){
    for(const {start,end,box:[x,y,w,h]} of data.spans){
      if(start>=i+needle.length)break;
      if(end<=i)continue;
      const l=Math.max(start,i),r=Math.min(end,i+needle.length);
      marks.push([x+w*(l-start)/(end-start),y,w*(r-l)/(end-start),h]);
    }
  }
  return {page,marks,hits};
}
export async function proof(p:Fields){
  const api=window.yibiao!,page=Number(p.page)||1;
  if(p.id&&!p.version){
    const d=await api.docIndex.render(Number(p.id),page);
    const info=await api.docIndex.info(Number(p.id));
    return {page,total:info.page_count||1,jpeg:d.data.split(',').pop(),hits:[],marks:[]};
  }
  const f=await readValue<Source>('files',p.version||'');
  if(!f)throw Error('暂无原件预览，请下载原件核对。');
  if(/\.(png|jpe?g|webp|bmp)$/i.test(f.file.name)){
    const image=await createImageBitmap(f.file),canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d')!;
    ctx.fillStyle='white';ctx.fillRect(0,0,image.width,image.height);ctx.drawImage(image,0,0);image.close();
    return {page:1,total:1,jpeg:canvas.toDataURL('image/jpeg',.94).split(',')[1],hits:[],marks:[]};
  }
  if(f.review&&!/\.pdf$/i.test(f.file.name)){
    const r=await api.file.previewReviewDocument(f.review,f.role||'tender',page).catch(()=>null);
    if(r?.kind==='image')return {page,total:r.total||1,jpeg:r.data.split(',').pop(),hits:[],marks:[]};
  }
  if(/\.pdf$/i.test(f.file.name)){
    const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    const doc=await pdf.getDocument({data:await f.file.arrayBuffer()}).promise;
    try{
      const result=await matches(doc,p,Math.min(doc.numPages,Math.max(1,page)),f.coordinates);
      const sheet=await doc.getPage(result.page),viewport=sheet.getViewport({scale:1.4});
      const canvas=document.createElement('canvas');
      canvas.width=viewport.width;canvas.height=viewport.height;
      await sheet.render({canvas,viewport}).promise;
      return {...result,total:doc.numPages,jpeg:canvas.toDataURL('image/jpeg',.9).split(',')[1]};
    }finally{await doc.destroy()}
  }
  throw Error('请在正文视图中核对，或下载原件。');
}
export async function exportWord(p:Fields){
  const {Document,Paragraph,Packer,TextRun,Table,TableCell,TableRow,ImageRun,HeadingLevel,Header,Footer,PageNumber,AlignmentType}=await import('docx');
  const blocks:Fields[]=(window as any).editorBlocks(p.rich||p.text||'');
  const breaks=sectionBreaks(blocks.map(b=>({kind:b.k,text:(b.r||[]).map((r:Fields)=>r.t).join(''),flow:b.flowHeading})));
  const runs=(arr:Fields[])=>arr.map(r=>r.jpeg?new ImageRun({type:'jpg',data:Uint8Array.from(atob(r.jpeg.split(',').pop()),c=>c.charCodeAt(0)),transformation:{width:Math.round((r.cm||5)*38),height:Math.round((r.cm||5)*30)}}):new TextRun({text:r.t||'',bold:!!r.b,italics:!!r.i,underline:r.u?{}:undefined,size:r.z?Math.round(r.z*1.5):undefined,font:r.f||undefined}));
  const children:(InstanceType<typeof Paragraph>|InstanceType<typeof Table>)[]=blocks.map((b,i)=>{
    if(b.k==='table')return new Table({rows:b.rows.map((row:Fields[][],j:number)=>new TableRow({cantSplit:true,tableHeader:j===0&&(b.fmt?.headers??/^(序号|编号|章节|项目|项目或指标|核对项目|核对范围|事项|需附资料)$/.test(row[0]?.[0]?.t||'')),children:row.map(c=>new TableCell({children:[new Paragraph({children:runs(c)})]}))}))});
    if(b.k==='photo')throw Error('正文包含证明图片，请先在本地装配工具核对并导出。');
    const heading=b.k.startsWith('h')?HeadingLevel[('HEADING_'+b.k[1]) as keyof typeof HeadingLevel]:undefined;
    const fmt=b.fmt||{};
    const spacing={before:(fmt.before||0)*20,after:(fmt.after||0)*20,
      ...(fmt.line?{line:Math.round(fmt.line*20),lineRule:'exact' as const}:b.l?{line:Math.round(Number(b.l)*240)}:{})};
    return new Paragraph({children:runs((b.r||[]).map((r:Fields)=>({f:b.f,z:b.z,...r}))),heading,
      spacing,indent:fmt.indent?{firstLine:Math.round(fmt.indent*20)}:undefined,alignment:b.a, keepNext:!!heading||!!fmt.keep,pageBreakBefore:!!b.breakBefore||breaks.has(i)});
  });
  if(p.withAttachments&&p.items?.length){
    if(p.items.some((a:Fields)=>a.mode!=='after'))throw Error('含替换页的文档请使用整卷 PDF 导出。');
    for(const item of p.items){
      for(let page=1;page<=item.count;page++){
        const blob=await materials('volume/attachment',{key:item.key,page},0,'') as Blob;
        const image=await createImageBitmap(blob),ratio=Math.min(574/image.width,845/image.height);
        const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
        canvas.getContext('2d')!.drawImage(image,0,0);image.close();
        const data=Uint8Array.from(atob(canvas.toDataURL('image/jpeg',.94).split(',')[1]),c=>c.charCodeAt(0));
        children.push(new Paragraph({pageBreakBefore:true,children:[new ImageRun({type:'jpg',data,transformation:{width:Math.round(canvas.width*ratio),height:Math.round(canvas.height*ratio)}})]}));
      }
    }
  }
  const o=blocks[0]?.pageOptions||{};
  const margin=Object.fromEntries(['top','bottom','left','right'].map(k=>[k,Math.round((o[k]||(/left|right/.test(k)?26:25))*1440/25.4)]));
  const size=o.size==='Letter'?{width:12240,height:15840}:{width:11906,height:16838};
  const header=new Header({children:[new Paragraph({text:o.header||'',alignment:AlignmentType.RIGHT})]});
  const footer=new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[
    new TextRun({children:String(o.footer??'—  {页码}  —').split(/(\{页码\})/).map(s=>s==='{页码}'?PageNumber.CURRENT:s)})
  ]})]});
  return Packer.toBlob(new Document({sections:[{children,headers:{default:header},footers:{default:footer},properties:{page:{size,margin}}}]}));
}
