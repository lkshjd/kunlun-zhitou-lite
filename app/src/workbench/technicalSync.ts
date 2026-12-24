import type {StudioState} from '../types/studio';
import type {Chapter,ChapterEdit,TechnicalState} from '../types/technical';
import {newStylePreset} from '../types/exportStyle';
import {requireProject} from './nativeActions';
import {syncKind,technicalPrefs,technicalSections,requiresBlind,hash,writingSettings} from './nativeBridge';
import {blocksOf,chapterBlocks,heading,plainText,richText} from './technicalDocx';
import {store,put,readValue} from './storage';
import type {Fields,RecordRow} from './records';

type Section={id:string;title:string;level:number;hash:string;token?:string};
type Binding={version:number;docId:number;docRev:number;nativeRevision:number;tenderRevision:number;digest:string;sections:Section[];style:string};
type Plan=ReturnType<typeof technicalSections>;
export type Snapshot={row:RecordRow;uuid:string;state:StudioState;binding?:Binding;plan:Plan;digest:string};
const messages={
  first:'尚未绑定主稿',existing:'项目已有原生技术标，请选择同步方向',other:'这是独立副稿，未覆盖项目主稿',
  synced:'已与原生主稿同步',desk:'工作台有新修改',native:'原生主稿已更新，可取回修改',
  conflict:'两个版本需要核对，请选择同步方向',mismatch:'招标依据不一致，请先核对项目与文稿的招文'
};
function style(data:Fields){
  if(!requiresBlind({...data,stylePreset:undefined})){
    // The native composer generates its own field. Never sync generated index lines as chapters.
    const depth=data.rich_out?.includes('"depth"')&&blocksOf(data).find(b=>b.depth)?.depth;
    if(!depth||data.stylePreset?.strictBlind)return data.stylePreset;
    const base=data.stylePreset||{...newStylePreset(),id:'desk-toc',name:'工作台自动目录',numbering:'original'};
    return {...base,toc:true,tocDepth:Math.min(6,depth),table:{...base.table,keepRows:false}};
  }
  const preset=data.stylePreset||{...newStylePreset(),id:'desk-blind',name:'暗标终检'};
  return {...preset,blind:true,strictBlind:true,header:'',footer:'',watermark:''};
}
function planFor({data,id,rev}:RecordRow,binding?:Binding){
  const known=binding?.sections||[];
  const body=blocksOf(data).filter(b=>!b.depth&&!b.tocLevel);
  return technicalSections(data.chapters||[],body,known,'desk_'+id+'_'+rev);
}
function digestOf(d:Fields){
  // UI fields (current page, selection, last-open time) never invalidate undo.
  return hash([d.out,d.rich_out,d.chapters,style(d),writingSettings(d).preferences,d.analysis?.text,d.analysis?.tenderHash,d.nativeClauses]);
}
export async function snapshot(row:RecordRow,state?:StudioState):Promise<Snapshot>{
  const uuid=requireProject(row.project);
  const [native,binding,digest]=await Promise.all([state||window.yibiao!.bidStudio.load(uuid),
    store<Binding|undefined>('binding',{project:row.project}),digestOf(row.data)]);
  return {row,uuid,state:native,binding,plan:planFor(row,binding?.docId===row.id?binding:undefined),digest};
}
export function describe(s:Snapshot){
  const {row,state,binding,digest}=s;
  const {technical:nativeRevision,tender:tenderRevision}=state.revisions;
  const matches=(row.data.tender||'')===state.tender.text;
  const {error}=writingSettings(row.data);
  const kind=error?'error':syncKind({id:row.id,binding,native:!!state.technical,nativeRevision,tenderRevision,digest,matches});
  const stale=!!state.technical?.stale;
  const message=kind==='error'?error:kind==='synced'&&stale?'项目招文已更换，请回到第 1 步重新解析招文并核对条款后导出。':messages[kind];
  return {kind,message,stale,nativeRevision,tenderRevision,main:binding?.docId,
    expected:[row.id,row.rev,binding?.version||0,nativeRevision,tenderRevision].join('/'),
    canPull:!!state.technical&&matches,canPush:!error&&!!s.plan.length&&matches};
}
export async function current(p:Fields,key:number){
  const row=await readValue<RecordRow>('records',p.doc);
  if(!row||row.project!==key||row.kind!=='doc'||row.data.mode!=='技术方案')throw Error('请先保存本项目的技术稿。');
  if(row.rev!==p.rev)throw Error('草稿已更新，请重新打开。');
  return snapshot(row);
}
export function mustBeSynced(s:Snapshot){
  const info=describe(s);
  if(info.kind!=='synced')throw Error(info.message+'，请先完成主稿同步。');
  if(!s.state.technical?.chapters.length)throw Error('请先建立技术标目录。');
}
async function recordBinding(s:Snapshot){
  const {row,state,plan,digest,binding}=s;
  const sections=await Promise.all(plan.map(async({chapter:{id,title,level},blocks})=>({
    id,title,level,hash:await hash(blocks),token:state.technical?.documents[id]?.token
  })));
  const entry={docId:row.id,docRev:row.rev,nativeRevision:state.revisions.technical,tenderRevision:state.revisions.tender,
    sections,digest,style:await hash(style(row.data)||null)};
  const next=await store<Binding>('bind',{project:row.project,entry,expected:binding?.version||0});
  return describe({...s,binding:next});
}
async function wordBytes(chapter:Chapter,blocks:Fields[],data:Fields,preset:ReturnType<typeof style>){
  const api=window.yibiao!.technical;
  // Use the existing Word engine for plain text. Preserve rich tables, emphasis and
  // inline pictures with the same serializer used in the workbench editor.
  if(!data.rich_out&&!blocks.some(b=>b.k!=='p'||b.r?.some((r:Fields)=>r.b||r.jpeg)))
    return api.create(chapter,plainText(blocks),preset);
  const {exportWord}=await import('./deskFiles');
  const blob=await exportWord({rich:richText([heading(chapter),...blocks]),chapter:true});
  const bytes=new Uint8Array(await blob.arrayBuffer());
  return preset?api.restyle(bytes,preset):bytes;
}
async function push(s:Snapshot){
  const {row,plan,uuid,state,binding}=s;
  const d=row.data,prev=state.technical,api=window.yibiao!.technical;
  const same=binding?.docId===row.id;
  const preset=style(d),styleKey=await hash(preset||null);
  const edits:ChapterEdit[]=[];
  const chapters:Chapter[]=[];
  for(const {chapter,blocks,source} of plan){
    const id=chapter.id,prior=same&&binding.sections.find(c=>c.id===id);
    const old=prev?.documents[id];
    if(chapter.mode==='reference'&&!chapter.reference&&source.ids?.length){
      const {detail}=await import('./catalogApi');
      const texts=await Promise.all(source.ids.map(async(key:string)=>{
        const g=await detail(key);
        return g.pages?.map((page:Fields)=>page.body).join('\n')||g.nodes?.[0]?.name||'';
      }));
      chapter.reference=texts.filter(Boolean).join('\n');
    }
    chapters.push(chapter);
    if(prior&&old&&old.token===prior.token&&prior.hash===await hash(blocks)&&prior.title===chapter.title&&prior.level===chapter.level){
      if(styleKey===binding.style)continue;
      if(preset){
        const bytes=await api.read(uuid,id,state.revisions);
        edits.push({id,bytes:await api.restyle(bytes,preset)});
        continue;
      }
    }
    if(blocks.length||old)edits.push({id,bytes:await wordBytes(chapter,blocks,d,preset),sources:source.nativeSources||[]});
  }
  // Never reuse quotes from the previous tender or a supplementary file to
  // release the native export guard. chapterStore checks the quotes again.
  const parsed=d.analysis?.tenderHash===await hash(state.tender.text);
  const quotes=parsed?(d.analysis?.rules||[]).filter((r:Fields)=>r.source==='tender'&&r.quote?.trim()&&state.tender.text.includes(r.quote))
    .map((r:Fields)=>({title:r.group,detail:r.quote,quote:r.quote})):[];
  const stale=prev?.stale&&!quotes.length;
  const clauses=quotes.length?quotes:stale?[]:d.nativeClauses||prev?.clauses||[];
  const technical:TechnicalState={chapters,documents:{},clauses,
    analysis:stale?'':d.analysis?.text||prev?.analysis||'',stylePreset:preset,preferences:technicalPrefs(d),
    ...(stale?{stale:true}:{})};
  const updated=await api.save(uuid,technical,state.revisions,edits);
  return recordBinding({...s,state:updated});
}

// The workbench revision has already been committed when this runs. Failure to
// publish Word files must never cause a second save of the same editor revision.
export async function onSaved(row:RecordRow){
  try{
    const snap=await snapshot(row),info=describe(snap);
    if(info.canPush&&(info.kind==='first'||info.kind==='desk'))return await push(snap);
    return info;
  }catch(reason){
    return {kind:'error',nativeRevision:undefined,message:'草稿已保存，主稿同步未完成。'+(reason instanceof Error?reason.message:String(reason))};
  }
}

export function fromChapter(c:Chapter,blocks:Fields[],source:Fields={}){
  return {...source,nativeId:c.id,title:c.title,level:c.level,
    mode:c.mode==='manual'?'manual':c.mode==='reference'?'source':'free',manual:c.mode==='manual',
    degree:c.strength==='exact'?'full':c.strength,excerpt:c.reference,words:c.targetWords||'',hint:c.guidance||'',
    manualText:c.mode==='manual'?plainText(blocks):'',ids:source.ids||[]};
}
async function importNative(s:Snapshot,archive=false){
  const {state,row,uuid,binding}=s,t=state.technical;
  if(!t)throw Error('暂无可取回的原生主稿。');
  const content:Fields[]=[],chapters:Fields[]=[],files:Fields[]=[];
  for(const chapter of t.chapters){
    const {id}=chapter;
    const old=binding?.docId===row.id&&binding.sections.find(v=>v.id===id);
    const same=old&&old.token===t.documents[id]?.token&&s.plan.find(v=>v.chapter.id===id);
    let blocks:Fields[];
    if(!archive&&same&&old.hash===await hash(same.blocks)){
      blocks=same.blocks;
    }else{
      const bytes=await window.yibiao!.technical.read(uuid,id,state.revisions);
      blocks=await chapterBlocks(chapter,bytes);
      if(archive){
        const version=crypto.randomUUID();
        const name='章节-'+(files.length+1)+'.docx';
        const file=new File([new Uint8Array(bytes)],name,{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
        await put('files',version,{file,text:plainText(blocks)});
        files.push({version,name,title:chapter.title});
      }
    }
    content.push(heading(chapter),...blocks);
    chapters.push({...fromChapter(chapter,blocks,same?same.source:{}),nativeSources:t.documents[id]?.sources});
  }
  const index=blocksOf(row.data).find(b=>b.depth);
  if(content.length&&index&&t.stylePreset?.toc&&!t.stylePreset.strictBlind){
    content.unshift({...index,depth:t.stylePreset.tocDepth});
  }
  const pref=t.preferences;
  // Undoing the very first co-edit restores a valid empty native snapshot.
  const data:Fields={...row.data,mode:'技术方案',step:chapters.length?4:t.analysis?2:1,chapters,
    out:content.length?plainText(content):'',rich_out:content.length?richText(content):'',
    outline:chapters.map(c=>c.title).join('\n'),nativeClauses:t.clauses,analysis:{...row.data.analysis,text:t.analysis,tenderHash:undefined},
    nativeRevision:state.revisions.technical,stylePreset:['desk-blind','desk-toc'].includes(t.stylePreset?.id||'')?undefined:t.stylePreset,length:pref?.length,tables:pref?.tableDensity,
    targetPages:pref?.targetPages,maxPages:pref?.maxPages};
  if(t.stylePreset?.id==='desk-blind'&&!requiresBlind(data))data.bidMode='暗标';
  if(archive)data.nativeArchive=files;
  return data;
}
const now=()=>new Date().toLocaleString('sv-SE').slice(0,19);
export async function pull(s:Snapshot){
  const data=await importNative(s);
  const latest=await window.yibiao!.bidStudio.load(s.uuid);
  if(latest.revisions.technical!==s.state.revisions.technical||latest.revisions.tender!==s.state.revisions.tender)
    throw Error('原生稿已更新，请刷新后重试。');
  const {id,kind,project,created,name}=s.row;
  const row={id,kind,project,created,name,rev:s.row.rev+1,stamp:now(),data};
  await store('save',{row});
  const sync=await recordBinding({...s,row,plan:planFor(row),digest:await digestOf(data)});
  return {sync,id:row.id,rev:row.rev};
}
export async function synchronize(p:Fields,project:number){
  return navigator.locks.request('kunlun.save.'+project,async()=>{
    const s=await current(p,project),info=describe(s);
    if(info.expected!==p.expected)throw Error('主稿版本已变更，请刷新后再选择同步方向。');
    if(p.direction==='pull'){
      if(!info.canPull)throw Error(info.message);
      return pull(s);
    }
    if(info.kind==='mismatch'||info.kind==='error')throw Error(info.message);
    if(p.direction!=='push'||!info.canPush)throw Error('请先填写技术标目录和正文。');
    let backup:number|undefined;
    if(info.canPull&&info.kind!=='desk'&&info.kind!=='synced'){
      const data=await importNative(s,true);
      backup=Number(new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0)>>12n)||1;
      const stamp=now();
      await store('save',{row:{id:backup,project,kind:'doc',name:'原生备份 · '+s.row.name+' · '+stamp,rev:1,stamp,created:stamp,data}});
    }
    const sync=info.kind==='synced'?info:await push(s);
    return {sync,backup,id:s.row.id,rev:s.row.rev};
  });
}
