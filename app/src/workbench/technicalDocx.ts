import type {Chapter} from '../types/technical';
import type {Fields} from './records';

declare global {interface Window {editorPlain:(text:string)=>string;editorBlocks:(text:string)=>Fields[]}}
export const richText=(blocks:Fields[])=>'KL-PAPER-1\n'+blocks.map(block=>JSON.stringify(block)).join('\n');
export const plainText=(blocks:Fields[])=>window.editorPlain(richText(blocks));
export const blocksOf=(data:Fields):Fields[]=>data.out||data.rich_out?
  window.editorBlocks(data.rich_out||data.out):[];
export const heading=(c:Chapter)=>({k:'h'+c.level,r:[{t:c.title}]});

export async function picture(blob:Blob){
  const image=await createImageBitmap(blob).catch(()=>{throw Error('图片无法解码，请重新生成或核对原件。')});
  try{
    const canvas=document.createElement('canvas'),scale=Math.min(1,3000/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    const context=canvas.getContext('2d')!;
    context.fillStyle='white';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
    return {jpeg:canvas.toDataURL('image/jpeg',.96).split(',')[1],cm:Math.min(15,21*canvas.width/canvas.height)};
  }finally{image.close()}
}

function parseXml(text:string){
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if(doc.doctype||doc.querySelector('parsererror'))throw Error('章节 XML 不可读，已保留两边版本。');
  return doc;
}
const descendants=(el:Element|Document,name:string)=>Array.from(el.getElementsByTagNameNS('*',name));
const child=(el:Element,name:string)=>Array.from(el.children).find(x=>x.localName===name);
const attr=(el:Element|undefined,name:string)=>el&&Array.from(el.attributes).find(a=>a.localName===name)?.value;
const value=(el:Element|undefined,key:string)=>attr(el&&child(el,key),'val');
const flag=(el:Element|undefined,key:string)=>el&&child(el,key)&&!['0','false','off','none'].includes(value(el,key)||'');

// Parse the Word body directly. Never mount Word-provided HTML, follow external links or fetch remote media.
export async function chapterBlocks(chapter:Chapter,bytes:Uint8Array){
  const JSZip=(await import('jszip')).default;
  const zip=await JSZip.loadAsync(bytes);
  const doc=parseXml(await zip.file('word/document.xml')!.async('string'));
  const body=descendants(doc,'body')[0];
  if(!body)throw Error('无法解析原生章节正文。');
  const rels=await zip.file('word/_rels/document.xml.rels')?.async('string');
  const media=new Map<string,string>();
  for(const rel of rels?descendants(parseXml(rels),'Relationship'):[]){
    const name=attr(rel,'Target')||'';
    if(!attr(rel,'TargetMode')&&/^(?:\/word\/)?media\/[^/\\]+\.(?:png|jpe?g|gif|webp|bmp)$/i.test(name))
      media.set(attr(rel,'Id')||'','word/'+name.replace(/^\/word\//,''));
  }
  async function runs(p:Element){
    const result:Fields[]=[];
    for(const r of descendants(p,'r')){
      if(r.closest('del'))continue;
      const props=child(r,'rPr'),font=props&&child(props,'rFonts');
      const f=attr(font,'eastAsia')||attr(font,'ascii'),size=Number(value(props,'sz')),color=value(props,'color');
      const style={...flag(props,'b')?{b:1}:{},...flag(props,'i')?{i:1}:{},...flag(props,'u')?{u:1}:{},
        ...flag(props,'strike')?{s:1}:{},...f?{f}:{},...size?{z:Math.round(size/1.5)}:{},
        ...color&&/^[a-f0-9]{6}$/i.test(color)?{c:'#'+color}:{}};
      for(const node of Array.from(r.children)){
        if(['t','br','cr','tab'].includes(node.localName)){
          const t=node.localName==='t'?node.textContent:node.localName==='tab'?'\t':'\n';
          if(t)result.push({t,...style});
        }else if(node.localName==='drawing'||node.localName==='pict'){
          const key=attr(descendants(node,'blip')[0],'embed')||attr(descendants(node,'imagedata')[0],'id');
          const file=key&&zip.file(media.get(key)||'');
          if(!file)throw Error('「'+chapter.title+'」包含外部图片或不支持的图形，请在原生编辑器核对。');
          result.push(await picture(await file.async('blob')));
        }
      }
    }
    return result;
  }
  const blocks:Fields[]=[];
  for(const el of Array.from(body.children)){
    if(el.localName==='p'){
      const pr=child(el,'pPr'),r=await runs(el);
      const level=/^(?:Heading|标题)\s*([1-6])$/i.exec(value(pr,'pStyle')||'')?.[1];
      const a=value(pr,'jc');
      if(!blocks.length&&el===body.firstElementChild&&(level||r.map(s=>s.t).join('').trim()===chapter.title)){
        if(r.some(s=>s.jpeg))blocks.push({k:'p',r:r.filter(s=>s.jpeg)});
        continue;
      }
      blocks.push({k:level?'h'+level:'p',r,...a?{a}:{},...flag(pr,'pageBreakBefore')?{breakBefore:true}:{}});
    }else if(el.localName==='tbl'){
      const rows=[];
      for(const tr of Array.from(el.children).filter(c=>c.localName==='tr')){
        const row=[];
        for(const tc of Array.from(tr.children).filter(c=>c.localName==='tc')){
          const cell:Fields[]=[];
          for(const p of descendants(tc,'p')){
            if(cell.length)cell.push({t:'\n'});
            cell.push(...await runs(p));
          }
          row.push(cell);
        }
        if(row.length)rows.push(row);
      }
      if(rows.length)blocks.push({k:'table',rows});
    }else if(el.localName!=='sectPr'&&el.textContent?.trim()){
      throw Error('「'+chapter.title+'」包含无法安全转换的 Word 元素，请先在原生编辑器核对。');
    }
  }
  return blocks;
}
