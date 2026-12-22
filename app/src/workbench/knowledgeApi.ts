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

export async function kb<K extends keyof Routes>(route:K,data:Routes[K][0]):Promise<Routes[K][1]>{
  const headers=new Headers({'X-Kunlun':'1'});
  if(data instanceof File)headers.set('X-Filename',encodeURIComponent(data.name));
  else headers.set('Content-Type','application/json');
  const response=await fetch('/enterprise-kb/'+route,{method:'POST',headers,
    body:data instanceof File?data:JSON.stringify(data),redirect:'error'});
  if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'企业知识库未连接，请启动本机知识库服务。');
  return route==='source'?response.blob():response.json();
}

// The SQLite service uses integer scopes. Keep the complete UUID in the native project store.
export async function scope(uuid:string){
  if(!uuid)return 0;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(uuid));
  return Number(new DataView(bytes).getBigUint64(0)>>12n)||1;
}
