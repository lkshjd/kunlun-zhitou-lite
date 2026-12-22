'use strict'
const el=id=>document.getElementById(id),txt=el('body'),dlg=el('dialog')
const esc=t=>String(t??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
const param=new URLSearchParams(location.search),project=Number(param.get('project')||0),hash=new URLSearchParams(location.hash.slice(1))
let roomId='',ticket=''
let topic=param.get('topic')||'facts',info={},base='',rev=-1,timer,saving=false,collision=null,edited=0,readonly=false,polling=false,paused=false
const button=(label,f,cl='link compact')=>`<button class="${cl}" onclick="${esc(f)}">${esc(label)}</button>`
function message(v){
 if(dlg.open){el('alert').textContent=v;return}
 clearTimeout(timer);el('toast').textContent=v;timer=setTimeout(()=>el('toast').textContent='',4000)
}
function pop(t,b){dlg.innerHTML=`<div class="between"><h2>${esc(t)}</h2>${button('关闭','dlg.close()')}</div>${b}<div id="alert" class="link"></div>`;if(!dlg.open)dlg.showModal()}
async function teamPicture(b){
 return send('photo',{key:b.proofKey,page:b.proofPage})
}
async function send(action,values={}){
 return parent.desktopDesk.call('team',{project,topic,action,...values},{project,page:'项目协作'})
}
async function leaveRoom(){
 if((txt.value!==base||collision)&&!await sync(true))return message('请先保存正文或处理冲突')
 if(el('comment').value.trim()&&!confirm('退出将清空未发布的评论，继续吗？'))return
 await parent.closeTeam()
}
window.addEventListener('unhandledrejection',ev=>message(ev.reason.message))
function status(v,err=false){el('status').textContent=v;el('status').className=err?'err':''}
function count(){el('count').textContent=Paper.plain(txt.value).length.toLocaleString('zh-CN')+' 字符 · '+(readonly?'审阅模式':'自动保存 · 不同段落自动合并')}
function invite(){
 pop('邀请同事加入项目',`<p class="hint">本机成员用于任务和章节分工。当前项目仅保存在这台电脑上，没有局域网访问链接。</p>
 <label>成员姓名</label><input id="name" maxlength=40><label>项目权限</label><select id="access"><option>编辑</option><option>审阅</option></select><div class="actions">${button('添加本机成员','makeLink()','primary')}</div>`)
}
async function makeLink(){
 await send('invite',{name:el('name').value,role:el('access').value})
 dlg.close();await refresh()
}
async function revoke(id){if(confirm('移除此成员并解除其章节分派？')){await send('revoke',{id});refresh()}}
function task(i){
 const t=info.items.find(v=>v.id===i)||{}
 pop(i?'分派与更新任务':'新增任务',`<label>任务内容</label><input id="taskName" value="${esc(t.name)}"><label>负责人</label><input id="taskOwner" list="people" value="${esc(t.owner)}"><datalist id="people"><option>项目负责人</option>${info.members.map(x=>'<option>'+esc(x.name)+'</option>').join('')}</datalist><label>截止日期</label><input id="taskDue" type=date value="${esc(t.deadline)}"><label>状态</label><select id="taskStatus">${['待处理','进行中','已完成'].map(v=>'<option '+(v===t.status?'selected':'')+'>'+v+'</option>').join('')}</select><div class="actions">${button('保存任务','saveTask('+(i||0)+','+(t.rev||0)+')','primary')}</div>`)
}
async function saveTask(id,version){
 await send('task',{id,rev:version,name:el('taskName').value,owner:el('taskOwner').value,deadline:el('taskDue').value,status:el('taskStatus').value})
 dlg.close();refresh()
}
function newDoc(){
 pop('新建共享成果',`<label>名称</label><input id="name"><label>类型</label><select id="mode">${['技术方案','商务标','监理规划','监理细则','人员配置表','标书审核','合同审查','办公写作'].map(v=>'<option>'+v+'</option>').join('')}</select><div class="actions">${button('创建文档','createDoc()','primary')}</div>`)
}
async function createDoc(){
 const r=await send('new',{name:el('name').value,mode:el('mode').value})
 dlg.close();await refresh();await switchDoc(String(r.id))
}
function draw(){
 if(!el('assignment'))el('tasks').insertAdjacentHTML('beforebegin','<div id="assignment"></div>')
 let docs=info.items.filter(v=>v.kind==='doc'),tasks=info.items.filter(v=>v.kind==='task')
 const contents=[{id:'facts',name:'项目事实与要求'},{id:'tender',name:'招标依据'},...docs]
 el('project').textContent=info.name
 el('me').textContent=info.author+' · '+info.role
 el('invite').innerHTML=info.role==='管理'?button('邀请成员','invite()','primary compact'):''
 el('addDoc').innerHTML=readonly?'':button('＋ 文档','newDoc()')
 el('addTask').innerHTML=readonly?'':button('＋ 任务','task(0)')
 el('files').innerHTML='<div class="mini">'+esc(info.status)+'　'+esc(info.deadline)+'</div>'+contents.map(d=>`<button class="doc ${String(d.id)===topic?'on':''}" onclick="switchDoc('${d.id}')">${esc(d.name)}<small>${esc(d.mode)}</small></button>`).join('')
 el('heading').textContent=contents.find(v=>String(v.id)===topic)?.name||'共享成果'
 el('tasks').innerHTML=tasks.map(t=>`<button class="doc" ${readonly?'disabled':''} onclick="task(${t.id})">${esc(t.name)}<small>${esc(t.owner||'未分派')} · ${esc(t.status)} ${esc(t.deadline)}</small></button>`).join('')||'<small>暂无任务</small>'
 let members=[{name:'项目负责人',role:'管理'},...info.members]
 el('size').innerText=members.filter(x=>x.joined||!x.id).length+' 人'
 el('members').innerHTML=members.map(a=>`<div class="person"><span>${esc(a.name[0])}</span><div class="grow ellipsis"><b>${esc(a.name)}</b><div><small>${esc(a.role)} ${!a.id?'':'· 本机'}</small></div></div>${info.role==='管理'&&a.id?button('撤销','revoke('+a.id+')'):''}</div>`).join('')
 el('recent').innerHTML=info.changes.map(a=>`<div class="line"><div><small>${esc(a.author)} · ${a.stamp.slice(5,16)}</small><p>${esc(a.event)}</p></div></div>`).join('')
}
async function refresh(){
 info=await send('info');readonly=info.role==='审阅';draw()
 if(roomId&&ticket)localStorage.setItem('kl-name-'+roomId,info.name+' · '+info.author)
}
function disableAccess(){
 paused=true;if(el('room')&&!el('room').hidden)lockPaper(true)
 if(roomId){localStorage.removeItem('kl-collab-'+roomId);localStorage.removeItem('kl-name-'+roomId)}
 el('save').innerHTML='';el('format').innerHTML=''
}
function notes(a){
 el('comments').innerHTML=a.notes.map(n=>`<div class="line"><div><small>${esc(n.author)} · ${n.stamp.slice(5,16)} ${n.resolved?'已处理':''}</small><p>${esc(n.body)}</p>${readonly?'':button(n.resolved?'重新打开':'标为已处理','resolveNote('+n.id+')')}</div></div>`).join('')
}
function quoteSelection(){el('comment').value='「'+Paper.selection().slice(0,160)+'」\n'+el('comment').value;el('comment').focus()}
async function post(){let k=topic,a=await send('comment',{body:el('comment').value});if(k===topic){notes(a);el('comment').value=''}}
async function resolveNote(id){const k=topic,a=await send('resolve',{id});if(k===topic)notes(a)}
let canonicalBase=''
function setBody(v){
 txt.value=v;Paper.render(v);canonicalBase=Paper.serialize();count()
}
function lockPaper(v){txt.readOnly=v;Paper.readOnly(v)}
async function sync(force=false){
 if(paused||saving||collision||Paper.composing())return false
 const changed=txt.value!==base
 if(changed&&!force&&Date.now()-edited<950)return false
 saving=true
 const key=topic,local=txt.value
 try{
   let a=await send(changed?'edit':'read',changed?{text:local,base:base.startsWith(Paper.header)?base:canonicalBase,rev}:{rev})
   if(topic!==key)return false
   if(a.notes)notes(a)
   if(a.assignments)progress(a.assignments)
   if(a.conflict){
     collision=a;lockPaper(true);status('请处理冲突',true)
     el('conflict').hidden=false
     el('conflict').innerHTML=`<b>${esc(a.author)} 也修改了同一段。下方正文仍是你的版本。</b><label>对方最新正文</label><textarea readonly rows="6">${esc(Paper.plain(a.text))}</textarea><div class="actions">${button('以我的版本继续合并','resolveEdit(false)','btn compact')}${button('采用对方版本','resolveEdit(true)')}</div>`
     return false
   }
   if(a.text!==undefined){
      if(txt.value!==local&&a.text!==local)return false
      if(txt.value===local&&(local!==a.text||rev===-1))setBody(a.text)
      base=a.text;rev=a.rev;if(a.text.startsWith(Paper.header))canonicalBase=a.text
   }
   lockPaper(readonly);status(txt.value!==base?'等待保存':'已同步 · '+a.author)
   return txt.value===base
 }catch(err){status(err.message,true);if(err.message.includes('撤销'))disableAccess();return false}
 finally{saving=false}
}
function resolveEdit(useOther){
 if(useOther&&!confirm('采用对方最新版本并放弃本次未保存修改？'))return
 if(!useOther){
   lockPaper(false)
   el('conflict').innerHTML='<b>在下方正文中补充对方的改动，确认后提交</b><details open><summary>对方正文</summary><textarea rows="5" readonly>'+esc(Paper.plain(collision.text))+'</textarea></details>'+button('提交合并稿','submitMerge()','primary')+button('采用对方版本','resolveEdit(true)')
   return
 }
 setBody(collision.text);finishMerge()
}
function submitMerge(){finishMerge();sync(true)}
function finishMerge(){canonicalBase=collision.text;base=collision.text;rev=collision.rev;lockPaper(readonly);collision=null;el('conflict').hidden=true;status('合并中')}
async function switchDoc(k){
 if(k===topic)return
 if(el('comment').value.trim()&&!confirm('切换文档会清空未发布的评论，仍要继续吗？'))return
 if(saving||paused||collision||txt.value!==base&&!await sync(true))return message('请先等待保存完成或处理冲突')
 const url=new URL(location.href)
 url.searchParams.set('topic',k)
 history.replaceState(null,'',url)
 topic=k;base='';rev=-1;lockPaper(true);el('comments').innerHTML='';status('读取中');setBody('');el('comment').value='';draw();await sync()
}
txt.oninput=()=>{edited=Date.now();status('待保存');count()}
function mark(prefix){if(txt.readOnly)return;let i=txt.value.lastIndexOf('\n',Math.max(0,txt.selectionStart-1))+1;txt.setRangeText(prefix,i,i,'end');txt.focus();txt.oninput()}
function downloadText(){
 const a=document.createElement('a');a.download=el('heading').textContent+'.md'
 a.href=URL.createObjectURL(new Blob([Paper.plain(txt.value)],{type:'text/markdown;charset=utf-8'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
async function downloadWord(){
 if(!await sync(true))return message('请先保存或解决冲突')
 const file=await send('word')
 const a=document.createElement('a')
 a.download=el('heading').textContent+'.docx';a.href=URL.createObjectURL(file);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
let restoreValue=''
async function versions(){
 const a=await send('history')
 pop('历史版本',a.items.map(x=>button(x.stamp+' · '+(x.author||'项目负责人'),'preview('+x.id+')','line')).join('')||'<p>暂无历史版本</p>')
}
async function preview(id){
 const version=rev,r=await send('preview',{id})
 const old=new Set(Paper.plain(r.text).split('\n')),now=new Set(Paper.plain(txt.value).split('\n')),diff=[...[...old].filter(x=>!now.has(x)).map(x=>'旧　'+x),...[...now].filter(x=>!old.has(x)).map(x=>'现　'+x)]
 restoreValue=r.text;pop('查看历史版本','<details><summary>文字差异（按唯一行）</summary><pre style="white-space:pre-wrap">'+esc(diff.join('\n'))+'</pre></details><textarea id="restore" readonly rows="15">'+esc(Paper.plain(r.text))+'</textarea>'+(readonly?'':button('恢复为新版本','restoreDoc()','btn')))
 el('restore').dataset.rev=version
}
async function restoreDoc(){
 if(collision||saving||txt.value!==base)return message('先保存当前修改')
 if(Number(el('restore').dataset.rev)!==rev)return message('其他成员刚更新了正文，请查看最新版本后再恢复')
 if(!confirm('将此历史正文恢复为新版本？'))return
 const original=canonicalBase;setBody(restoreValue);canonicalBase=original;dlg.close();await sync(true)
}
async function begin(){
 await refresh()
 if(!['facts','tender'].includes(topic)&&!info.items.some(v=>v.kind==='doc'&&String(v.id)===topic))topic='facts'
 if(ticket)message('请收藏当前网址，之后用同一浏览器返回项目。')
 Paper.mount('teamWriter','format','teamTOC','',v=>{txt.value=v;txt.oninput()},true)
 el('welcome').hidden=true;el('room').hidden=false;lockPaper(true)
 el('save').innerHTML=readonly?'':button('立即保存','sync(true)','btn compact')
 await sync();setInterval(()=>sync(),1400)
 setInterval(async()=>{if(!paused&&!polling){polling=true;try{await refresh()}catch(err){status(err.message,true);if(err.message.includes('撤销'))disableAccess()}finally{polling=false}}},6000)
}
window.onbeforeunload=ev=>{if(txt.value!==base||collision){ev.preventDefault();ev.returnValue=true}}
begin().catch(err=>{el('welcome').textContent=err.message})
let assigned=[],headings=[]
function progress(list){
 assigned=list
 const done=list.filter(x=>x.status==='已完成').length
 el('assignment').innerHTML=/^\d+$/.test(topic)?button('章节分工 · '+done+'/'+list.length,'assignments()')+'<progress max="'+(list.length||1)+'" value="'+done+'"></progress>':''
}
function assignments(){
 const names=Paper.fromText(txt.value).filter(b=>b.k.startsWith('h')&&!b.depth).map(b=>b.r.map(x=>x.t||'').join('').trim())
 headings=Array.from(new Set([...names,...assigned.map(a=>a.heading)]))
 const editors=info.members.filter(m=>m.joined&&m.role==='编辑')
 pop('章节分工与进度','<p>每项从当前标题到下一标题之前。请使用唯一标题。当前为本机分工记录。</p>'+headings.map((h,i)=>{
  const a=assigned.find(x=>x.heading===h),m=editors.find(x=>x.id===a?.owner)
  return '<div class="line"><div>'+button(h,'locateTask('+i+')')+' '+esc(m?.name|| (a?'已撤销成员':'未分派'))+' · '+esc(a?.status)+
   (info.role==='管理'?'<select onchange="setAssignment('+i+',this.value)"><option value="">调整成员</option><option value="0">解除分派</option>'+editors.map(m=>'<option value="'+m.id+'">'+esc(m.name)+'</option>').join('')+'</select>':'')+
   (a&&(m?.name===info.author||info.role==='管理')?'<select onchange="setAssignment('+i+',null,this.value)">'+['未开始','编写中','已完成'].map(v=>'<option '+(v===a.status?'selected':'')+'>'+v+'</option>').join('')+'</select>':'')+'</div></div>'
 }).join(''))
}
function locateTask(i){
 const h=Paper.logicalNodes().find(n=>/^H[1-9]$/.test(n.tagName)&&n.textContent.trim()===headings[i])
 if(h){dlg.close();h.scrollIntoView({block:'center'})}
}
async function setAssignment(i,owner,status){
 if(owner==='')return
 const key=topic
 if(!await sync(true)||topic!==key)return message('请先同步正文')
 await send(status?'progress':'assign',{heading:headings[i],owner,status,rev})
 progress((await send('read',{rev})).assignments);assignments()
}
