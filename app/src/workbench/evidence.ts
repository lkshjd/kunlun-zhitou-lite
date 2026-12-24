import {indexPage} from './nativeBridge';
import {read,readValue,put,save,type Fields} from './records';
import {registry} from './catalogApi';
import {scope} from './knowledgeApi';
import type {IndexedDoc} from '../types/electron-api';

const people=['身份证','岗位证书','执业资格证','职称证','学历证','社保','个人业绩'];
const jobs=['合同','中标通知书','验收证明','等级依据','评价材料'];
const corporate=['营业执照','资质证书','审计报告','体系认证','信用证明','其他材料'];
const labels:Record<string,RegExp>={岗位证书:/岗位|培训证/,执业资格证:/执业|注册/,验收证明:/验收|竣工/,评价材料:/评价|履约/,等级依据:/等级|等别/,学历证:/学历|学位|毕业/,社保:/社保|社会保险/,个人业绩:/业绩|中标|合同|验收/};
const matches=(kind:string,text:string)=>labels[kind]?.test(text)??text.includes(kind);
const title=(x:IndexedDoc)=>x.subject||x.sample_path.split(/[\\/]/).pop()||'原件';
export async function originals(name:string){
  if(!name)return [];
  const index=window.yibiao!.docIndex;
  try{
    if(!(await index.health()).available)return [];
    return await index.search({keyword:name,limit:50});
  }catch{return []}
}
export async function audit(p:Fields){
  const nodes=await registry(),items:Fields[]=p.items||[],cards:Fields[]=[],problems:string[]=[];
  const company=p.company||'',selection=p.evidence||{};
  const selected=new Map<string,Fields>();
  if(company)selected.set('company',{name:company});
  for(const n of nodes){
    if(n.id[0]==='s'&&(selection.people?.includes(+n.id.slice(1))||p.pins?.includes(n.id)||p.roster?.includes(n.name)))selected.set(n.id,n);
  }
  for(const a of selection.projects||[])selected.set('p:'+a.code,a);
  for(const item of items)for(const l of item.evidenceLinks||[]){
    if(!selected.has(l.target)&&l.target!=='company')selected.set(l.target,{name:l.name||l.target});
  }
  for(const [target,a] of selected){
    const person=target.startsWith('s'),firm=target==='company';
    const list=person?people:firm?corporate:jobs;
    const docs=await originals(a.name);
    const slots=list.map(kind=>{
      const included=items.filter(it=>it.evidenceLinks?.some((l:Fields)=>l.target===target&&l.kind===kind)).map(it=>it.name);
      const required=person?['身份证','岗位证书'].includes(kind):firm?['营业执照','资质证书'].includes(kind):['合同','中标通知书'].includes(kind)||kind==='验收证明'&&a.status==='完工';
      const suggestions=docs.filter(d=>matches(kind,title(d)+(d.doc_type||''))).map(d=>({label:title(d),file:d.doc_id,hints:d.doc_type}));
      return {kind,required:required||matches(kind,p.tender||''),included,suggestions};
    });
    const notes:string[]=[];
    if(a.status==='未定')notes.push('请核实业绩履约状态。');
    if(a.owner&&company&&a.owner!==company)notes.push('所属单位与当前投标人不同，请复核。');
    cards.push({target,name:a.name,subtitle:person?'人员证明':firm?'企业资料':a.status||'企业业绩',slots,notes});
  }
  const has=(n:Fields,q='')=>(!company||n.owner===company)&&q.trim().split(/\s+/).every(k=>[n.name,n.snippet,n.id].join(' ').includes(k));
  const candidates=nodes.filter(n=>n.id.startsWith('p')&&has(n,p.search)).map(n=>({name:n.name,code:n.id,count:1,kinds:[n.kind],year:n.fields.签订日期?.slice(0,4)}));
  const persons=nodes.filter(n=>n.id.startsWith('s')&&has(n,p.personSearch)).map(n=>({name:n.name,id:+n.id.slice(1)}));
  const unlinked=items.filter(a=>!a.evidenceLinks?.length);
  if(unlinked.length)problems.push(unlinked.length+' 份附件尚未指定用途。');
  const missing=cards.reduce((n,c)=>n+c.slots.filter((x:Fields)=>x.required&&!x.included.length).length,0);
  const quote=String(p.tender||'').split(/[。\n]/).find(q=>/类似项目|类似工程|类似业绩/.test(q));
  return {cards,people:persons,candidates,total:candidates.length,criteria:{quote},problems,unlinked,missing};
}
const version=(d:IndexedDoc)=>scope(JSON.stringify([d.doc_id,d.sample_path,d.doc_date,d.page_count,d.brief]));
export async function inspect(p:Fields){
  const fields:Fields={},refs:Fields={},notes:string[]=[];
  const ids:number[]=[...new Set<number>((p.ids||[]).map(Number))];
  const docs=await Promise.all(ids.map(id=>window.yibiao!.docIndex.info(id)));
  const labels:Fields={证书名称:'certificate',证书编号:'number',注册编号:'number',专业:'major',合同金额:'amount',监理费:'fee',项目名称:'projectName',建设单位:'owner',验收日期:'accepted',签订日期:'signed',有效期至:'expiry'};
  for(const doc of docs){
    for(const m of (doc.brief||'').matchAll(/(证书名称|证书编号|注册编号|专业|合同金额|监理费|项目名称|建设单位|验收日期|签订日期|有效期至)[：:]\s*([^\n。；|]{1,50})/g)){
      const key=labels[m[1]];
      if(fields[key]&&fields[key]!==m[2]){notes.push(m[1]+' 有多条记录，请核实。');continue}
      fields[key]=m[2].trim();refs[key]={file:doc.doc_id,page:1};
    }
  }
  notes.push('字段取自本机原件索引摘要。请从首页打开原件并核对出处。');
  return {fields,refs,notes,pages:docs.reduce((n,d)=>n+(d.page_count||0),0),ids};
}
export async function indexPdf(name:string,ids:number[],pages?:number[]){
  const {PDFDocument}=await import('pdf-lib');
  const pdf=await PDFDocument.create(),api=window.yibiao!.docIndex;
  for(const id of ids){
    const meta=await api.info(id);
    const list=pages||Array.from({length:meta.page_count||1},(_,i)=>i+1);
    for(const n of list){
      if(n<1||n>(meta.page_count||1))throw Error('请核对原件页数。');
      const page=await indexPage(api,id,n,true,meta);
      const data=Uint8Array.from(atob(page.jpeg),c=>c.charCodeAt(0));
      const image=data[0]===137?await pdf.embedPng(data):await pdf.embedJpg(data);
      const size=image.scale(595/image.width);
      pdf.addPage([size.width,size.height]).drawImage(image,{x:0,y:0,...size});
    }
  }
  if(!pdf.getPageCount())throw Error('请选择要加入的原页。');
  const file=new File([(await pdf.save()).slice()],name+'.pdf',{type:'application/pdf'});
  const key=crypto.randomUUID(),count=pdf.getPageCount();
  await put('files',key,{file,count,text:''});
  return {key,name:file.name,count,sourceFiles:ids};
}
export async function evidence(route:string,p:Fields){
  if(route==='evidence/audit')return audit(p);
  if(route==='evidence/import'){
    const {target,kind,name}=p;
    return {...await indexPdf(name+' · '+kind,p.ids.map(Number)),evidenceLinks:[{target,kind,name}]};
  }
  const nodes=await registry(),target=p.target||'s'+p.sid;
  const a=nodes.find(n=>n.id===target.replace(/^p:/,''));
  if(!a)throw Error('台账记录已变化，请重新选择。');
  if(route==='evidence/performance'){
    if(!p.file){
      const docs=await originals(a.name);
      return {files:docs.map(d=>({label:title(d),file:d.doc_id,page:1,reason:d.doc_type||'原件线索',private:/劳动合同/.test(title(d))}))};
    }
    const meta=await window.yibiao!.docIndex.info(+p.file);
    const token=await version(meta),total=meta.page_count||1;
    if(p.add){
      if(!p.confirmed||token!==p.version||/劳动合同/.test(title(meta)))throw Error('请重新核实原件版本和用途。');
      const proof=await indexPdf(a.name+' · '+p.kinds.join('、'),[+p.file],p.pages);
      return {...proof,evidenceLinks:p.kinds.map((kind:string)=>({target,kind,name:a.name})),
        performanceCheck:{target,kinds:p.kinds,pages:p.pages,file:+p.file}};
    }
    const start=Math.max(1,Math.min(total,+p.start||1));
    const rows=Array.from({length:Math.min(8,total-start+1)},(_,i)=>({page:i+start,tags:[] as string[]}));
    return {total,rows,version:token};
  }
  const doc=await read({id:p.doc});
  if(doc.rev!==p.rev)throw Error('稿件已修改，请重新核对原件。');
  if(route==='evidence/identity'){
    const docs=await originals(a.name);
    const candidates=docs.filter(x=>title(x).includes('身份证')&&title(x).includes(a.name));
    const ref=docs.find(x=>/执业|注册|资格/.test(title(x))&&title(x).includes(a.name));
    const file=candidates.length===1?candidates[0]:undefined;
    const asOf=new Date().toLocaleDateString('sv-SE');
    const number=String(a.fields.身份证号||'').trim().toUpperCase();
    const supported=(d?:IndexedDoc)=>!!d&&/^\d{17}[0-9X]$/.test(number)&&d.brief?.toUpperCase().includes(number);
    const matched=!!(supported(file)&&supported(ref)&&file?.expiry_date&&file.expiry_date>=asOf&&file.page_count===2);
    if(p.add&&matched&&file&&file.doc_id===p.file){
      const proof=await indexPdf(a.name+' · 身份证',[p.file]);
      return {proof:{...proof,evidenceLinks:[{target,kind:'身份证',name:a.name}],identityCheck:{sid:p.sid,file:p.file,reference:ref?.doc_id,end:file.expiry_date}}};
    }
    return {sid:p.sid,name:a.name,matched,asOf,file:file?.doc_id,reference:ref?.doc_id,end:matched?file?.expiry_date:undefined,
      start:'请核对原件',reason:file?'证件号码、正反面或有效期仍需人工核实。':'未找到唯一的身份证原件，请在材料明细中核实或上传。'};
  }
  if(route!=='evidence/resume')throw Error('未识别的核对操作 '+route);
  const index=doc.data.chapters.findIndex((c:Fields)=>/简历/.test(c.title));
  if(index<0)throw Error('请先在目录中添加主要人员简历表。');
  const parts:Fields[]=(window as any).editorBlocks(doc.data.rich_out||doc.data.out);
  const value=p.fields.join('　');
  const cell=(r:Fields[])=>r.map(x=>x.t).join('').trim();
  const tables=parts.filter(b=>b.k==='table'&&b.rows.some((row:Fields[][])=>row.some(c=>cell(c)===a.name)));
  for(const table of tables){
    const row=table.rows.find((r:Fields[][])=>r.length>1&&/主要工作经历|个人业绩|工作简历/.test(cell(r[0]))&&!cell(r[1]));
    if(!row)continue;
    row[1]=[{t:value}];
    return {index,rich:'KL-PAPER-1\n'+parts.map(b=>JSON.stringify(b)).join('\n'),
      body:doc.data.chapters[index].body.replace(/(\|(?:主要工作经历|个人业绩|工作简历)\|)\|/,(_m:string,label:string)=>label+value+'|')};
  }
  throw Error('没有匹配该姓名的空白简历栏，请先在简历表中填写姓名。');
}
export async function refill(p:Fields){
  const doc=await read({id:p.doc}),d=doc.data;
  if(doc.rev!==p.rev)throw Error('稿件已更新，请重新选择材料。');
  const blocks:Fields[]=(window as any).editorBlocks(d.rich_out||d.out);
  let count=0;
  for(const item of d.supplements?.flow||[]){
    const source=await readValue<Fields>('files',item.key);
    if(!source?.file||!item.evidenceLinks?.length)continue;
    let text=source.text||'';
    if(!text&&/\.pdf$/i.test(source.file.name)){
      const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
      pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
      const input=await pdf.getDocument({data:await source.file.arrayBuffer()}).promise;
      try{
        for(let n=1;n<=input.numPages;n++){
          const page=await input.getPage(n);
          text+=(await page.getTextContent()).items.map(i=>'str' in i?i.str+(i.hasEOL?'\n':''):'').join('')+'\n';
        }
      }finally{await input.destroy()}
    }
    for(const link of item.evidenceLinks){
      if(!text.includes(link.name))continue;
      for(const b of blocks){
        if(b.k!=='table'||!b.rows.flat(2).some((r:Fields)=>r.t===link.name))continue;
        for(const row of b.rows){
          if(row.length!==2||row[1].some((r:Fields)=>r.t?.trim()))continue;
          const label=row[0].map((r:Fields)=>r.t).join('').trim();
          if(!/^(证书编号|有效期至|签订日期|合同价格|合同金额|完成日期|执业资格|专业|职称|学历)$/.test(label))continue;
          const values=[...text.matchAll(new RegExp(label+'[：:]\\s*([^\\r\\n]{1,55})','g'))];
          if(values.length===1){row[1]=[{t:values[0][1].trim()}];count++}
        }
      }
    }
  }
  const rich='KL-PAPER-1\n'+blocks.map(b=>JSON.stringify(b)).join('\n');
  const result=await save({kind:'doc',name:doc.name+' · 补填副本',project:doc.project,data:{...d,out:(window as any).editorPlain(rich),rich_out:rich}});
  return {...result,count};
}
