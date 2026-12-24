import type {Fields} from './records';

type Attachment={key:string;stamp:string;name:string;type:string;size:number;modified:number;digest:string;meta:Fields};
type LegacyStore='files'|'prefs'|'records'|'versions';
const handles=new Map<string,string>();

export function store<T=void>(op:string,payload:Fields={}):Promise<T>{
  return window.yibiao!.workbench.store(op,payload) as Promise<T>;
}
export async function fileInfo(key:string){
  if(!key||!/^([a-f0-9-]){36}$/i.test(key))return;
  return store<Attachment|undefined>('fileInfo',{key});
}
export async function reviewHandle(key:string,role:'bid'|'tender'){
  const id=role+':'+key;
  if(!handles.has(id)){
    const r=await store<{review_id?:string;message?:string}>('fileReview',{key,role});
    if(!r.review_id)throw Error(r.message||'未能注册审核原件。');
    handles.set(id,r.review_id);
  }
  return handles.get(id);
}
export async function reportKey(bid:string,tender:string){
  const [a,b]=await Promise.all([fileInfo(bid),fileInfo(tender)]);
  if(!a||!b)throw Error('缺少送审原件，请重新审核。');
  return 'review:'+a.digest+':'+b.digest;
}
export async function tenderToken(key:string,id:string,text:string){
  const info=await fileInfo(key);
  if(!info||info.meta.text!==text||!/\.(pdf|docx)$/i.test(info.name))return;
  const r=await store<{text:string;importToken:string}>('fileTender',{key,id});
  if(!r||r.text!==text)throw Error('招文重新解析后与当前内容不一致，请核对原件。');
  return r.importToken;
}
export async function readValue<T>(name:string,key:IDBValidKey):Promise<T|undefined>{
  if(name==='prefs')return store<T|undefined>('prefRead',{key});
  if(name==='records'||name==='versions'){
    return store<T|undefined>('read',Array.isArray(key)?{id:key[0],version:key[1]}:{id:key});
  }
  if(name!=='files'||typeof key!=='string')throw Error('无法识别的文稿数据。');
  const file=await readAttachment(key);
  return file?{...file.info.meta,file:file.file,review:handles.get(file.info.meta.role+':'+key)} as T:undefined;
}
type Cached={info:Attachment;file:File};
const cache=new Map<string,Cached>();
const inflight=new Map<string,Promise<Cached|undefined>>();
const capacity=64*1024*1024;
export async function readAttachment(key:string,known?:Attachment){
  const running=inflight.get(key);
  if(running)return running;
  const task=loadAttachment(key,known);
  inflight.set(key,task);
  try{return await task}finally{inflight.delete(key)}
}
async function loadAttachment(key:string,known?:Attachment){
  const info=known?.key===key?known:await fileInfo(key);
  const cached=cache.get(key);
  cache.delete(key);
  if(!info)return;
  if(cached&&cached.info.stamp===info.stamp&&cached.info.digest===info.digest){
    cache.set(key,cached);return cached;
  }
  const parts:BlobPart[]=[],reader=crypto.randomUUID();
  for(let offset=0;offset<info.size;){
    const part=await store<Uint8Array<ArrayBuffer>>('fileRead',{key,offset,reader,digest:info.digest});
    if(!part.byteLength)throw Error('附件不完整，请从备份恢复。');
    parts.push(part);offset+=part.byteLength;
  }
  const file=new File(parts,info.name,{type:info.type,lastModified:info.modified});
  const value={file,info};
  if(file.size<=capacity){
    cache.set(key,value);
    let size=Array.from(cache.values()).reduce((sum,x)=>sum+x.file.size,0);
    for(const [id,item] of cache){
      if(size<=capacity&&cache.size<=8)break;
      size-=item.file.size;cache.delete(id);
    }
  }
  return value;
}
export async function put(name:string,key:IDBValidKey,value:unknown,migrating=false){
  if(name==='prefs')return store('prefSave',{key,value,migrating});
  if(name!=='files'||typeof key!=='string')throw Error('无法写入的文稿数据。');
  const {file,...meta}=value as Fields;
  if(!(file instanceof File))throw Error('附件不可读，请核对原件。');
  const token=await store<string>('fileBegin',{key,meta,name:file.name,type:file.type,size:file.size,modified:file.lastModified});
  try{
    for(let offset=0;offset<file.size;){
      const bytes=new Uint8Array(await file.slice(offset,offset+2*1024*1024).arrayBuffer());
      offset=await store<number>('fileChunk',{token,offset,bytes});
    }
    await store('fileFinish',{token});
  }catch(error){
    await store('fileAbort',{token}).catch(()=>{});
    throw error;
  }
}

let pending:Promise<void>|undefined;
export function ensureStorage(){
  return pending??=navigator.locks.request('kunlun.migrate',migrate).then(()=>{}).catch(e=>{pending=undefined;throw e});
}
function result<T>(req:IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});
}
async function migrate(){
  const origin=location.protocol==='file:'?'file://':location.origin;
  if(await store<boolean>('migrated',{origin}))return;
  const name='kunlun.editor';
  if(!(await indexedDB.databases()).some(row=>row.name===name))return;
  const old=await result(indexedDB.open(name));
  const counts:Record<string,number>={};
  try{
    await store('migrationStart');
    const names:LegacyStore[]=['files','prefs','versions','records'];
    for(const table of names){
      if(!old.objectStoreNames.contains(table))throw Error('旧工作台缺少数据表 '+table);
      const open=()=>old.transaction(table,'readonly').objectStore(table);
      const keys=await result(open().getAllKeys());
      counts[table]=0;
      for(const key of keys){
        const main=document.getElementById('main');
        if(main)main.textContent='正在复制并校验旧版资料，原数据将保留… '+(names.indexOf(table)+1)+'/4 · '+(counts[table]+1)+'/'+keys.length;
        const row=await result(open().get(key));
        if(row===undefined)throw Error('旧版数据已变化，请关闭其他窗口后重试。');
        if(table==='files'||table==='prefs')await put(table,key,row,true);
        else await store('importRow',{row});
        counts[table]++;
      }
      if(counts[table]!==await result(open().count()))throw Error('旧版数据已变化，请重试。');
    }
    await store('finishMigration',{origin,counts});
  }catch(e){
    throw Error('旧稿迁移未完成，原数据已保留。'+(e instanceof Error?e.message:String(e)));
  }finally{
    old.close();
    await store('migrationEnd');
  }
}
