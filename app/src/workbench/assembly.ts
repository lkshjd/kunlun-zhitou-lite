import {read,save,projectUUID,type Fields} from './records';
import {outline,runTask,responses} from './tasks';
import {fixedFlow,formattedBody,layout,materials} from './localMaterials';
import {selectionPlan,selectedMaterials} from './selection';
import type {StudioState} from '../types/studio';
import type {Chapter,ChapterEdit} from '../types/technical';

// The original store has one active technical document per project. Never replace
// a different document, or a revision edited in the original chapter workspace.
export async function syncChapters(project:number,data:Fields,old:Fields|undefined,state:StudioState){
  const uuid=projectUUID(project);
  if(!uuid||!data.out||state.tender.text!==data.tender)return;
  if(state.technical&&state.revisions.technical!==old?.nativeRevision)return;
  if(old?.out===data.out&&old?.nativeRevision)return;
  const api=window.yibiao!.technical;
  const sections:{title:string;level:number;lines:string[]}[]=[];
  for(const line of String(data.out).split('\n')){
    const h=/^(#{1,6})\s+(.+)$/.exec(line);
    if(h&&h[2].trim())sections.push({level:h[1].length,title:h[2].trim(),lines:[]});
    else if(line.trim()||sections.length){
      if(!sections.length)sections.push({title:'技术方案',level:1,lines:[]});
      sections.at(-1)!.lines.push(line);
    }
  }
  if(!sections.length)return;
  const chapters:Chapter[]=[],edits:ChapterEdit[]=[];
  for(const [i,s] of sections.entries()){
    const id=state.technical?.chapters[i]?.id||crypto.randomUUID();
    const chapter:Chapter={id,title:s.title,level:s.level,mode:'manual',strength:'exact',reference:''};
    chapters.push(chapter);
    const bytes=await api.create(chapter,s.lines.join('\n'));
    edits.push({id,bytes});
  }
  const next=await api.save(uuid,{chapters,documents:{},clauses:state.technical?.clauses||[],analysis:data.analysis?.text||'',preferences:state.technical?.preferences},state.revisions,edits);
  data.nativeRevision=next.revisions.technical;
}

export async function smartPlan(p:Fields){
  const doc=await read({id:p.doc}),d=doc.data;
  const result:Fields=await runTask({...d,useAI:false,mode:'招标解析'});
  const form=await outline({...d,useAI:false},true);
  const coverage=['tender','bid'].filter(k=>d[k]).map(source=>({source,chars:d[source].length,matched:result.rules.filter((r:Fields)=>r.source===source).length,sections:d[source].split('\n').length,pages:d[source].match(/【第\s*\d+\s*页】/g)?.length||0}));
  const fields:Record<string,Fields[]>={};
  for(const r of result.rules)(fields[r.group]??=[]).push({...r,value:r.quote});
  const warnings=['仅按本机招文和表式生成候选稿，请在本地装配中核实人员、业绩和证明。'];
  const options=await materials('fixed/list',d,doc.project,d.company||'') as Fields;
  const routes=Object.keys(fields).map(name=>{
    const ids:number[]=[],targets=new Set<string>();
    result.rules.forEach((r:Fields,i:number)=>{
      if(r.group!==name)return;
      ids.push(i);
      for(const c of form.chapters){
        if((String(c.title).match(/[\u4e00-\u9fa5]{2}/g)||[]).some(word=>r.quote.includes(word)))targets.add(c.title);
      }
    });
    return {name,ids,targets:[...targets]};
  });
  const obligations=routes.filter(x=>['资格要求','证明材料','否决风险'].includes(x.name)).map(x=>({...x,hint:'请核对涉及的证书、承诺和证明材料。'}));
  const responseTasks=responses(d.tender,d.out,d.bid).map(({no,name,ref})=>({no,name,ref}));
  const proposal={analysis:{...result,fields,coverage,alerts:warnings,routes,obligations,responseTasks},notes:[...warnings],fixedOptions:options.items,
    chapters:form.chapters.map(c=>({...c,strategy:/其他资料|方案|说明|措施|计划|组织|服务内容|大纲/.test(c.title)?'编写草稿':'按原表填写'})),writing:{},firm:{},facts:{},commitments:[],declarations:[],
    risks:result.rules.filter((r:Fields)=>r.groups.includes('否决风险'))};
  const plan=await selectionPlan(doc);
  const selected=new Set((p.projects||[]).map((v:Fields)=>v.code));
  const projects=plan.projects.filter(a=>!p.query||a.name.includes(p.query)||selected.has(a.code));
  return {...plan,projects,found:projects.length,proposal,warnings};
}
export async function applySelection(p:Fields){
  const doc=await read({id:p.doc}),d=doc.data;
  if(doc.rev!==p.rev)throw Error('稿件已更新，请重新打开选材。');
  const {text,uploads,report,evidence}=await selectedMaterials(doc,p);
  const flow=[...d.supplements?.flow||[],...uploads];
  const rich=formattedBody(d.rich_out||d.out,layout(d));
  const extra=(window as any).editorBlocks(text).map((b:Fields)=>JSON.stringify(b)).join('\n');
  const saved=await save({kind:'doc',project:doc.project,name:doc.name+' · 选材副本',data:{
    ...d,evidence,out:d.out+'\n'+text,rich_out:rich+'\n'+extra,supplements:{...d.supplements,flow},smartReview:report}});
  return {...saved,report};
}
export async function automaticDraft(p:Fields){
  const doc=await read({id:p.doc});
  if(doc.rev!==p.rev)throw Error('项目版本已变化，请重新打开方案。');
  const d=doc.data;
  const form=await outline({...d,useAI:false},true);
  const chapters=form.chapters.map((c,i)=>{
    const choice=p.writing?.[i],manual=choice&&['manual','history'].includes(choice.mode);
    const model=p.useAI&&!p.skipAI?.includes(i)&&/其他资料|方案|说明|措施|计划|组织|服务内容|大纲/.test(c.title);
    const body=String(manual?choice.text:c.body||'')
      .replace(/________（项目名称）/g,doc.name).replace(/投标人(名称)?：________/g,'投标人：'+d.company)
      .replace(/日期：________/g,'日期：'+(d.signDate||'________'));
    return {...c,body,mode:model?'free':'manual',hint:choice?.mode==='light'?'只整理原文，保留事实和数字。':choice?.mode==='full'?'根据招文展开说明并注明依据。':c.hint};
  });
  const result=await runTask({...d,chapters,project:doc.project,mode:'商务标',useAI:!!p.useAI});
  const {text,uploads,report,evidence}=await selectedMaterials(doc,p);
  if(text)result.text+='\n'+text;
  const fixedSelection=p.fixedSelection||d.fixedSelection||{};
  const flow=await fixedFlow(d,fixedSelection);
  flow.push(...uploads);
  const tenderLayout=layout(d);
  return save({kind:'doc',project:doc.project,name:doc.name+' · 候选稿',
    data:{...d,...form,chapters,evidence,out:result.text,tenderLayout,rich_out:formattedBody(result.text,tenderLayout),
      fixedSelection,supplements:{...d.supplements,flow},step:4,creation:'generated',smartReview:report}});
}
