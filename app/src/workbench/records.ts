import {syncChapters} from './assembly';
import type {StudioProject,StudioTender} from '../types/studio';
import {scope} from './knowledgeApi';
import {AGENTS,PLANS} from './prompts';

// Only editor-specific drafts, attachments and version history live in IndexedDB.
// Native projects, canonical tenders, settings and assembled documents stay in Electron.
export type Fields=Record<string,any>;
type RecordRow={id:number;project:number;name:string;kind:string;rev:number;stamp:string;created:string;data:Fields};
const ids=new Map<number,StudioProject>();
export function projectUUID(id:number){return ids.get(id)?.id}
const localDate=(iso:string)=>new Date(iso).toLocaleString('sv-SE').slice(0,19);
let database:Promise<IDBDatabase>|undefined;
function db(){
  return database??=new Promise((resolve,reject)=>{
    const req=indexedDB.open('kunlun.editor',1);
    req.onupgradeneeded=()=>{for(const name of ['records','versions','files','prefs'])req.result.createObjectStore(name)};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
function result<T>(req:IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
}
export async function readValue<T>(store:string,key:IDBValidKey):Promise<T|undefined>{
  return result((await db()).transaction(store).objectStore(store).get(key));
}
export async function put(store:string,key:IDBValidKey,value:unknown){
  const tx=(await db()).transaction(store,'readwrite');
  tx.objectStore(store).put(value,key);
  await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error)});
}
function summary({data,...row}:RecordRow){
  const {author,dept,mode,step,status,deadline,owner}=data;
  return {...row,author,dept,mode,step,status,deadline,owner,written:!!data.out};
}
export async function state(){
  const api=window.yibiao!;
  let rows:StudioProject[]=[];
  for(let n=0;;n++){
    try{rows=await api.project.list();break}catch(e){
      if(n===10||!String(e).includes('No handler'))throw e;
      await new Promise(r=>setTimeout(r,180));
    }
  }
  const [active,config,records]=await Promise.all([api.project.getActiveId(),api.config.load(),
    result<RecordRow[]>((await db()).transaction('records').objectStore('records').getAll())]);
  const mapped=await Promise.all(rows.map(async p=>({key:await scope(p.id),p})));
  ids.clear();
  for(const {key,p} of mapped)ids.set(key,p);
  const list=records.filter(r=>r.kind!=='project'&&(!r.project||ids.has(r.project))).map(summary);
  const now=localDate(new Date().toISOString());
  for(const {key,p} of mapped){
    const r=records.find(r=>r.id===key);
    const stamp=localDate(p.updatedAt);
    list.push(summary({id:key,project:0,name:p.name,kind:'project',rev:r?.rev||0,stamp:r?.stamp||stamp,created:r?.created||stamp,data:{status:'编制',...r?.data}}));
  }
  const [companyList,health]=await Promise.all([api.registry.list().catch(()=>[]),api.docIndex.health().catch(()=>null)]);
  const tree=health?.available?await api.docIndex.virtualTree({view:'solution',offset:0,limit:1}).catch(()=>null):null;
  const companies=await Promise.all(companyList.map(c=>api.registry.load(c.id).catch(()=>null)));
  const staff=companies.flatMap(c=>c?.tables.people||[]);
  const counts={file_inventory:health?.stats?.files??tree?.total??0,staff:staff.length,staff_certificate:staff.filter(p=>!!p.fields.证书名称).length,
    project_performance:companies.reduce((n,c)=>n+(c?.tables.performance.length||0),0),categories:tree?.groups.map(x=>[x.name,x.count])||[],
    full:health?.stats?.documents_parsed||0,parts:health?.stats?.ocr_done||0,edges:0};
  const current=mapped.find(x=>x.p.id===active)?.key||0;
  return {records:list.sort((a,b)=>b.stamp.localeCompare(a.stamp)),current,counts,date:now,
    agents:AGENTS,plans:PLANS,es:false,stale:false,vectors:!!api.file.rankReviewPages,source:'企业知识库 · 本机独立库',
    localModel:{url:config.base_url||'',model:config.model_name||'',hasKey:!!config.api_key,
      provider:config.text_model_provider==='deepseek'?'deepseek':''}};
}
export async function activate(key:number){
  const id=projectUUID(key);
  if(id)await window.yibiao!.project.setActive(id);
}
export async function read({id,version}:Fields){
  id=Number(id);
  let r=version?await readValue<RecordRow>('versions',[id,Number(version)]):await readValue<RecordRow>('records',id);
  const p=ids.get(id);
  if(p&&!version){
    const s=await window.yibiao!.bidStudio.load(p.id);
    const stamp=localDate(p.updatedAt);
    r={id,kind:'project',project:0,name:p.name,rev:r?.rev||0,created:r?.created||stamp,stamp:r?.stamp||stamp,
      data:{status:'编制',...r?.data,tender:s.tender.text,tenderName:s.tender.name}};
  }
  if(!r)throw Error('记录不存在或项目已移除');
  const versions=await result<RecordRow[]>((await db()).transaction('versions').objectStore('versions').getAll(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER])));
  return {...r,history:versions.reverse().map(v=>({id:v.rev,stamp:v.stamp}))};
}
const nextID=()=>Number(new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0)>>12n)||1;
async function tenderInput(data:Fields):Promise<StudioTender>{
  const text=String(data.tender||''),name=data.tenderName||'项目招标依据';
  const original=data.tenderVersion&&await readValue<Fields>('files',data.tenderVersion);
  return {name,text,importToken:original?.text===text?original.importToken:undefined};
}
export async function save(p:Fields){
  const name=String(p.name||'').trim(),kind=String(p.kind),project=Number(p.project||0);
  if(!name)throw Error('请填写名称');
  const old=p.id?await readValue<RecordRow>('records',Number(p.id)):undefined;
  if(old&&(old.kind!==kind||old.rev!==Number(p.rev||0)))throw Error('版本已变更，请重新打开文档。');
  const api=window.yibiao!;
  const data={...p.data};
  let id=Number(p.id)||nextID();
  if(kind==='project'){
    let row=ids.get(id);
    if(p.id&&!row)throw Error('项目已移除，请重新选择');
    if(!row){row=await api.project.create({name});id=await scope(row.id);ids.set(id,row)}
    const state=await api.bidStudio.load(row.id);
    const text=String(data.tender||'');
    if(text!==state.tender.text){
      if(state.tender.text&&!confirm('更换已保存的项目招文将影响原编标结果，确定继续？'))throw Error('已取消更换招文');
      const tender=await tenderInput(data);
      await api.bidStudio.save(row.id,{tender},state.revisions);
    }
    if(name!==row.name){await api.project.update(row.id,{name});row.name=name}
    await api.project.setActive(row.id);
  }else if(project&&!ids.has(project))throw Error('项目已移除，无法保存到该项目');
  if(kind==='doc'&&project&&['技术方案','商务标'].includes(data.mode)){
    const uuid=projectUUID(project)!;
    let s=await api.bidStudio.load(uuid);
    if(data.tender&&!s.tender.text)s=await api.bidStudio.save(uuid,{tender:await tenderInput(data)},s.revisions);
    const technical=data.mode==='技术方案';
    if(technical&&data.out){
      await syncChapters(project,data,old?.data,s);
    }
    const step=data.out?'writing':data.step>=3?'outline':'document-analysis';
    await api.project.update(uuid,technical?{technicalPlanStep:step}:{businessBidStep:step});
  }
  const stamp=localDate(new Date().toISOString());
  const item:RecordRow={id,kind,name,project,rev:(old?.rev||0)+1,created:old?.created||stamp,stamp,data};
  const tx=(await db()).transaction(['records','versions'],'readwrite');
  const records=tx.objectStore('records'),prior=await result<RecordRow|undefined>(records.get(id));
  if(prior?.rev!==old?.rev){tx.abort();throw Error('文档已在另一窗口更新，请重新打开。')}
  if(old)tx.objectStore('versions').put(old,[id,old.rev]);
  records.put(item,id);
  await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error)});
  return {id,rev:item.rev,stamp};
}
