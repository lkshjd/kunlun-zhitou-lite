const roleKinds=['注册证书','职称','年龄','从业年限','社保','个人业绩','在建冲突','获奖','其他条件']
const staffCache=new Map()
let plan={},staffRes=null,ri=0,offset=0,currentCandidate,staffSeq=0,staffProject=0
const staffCall=(action,values={})=>api('staff/'+action,{project:staffProject,...plan,rid:ri,...values})
function showRoster(text){
 $('next').insertAdjacentHTML('afterend',`<div id="attachedRoster">${text?area('已核实团队 · 编制时附在正文末尾','roster',text,'',7):''}</div>`)
}
function keepStaff(){
 plan.tender=get('staffTender');plan.date=get('asOf')
 const source=sourceInfo('staffTender')
 plan.tenderName=source.tenderName;plan.tenderVersion=source.tenderVersion
 staffCache.set(staffProject,plan)
}
async function staffApp(opt={}){
 staffProject=project;staffRes=null;ri=offset=0;let current=++staffSeq
 main.innerHTML='<div class="loading">正在读取岗位要求</div>'
 const r=active()?await api('read',{id:project}):{data:{}}
 const saved=staffCache.get(project)||await api('staff/saved',{project})
 if(current!==staffSeq||page!=='人员推荐')return
 const tender=opt.tender||saved.tender||r.data.tender||''
 plan=saved.tender===tender?saved:{tender,date:r.data.deadline||new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10),roles:[]}
 main.innerHTML=head('人员推荐','按招标条款核对个人证明，组合不重复任职的项目团队。',btn('查阅人员库',"browse('s')",'users-round'))+`<div class="box" id="roleBox">
 <div class="between actions"><h2>岗位与评分依据</h2>${tag(active()?.name||'默认工作区')}</div>
 ${r.data.tender&&tender!==r.data.tender?'<div class="hint">当前人员方案使用的原文与项目招标依据不同。请确认是否有补遗或其他成员的修改。</div>':''}
 ${project?link('重新载入项目最新招标依据','reloadTenderForStaff()'):''}
 ${fileArea('招标原文 · 可单独粘贴人员配置、资格与评分章节','staffTender',tender)}
 <div class="actions stToolbar"><span>审查基准日</span><input type="date" id="asOf" value="${e(plan.date)}"><label class="chk"><input type=checkbox id="staffAI">模型辅助定位</label>
 ${btn('提取岗位','extractStaff()','sparkles','primary')}${link('添加岗位','addRole()')}</div><div id="criteria"></div></div>
 <div id="staffRank"></div>`
 bindFile('staffTender',opt.source||fileInfo(plan.tenderVersion?plan:tender===r.data.tender?r.data:{},'tender'))
 $('roleBox').addEventListener('input',ev=>{if(ev.target.id!=='staffAI'){staleStaff();if(ev.target.id==='staffTender')plan.tender=ev.target.value}})
 $('staffTender').addEventListener('change',staleStaff)
 renderRoles()
}
async function reloadTenderForStaff(){
 const id=project
 const r=await api('read',{id})
 if(project!==id||page!=='人员推荐')return
 if(!r.data.tender)return toast('本项目尚未保存招标依据')
 if(get('staffTender')===r.data.tender)return toast('已是最新招标依据')
 if(!confirm('切换至当前项目最新招标依据？请重新提取岗位并核对，未保存的条件编辑将被清除。'))return
 await staffApp({tender:r.data.tender})
}
function staleStaff(){staffSeq++;staffRes=null;if($('staffRank'))$('staffRank').innerHTML=''}
async function extractStaff(){
 keepStaff();let ai=$('staffAI').checked
 if(ai&&!cfg.model)return toast('模型辅助需先在系统设置配置模型')
 let seq=++staffSeq
 $('busy').hidden=false;$('busy').textContent='正在定位人员条款'
 try{
 const a=await staffCall('extract',{ai,cfg:ai?cfg:{}})
 if(page!=='人员推荐'||seq!==staffSeq)return
 plan.roles=a.roles;plan.warnings=a.warnings;plan.review=a.review||[];ri=0;staleStaff()
 if(!plan.roles.length)toast('没有识别到岗位，可手工补充并引用原句')
 renderRoles()
 }finally{$('busy').hidden=true}
}
function addRole(){plan.roles.push({name:'',count:1,rules:[]});ri=plan.roles.length-1;addCondition(ri)}
function addCondition(i){plan.roles[i].rules.push({kind:'注册证书',value:'',quote:'',points:0,cap:0,per:false});staleStaff();renderRoles()}
function removeRole(i){plan.roles.splice(i,1);ri=0;staleStaff();renderRoles()}
function renderRoles(){
 const x=$('criteria')
 if(!plan.roles.length){x.innerHTML='<div class="hint">请先提取岗位，确认条件和分值后开始匹配。没有原文依据的分值不会计入。</div>';return}
 x.innerHTML=`<div class="hint">核对每个岗位的人数、必备条件和评分原句。按人独立计分；互斥、分档、全组封顶请先人工折算或移除。未经核验的线索不算分。${e((plan.warnings||[]).join(' '))}</div>`+
 (plan.review?.length?'<details class="staffCheck"><summary>待复核原文（'+plan.review.length+'）</summary>'+plan.review.map(s=>'<p>'+e(s)+'</p>').join('')+'</details>':'')+
 plan.roles.map((r,i)=>`<details class="roleCard" ${i===ri?'open':''}><summary>${e(r.name||'新岗位')} · ${r.count} 人${r.checkCount?'（人数待确认）':''}　${r.rules.length} 条要求</summary>
 <div class="actions stToolbar"><span>岗位</span><input aria-label="岗位" value="${e(r.name)}" oninput="plan.roles[${i}].name=this.value"><span>人数</span><input type=number min=1 max=30 value="${r.count}" onchange="renderRoles()" oninput="plan.roles[${i}].count=Number(this.value);plan.roles[${i}].checkCount=false">${link('移除岗位','removeRole('+i+')')}</div>
 ${r.rules.map((rule,j)=>{
 let key='plan.roles['+i+'].rules['+j+']'
 return `<div class="req"><div class="actions stToolbar"><select aria-label="条件类别" onchange="${key}.kind=this.value">${opts(roleKinds,rule.kind)}</select><select aria-label="适用方式" onchange="changeType(${i},${j},this.selectedIndex)">${opts(['必备条件','一次得分','业绩按项累加'],rule.points?(rule.per?'业绩按项累加':'一次得分'):'必备条件')}</select>
 ${rule.points?`<span>分值</span><input type=number min=.01 step=.01 value="${rule.points}" oninput="${key}.points=Number(this.value);if(!${key}.per)${key}.cap=Number(this.value)">${rule.per?`<span>封顶</span><input type=number min=.01 step=.01 value="${rule.cap}" oninput="${key}.cap=Number(this.value)">`:''}`:''}
 ${btn('',key.replace('.rules['+j+']','.rules')+'.splice('+j+',1);staleStaff();renderRoles()','trash-2','')}</div>
 <div class="fields"><div><small>匹配条件</small><textarea rows=2 placeholder="例如 注册监理工程师 / 房屋建筑工程" oninput="${key}.value=this.value">${e(rule.value)}</textarea></div><div><small>连续原句</small><textarea rows=2 placeholder="直接引用招标原文" oninput="${key}.quote=this.value">${e(rule.quote)}</textarea></div></div></div>`
 }).join('')}${link('＋ 补充条件','addCondition('+i+')')}</details>`).join('')+
 `<div class="between actions"><small>核对后运行将保存当前项目的匹配方案。</small>${btn('保存并匹配人员','rankStaff(true)','search','primary')}</div>`
}
function changeType(i,j,n){let r=plan.roles[i].rules[j];r.points=n?r.points||1:0;r.per=n===2;r.cap=r.points;staleStaff();renderRoles()}
function candidateBtn(a,k){return btn(a.name,'candidate('+a.sid+','+k+')','','link compact')}
async function rankStaff(save=false,next=0){
 keepStaff()
 const seq=++staffSeq
 offset=next
 $('busy').textContent='正在核验条件并组合团队';$('busy').hidden=false
 const q=save?'':get('staffSearch'),status=save?'':get('staffStatus')
 try{
 const r=await staffCall('rank',{q,status:status==='全部人员'?'':status,offset,save})
 if(seq!==staffSeq||page!=='人员推荐')return
 staffRes=r
 const complete=r.confirmed.every(x=>x.person),seats=complete?r.confirmed:r.team
 const counts=r.counts[ri]
 $('staffRank').innerHTML=`<section><div class="between actions"><h2>${complete?'推荐团队':'待核实组合'}</h2>${tag('可正式安排 '+r.confirmed.filter(x=>x.person).length+' / '+r.team.length+' 席',complete?'mint':'gold')}</div>
 <p class="muted">每人最多一个岗位，先安排符合全部必备条件的人员，再优化已核得分。待核实组合仅用于补证。</p>
 <div class="seats">${seats.map(({role,person:a})=>`<div class="seat"><small>${e(plan.roles[role].name)}</small><div class="between">${a?candidateBtn(a,role):'空缺'}${a?tag(a.status,a.status==='可推荐'?'mint':'gold'):''}</div><small>${a?'已核 '+a.score+' 分 · '+(a.why.join('、')||'必备项齐全'):'暂无可用人选'}</small></div>`).join('')}</div>
 <div class="actions">${btn('导出核对表','staffReport()','download')+(project?btn('与项目成员核对','postRoster()','users-round'):'')}${complete?btn('确认并带入商务标','confirmRoster()','check','primary'):tag('缺证或缺人，暂不带入正式名单','grey')}</div></section>
 <section><div class="between actions"><h2>岗位候选</h2><small>已核查 ${fmt(r.all)} 名人员</small></div>
 <div class="tabs">${plan.roles.map((a,i)=>btn(a.name,'ri='+i+';rankStaff(false)','',''+(ri===i?'on':''))).join('')}</div>
 <div class="actions">${['可推荐','待核实','排除'].map((k,i)=>tag(k+' '+(counts[k]||0),['mint','gold','grey'][i])).join('')}</div>
 <form class="actions stToolbar" onsubmit="event.preventDefault();rankStaff()"><input id="staffSearch" placeholder="姓名或人员编号" value="${e(q)}"><select id="staffStatus" onchange="rankStaff()">${opts(['全部人员','可推荐','待核实','排除'],status)}</select><button class="btn">筛选</button></form>
 ${r.rows.map(a=>`<div class="line stLine"><div class="grow"><b>${e(a.name)}</b>　${tag(a.status,a.status==='可推荐'?'mint':a.status==='排除'?'grey':'gold')} <small>s${a.sid}</small><p class="muted">${e(a.why.join('、')||'必备项均已核实')}</p></div><div>已核 ${a.score} 分<br><small>核实 ${a.verified} 条</small></div>${btn('逐项核验','candidate('+a.sid+','+ri+')','file-search','btn compact')}</div>`).join('')||empty('没有匹配人员')}
 <div class="between"><small>共 ${fmt(r.total)} 条 · 第 ${1+offset/25} 页</small><div>${offset?link('上一页','rankStaff(false,'+(offset-25)+')'):''}${offset+25<r.total?link('下一页','rankStaff(false,'+(offset+25)+')'):''}</div></div></section>`
 if(save)$('staffRank').scrollIntoView({behavior:'smooth'})
 }finally{$('busy').hidden=true}
}
function staffReport(){download('export',{name:'人员配置核对表',text:staffRes.report},'人员配置核对表.docx')}
function confirmRoster(){
 popup('确认团队','<div class="hint">请确认人数、资格条件、评分与各项目在建限制均已核对。对其他项目的任职冲突须有独立证明。</div>'+staffRes.confirmed.map(x=>'<p>'+e(plan.roles[x.role].name)+' · '+e(x.person.name)+'</p>').join(''),btn('确认并带入','applyRoster()','check','primary'))
}
async function applyRoster(){
 let r=await staffCall('adopt',{ack:true})
 let prev=sessionDrafts.get(project+'|商务标')||{data:{}}
 const ids=r.team.map(x=>'s'+x.person.sid)
 const merged=[...new Set([...pins(),...ids])]
 if(merged.length<=25){
   pinMap[project]=merged;localStorage.klpins=JSON.stringify(pinMap)
 }
 go('商务标',{doc:{...prev,data:{...prev.data,tender:plan.tender,...sourceInfo('staffTender'),roster:r.text}}})
 toast(merged.length>25?'已带入核实名单，选材超过 25 条，原选材保持不变':'已带入核实名单与证明索引，重新编制后将附在正文末尾')
}


function sourceButton(file){return file?btn('f'+file,'viewStaffProof("f'+file+'")','file-text','link compact'):''}
function viewStaffProof(id){return Original.open(id,true)}
async function candidate(sid,k){
 const seq=staffSeq
 const r=await staffCall('candidate',{sid,rid:k})
 if(page!=='人员推荐'||seq!==staffSeq)return
 currentCandidate={...r,k}
 const a=r.person
 popup(a.name+' · '+plan.roles[k].name,`<div class="hint">自动识别及同名线索需要对照证件、本人和有效日期。每项核实均绑定人员、招标文本、岗位条件与基准日。</div>
 ${a.details.map((d,i)=>{
 const rule=plan.roles[k].rules[i]
 return `<div class="req"><div class="between"><b>${rule.points?d.score+' / '+rule.cap+' 分':'必备'} · ${e(rule.kind)}</b>${tag(d.status,d.status==='已核实'?'mint':'gold')}</div><p>${e(rule.value)}</p><small>原句　${e(rule.quote)}</small><p>${e(d.reason)}</p>
 ${d.proofs.slice(0,3).map(v=>sourceButton(v.file)).join('')}
 ${d.review?'<p>核验记录　'+e(d.review.note+' · '+d.review.stamp)+'</p>':''}
 ${btn(d.review?'修改核验':'核对证明','verifyForm('+i+')','clipboard-check','btn compact')}</div>`
 }).join('')}<details><summary>全部关联线索（最多 180 条）</summary>${r.leads.map(leadRow).join('')}</details><div id="proofPreview"></div>`,btn('关闭','modal.close()'))
}
function leadRow(l){
 return `<div class="result">${tag(l.kind)} ${sourceButton(l.file)} ${l.page?'第 '+l.page+' 页':''}<p>${e([l.label,l.hints,l.text].filter(Boolean).join(' · '))}</p></div>`
}
function entryForm(kind,x={}){
 const fieldIn=(n,key,type='text',ph='')=>`<label>${n}<input data-field="${key}" type="${type}" value="${e(x[key])}" placeholder="${e(ph)}"></label>`
 let controls=''
 if(kind==='个人业绩')controls=fieldIn('唯一项目名称','name')+fieldIn('实际任职','position')+fieldIn('工程类型','type')+fieldIn('同项目金额（元）','amount','number')+fieldIn('条款认定日期','end','date')
 if(kind==='年龄')controls=fieldIn('出生日期','start','date')
 if(kind==='从业年限')controls=fieldIn('经核实的从业起始日','start','date')
 if(kind==='在建冲突')controls=`<label><input data-field="busy" type="checkbox" ${x.busy?'checked':''}>存在任职冲突</label>`
 if(kind==='社保')controls=fieldIn('连续缴纳起始日','start','date')+fieldIn('连续缴纳截止日','end','date')
 if(kind==='注册证书')controls=fieldIn('生效日（如有）','start','date')+fieldIn('有效期至','end','date')+`<label><input type="checkbox" data-field="permanent" ${x.permanent?'checked':''}>原件注明长期有效</label>`
 return `<div class="entry req"><div class="between"><b>证明信息</b>${kind==='个人业绩'?link('移除此项目',"this.closest('.entry').remove()"):''}</div><div class="fields">${fieldIn('材料编号（多份用逗号分隔）','proof','text','f123 或 u12') }${controls}</div></div>`
}
function verifyForm(idx){
 const {person:a,k,leads}=currentCandidate,r=plan.roles[k].rules[idx],d=a.details[idx],v=d.review||{}
 popup(a.name+' · '+r.kind,`<div class="hint">招标依据　${e(r.quote)}<br>核验条件　${e(r.value)}</div><p>选取材料编号后核对原件，同名线索须证明身份一致。</p>
 <details ${d.proofs.length?'open':''}><summary>匹配线索 · 点击编号预览</summary><div class="evidence">${(d.proofs.length?d.proofs:leads).map(leadRow).join('')}</div></details>
 <div id="proofPreview"></div><div class="actions">${[...new Set([...d.proofs,...leads].map(l=>l.file).filter(Boolean))].slice(0,22).map(f=>link('＋ f'+f,'useProof("f'+f+'")')).join('')}</div>
 <details><summary>上传补充证明</summary>${fileArea('导入合同、证件、社保或验收资料','supp') }${field('证明名称','suppName','',a.name+'的证明材料') }${btn('存入独立资料库并引用','attachProof()','plus')}</details>
 <label>核验结论</label><select id="verdict">${opts(['证明支持该条件','证明与要求冲突'],v.verdict==='no'?'证明与要求冲突':'证明支持该条件')}</select>
 <div id="entries">${(v.entries||[{}]).map(x=>entryForm(r.kind,x)).join('')}</div>
 ${r.kind==='个人业绩'?link('＋ 添加另一项独立业绩',"$('entries').insertAdjacentHTML('beforeend',entryForm('个人业绩'))"):''}
 ${area('核实依据及页码','verification',v.note,'说明原件中的专业、姓名、时间等如何满足或不满足本条',3)}
 <label><input id="confirmed" type="checkbox">我已核对本人、材料原件及该条全部适用条件</label>`,link('返回','candidate('+a.sid+','+k+')')+(d.review?link('撤销核验','submitVerification('+idx+',true)'):'')+btn('核实并重算','submitVerification('+idx+')','check','primary'))
}
function useProof(code){
 const all=document.querySelectorAll('#entries [data-field="proof"]'),input=all[all.length-1]
 if(!input)return toast('请先添加业绩')
 input.value=[...new Set(input.value.split(/[,，、 ]+/).filter(Boolean).concat([code]))].join(',')
}
async function attachProof(){
 if($('suppfile').disabled)return toast('请等待证明解析完成')
 let r=await api('add',{category:'商务证明',project:staffProject,name:get('suppName')||$('supp').fileInfo?.name||'',body:get('supp'),source:$('supp').fileInfo})
 useProof(r.id);toast('已引用 '+r.id)
}
async function submitVerification(idx,clear=false){
 const {person:a,k}=currentCandidate
 const entries=[...document.querySelectorAll('.entry')].map(el=>Object.fromEntries([...el.querySelectorAll('[data-field]')].map(f=>[f.dataset.field,f.type==='checkbox'?f.checked:f.value.trim()])))
 const review={verdict:clear?'clear':$('verdict').selectedIndex?'no':'yes',entries,confirmed:$('confirmed').checked,note:get('verification')}
 const res=await staffCall('verify',{rid:k,sid:a.sid,rowKey:a.rowKey,idx,review})
 await rankStaff(false,offset);await candidate(a.sid,k);toast(res.reason||'已撤销')
}


async function postRoster(){
 const r=await api('team',{project,action:'new',name:'人员配置核对表 · '+plan.date,mode:'人员配置表',text:staffRes.report+'\n\n## 岗位要求与评分依据\n'+plan.roles.map(a=>a.name+' '+a.count+' 人\n'+a.rules.map(x=>x.quote).join('\n')).join('\n')})
 teamOpen(project,r.id)
}
