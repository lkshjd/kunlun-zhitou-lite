import {read,save,put,readValue,state,type Fields} from './records';
import {exportWord} from './deskFiles';
import {materials} from './localMaterials';

const author='项目负责人';
const stamp=()=>new Date().toLocaleString('sv-SE');
const rich=(text:string)=>'KL-PAPER-1\n'+(window as any).editorBlocks(text).map((b:Fields)=>JSON.stringify(b)).join('\n');
function merge(base:string,edited:string,current:string){
  const a=base.split('\n'),b=edited.split('\n'),c=rich(current).split('\n');
  if(a.length!==b.length||a.length!==c.length)return;
  if(a.some((row,i)=>row!==b[i]&&row!==c[i]&&c[i]!==b[i]))return;
  return a.map((row,i)=>row===b[i]?c[i]:b[i]).join('\n');
}

export function team(p:Fields){
  return navigator.locks.request('kunlun.team.'+p.project,()=>dispatch(p));
}
async function dispatch(p:Fields){
  const project=Number(p.project),topic=String(p.topic||'facts');
  const key='team:'+project,room=await readValue<Fields>('prefs',key)||{members:[],changes:[],notes:{},assignments:{},serial:0};
  const root=await read({id:project});
  if(root.kind!=='project')throw Error('请选择本机项目。');
  const touch=async(event:string)=>{
    room.changes.unshift({event,author,stamp:stamp()});room.changes.length=Math.min(room.changes.length,100);
    await put('prefs',key,room);
  };
  if(p.action==='info'){
    const items=(await state()).records.filter(x=>x.project===project);
    return {name:root.name,author,role:'管理',items,status:root.data.status,deadline:root.data.deadline,
      members:room.members,changes:room.changes};
  }
  if(p.action==='invite'){
    const name=p.name.trim();
    if(!name||name===author||room.members.some((m:Fields)=>m.name===name))throw Error('请填写未重复的成员姓名。');
    room.members.push({id:++room.serial,name,role:p.role,joined:true});await touch('添加成员 '+name);return {};
  }
  if(p.action==='revoke'){
    room.members=room.members.filter((m:Fields)=>m.id!==p.id);
    for(const k of Object.keys(room.assignments))room.assignments[k]=room.assignments[k].filter((a:Fields)=>a.owner!==p.id);
    await touch('移除项目成员');return {};
  }
  if(p.action==='task'||p.action==='new'){
    const task=p.action==='task';
    const old=task&&p.id?await read({id:p.id}):null;
    if(old&&(old.kind!=='task'||old.project!==project))throw Error('请选择本项目任务。');
    const data=task?{...old?.data,owner:p.owner,status:p.status,deadline:p.deadline}:
      {mode:p.mode,step:4,out:p.text||'',tender:root.data.tender,author};
    const result=await save({id:old?.id,rev:p.rev,kind:task?'task':'doc',name:p.name,project,data});
    await touch((task?'保存任务 ':'新增成果 ')+p.name);return result;
  }
  const isDoc=/^\d+$/.test(topic);
  if(!isDoc&&!['facts','tender'].includes(topic))throw Error('无效的项目资料。');
  const doc=isDoc?await read({id:+topic}):root;
  if(isDoc&&(doc.project!==project||doc.kind!=='doc'))throw Error('请选择本项目成果。');
  const field=isDoc?'out':topic,richField='rich_'+field;
  const body=(data:Fields)=>data[richField]&&(window as any).editorPlain(data[richField])===data[field]?data[richField]:data[field]||'';
  const notes:Fields[]=room.notes[topic]??=[],assignments:Fields[]=room.assignments[topic]??=[];
  const current=body(doc.data);
  switch(p.action){
    case 'photo':return materials('volume/attachment',p,project,'');
    case 'word':return exportWord({rich:current,text:doc.data[field]});
    case 'history':return {items:doc.history};
    case 'preview':return {text:body((await read({id:doc.id,version:p.id})).data)};
    case 'read':return {author,rev:doc.rev,text:p.rev===doc.rev?undefined:current,notes,assignments};
    case 'edit':{
      const text=p.rev===doc.rev?p.text:merge(p.base,p.text,current);
      if(text==null)return {conflict:true,text:current,rev:doc.rev,author};
      const data={...doc.data,[richField]:text,[field]:(window as any).editorPlain(text)};
      const saved=await save({...doc,data});
      await touch('更新 '+doc.name);
      return {text,rev:saved.rev,author,notes,assignments};
    }
    case 'comment':{
      if(!p.body.trim())throw Error('请填写评论。');
      notes.unshift({id:++room.serial,author,stamp:stamp(),body:p.body.trim()});
      await touch('评论 '+doc.name);return {notes};
    }
    case 'resolve':{
      const note=notes.find(n=>n.id===p.id);
      if(!note)throw Error('评论已变化，请刷新。');
      note.resolved=!note.resolved;await touch('更新评论状态');return {notes};
    }
    case 'assign':case 'progress':{
      if(doc.rev!==p.rev)throw Error('请先同步当前稿件。');
      const i=assignments.findIndex(a=>a.heading===p.heading);
      if(p.action==='progress'&&i>=0)assignments[i].status=p.status;
      else{
        if(i>=0)assignments.splice(i,1);
        if(+p.owner)assignments.push({heading:p.heading,owner:+p.owner,status:'未开始'});
      }
      await touch('更新章节分工 '+p.heading);return {};
    }
    default:throw Error('请从本地项目进入协作。');
  }
}
