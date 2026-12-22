import {read,save,put,readValue,type Fields} from './records';
import {registry,search} from './catalogApi';
import {parseFile,proof} from './deskFiles';
import defaultForm from './defaultForm.json';

export function layout(p:Fields){
  const rules:Fields[]=[],tables:Fields[]=[],pages=new Set<number>(),detected:Fields={};
  let paragraphs=0;
  for(const source of ['tender','bid']){
    let page=0,table:Fields|undefined;
    for(const text of String(p[source]||'').split(/[。\n]/).map(s=>s.trim()).filter(Boolean)){
      const marker=text.match(/【第\s*(\d+)\s*页】/);
      if(marker)page=+marker[1];
      if(/^\|.*\|$/.test(text)){
        if(!table){table={page,rows:0,columns:text.split('|').length-2,merges:0};tables.push(table)}
        table.rows++;
        if(page)pages.add(page);
      }else table=undefined;
      if(!/字号|行距|黑体|宋体|仿宋|楷体|页边距|纸张|页码|A4|首行缩进/.test(text))continue;
      rules.push({text,source,page});paragraphs++;
      if(page)pages.add(page);
      const section=/标题/.test(text)?'title':/表格/.test(text)?'table':'body';
      const font=text.match(/仿宋_GB2312|楷体_GB2312|仿宋|黑体|宋体|楷体|微软雅黑/)?.[0];
      const pt=text.match(/(\d+(?:\.\d+)?)\s*(?:磅|pt)/i)?.[1];
      const line=text.match(/行距[为：:\s]*(?:固定值?)?\s*(\d+(?:\.\d+)?)\s*磅/);
      const multiple=text.match(/([\d.]+)\s*倍行距/);
      const size=text.match(/小三|小四|小五|三号|四号|五号/)?.[0];
      const style:Fields={};
      if(font)style.font=font;
      if(size)style.pt=({小三:15,小四:12,小五:9,三号:16,四号:14,五号:10.5} as Fields)[size];
      else if(pt&&!line&&+pt>=6&&+pt<=72)style.pt=+pt;
      if(line)style.line=+line[1];
      if(multiple)style.multiple=+multiple[1];
      if(/首行缩进[两二2]/.test(text))style.chars=2;
      if(Object.keys(style).length)detected[section]={...detected[section],...style};
    }
  }
  const manual=p.layoutChoices?.values||{};
  const styles:Fields={};
  for(const k of ['body','title','table']){
    styles[k]={...detected[k],...manual[k]};
    if(manual[k]?.multiple)delete styles[k].line;
    if(styles[k].line)delete styles[k].multiple;
  }
  return {sheet:{size:'A4',...manual.page},manual,detected:styles,rules,pages:[...pages],tables,unmatched:[],paragraphs,
    warnings:rules.length?['已按条款文字识别，请核对适用分册、字体和行距。']:['未识别到明确格式条款，请核对招标原件。']};
}
export function formattedBody(text:string,report:ReturnType<typeof layout>){
  const blocks:Fields[]=(window as any).editorBlocks(text);
  return 'KL-PAPER-1\n'+blocks.map((b,i)=>{
    const style=report.detected[b.k==='table'?'table':b.k==='p'?'body':'title']||{};
    const format:Fields={...b};
    if(i===0)format.pageOptions={...b.pageOptions,...report.sheet};
    if(style.align)format.a=style.align;
    if(style.font)format.f=style.font;
    if(style.pt)format.z=style.pt*4/3;
    if(Object.keys(style).length){
      const fmt:Fields=format.fmt={bold:b.k.startsWith('h'),...b.fmt,...style};
      if(style.chars!=null)fmt.indent=style.chars*(style.pt||b.z*.75||12);
      if(style.multiple){format.l=style.multiple;delete fmt.line}
      if(style.line){delete format.l;delete fmt.multiple}
      const apply=(r:Fields)=>({...r,...(style.font?{f:format.f}:{}),...(style.pt?{z:format.z}:{})});
      if(b.r)format.r=b.r.map(apply);
      if(b.rows)format.rows=b.rows.map((row:Fields[][])=>row.map(cell=>cell.map(apply)));
    }
    return JSON.stringify(format);
  }).join('\n');
}
export async function reformat(p:Fields){
  const doc=await read({id:p.doc});
  if(doc.rev!==p.rev)throw Error('版本已变化，请重新打开');
  const data={...doc.data,layoutChoices:{values:p.choices??doc.data.layoutChoices?.values??{}}};
  const report=layout(data);
  const next=await save({name:doc.name+' · 排版副本',kind:'doc',project:doc.project,
    data:{...data,rich_out:formattedBody(doc.data.rich_out||doc.data.out,report),tenderLayout:report}});
  return {...next,report};
}
export async function fixedFlow(data:Fields,selection:Record<string,string>={}){
  const prefs=await readValue<Fields>('prefs','materials:'+data.company);
  const items:Fields[]=(data.supplements?.flow||[]).filter((x:Fields)=>!x.fixedSlot);
  for(const [slot,key] of Object.entries(selection)){
    const source=prefs?.history[slot]?.find((v:Fields)=>v.key===key);
    if(!source)throw Error('未找到本企业的材料版本，请重新选择。');
    if(!items.some(x=>x.key===key))items.push({fixedSlot:slot,key,name:source.name,count:source.count,mode:'after',tail:true});
  }
  return items;
}
export async function materials(route:string,p:Fields,id:number,company:string){
  const key='materials:'+company;
  const prefs=await readValue<Fields>( 'prefs',key)||{history:{},templates:{},books:[]};
  const books:Fields[]=prefs.books;
  switch(route){
    case 'suite/check':{
      const text=p.data.out||'';
      const rows=[
        ['项目名称',p.data.name||p.data.title],['投标单位',p.data.company],['落款日期',p.data.signDate],
        ['未填栏目',!/(?:_{3,}|待核实|待补充)/.test(text)]].map(([name,value])=>{
          const included=!!value&&(value===true||text.includes(value));
          return {name,category:'正文核对',status:included?'已检查':'需核对',reason:included?'已匹配正文，请核实内容。':'未能确认，请对照原件。'};
        });
      return {rows,counts:{已检查:rows.filter(r=>r.status==='已检查').length,需核对:rows.filter(r=>r.status==='需核对').length}};
    }
    case 'suite/import':{
      const f=await parseFile(p.file,id);
      const pages=f.text.split(/【第\d+页】/).filter(Boolean);
      books.unshift({name:p.file.name,version:f.originalVersion,pages:pages.length,body:pages,result:p.result});
      await put('prefs',key,prefs);
      return {pages:pages.length,textPages:pages.length};
    }
    case 'suite/history':case 'suite/scan':{
      const categories:Record<string,RegExp>={承诺书:/承诺/,业绩:/业绩|中标通知|竣工|验收/,岗位职责与人员:/履历|岗位|人员|负责人/,财务:/审计|财务|营业收入/,设备:/设备|仪器/,管理制度:/制度|管理办法/,企业资料:/执照|资质|企业信息/};
      const rows=books.flatMap(b=>b.body.map((body:string,i:number)=>({name:b.name,version:b.version,page:i+1,body,kind:Object.keys(categories).find(k=>categories[k].test(body))||'其他',heading:body.slice(0,28),result:b.result})));
      if(route==='suite/scan')return rows.find(r=>r.version===p.version&&r.page===p.page);
      return {books,rows:rows.filter(r=>(!p.category||r.kind===p.category)&&(!p.q||r.body.includes(p.q)||r.name.includes(p.q))&&(!p.result||r.result===p.result))};
    }
    case 'suite/retrieve':return search(p);
    case 'suite/index':{
      const items=(await registry()).filter(x=>x.id.startsWith('p')&&(!company||x.owner===company));
      const stateKey='history-jobs:'+company;
      const job=await readValue<Fields>('prefs',stateKey)||{running:false,index:0,rows:[]};
      if(p.op==='start'){
        if(job.index>=items.length){job.index=0;job.rows=[]}
        job.running=true;
      }
      if(p.op==='pause')job.running=false;
      if(job.running){
        const end=Math.min(items.length,job.index+20);
        for(const item of items.slice(job.index,end)){
          const f=item.fields;
          const found=books.filter(b=>item.name&&b.body.some((s:string)=>s.includes(item.name)));
          const fields={projectName:item.name,owner:f.建设单位,amount:f.合同金额,signed:f.签订日期,chief:f.总监理工程师};
          job.rows.push({name:item.name,status:!found.length?'缺原件':f.合同金额&&f.签订日期?'已提取':'待核对',
            details:{fields,notes:found.map(b=>'历史稿线索 · '+b.name)}});
        }
        job.index=end;if(end===items.length)job.running=false;
      }
      await put('prefs',stateKey,job);
      const counts:Fields={};
      for(const row of job.rows)counts[row.status]=(counts[row.status]||0)+1;
      return {counts,active:job.running,paused:!job.running&&job.index<items.length&&job.index>0,total:items.length,done:job.index,
        rows:job.rows.filter((x:Fields)=>(!p.q||x.name.includes(p.q))&&(!p.filter||x.status===p.filter)),progress:'已对照台账和历史稿中的项目名称，请核对原件。'};
    }
    case 'fixed/list':{
      const items=Object.entries(prefs.history as Record<string,Fields[]>).map(([slot,list])=>({...list[0],slot,selected:p.fixedSelection?.[slot]===list[0].key}));
      return {items,company,history:prefs.history};
    }
    case 'fixed/apply':{
      const doc=await read({id:p.doc});
      if(doc.rev!==p.rev)throw Error('稿件已更新，请重新打开后选材。');
      const flow=await fixedFlow(doc.data,p.selection);
      return save({name:doc.name+' · 固定材料副本',project:doc.project,kind:'doc',
        data:{...doc.data,fixedSelection:p.selection,supplements:{...doc.data.supplements,flow}}});
    }
    case 'fixed/upload':case 'volume/upload':{
      const file=p as File;
      if(!/\.(pdf|png|jpe?g|webp)$/i.test(file.name))throw Error('当前支持 PDF、JPG、PNG 和 WebP 原件。');
      let count=1;
      if(/\.pdf$/i.test(file.name)){
        const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdf.GlobalWorkerOptions.workerSrc=(await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
        const doc=await pdf.getDocument({data:await file.arrayBuffer()}).promise;
        count=doc.numPages;await doc.destroy();
      }
      const version=crypto.randomUUID();
      await put('files',version,{file,text:'',count});
      return {key:version,name:file.name,count,note:'请核对原件。'};
    }
    case 'fixed/save':{
      if(!company)throw Error('请先选择投标公司。');
      const file=await readValue<Fields>('files',p.key);
      if(!file||!/^\d{4}$/.test(p.slot))throw Error('请填写四位年度并上传原件。');
      const versions:Fields[]=prefs.history[p.slot]??=[];
      if((versions[0]?.key||'')!==(p.previous||''))throw Error('该年度已保存材料，请先在列表中选择更新。');
      versions.unshift({...p,name:file.file.name,count:file.count,updated:new Date().toISOString()});
      await put('prefs',key,prefs);return {};
    }
    case 'volume/photo':case 'volume/attachment':{
      const f=await readValue<Fields>('files',p.key);
      if(!f)throw Error('未找到补件原稿。');
      if(f.file.type.startsWith('image/'))return f.file;
      const r=await proof({version:p.key,page:p.page});
      return new Blob([Uint8Array.from(atob(r.jpeg!),c=>c.charCodeAt(0))],{type:'image/jpeg'});
    }
    case 'template/read':{
      const labels=Object.fromEntries(defaultForm.map((x,i)=>['form'+i,x.title]));
      const part=labels[p.part]?p.part:'form0';
      return {labels,part,value:defaultForm[Number(part.slice(4))].body,version:0,...prefs.templates[part]};
    }
    case 'template/save':{
      if(!company)throw Error('请先选择投标公司。');
      if((prefs.templates[p.part]?.version||0)!==p.version)throw Error('模板已更新，请重新打开。');
      prefs.templates[p.part]={value:p.value,version:p.version+1};await put('prefs',key,prefs);return {};
    }
  }
  throw Error('未识别的材料操作 '+route);
}
