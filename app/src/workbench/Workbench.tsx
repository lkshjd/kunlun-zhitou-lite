import { useEffect, useState, type ReactNode } from 'react';
import sprite from './icons.svg?raw';
import { request, projectUUID, type DeskContext } from './desktop';
import type { StudioMode, StudioProject, StudioRunning } from '../types/studio';
import './prototype.css';
import './workbench.css';

export const nativePages:Record<string,string>={
  商务标:'business',技术方案:'technical',原件审核:'review',系统设置:'settings',常驻台账:'registry',历史项目:'history',原件索引:'library'
};
export const routePage=()=>'';
type Host={
  call:(route:string,p:unknown,ctx:DeskContext)=>Promise<unknown>;
  open:(name:string,project?:number)=>void;
  refresh?:()=>Promise<void>;
};
declare global { interface Window {desktopDesk:Host} }

// These local UI modules share the editor's selection, pagination and undo stack.
// They run once, after React has attached the workspace nodes.
const views=['paper','evidence','live','autobid','suite','smart','fixed','layout','studio','original','volume','sheets','trace','chapters','staff','app'];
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
  page:string;navigate:(page:string)=>void;projects:StudioProject[];refresh:()=>Promise<void>;
  open:(mode:StudioMode,id:string)=>void;children:ReactNode;consoleOpen:()=>void;profile:()=>void;
  running:StudioRunning;dirty:StudioRunning;total:number
}){
  const [failure,setFailure]=useState('');
  useEffect(()=>{
    window.desktopDesk={
      ...window.desktopDesk,call:request,
      open(name,id){
        if(name==='任务控制台'){consoleOpen();return}
        if(name==='投标人资料'){profile();return}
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
    function keys(e:KeyboardEvent){
      if(e.ctrlKey&&e.shiftKey&&e.code==='KeyK'){e.preventDefault();consoleOpen()}
    }
    window.addEventListener('keydown',keys);
    return ()=>window.removeEventListener('keydown',keys);
  },[consoleOpen]);
  function close(){
    navigate('');void refresh();void window.desktopDesk.refresh?.();
  }
  return <>
    <div style={{display:'contents'}} dangerouslySetInnerHTML={{__html:sprite}}/>
    <aside id="sidebar"/><div id="veil" onClick={()=>document.body.classList.remove('open')}/>
    <div id="workspace"><header id="top"/><main id="main"/></div>
    <dialog id="dialog"/><div id="toast" role="status"/><div id="busy" hidden/>
    {failure&&<p role="alert">{failure}</p>}
    <div className="native-root" hidden={!page}>
      <div className="native-toolbar">
        <button onClick={close}>‹ 返回工作台</button><strong>{page}</strong>
        <button onClick={consoleOpen}>任务控制台 {total||''}</button><button onClick={profile}>投标人资料</button>
      </div>
      {children}
    </div>
  </>;
}
