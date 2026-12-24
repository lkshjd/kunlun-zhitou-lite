import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import BusinessPage from '../features/business/BusinessPage';
import RegistryPage from '../features/registry/RegistryPage';
import {useReviewRules} from '../features/native-review/ReviewTools';
import '../features/native-review/review-workspace.css';
import {assemble,assemblySource,requireProject} from './nativeActions';
import {matchedFacts} from './nativeBridge';
import {profileFor} from './records';
import type {StudioProject,StudioState} from '../types/studio';

const TechnicalPanel=lazy(()=>import('./TechnicalPanel'));
type Options={kind:'registry'|'rules'|'business'|'technical';doc?:number;rev?:number;project:number;tender?:string;company?:string;ruleKeys?:string[]};
export type Panel={options:Options;resolve:(result?:string[])=>void};
type Status='running'|'dirty'|'idle';
type Source={project:StudioProject;state:StudioState;preferredCompany?:string;seed?:{companyId:string;fields:Record<string,string>}};

async function loadSource(options:Options):Promise<Source>{
  const key=options.project,uuid=requireProject(key),api=window.yibiao!;
  const [state,projects,companies,profile]=await Promise.all([assemblySource(key,options.tender||''),
    api.project.list(),api.registry.list(),profileFor(key)]);
  const project=projects.find(row=>row.id===uuid);
  if(!project)throw Error('找不到所属项目，请返回工作台重新选择。');
  const name=options.company||profile.facts.bidder_name;
  const selected=companies.find(c=>c.name===name);
  const previous=state.business;
  // Never carry recipients, pricing or fields from a different company into this draft.
  if(previous&&name&&previous.companyId!==selected?.id)state.business=undefined;
  if(!selected)return {project,state,preferredCompany:name};
  const f=matchedFacts(selected.name,profile.facts);
  const entries={投标人名称:selected.name,法定代表人:f.legal_rep,注册地址:f.address,统一社会信用代码:f.credit_code,联系电话:f.contact_phone};
  const fields=Object.fromEntries(Object.entries(entries).filter(([,v])=>!!v));
  return {project,state,preferredCompany:name,seed:{companyId:selected.id,fields}};
}
function Rules({options,finish,status}:{options:Options;finish:(keys:string[])=>void;status:(s:Status)=>void}){
  const rules=useReviewRules(options.ruleKeys||[]);
  useEffect(()=>status(rules.pending?'running':rules.editing?'dirty':'idle'),[rules.pending,rules.editing,status]);
  return <div className="review-workspace">
    <div className="desk-instructions">勾选的分项用于本次原件模型复核。规则库中的新增、编辑和删除会立即保存并供所有项目使用。</div>
    {rules.panel(false)}
    <div className="desk-apply"><button disabled={rules.pending||rules.editing||!!rules.error}
      onClick={()=>finish(rules.selectedKeys)}>应用选择（{rules.selectedKeys.length}）</button></div>
  </div>;
}
export default function WorkbenchTools({options,resolve}:Panel){
  const dialog=useRef<HTMLDialogElement>(null);
  const [status,setStatus]=useState<Status>('idle');
  const [source,setSource]=useState<Source>();
  const [error,setError]=useState('');
  const title={technical:'技术标工具',registry:'常驻台账',business:'原生商务装配',rules:'选择审核规则'}[options.kind];
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    let active=true;
    if(options.kind==='business')loadSource(options)
      .then(result=>{if(active)setSource(result)})
      .catch(reason=>{if(active)setError(reason.message||String(reason))});
    return ()=>{active=false;el.close()};
  },[options]);
  useEffect(()=>{
    const check=(e:BeforeUnloadEvent)=>{if(status!=='idle'){e.preventDefault();e.returnValue=true}};
    window.addEventListener('beforeunload',check);
    return ()=>window.removeEventListener('beforeunload',check);
  },[status]);
  function close(){
    if(status==='running'||(status==='dirty'&&!confirm('当前面板还有未保存的修改，确定放弃并返回工作台？')))return;
    resolve();
  }
  return <dialog ref={dialog} className="native-root desk-panel" aria-label={title} data-tool={options.kind}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{if(e.target===dialog.current){e.preventDefault();close()}}}>
    <div className="native-toolbar"><strong>{title}{source&&' · '+source.project.name}</strong>
      {status==='running'&&<span role="status">处理中…</span>}
      <button disabled={status==='running'} onClick={close}>返回工作台</button></div>
    {error?<p className="desk-instructions" role="alert">{error}</p>:
      options.kind==='technical'?<Suspense fallback={<p role="status">正在加载技术标工具…</p>}>
        <TechnicalPanel project={options.project} doc={options.doc!} initialRev={options.rev!} status={setStatus}/>
      </Suspense>:
      options.kind==='rules'?<Rules options={options} finish={resolve} status={setStatus}/>:
      options.kind==='registry'?<RegistryPage onStatusChange={setStatus}/>:
      source?<><div className="desk-instructions">按项目招标依据、台账与 Word 分册独立装配。此处请单独选择补件目录，工作台正文和附件仍保存在原稿中。</div>
        <BusinessPage project={source.project} tender={source.state.tender} initial={source.state.business}
          preferredCompany={source.preferredCompany} seed={source.seed} submit={input=>assemble(options.project,input)} onStatusChange={setStatus}/></>:
        <p role="status" className="desk-instructions">正在核对项目和分册…</p>}
  </dialog>;
}
