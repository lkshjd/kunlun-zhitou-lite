import {kb,offline} from './knowledgeApi';
import type {Fields} from './records';
import type {IndexedDoc} from '../types/electron-api';

export async function registry(){
  const api=window.yibiao!.registry;
  const companies=await Promise.all((await api.list()).map(row=>api.load(row.id)));
  const nodes:Fields[]=[];
  const counter:Record<string,number>={};
  function add(prefix:string,name:string,kind:string,fields:Fields,owner='',rowKey=''){
    const id=prefix+(counter[prefix]=(counter[prefix]||0)+1);
    nodes.push({id,name,kind,fields,owner,rowKey,snippet:Object.values(fields).filter(Boolean).join(' · ')});
  }
  for(const c of companies){
    const facts=Object.assign({},...c.tables.company.map(x=>x.fields));
    add('e',c.name,'公司基本信息',{...facts,legal_representative:facts.法定代表人,address:facts.注册地址});
    for(const {fields:f} of c.tables.company)if(f.资质名称||f.证书名称)add('q',f.资质名称||f.证书名称,'公司资质',f,c.name);
    for(const {fields:f,id} of c.tables.people){
      const name=f.姓名||f.人员姓名||Object.values(f)[0];
      add('s',name,'人员信息',f,c.name,c.id+'/'+id);
      for(const [key,val] of Object.entries(f))if(/证书名称|资格名称/.test(key)&&val)add('c',val,'人员证书',f,name);
    }
    for(const {fields:f,id} of c.tables.performance){
      const name=f.项目名称||f.工程名称||Object.values(f)[0];
      add('p',name,'项目业绩',f,c.name,c.id+'/'+id);
      if(f.获奖荣誉)add('a',f.获奖荣誉,'获奖荣誉',f,c.name);
    }
  }
  return nodes;
}
function file(d:IndexedDoc){
  return {id:'f'+d.doc_id,name:d.subject||d.sample_path,kind:d.doc_type||'原件',fields:{category:d.doc_type,source_file_id:d.doc_id,page_count:d.page_count},snippet:d.brief||d.sample_path};
}
async function index(p:Fields){
  const api=window.yibiao!.docIndex;
  try{
    const h=await api.health();
    if(!h.available)return [];
    const docs=p.q?await api.search({keyword:p.q,type:p.cat||undefined,limit:100}):
      (await api.virtualTree({view:'solution',type:p.cat||undefined,offset:p.offset||0,limit:31})).items;
    return docs.map(file);
  }catch{return []}
}
export async function search(p:Fields){
  const q=(p.q||'').toLowerCase();
  const [docs,records]=await Promise.all([index(p),registry()]);
  return [...docs,...records.filter(r=>[r.name,r.id,r.owner,r.snippet].join(' ').toLowerCase().includes(q))];
}
export async function browse(p:Fields){
  const q=(p.q||'').toLowerCase();
  const files=['t','f'].includes(p.type);
  const rows=files?await index({...p,q:p.type==='t'?p.q||'模板':p.q}):
    (await registry()).filter(x=>x.id.startsWith(p.type)&&[x.name,x.owner,x.snippet].join(' ').toLowerCase().includes(q));
  const i=files&&!p.q?0:+p.offset||0;
  return {items:rows.slice(i,i+30),more:rows.length>i+30,total:rows.length};
}
export async function detail(id:string):Promise<Fields>{
  if(/^u\d+$/.test(id)){
    const data=await kb('detail',{id});
    if(data.source?.version){
      const {put}=await import('./storage');
      await put('prefs','kb:'+data.source.version,true);
    }
    return data;
  }
  if(/^f\d+$/.test(id)){
    const d=await window.yibiao!.docIndex.info(Number(id.slice(1)));
    return {nodes:[file(d)],edges:[],pages:d.brief?[{page:1,body:d.brief}]:[],source:{id:d.doc_id,name:d.sample_path}};
  }
  const nodes=await registry(),root=nodes.find(n=>n.id===id);
  if(!root)return {nodes:[],edges:[],pages:[]};
  const peers=nodes.filter(n=>n.id!==id&&(n.owner===root.name||n.name===root.owner));
  return {nodes:[root,...peers],edges:peers.map(n=>[id,n.kind,n.id]),pages:[]};
}
export async function resources(p:Fields){
  const query={q:p.q||'',category:p.category||'',project:p.project||0};
  try{return await rankedResources(query)}catch(error){
    if(!offline())throw error;
    const rows=await search({q:query.q});
    return rows.map(r=>({...r,method:r.id.startsWith('f')?'原件索引 · 只读':'常驻台账 · 只读'}));
  }
}
async function rankedResources(query:{q:string;category:string;project:number}){
  const rows=await kb('resources',query);
  if(!query.q||rows.length===1)return rows;
  const list=rows.length?rows:await kb('resources',{...query,q:''});
  if(!list.length)return [];
  try{
    const [order]=await window.yibiao!.file.rankReviewPages(crypto.randomUUID(),list.map(x=>x.name+' '+x.snippet),[query.q]);
    if(!rows.length)return order.slice(0,3).map(i=>({...list[i],method:'语义候选 · 请核对原文'}));
    return [...order.map(i=>list[i]),...list.filter((_,i)=>!order.includes(i))];
  }catch{return rows}
}
export async function operations(){
  const rows=await registry(),cert=rows.filter(x=>x.id.startsWith('c')),performance=rows.filter(x=>x.id.startsWith('p'));
  const dates=cert.map(x=>[x.id.slice(1),x.owner,x.name,x.fields.有效期至||x.fields.到期日期]).filter(x=>!!Date.parse(x[3]));
  dates.sort((x,y)=>Date.parse(x[3])-Date.parse(y[3]));
  const now=Date.now(),soon=dates.filter(x=>Date.parse(x[3])>=now&&Date.parse(x[3])<=now+90*86400000);
  const names=new Set(cert.map(c=>c.name));
  return {summary:[cert.length,0,cert.length-dates.length,dates.filter(x=>Date.parse(x[3])<now).length,soon.length],
    expiring:soon.slice(0,30),certs:[...names].map(n=>[n,cert.filter(c=>c.name===n).length]).slice(0,10),
    coverage:[performance.length,...['合同金额','结束日期','source_file_id'].map(k=>performance.filter(x=>x.fields[k]).length)]};
}
