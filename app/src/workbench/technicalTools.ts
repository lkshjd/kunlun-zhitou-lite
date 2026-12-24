import {current,describe,mustBeSynced,synchronize,pull,fromChapter,type Snapshot} from './technicalSync';
import {profileFor,save,type Fields} from './records';
import {matchedFacts,technicalPrefs,nativeChapter,requiresBlind,tenderBlind,writingSettings} from './nativeBridge';
import {heading,richText,plainText,picture} from './technicalDocx';
import {requireProject} from './nativeActions';
import type {BidException} from '../types/studio';
import type {Chapter,TechnicalInput,TechnicalResult} from '../types/technical';

export function session(s:Snapshot){
  const {row,plan,uuid,state}=s,d=row.data;
  const {preferences}=writingSettings(d);
  const shortChapters:NonNullable<NonNullable<TechnicalResult['checkIssues']>['shortChapters']>=[];
  let total=0,tables=0,images=0;
  const chapters=plan.map(({chapter,blocks})=>{
    const body=plainText(blocks);
    const words=body.replace(/[|\s]|〔(?:证明)?图片〕/gu,'').length;
    total+=words;
    tables+=blocks.filter(b=>b.k==='table').length;
    images+=body.match(/〔(?:证明)?图片〕/g)?.length||0;
    if(chapter.mode!=='manual'&&chapter.targetWords&&words<chapter.targetWords*.8)
      shortChapters.push({id:chapter.id,title:chapter.title,words,targetWords:chapter.targetWords});
    return {...chapter,body,words};
  });
  const estimatedPages=Math.round((total/580+tables*.35+images*.45)*10)/10;
  const {targetPages,maxPages}=preferences;
  const status=maxPages&&estimatedPages>maxPages?'over':targetPages&&estimatedPages<targetPages*.8?'under':'ok';
  return {sync:describe(s),uuid,revision:state.revisions.tender+state.revisions.technical,chapters,preferences,shortChapters,
    pageSummary:{estimatedPages,targetPages,maxPages,status},stylePreset:d.stylePreset,bidMode:d.bidMode,tenderBlind:tenderBlind(d.tender),
    name:row.name,archive:(d.nativeArchive||[]) as {version:string;name:string;title:string}[]};
}
export type TechnicalSession=ReturnType<typeof session>;

async function apply(s:Snapshot,p:Fields){
  const {row,plan}=s,d={...row.data};
  const active=plan.find(entry=>entry.chapter.id===p.id);
  const edited=()=>save({id:row.id,rev:row.rev,project:row.project,kind:row.kind,name:row.name,data:d});
  if(p.kind==='preferences'){
    const prefs=technicalPrefs(p.preferences);
    Object.assign(d,{length:prefs.length,targetPages:prefs.targetPages,maxPages:prefs.maxPages,tables:prefs.tableDensity,
      stylePreset:p.stylePreset,bidMode:p.bidMode});
    if(active&&p.words!=null){
      const words=Number(p.words);
      if(!Number.isInteger(words)||words<0||words>1000000)throw Error('本章字数应为 0 至 100 万的整数。');
      const index=active.sourceIndex??-1;
      if(index>=0)d.chapters[index]={...d.chapters[index],nativeId:active.chapter.id,words:words||'',targetWords:undefined};
      else (d.chapters??=[]).push({...fromChapter(active.chapter,active.blocks,active.source),words:words||''});
    }
    return edited();
  }
  if(p.kind==='outline'){
    const previous=[...plan],next:typeof plan=[];
    if(!Array.isArray(p.chapters)||!p.chapters.length)throw Error('未收到可用目录。');
    for(const candidate of p.chapters){
      const match=previous.findIndex(e=>e.chapter.id===candidate.id);
      const index=match>=0?match:previous.findIndex(e=>e.chapter.title===candidate.title);
      const prior=index>=0?previous.splice(index,1)[0]:undefined;
      if(prior?.chapter.mode==='manual')next.push(prior);
      else next.push({source:prior?.source||{},blocks:prior?.blocks||[],chapter:nativeChapter({...prior?.chapter,...candidate},prior?.chapter.id)});
    }
    // Preserve omitted chapters with content and all locked chapters.
    plan.splice(0,plan.length,...next,...previous.filter(e=>e.chapter.mode==='manual'||e.blocks.length));
  }else{
    if(!active)throw Error('请先选择章节。');
    if(p.kind==='reference'){
      if(!p.value?.trim()||!['exact','moderate','light'].includes(p.strength))throw Error('请选择有效的参考素材与引用程度。');
      if(active.chapter.mode==='manual')throw Error('请先在编写目录中解除人工编写锁定。');
      active.chapter={...active.chapter,mode:'reference',strength:p.strength,reference:p.value};
      active.source={...active.source,ids:[],nativeSources:p.source?[p.source]:[]};
      d.chapters=plan.map(v=>fromChapter(v.chapter,v.blocks,v.source));
      return edited();
    }
    if(p.kind==='revise'){
      if(active.chapter.mode==='manual')throw Error('人工编写的章节已锁定。');
      if(!p.value?.trim())throw Error('本次修订未返回内容。');
      if(active.blocks.some(b=>b.k==='table'||b.k==='photo'||b.r?.some((r:Fields)=>r.jpeg)))throw Error('本章含图表，请使用智能共编保留图表。');
      active.blocks=window.editorBlocks(p.value);
      if(active.blocks[0]?.k?.startsWith('h')&&active.blocks[0].r?.map((r:Fields)=>r.t).join('').trim()===active.chapter.title)
        active.blocks.shift();
    }else if(p.kind==='text'){
      if(!p.value?.trim())throw Error('参考内容为空。');
      active.blocks.push(...p.value.split(/\r?\n/).map((t:string)=>({k:'p',r:[{t}]})));
    }else if(p.kind==='image'||p.kind==='diagram'){
      const url=p.kind==='image'?p.value:await (await import('../features/technical/diagram')).diagram(p.value);
      if(!/^data:image\/(png|jpeg|webp);base64,/.test(url))throw Error('配图数据无效。');
      const bytes=Uint8Array.from(atob(url.split(',')[1]),x=>x.charCodeAt(0));
      active.blocks.push({k:'p',a:'center',r:[await picture(new Blob([bytes]))]});
    }else throw Error('暂不支持此修改。');
  }
  const blocks=plan.flatMap(v=>[heading(v.chapter),...v.blocks]);
  Object.assign(d,{out:plainText(blocks),rich_out:richText(blocks),step:4,
    chapters:plan.map(v=>fromChapter(v.chapter,v.blocks,v.source)),outline:plan.map(v=>v.chapter.title).join('\n')});
  return edited();
}

async function run(s:Snapshot,p:Fields,action:TechnicalInput['action']|'undo'){
  const api=window.yibiao!.technical;
  const {state,uuid,row}=s;
  const current=state.technical?.chapters.find(c=>c.id===p.id);
  if(action==='revise'){
    if(!current||current.mode==='manual')throw Error('请先选择非人工锁定的章节。');
    if(s.plan.find(v=>v.chapter.id===current.id)?.blocks.some(b=>b.k==='table'||b.k==='photo'||b.r?.some((r:Fields)=>r.jpeg)))
      throw Error('本章含图表，请使用智能共编保留图表。');
  }
  const text=action==='revise'?plainText(s.plan.find(v=>v.chapter.id===p.id)?.blocks||[]):undefined;
  const input:TechnicalInput|undefined=action==='undo'?undefined:{action,prompt:p.prompt,selection:p.selection,
    ...(current?{chapter:current,activeChapterId:current.id}:{}),text,
    ...action==='reoutline'||action==='revise'?{chapters:state.technical?.chapters,clauses:state.technical?.clauses}:{}};
  const result:TechnicalResult=input?await api.run(uuid,input,state.revisions):{state:await api.undo(uuid,state.revisions)};
  if(!['chat','undo'].includes(action))return result;
  if(!result.state)throw Error('没有收到原生稿版本，请刷新核对。');
  if(result.state.revisions.technical===state.revisions.technical)return {...result,rev:row.rev};
  const next={...s,state:result.state};
  const update=await navigator.locks.request('kunlun.save.'+row.project,()=>pull(next));
  return {...result,...update};
}

export async function technicalAction(route:string,p:Fields,project:number){
  const api=window.yibiao!.technical;
  if(route==='technical/cancel')return api.cancel(requireProject(project));
  if(route==='technical/steer')return api.steer(requireProject(project),p.message);
  if(route==='technical/sync')return synchronize(p,project);
  const s=await current(p,project);
  if(route==='technical/status')return describe(s);
  if(route==='technical/session')return session(s);
  if(route==='technical/apply')return apply(s,p);
  if(route==='technical/search')return run(s,p,'search');
  if(!s.plan.length&&s.state.tender.text.trim()){
    const {kind}=describe(s);
    if(route==='technical/chat'&&(kind==='first'||kind==='synced'))return run(s,p,'chat');
    if(route==='technical/undo'&&kind==='synced')return run(s,p,'undo');
  }
  mustBeSynced(s);
  switch(route){
    case 'technical/chat':return run(s,p,'chat');
    case 'technical/undo':return run(s,p,'undo');
    case 'technical/revise':return run(s,p,'revise');
    case 'technical/reoutline':return run(s,p,'reoutline');
    case 'technical/image':return run(s,p,'image');
  }
  if(route==='export/technical-native'){
    const d=s.row.data,style=s.state.technical?.stylePreset;
    if(requiresBlind(d)&&!(style?.blind||style?.strictBlind))
      throw Error('原生稿未启用暗标终检，请先同步暗标样式。');
    if(style?.blind||style?.strictBlind){
      const f=matchedFacts(d.company,(await profileFor(project)).facts);
      const keywords=[d.company,f.bidder_name,f.legal_rep,f.contact_person,f.credit_code,f.contact_phone];
      const text=String(d.out||'').replace(/\s/g,'');
      const issues:BidException[]=[];
      if(keywords.some(k=>k?.trim().length>=2&&text.includes(k.replace(/\s/g,''))))
        issues.push({code:'blind',label:'暗标身份信息',detail:'正文出现本项目投标人或联系人信息，请清理后重新导出。'});
      if(issues.length)return {issues};
    }
    return api.export(s.uuid,s.state.revisions);
  }
  throw Error('未识别的技术标操作 '+route);
}
