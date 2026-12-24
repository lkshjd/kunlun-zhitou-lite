import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import sprite from './icons.svg?raw';
import { request, projectUUID, type DeskContext } from './desktop';
import type { StudioMode } from '../types/studio';
import './prototype.css';
import './workbench.css';

import {scope} from './knowledgeApi';
import {requiresBlind,technicalPrefs} from './nativeBridge';
import type {Panel} from './WorkbenchTools';
const WorkbenchTools=lazy(()=>import('./WorkbenchTools'));

export const nativePages:Record<string,string>={
  商务标:'business',技术方案:'technical',原件审核:'review',系统设置:'settings',常驻台账:'registry',历史项目:'history',原件索引:'library'
};
export const routePage=()=>'';
type Host={
  requiresBlind:typeof requiresBlind;
  technicalPrefs:typeof technicalPrefs;
  call:(route:string,p:unknown,ctx:DeskContext)=>Promise<unknown>;
  open:(name:string,project?:number)=>void;
  panel:(options:Panel['options'])=>Promise<string[]|undefined>;
  refresh?:()=>Promise<void>;
  bidderProject?:()=>number|undefined;
};
declare global { interface Window {desktopDesk:Host} }

// These local UI modules share the editor's selection, pagination and undo stack.
// They run once, after React has attached the workspace nodes.
const views=['paper','evidence','live','autobid','suite','smart','fixed','layout','studio','original','volume','sheets','trace','chapters','staff','native','app'];
let boot:Promise<void>|undefined;
async function mountViews(){
  // Fetch in parallel, preserving the dependency order of the classic scripts.
  await Promise.all(views.map(view=>new Promise<void>((resolve,reject)=>{
    const script=document.createElement('script');
    script.async=false;
    script.src='./desk/'+view+'.js';
    script.onload=()=>resolve();
    script.onerror=()=>reject(Error('无法加载本地组件 '+view));
    document.head.append(script);
  })));
}
export function Workbench({page,navigate,refresh,open,children,consoleOpen,profile,total}:{
  page:string;navigate:(page:string)=>void;refresh:()=>Promise<void>;
  open:(mode:StudioMode,id:string)=>void;children:ReactNode;consoleOpen:()=>void;profile:(id?:string|null)=>void;
  total:number
}){
  const [panel,setPanel]=useState<Panel>();
  const showing=useRef(false);
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    window.desktopDesk={
      ...window.desktopDesk,call:request,requiresBlind,technicalPrefs,
      panel(options){
        if(showing.current)return Promise.reject(Error('请先完成当前操作。'));
        showing.current=true;
        return new Promise(resolve=>setPanel({options,resolve(value){
          showing.current=false;setPanel(undefined);resolve(value);
        }}));
      },
      open(name,id){
        if(name==='任务控制台'){consoleOpen();return}
        if(name==='投标人资料'){
          const uuid=id?projectUUID(id):null;
          if(id&&!uuid){window.alert('该项目已移除，请重新选择项目。');return}
          profile(uuid);return;
        }
        if(name==='商务标'||name==='技术方案'){
          const uuid=projectUUID(id||0);
          if(!uuid)throw Error('请先保存并选择项目');
          open(name==='商务标'?'business':'technical',uuid);return;
        }
        if(nativePages[name])navigate(name);
      }
    };
    boot??=mountViews();
    void boot.catch(e=>setFailure(String(e)));
  },[open,navigate,consoleOpen,profile]);
  useEffect(()=>{
    const unsubscribe=window.yibiao?.bidderProfile.onRefresh(payload=>{
      const detail=payload as {projectId:string|null;reason?:string};
      if(detail.reason==='shortcut'){
        if(page){profile();return}
        const current=window.desktopDesk.bidderProject?.();
        if(current!==undefined)window.desktopDesk.open('投标人资料',current);
        return;
      }
      void scope(detail.projectId||'').then(project=>window.dispatchEvent(new CustomEvent('kunlun:profile-saved',{detail:{project}})));
    });
    function keys(e:KeyboardEvent){
      if(e.ctrlKey&&e.shiftKey&&e.code==='KeyK'){e.preventDefault();consoleOpen()}
    }
    window.addEventListener('keydown',keys);
    return ()=>{unsubscribe?.();window.removeEventListener('keydown',keys)};
  },[consoleOpen,page,profile]);
  const toolNames:Record<string,string>={商务标:'商务标装配',技术方案:'技术标编制',原件审核:'原件审核',系统设置:'高级设置',常驻台账:'常驻台账',历史项目:'历史项目',原件索引:'原件索引'};
  function close(){
    navigate('');void refresh();void window.desktopDesk.refresh?.();
  }
  return <>
    <div style={{display:'contents'}} dangerouslySetInnerHTML={{__html:sprite}}/>
    <aside id="sidebar" inert={!!page}/><div id="veil" onClick={()=>document.body.classList.remove('open')}/>
    <div id="workspace" inert={!!page}><header id="top"/><main id="main"/></div>
    <dialog id="dialog"/><div id="toast" role="status"/><div id="busy" hidden/>
    {panel&&<Suspense fallback={<div role="status" className="native-toolbar desk-loading">正在打开工具…</div>}><WorkbenchTools {...panel}/></Suspense>}
    {failure&&<p role="alert">{failure}</p>}
    <div className="native-root" hidden={!page}>
      <div className="native-toolbar">
        <button onClick={close}>‹ 返回工作台</button><select className="tool-switch" aria-label="切换本地工具" value={page} onChange={e=>navigate(e.currentTarget.value)}>
          {Object.keys(nativePages).map(name=><option key={name} value={name}>{toolNames[name]}</option>)}
        </select>
        <button onClick={consoleOpen}>任务控制台 {total||''}</button><button onClick={()=>profile()}>投标人资料</button>
      </div>
      <div className="tool-content">{children}</div>
    </div>
  </>;
}
