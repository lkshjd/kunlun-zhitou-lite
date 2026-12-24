type Item={id:string;name:string;snippet:string;kind:string;method:string};
type Source={name:string;version:string};
type Entry={pages:{body:string}[];source?:Source};
type Routes={
  resources:[{project:number;q:string;category:string},Item[]];
  detail:[{id:string},Entry];
  add:[{name:string;body:string;category:string;project:number;source?:Source},{id:string}];
  'parse-original':[File,{text:string;originalVersion:string}];
  source:[Source,Blob];
};

let unavailableUntil=0;
export function offline(){return Date.now()<unavailableUntil}
export function retryKnowledge(){unavailableUntil=0}
function disconnect():never{
  unavailableUntil=Date.now()+60000;
  throw Error('企业知识库离线，请检查本机 8766 服务。');
}
export async function kb<K extends keyof Routes>(route:K,data:Routes[K][0]):Promise<Routes[K][1]>{
  if(offline())throw Error('企业知识库离线，稍后重试或在企业知识库中重新连接。');
  const headers=new Headers({'X-Kunlun':'1'});
  if(data instanceof File)headers.set('X-Filename',encodeURIComponent(data.name));
  else headers.set('Content-Type','application/json');
  let response:Response;
  try{
    if(globalThis.location?.protocol==='file:'){
      const payload=data instanceof File?{route,data:new Uint8Array(await data.arrayBuffer()),filename:data.name}:{route,data};
      const r=await window.yibiao!.workbench.store('knowledge',payload) as {body:Uint8Array<ArrayBuffer>;status:number;type:string};
      response=new Response(r.body,{status:r.status,headers:{'Content-Type':r.type}});
    }else response=await fetch('/enterprise-kb/'+route,{method:'POST',headers,
      body:data instanceof File?data:JSON.stringify(data),redirect:'error',
      signal:AbortSignal.timeout(route==='resources'?10000:120000)});
  }catch{return disconnect()}
  if(!response.ok){
    const reason=(await response.json().catch(()=>null))?.error;
    if(!reason&&response.status>=500)return disconnect();
    throw Error(reason||'知识库请求失败，请核对资料。');
  }
  unavailableUntil=0;
  if(route==='source')return response.blob();
  const value=await response.json().catch(()=>null);
  if(!value||route==='resources'&&!Array.isArray(value))return disconnect();
  return value;
}

// The SQLite service uses integer scopes. Keep the complete UUID in the native project store.
export async function scope(uuid:string){
  if(!uuid)return 0;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(uuid));
  return Number(new DataView(bytes).getBigUint64(0)>>12n)||1;
}
