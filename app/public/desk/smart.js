// 本机商务标选材。所有预选只存放在面板里，确认时由服务端重新核对归属。
const Smart=(()=>{
 let changed,automatic,skipped,firm,proposal,suggested,verified
 let host,owner,plan,base,tab,people,projects,forms,readings,grades,proofs,topics,queries,counts,processing=false
 const who=a=>'s'+a.sid, projectKey=a=>'p:'+a.code, key=a=>a.sid?who(a):projectKey(a)
 const person=i=>plan.slots[i].options.find(x=>x.sid===people[i])
 const chosen=()=>plan.projects.filter(a=>projects.has(a.code))
 const subjects=()=>[...plan.slots.map((s,i)=>person(i)).filter(Boolean),...chosen()]
 const current=a=>a.sid?plan.slots.some(x=>x.current===a.sid):a.current
 const names=['人员推荐','企业业绩','证明材料']
 const label=(n,cl='')=>`<span class="smLabel ${cl}">${e(n)}</span>`
 const action=(t,act,c='')=>`<button type="button" class="${c}" data-act="${act}">${e(t)}</button>`
 const textFields={training:'监理培训证号',titleNo:'职称证号',accepted:'验收日期',fee:'单项监理费（元）',gender:'性别',contact:'建设单位联系人',scale:'建设规模',quality:'质量等级',certLevel:'证书级别',experience:'主要工作经历（每行填 时间|项目|职务|委托人）',address:'委托人地址',phone:'建设单位电话',duration:'监理服务期限',description:'项目描述',remarks:'备注',award:'中标价（元）',projectName:'原件项目名称',usageExpiry:'电子件使用期至',grade:'原件等级表述',title:'职称',major:'专业',number:'证书编号',certificate:'证书名称',education:'学历',expiry:'有效期至',age:'年龄',school:'毕业学校',years:'工作年限',tenure:'监理年限',owner:'委托人',amount:'合同价格（元）',location:'项目所在地',signed:'合同签订日期',start:'开始日期',end:'完成日期',type:'工程类型',chief:'总监理工程师',scope:'承担的工作'}
 const qualification=kind=>kind==='执业资格证'||kind==='增项证'
 const proofName=kind=>kind==='执业资格证'?'执业资格证（职业资格证）':kind
 const manual=s=>s.manualPick??s.role.includes('监理员')
 const handPicked=a=>a.sid&&plan.slots.some((s,i)=>manual(s)&&people[i]===a.sid)
 const unfilled=()=>plan.slots.filter((s,i)=>manual(s)&&!people[i]).length
 function resetFields(a){
  const k=key(a),previous=forms[k]||{}
  const data=forms[k]={...a.fields}
  for(const field of changed.get(k)||[])data[field]=previous[field]
  readings.delete(k)
  return data
 }
 function pickSummary(){
  const seats=plan.slots.filter(manual),n=unfilled()
  if(!seats.length)return ''
  return `<div class="smPickBar"><div><b>监理员 · 已选 ${seats.length-n} / ${seats.length}</b><p>由你指定人选，系统匹配证件并填写汇总表和简历。</p></div>${action(n?'去选人':'核对人选','pick','btn')}</div>`
 }
 function showSeat(i,expand=false){
  const card=host.querySelector('[data-seat="'+i+'"]')?.closest('article')
  if(!card)return
  if(expand&&card.querySelector('.smEdit'))card.querySelector('.smEdit').open=true
  card.scrollIntoView({block:'start'})
 }
 function monitorProofs(a){
  const rows=topics.filter(t=>t.a===a)
  const text=rows.filter(t=>t.required||t.attached||t.selection.ids.length||t.selection.uploads.length).map(t=>t.kind+(emptyTopic(t)?'缺件':' ✓')).join('　')
  return `<details class="smManualProof"><summary>核对或替换证件 · ${text}</summary>
   <p>勾选库内原件或拖入补件。上传件请人工核对并填写对应字段。</p>
   ${rows.map(t=>proofRow(t,topics.indexOf(t))).join('')}</details>`
 }
 async function matchPerson(a,initial){
  const rows=topics.filter(t=>t.a===a)
  if(initial)for(const t of rows){
   if(qualification(t.kind)||t.selection.ids.length||t.selection.uploads.length||t.selection.touched||t.attached)continue
   const first=t.options.find(f=>!f.expired&&f.priority>=0)
   if(first)t.selection.ids=[first.file]
  }
  const data=resetFields(a)
  const ids=sourceIds(a)
  if(!ids.length)return
  const originals=Object.fromEntries(rows.filter(t=>!qualification(t.kind)&&t.selection.ids.length).map(t=>[t.kind,t.selection.ids[0]]))
  let r
  try{
   r=await api('smart/inspect',{...base,sid:a.sid,originals,ids,fetchOriginals:true})
  }catch(err){
   if(initial)for(const t of rows)if(!t.selection.touched)t.selection.ids=[]
   readings.set(key(a),{fields:{},refs:{},notes:['未完成证件识别，请核对原件或重新选择。'+err.message],pages:0,ids:sourceIds(a)})
   return
  }
  for(const t of rows){
   if(!t.selection.ids.length)continue
   const expired=t.kind==='岗位证书'&&[r.fields.expiry,r.fields.usageExpiry].some(v=>v&&v<plan.date)
   if(expired||(!t.selection.touched&&r.unmatched?.includes(t.kind))){
    if(expired){
     r.notes.push('岗位证或电子件已过期，已取消该附件，请更换有效证件。')
     for(const f of t.options)if(f.file===originals[t.kind])f.expired=true
    }
    t.selection.ids=t.selection.ids.filter(id=>id!==originals[t.kind])
    for(const [k,ref] of Object.entries(r.refs))if(ref.file===originals[t.kind]||expired&&ref.historical)delete r.fields[k]
   }
  }
  for(const [k,v] of Object.entries(r.fields)){
   if(k!=='grade'&&!changed.get(key(a))?.has(k)&&!data[k])data[k]=v
  }
  readings.set(key(a),{...r,ids:sourceIds(a),used:true})
 }
 async function selectSeat(i,sid){
  const seat=plan.slots[i]
  if(sid&&people.some((v,j)=>j!==i&&(sid===v||sid===plan.slots[j].current))){
   draw();note('此人已在其他岗位，请重新选择。');return
  }
  if(automatic&&seat.role==='总监理工程师'&&people[i]!==sid)proposal.checkedStatements=(proposal.checkedStatements||[]).filter(x=>!x.includes('总监'))
  counts={}
  people[i]=sid
  setupProofs()
  const a=person(i)
  if(!a||current(a)){draw();return}
  if(!manual(seat)){draw();return}
  if(!readings.has(key(a)))await busy('正在匹配人员证照，并识别填表内容…',()=>matchPerson(a,true))
  draw();showSeat(i,true)
 }
 async function refreshPerson(t){
  if(!qualification(t.kind)&&handPicked(t.a)&&!current(t.a))await matchPerson(t.a,false)
 }
 function edit(a){
  if(current(a))return ''
  const data=forms[key(a)]??={...a.fields}
  const fields=a.sid?'certificate number training titleNo major expiry usageExpiry title education school age gender years tenure certLevel experience':'projectName owner scale quality contact amount fee accepted location signed start end type chief scope address phone duration description remarks award'
  return `<details class="smEdit"><summary>核对和修改填表内容</summary><p>只填有原件依据的内容，空白项可在新稿中编辑。</p><div>${fields.split(' ').map(k=>k==='experience'?`<label>${textFields[k]}<textarea rows="4" maxlength="2000" data-field="experience" data-id="${e(key(a))}">${e(data[k])}</textarea></label>`:`<label>${textFields[k]}<input data-field="${k}" data-id="${e(key(a))}" maxlength="250" type="${['expiry','usageExpiry','accepted','signed','start','end'].includes(k)?'date':'text'}" value="${e(data[k])}"></label>`).join('')}</div></details>`
 }
 function setupProofs(){
  topics=[]
  for(const a of subjects()){
   for(const [kind,options] of Object.entries(a.files)){
    const id=key(a)+'|'+kind,attached=a.attached[kind]
    if(qualification(kind)&&proofs.has(id)&&!proofs.get(id).touched){
     // 重新选择岗位时按当前专业核对预选，手工选择保持不变。
     proofs.delete(id)
    }
    const required=(a.required??['岗位证书','职称证','学历证']).includes(kind)&&!(kind==='验收证明'&&projects.get(a.code)==='在建')
    if(!proofs.has(id)){
     let good=options.filter(f=>f.local&&!f.unmatched&&!f.expired&&f.priority>=0)
     if(qualification(kind))good=good.filter(f=>f.autoPick).slice(0,1)
     if(attached||!a.sid&&!required&&!good.some(f=>f.linked)||a.checkNames&&kind!=='验收证明')good=[]
     const scans=good.filter(f=>/^(?:page|scan|扫描件)?\s*\d+\.\w+$/i.test(f.label))
     const acceptance=kind==='验收证明'&&good.some(f=>/验收报告/.test(f.label))&&good.some(f=>/验收证书/.test(f.label))
     const defaults=acceptance?[good.find(f=>/验收证书/.test(f.label)),good.find(f=>/验收报告/.test(f.label))]:scans.length>1&&scans.length===good.length?scans:good.slice(0,1)
     const matching=a.criteriaRank===1?good.filter(f=>a.originalReading.versions.some(([id])=>id===f.file)):[]
     const ids=[...new Set((matching.length?matching:defaults).map(x=>x.file))]
     proofs.set(id,{ids,uploads:[]})
    }
    topics.push({a,kind,attached,options,required,selection:proofs.get(id)})
   }
  }
 }
 const emptyTopic=t=>t.required&&!t.attached&&!t.selection.ids.length&&!t.selection.uploads.length
 function payload(){
  const proofList=[]
  for(const {a,kind,selection} of topics){
   const subject={target:key(a),kind}
   if(selection.ids.length)proofList.push({...subject,ids:selection.ids})
   for(const upload of selection.uploads)proofList.push({...subject,upload})
  }
  return {...base,version:plan.version,people:people.map(sid=>({sid,fields:forms['s'+sid]})),
   projects:[...projects].map(([code,status])=>({code,status,fields:forms['p:'+code]})),proofs:proofList}
 }
 const samples=()=>automatic?(proposal?.sampleOptions?.items||[]).filter(x=>x.selected&&x.id.startsWith('history')):[]
 function previewScore(){
  const rows=proposal?.analysis?.scoreItems||[]
  if(!rows.length)return ''
  const group=plan.slots.map((s,i)=>({s,a:person(i)})).filter(x=>x.a)
  const chief=group.find(x=>x.s.role==='总监理工程师')?.a
  const hints=[]
  for(const a of chosen()){
   const f=forms[key(a)]||a.fields||{},c=plan.criteria,notes=[]
   if(c.minFee&&!(+f.fee>=c.minFee))notes.push('监理费缺失或不足')
   if(c.dateBasis==='验收日期'&&(!f.accepted||f.accepted<c.fromDate||f.accepted>plan.date))notes.push('核对验收日期')
   if(c.minFee&&!f.type?.includes('公共建筑'))notes.push('核对建筑类别')
   if(chief&&f.chief===chief.name)notes.push('总监同名线索，请核对任职证明')
   hints.push(a.name+' · '+(notes.join('、')||'请核对通知书、合同和验收原件'))
  }
  for(const x of samples())hints.push(x.label+' · '+(chief&&x.chief===chief.name?'总监同名线索 · ':'')+'复核验收日期与合同金额')
  const total=rows.reduce((n,x)=>n+x.cap,0)
  let subtotal=0
  const controls=rows.map((x,i)=>{
   const q=x.quote,inputs=[]
   function field(label,max,multiplier=1,integer=true){
    const k=i+'_'+inputs.length,v=Math.min(max,Math.max(0,counts[k]||0))
    inputs.push('<label>'+e(label)+' <input aria-label="'+e(x.name+label)+'" type="number" min="0" max="'+max+'" step="'+(integer?'1':'0.01')+'" data-sim="'+k+'" value="'+(counts[k]===undefined?'':v)+'"></label>')
    return v*multiplier
   }
   let value=0
   const per=q.match(/(?:每提供一个.{1,90}?|提供一项|每人|每有一人)[，,]?得([\d.]+)分/)
   const credit=q.match(/最高分值\(([\d.]+)分\)/)
   if(x.name==='企业信用评价'&&credit&&+credit[1]>0&&q.includes('A÷M'))value=field('平台分值',+credit[1],x.cap/+credit[1],false)
   else if(x.name==='专业监理工程师'&&q.includes('一级造价工程师')&&q.includes('最多得3分')&&q.includes('得1分')&&q.includes('满分3分'))value=field('注册监理人数',Math.min(3,group.filter(v=>v.s.role.includes('专业监理')).length))+field('一级造价人数',group.some(v=>v.s.role.includes('专业监理'))?1:0,3)
   else if(x.name==='总监理工程师'&&q.includes('高级及以上技术职称,得5分')&&q.includes('中级职称得3分')){
    const level=field('中级填 1，高级及以上填 2',chief?2:0)
    value=[0,3,5][level]||0
   }else if(x.name==='设备仪器'&&q.includes('信息化')&&x.cap===2)value=field('满足检测配置填 1',1)+field('满足信息化配置填 1',1)
   else if(per&&+per[1]>0&&['企业业绩','总监理工程师业绩','监理员'].includes(x.name)){
    const max=x.name==='企业业绩'?projects.size+samples().length:x.name==='监理员'?group.filter(v=>manual(v.s)).length:chief?Math.ceil(x.cap/+per[1]):0
    value=field(x.name==='监理员'?'符合职称人数':'符合条件项数',max,+per[1])
   }else value=field('预计得分',x.cap,1,false)
   value=Math.min(x.cap,value);subtotal+=value
   return '<div class="simRow"><b>'+e(x.name)+' · '+Number(value.toFixed(2))+' / '+x.cap+' 分</b><div>'+inputs.join('')+'</div><small>'+e(q)+'　原文第 '+x.ref.page+' 页</small></div>'
  }).join('')
  return '<details class="smScore"><summary>商务评分试算 · '+rows.length+' 项　'+Number(subtotal.toFixed(2))+' / '+total+'</summary><p>选人和选业绩后，填入已核实的数量或分值。按原文上限试算，空值按零计算。只列识别到的评分项，不写入正文。</p>'+controls+
   (plan.criteria.scoreTarget?'<p>企业业绩满分需 '+plan.criteria.scoreTarget+' 项，已选 '+(projects.size+samples().length)+' 项。请另核总监个人业绩、一级造价资格和职称。</p>':'')+
   hints.map(t=>'<p>'+e(t)+'</p>').join('')+'</details>'
 }
 let locks=new Set(),allow=false
 function candidate(a){
  const f=forms[key(a)]||a.fields||{}
  return {sid:a.sid,status:a.status,score:a.score||0,missingCore:a.missingCore,allow:allow&&!!(a.hits||a.verified||a.score),
    expired:[f.expiry,f.usageExpiry].some(t=>t&&t<plan.date),unknown:!f.expiry,busy:!!a.otherProjects?.length,
    lack:(a.required||[]).filter(k=>!a.files[k]?.some(f=>f.local&&!f.expired&&!f.unmatched)).length}
 }
 function decision(){
  const selected=plan.slots.map((s,i)=>person(i)).filter(Boolean)
  const warnings=selected.flatMap(a=>{
   const x=candidate(a)
   return [x.expired?'有效期不足':x.unknown?'核实有效期':'',x.busy?'核对其他项目任职 '+a.otherProjects.join('、'):'',a.status!=='可推荐'?'核实资格':''].filter(Boolean).map(t=>'<p>'+e(a.name+' · '+t)+'</p>')
  })
  const risks=proposal?.risks||[]
  return '<details class="smScore"><summary>投标决策 · '+(selected.length<plan.slots.length||warnings.length||topics.some(emptyTopic)?'先核实缺口':'请复核条款')+'　人员 '+selected.length+'/'+plan.slots.length+'　缺证明 '+topics.filter(emptyTopic).length+'　否决相关原文 '+risks.length+'</summary>'+warnings.join('')+
   '<p>已选库内业绩 '+chosen().length+' 项，其中原件条件匹配 '+chosen().filter(a=>a.criteriaRank===1).length+' 项。试算仅供编制参考。</p>'+
   risks.map(r=>'<p>'+AutoBid.jump(r)+e(r.quote)+'</p>').join('')+(proposal?.nearby||[]).map(x=>'<p>'+btn('相似历史页 '+x.page,'Original.file('+str(x.name)+','+str(x.version)+',"",'+x.page+')','','compact')+e(x.name+' · '+x.result)+'</p>').join('')+'</details>'
 }
 async function arrange(policy){
  const keep=i=>locks.has(i)||manual(plan.slots[i])||!!plan.slots[i].current
  const reserved=new Set(people.filter((v,i)=>keep(i)&&v))
  const slots=plan.slots.map((s,i)=>keep(i)?[]:s.options.filter(a=>!reserved.has(a.sid)&&!plan.slots.some(t=>t.current===a.sid)).map(candidate))
  const out=await api('suite/arrange',{slots,policy})
  const next=people.map((p,i)=>keep(i)?p:out[i])
  if(!confirm(plan.slots.map((s,i)=>s.role+' · '+(s.options.find(a=>a.sid===next[i])?.name||'空缺')+(keep(i)?'（保留）':'')).join('\n')+'\n应用此试排？空缺岗可手动选择。'))return
  people=next;counts={}
  if(automatic)proposal.checkedStatements=(proposal.checkedStatements||[]).filter(x=>!x.includes('总监'))
  draw()
 }
 function alternative(s,i){
  if(manual(s))return ''
  const alt=s.options.find(a=>!people.includes(a.sid)&&!a.missingCore&&!candidate(a).expired&&a.status==='可推荐')
  return '<label><input type="checkbox" data-lock="'+i+'" '+(locks.has(i)?'checked':'')+'> 锁定本岗</label> '+(alt?action('替补 '+alt.name,'choose-'+i+'-'+alt.sid,'link'):'')
 }
 function score(){
  if(automatic&&proposal?.analysis?.scoreItems?.length)return previewScore()
  const total=plan.slots.reduce((n,_,i)=>n+(person(i)?.score||0),0)
  const desc={high:'同级及以上',low:'低于同级',chief:'类似工程总监',other:'其他同级水利总监',deputy:'类似水利副总监'}
  const lines=[],scores={}
  for(const [k,[base,add,cap]] of Object.entries(plan.bands)){
   const company=['high','low'].includes(k)
   const n=company?chosen().filter(a=>grades[a.code]===k&&!(forms[key(a)]?.signed&&+forms[key(a)].signed.slice(0,4)<plan.criteria.floor)).length:counts[k]||0
   scores[k]=n?Math.min(cap,base+(n-1)*add):0
   lines.push(`<div class="smCalc"><span>${desc[k]}</span><small>首项 ${base}，每项再加 ${add}，上限 ${cap}</small>${company?`<b>${n} 项</b>`:`<input aria-label="${desc[k]}假设项数" type="number" min="0" step="1" data-count="${k}" value="${n}">`}<b>${scores[k]} 分</b></div>`)
  }
  return `<details class="smScore"><summary>评分试算　<span>${lines.length?'企业 '+Math.max(scores.high||0,scores.low||0)+' 分　总监 '+Math.max(scores.chief||0,scores.other||0,scores.deputy||0)+' 分':'人员已核 '+Number(total.toFixed(2))+' 分'}</span></summary>
   ${lines.join('')}<p>${lines.length?'按所选业绩等级和手填的总监履历项数试算，每类取最高一档。未指定等级的业绩不计入。试算不写进标书。':'未识别到可计算的业绩档位。'} 人员已核加分 ${Number(total.toFixed(2))} 分。未核实的线索不计分。</p></details>`
 }
 function search(i){
  return `<form class="smSearch">${I('search')}<input type="search" id="smQuery" value="${e(queries[i])}" placeholder="${i?'输入工程名或关键词，如防洪 堤防':'查找匹配岗位的姓名或人员编号'}" aria-label="在资信库中搜索"><button>搜索</button>${queries[i]?action('清空','reset'):''}</form>`
 }
 function staff(){
  return search(0)+`<div class="smLine"><span>${plan.saved?'项目已核对的岗位':'招文解析岗位'} · 本企业 ${fmt(plan.total)} 人</span>${action('得分优先','plan-score')}${action('稳妥优先','plan-safe')}${action('补件最少','plan-proof')}</div><div><label><input type="checkbox" data-allow ${allow?'checked':''}> 允许待核实人员试排</label> · 手选监理员和原稿岗位保留</div>`+
   (plan.slots.map((s,i)=>{
    const a=person(i),best=s.options.find(x=>x.sid===s.recommended),q=queries[0]
    const match=x=>x.name.includes(q)||who(x)===q.toLowerCase()||String(x.sid)===q
    const occupied=x=>plan.slots.some((slot,j)=>j!==i&&(people[j]===x.sid||slot.current===x.sid))
    const row=x=>`<option value="${x.sid}" ${x===a?'selected':''} ${occupied(x)?'disabled':''}>${e(x.name)}${manual(s)?' · s'+x.sid:''}${s.current===x.sid?' · 原稿':''}${best===x?' · 推荐':''} · ${x.status} · 本机 ${x.available} 类${occupied(x)?' · 已占用':''}</option>`
    const hits=s.options.filter(match)
    const options=q?[...hits,...s.options.filter(x=>!match(x))]:s.options
    return `<article class="smCard"><div class="smLine"><h3><small>${String(i+1).padStart(2,'0')}</small>${e(s.role)}</h3>${a?label(a.status,a.status==='可推荐'?'ok':'check'):label(manual(s)?'请手动选择':'空缺','check')}</div>
     ${s.qualificationHint?'<p>'+e(s.qualificationHint)+'</p>':''}
     ${alternative(s,i)}${manual(s)?`<form class="smSeatSearch" data-seat-search="${i}"><input type="search" aria-label="搜索第${i+1}岗人员" placeholder="输入姓名或人员编号" value="${e(q)}"><button>查找</button></form>`:''}
     <div class="smLine"><select aria-label="选择${e(s.role)}" data-seat="${i}">${!s.current?(manual(s)?'<option value="">请选择监理员</option>':'<option value="">暂不安排</option>'):''}${options.map(row).join('')}</select>
     ${best&&best!==a&&!occupied(best)?action('换成 '+best.name,'choose-'+i+'-'+best.sid,'smSuggest'):''}</div>
     ${q?`<p>${hits.length?'匹配 '+hits.map(x=>e(x.name)).join('、'):'这个岗位未找到匹配人选'}</p>`:''}
     ${a?`<p>${a.reason?.length?'匹配线索　'+e(a.reason.join('、')):manual(s)?'手动选定，请核对岗位证书与兼职限制':'保留原有人选，请复核岗位条件'}${a.score?' · 已核加分 '+a.score:''}</p>
     ${a.expires&&Object.keys(a.expires).length?`<p class="smWarn">${a.expires.expiry?'证面有效期已过。':''}${a.expires.stamp?'电子证照调用期限已过。':''}请核对更新件。</p>`:''}
     ${s.current&&a.sid!==s.current?`<p class="smWarn">将替换 ${e(s.original)} 的汇总行、整份简历和关联证明。</p>`:''}`:''}
     <details><summary>推荐依据与招标原文</summary>${best?`<p>组合推荐 ${e(best.name)}　${e(best.reason?.join('、'))} · 本机有 ${best.available} 类原件线索</p>`:''}
     <p>优先满足资格和已核评分，同等条件优先证照齐全、能保留原稿的人选。组合内每人只任一个岗位。</p>
     <ol>${s.rules.map(r=>`<li>${e(r.value)}<small>${e(r.quote)}</small></li>`).join('')}</ol>${a?.why?.length?`<p>需核对　${e([...new Set(a.why)].join('，'))}</p>`:''}</details>
     ${a&&a.sid!==s.current?(manual(s)?edit(a)+monitorProofs(a)+inspection(a,i):inspection(a,i)+edit(a)):''}</article>`
   }).join('')||empty('未解析到岗位，可在人员推荐页配置招标条件。'))
 }
 function sourceIds(a){
  return topics.filter(t=>t.a===a&&(a.sid?!qualification(t.kind):['合同','中标通知书','验收证明'].includes(t.kind))).flatMap(t=>t.selection.ids)
 }
 function inspection(a,i){
  if(current(a))return ''
  const result=readings.get(key(a))
  if(!result||String(result.ids)!==String(sourceIds(a)))return sourceIds(a).length?action(a.sid?'识别人员证书':'识别验收、合同和中标材料',(a.sid?'cert-':'inspect-')+i,'link'):''
  const fields=Object.entries(result.fields)
  return `<div class="smReading"><b>已识别 ${result.pages} 页 · 请对照原件</b>
   ${fields.map(([k,x])=>`<div class="smLine"><span>${textFields[k]}　${e(x)}</span>${action((result.refs[k].historical?'历史档案第 ':'原件第 ')+result.refs[k].page+' 页','preview-'+result.refs[k].file+'-'+result.refs[k].page,'link')}</div>`).join('')}
   ${!a.sid&&result.notes.some(x=>x.includes('逐页识别'))?action('逐页识别全部扫描件','inspect-'+i,'link'):''}
   ${result.notes.map(n=>`<p class="smWarn">${e(n)}</p>`).join('')}
   ${fields.length?action(result.used?'已带入空白栏':'核对后带入空白栏',(a.sid?'fill-':'use-')+i,'btn'):'未找到可带入的字段，请查看原件。'}</div>`
 }
 async function inspect(i,staff=false){
  const a=staff?person(i):plan.projects[i],ids=sourceIds(a)
  await busy('正在本机读取原件，请稍候…',async()=>{
   const originals=Object.fromEntries(topics.filter(t=>t.a===a&&!qualification(t.kind)&&t.selection.ids.length).map(t=>[t.kind,t.selection.ids[0]]))
   const result=await api('smart/inspect',{...base,code:a.code,sid:a.sid,originals,ids,deep:!staff})
   if(result.fields.expiry&&result.fields.expiry<plan.date){
    result.notes.push('证面有效期早于审查日，请换证或换人。')
    result.fields={}
   }
   if(!staff&&plan.criteria.minFee&&+result.fields.fee<plan.criteria.minFee)result.notes.push('识别的单项监理费低于门槛，请核实后移除或重新选择。')
   result.ids=ids
   const signed=plan.criteria.dateBasis==='验收日期'?'':result.fields.signed
   if(signed&&plan.criteria.floor&&+signed.slice(0,4)<=plan.criteria.floor)
    result.notes.push('签约日期在年限边界或更早，请按招标公告发布日逐日核对。')
   if(result.fields.grade)result.notes.push('工程等别、堤防等级须分别核实，不自动认定评分档位。')
   result.review=!!(signed&&plan.criteria.floor&&+signed.slice(0,4)<=plan.criteria.floor||result.fields.grade&&!/^堤防.*[12一二]级$/.test(result.fields.grade))
   if(result.review)delete grades[a.code]
   readings.set(key(a),result);draw()
   host.querySelector((staff?'[data-seat="':'[data-work="')+i+'"]').closest('article').querySelector('.smReading')?.scrollIntoView({block:'center'})
  })
 }
 function projectsView(){
  const c=plan.criteria
  return search(1)+`${c.minFee?'<p>单项监理费至少 '+c.minFee/10000+' 万元，最低 '+c.minimum+' 项'+(c.scoreTarget?'，满分需 '+c.scoreTarget+' 项':'')+'。请核实验收日期和合同金额。</p>':''}<details class="smCriteria"><summary>类似工程条件　${e(c.terms.slice(0,5).join(' / '))}</summary><p>${e(c.quote||'请按招标文件核对类似项目定义')}。${e(c.period)}</p><p>按类似工程、原页等级依据和材料覆盖情况排序。目录年份仅用于筛选，需核对${e(c.dateBasis||'招文指定日期')}。</p></details>
   <div class="smLine"><span>${[...projects.values()].includes('未定')?'<b class="smWarn">未定项目只列为候选。请按原件选择完工或在建，系统会分表填写。</b>':''}匹配 ${plan.found} 项 · 已选 ${projects.size} 项</span>${action('选入首项含合同的候选','first','link')}</div>`+
   plan.projects.map((a,i)=>{
    const on=projects.has(a.code),needed=a.required.filter(k=>!a.attached[k]&&!a.files[k].length)
    return `<article class="smCard ${on?'selected':''}">
     <label class="smPick"><input type="checkbox" data-work="${i}" ${on?'checked':''} ${a.current?'disabled':''}><b>${e(a.name)}</b>${a.current?label('原稿保留'):label('可查看 '+a.available+' 类',a.available?'ok':'')}</label>
     <p>${e(a.hits.join('、'))}　${e(a.kinds.join(' / ')||'需核对材料')}${a.levels.length?' · 原页 '+e(a.levels.join('、')):''}</p>
     <p class="smWarn">${a.older?'目录年份偏早，核对适用日期。':a.boundary?'年限边界，核对原件日期。':''}${!a.ownerKnown?'需核对签约单位。':''}${needed.length?'未找到 '+e(needed.join('、')):''}</p>
     ${a.originalReading?'<p class="smWarn">原件记录 · 监理费 '+e(a.originalReading.fields.fee||'未识别')+' 元 · 验收 '+e(a.originalReading.fields.accepted||'未识别')+' · '+e(a.checkIssues.join('、')||'满足初筛条件，请核对原件')+'</p>':''}
     ${a.checkNames?'<p class="smWarn">'+e(a.checkNames)+'</p>':''}
     ${a.note?`<p>原稿核对　${e(a.note)}</p>`:''}${on?inspection(a,i):''}
     ${on?`<div class="smLine">${a.current?label('履约 · '+a.status):`<select aria-label="履约状态" data-status="${i}">${opts(['未定','完工','在建'],projects.get(a.code))}</select>`}
     ${plan.bands.high||plan.bands.low?`<select aria-label="业绩等级试算" data-grade="${i}"><option value="">未核等级 · 不计分</option>${['high','low'].filter(k=>plan.bands[k]).map(k=>`<option value="${k}" ${grades[a.code]===k?'selected':''}>${k==='high'?'同级及以上':'低于同级'} · 试算</option>`).join('')}</select>`:''}</div>${edit(a)}`:''}
     </article>`
   }).join('')+`<p>原稿已填写的表格和证明会保留。新增的未定项目单列为候选，确认履约后再用于投标。</p>`
 }

 function specialtyNote(a){
  const selected=kind=>{
   const t=topics.find(x=>x.a===a&&x.kind===kind)
   return t?.options.filter(f=>t.selection.ids.includes(f.file)).map(f=>f.label+' '+(f.hints||'')).join(' ')||''
  }
  const specialty=s=>/水利|水保/.test(s)?'水利':/交通运输|交通部|公路/.test(s)?'交通运输':/民建|土木建筑|房屋建筑|市政公用/.test(s)?'土建':''
  const main=specialty(selected('执业资格证')),registration=specialty(selected('岗位证书'))
  if(!main||!registration||main===registration||selected('增项证').includes(registration))return ''
  return '<p class="smWarn">资格证标注'+main+'，岗位证标注'+registration+'。请按招标要求核对注册专业和增项证明。</p>'
 }
 function proofRow(t,i){
  const {kind,options,selection,attached}=t,added=selection.ids.length+selection.uploads.length
  const status=!options.length?'未匹配到原件':options.some(f=>f.local&&!f.unmatched&&!f.expired&&f.priority>=0)?'候选待核对':options.some(f=>!f.local)?'已登记，需查原件':'无可用原件'
  const state=emptyTopic(t)?label(status,'check'):added?label('拟插入 '+added+' 份','ok'):attached?label('已在卷内','ok'):label(options.length?'可选 · '+options.length+' 份':qualification(kind)?'未匹配 · 可补件':'可选')
  const tip=kind==='执业资格证'?'考试取得的资格证，单独附在简历后。注册证号按岗位证书填写。':kind==='增项证'?'按本次投标专业勾选，增项证明单独附入。':''
  return `<details class="smProof" data-drop="${i}" ${emptyTopic(t)||added||kind==='执业资格证'&&options.length&&!attached?'open':''}><summary>${e(proofName(kind))} ${state}</summary>
   ${tip?'<p>'+tip+'</p>':''}
   ${kind==='执业资格证'?specialtyNote(t.a):''}
   ${attached?`<p>已附　${e(attached)}</p>`:''}
   ${options.map(f=>`<div class="smLine"><label title="${e(f.label)}"><input data-topic="${i}" type="checkbox" value="${f.file}" ${selection.ids.includes(f.file)?'checked':''} ${f.expired||f.priority<0||f.unmatched?'disabled':''}>${e(f.label)} <small>${f.expired?'已过期':f.priority<0?'专业或类别需复核':f.shared?'共享盘':f.local?'本机':'目录线索'} ${e(f.expiry)}</small></label>${action(/\.(?:jpe?g|png|webp)$/i.test(f.label)?'查看图片':'原件','preview-'+f.file+'-'+(f.matchPage||1),'link')}</div>${f.hints?'<p class="'+(f.autoPick?'':'smWarn')+'">'+e(f.hints)+'</p>':''}`).join('')}
   ${selection.uploads.map((u,j)=>`<div class="smLine"><span>${e(u.name)} · ${u.count} 页</span>${action('移除','remove-'+i+'-'+j,'link')}</div>`).join('')}
   <label class="smDrop">${I('paperclip')}拖入或选择 PDF、图片<input type="file" data-upload="${i}" accept=".pdf,.png,.jpg,.jpeg,.webp" multiple></label></details>`
 }
 function materials(){
  return `<p>本机和共享盘原件可在此预览。请核对项目、标段及人员，勾选后插入正文，PDF 每页转为一张图片。上传材料仅用于本稿。</p>`+
   subjects().map(a=>`<article class="smCard"><h3>${e(a.name)}</h3>${a.checkNames?'<p class="smWarn">'+e(a.checkNames)+' 中标通知书及合同请看原件后勾选。</p>':''}<p>放在${a.sid?'该人员简历':'该业绩表格'}后</p>${topics.filter(t=>t.a===a).sort((x,y)=>Number(qualification(y.kind))-Number(qualification(x.kind))).map(t=>proofRow(t,topics.indexOf(t))).join('')}</article>`).join('')
 }
 function header(){
  return `<header><div>${I('sparkles')}<h2>${automatic?'确认商务标方案':'AI 智能推荐'}</h2>${label('本机选材')}</div>${action('关闭','close')}</header>`
 }
 function draw(reset=false){
  const y=reset?0:$('smBody')?.scrollTop||0
  const expand=!reset&&!!host.querySelector('.smScore[open]')
  setupProofs()
  for(const a of subjects()){
   const prev=readings.get(key(a))
   if(prev&&String(prev.ids)!==String(sourceIds(a))){
    resetFields(a)
   }
  }
  const n=people.filter(Boolean).length,m=topics.filter(emptyTopic).length,r=payload()
  const pending=topics.filter(t=>emptyTopic(t)&&t.options.some(x=>x.local&&!x.unmatched&&!x.expired&&x.priority>=0)).length
  const materialNote=pending?'待勾选 '+pending+' 项'+(m>pending?' · 缺件 '+(m-pending)+' 项':''):'所选材料缺 '+m+' 项'
  const dirtySeats=people.filter((p,i)=>p&&plan.slots[i].current&&p!==plan.slots[i].current).length
  const prior=owner.d.smartReview
  host.innerHTML=header()+`<div class="smTop"><p>${e(owner.d.tenderName||owner.title)}　审查日 ${e(plan.date)}</p>
    <nav>${automatic?action('招标要求','requirements',tab===-2?'active':'')+action('方案','summary',tab===-1?'active':''):''}${names.map((n,i)=>action(n,'tab-'+i,i===tab?'active':'')).join('')}</nav></div>
    <section id="smBody">${score()}${automatic?decision():""}${prior?action('查看本稿生成记录','prior','link'):''}
    ${(plan.warnings||[]).map(w=>`<p class="smWarn">${e(w)}</p>`).join('')}
    ${tab===-2?AutoBid.requirements(proposal):tab===-1?pickSummary()+AutoBid.summary({proposal},[...plan.slots.map((v,i)=>v.role+' · '+(person(i)?.name||'空缺')), ...chosen().map(a=>a.name+' · '+projects.get(a.code))],skipped,firm,owner.ai,verified):[staff,projectsView,materials][tab]()}</section>
    <footer><div id="smNote" role="status"></div><div class="smLine"><b>${n} 人 · ${projects.size+samples().length} 项业绩 · 样稿证明 ${samples().reduce((n,x)=>n+x.pages,0)} 页 · 新增 ${r.proofs.length} 组证明</b><span>${n<plan.slots.length?action('空缺 '+(plan.slots.length-n)+' 岗','tab-0','smWarn'):''}${action(materialNote,'tab-2',m?'smWarn':'link')}</span></div>
    <p>${dirtySeats?'将替换 '+dirtySeats+' 人的整份简历与关联证明。':''}生成可编辑候选稿，保留原稿。请逐项核验资格和原件。</p>
    <div class="smLine">${action('恢复原选','restore','btn')}${tab===-2?action('核对生成方案','summary','primary'):action(automatic?'确认并生成候选稿':'确认填表并插入材料','apply','primary')}</div></footer>`
  if(expand)host.querySelector('.smScore').open=true
  $('smBody').scrollTop=y
 }
 function note(s){if($('smNote'))$('smNote').textContent=s}
 function restore(){
  locks=new Set();allow=false
  people=plan.slots.map(s=>s.current||(manual(s)?0:s.recommended)||0)
  for(const [i,s] of plan.slots.entries())if(!s.current&&plan.slots.some(v=>v.current===people[i]))people[i]=0
  projects=new Map(plan.projects.filter(a=>a.current).map(a=>[a.code,a.status]))
  if(automatic){
   for(const code of suggested)if(plan.projects.some(a=>a.code===code))projects.set(code,plan.projects.find(a=>a.code===code)?.criteriaRank===1?'完工':'未定')
   skipped=new Set();firm=!!proposal.firm.key;verified={...proposal.facts}
  }
  changed=new Map();forms=Object.create(null);readings=new Map();grades=Object.create(null);proofs=new Map();counts={}
 }
 async function busy(message,fn){
  if(processing)return
  const dialog=host,started=Date.now()
  const interval=setInterval(()=>{
   const el=dialog.querySelector('.smLoading')||dialog.querySelector('#smNote')
   if(el)el.dataset.elapsed=Math.floor((Date.now()-started)/1000)+' 秒'
  },1000)
  processing=true;dialog.classList.add('smBusy')
  dialog.querySelectorAll('section,footer,nav').forEach(x=>x.inert=true)
  note(message)
  try{await fn()}catch(err){
   if(dialog===host){
    if($('smNote'))note(err.message)
    else dialog.innerHTML=header()+`<section>${empty(err.message)}${action('重试','retry','btn')}</section>`
   }
  }finally{
   clearInterval(interval)
   for(const el of dialog.querySelectorAll('[data-elapsed]'))delete el.dataset.elapsed
   processing=false
   dialog.classList.remove('smBusy')
   dialog.querySelectorAll('section,footer,nav').forEach(x=>x.inert=false)
  }
 }
 async function searchPlan(q,seat){
  await busy('正在核对招文和本机资料…',async()=>{
   const next=await api('smart/plan',{...payload(),query:tab===1?q:queries[1],who:tab===0?q:queries[0]})
   if(next.version!==plan.version)throw Error('岗位规则已修改，请关闭后重新打开')
   queries[tab]=q;plan=next;draw(true)
   if(seat!=null)showSeat(seat)
  })
 }
 async function upload(i,files){
  if(!files?.length)return
  await busy('正在导入补件…',async()=>{
   const list=topics[i].selection,added=[]
   for(const file of files){
    const f=await api('volume/upload',file)
    if([...list.uploads,...added].some(x=>x.key===f.key))throw Error('该文件已选择，已取消这次导入')
    added.push(f)
   }
   list.uploads.push(...added);if(!list.touched)list.ids=[];list.touched=true
   await refreshPerson(topics[i])
   draw();note('已加入上传件，手动勾选的原件会一起插入。请核实材料与人员、工程一致。')
  })
 }
 function report(r,fresh){
  host.innerHTML=header()+`<section id="smBody"><div class="smCard"><h2>${fresh?'已生成独立候选稿':'本稿生成时的记录'}</h2>
   <p>共 ${r.people} 人，更新 ${r.changed} 个岗位。共 ${r.projects} 项业绩，新增 ${r.newProjects} 项。</p>
   <p>插入 ${r.added} 组证明，共 ${r.pages} 页。移出 ${r.removed} 份旧附件。</p>
   ${owner.d.rich_out?.includes('"proofKey"')?action('查看正文中的证明图片','pictures','primary'):''}
   <p class="smWarn">${r.pending} 人仍须核实任职资格。请按招文检查签约主体、项目等级、履约日期和证照有效期。</p></div>
   ${r.warnings.map(w=>`<p class="smWarn">${e(w)}</p>`).join('')}
   <article class="smCard"><h3>人员证照和业绩材料缺项</h3>${r.missing.map(v=>`<p>${e(v)}</p>`).join('')||'<p>本次所选材料均已入卷，请核实原件内容。</p>'}</article>
   <p>资格证与岗位证分开核对，未要求的可选证件不计缺项。社保、平台证明与身份证请另行核对。</p></section>
   <footer><div class="smLine">${action(fresh?'查看正文':'返回推荐',fresh?'close':'back','btn')}${action('整卷预览','preview','primary')}</div></footer>`
 }
 async function completeSelection(){
  // 用户可在匹配方案后换人、换证或勾选其他业绩。提交前按最终勾选的材料重新识别。
  for(const a of subjects()){
   const ids=sourceIds(a),k=key(a),prior=readings.get(k)
   if(!ids.length||current(a)||prior?.used&&String(prior.ids)===String(ids))continue
   const originals=Object.fromEntries(topics.filter(t=>t.a===a&&!qualification(t.kind)&&t.selection.ids.length).map(t=>[t.kind,t.selection.ids[0]]))
   note('正在核对 '+a.name.slice(0,16)+' 的已选材料…')
   const r=await api('smart/inspect',{...base,code:a.code,sid:a.sid,originals,ids,fetchOriginals:!!a.sid})
   if(a.sid&&[r.fields.expiry,r.fields.usageExpiry].some(x=>x&&x<plan.date))throw Error(a.name+' 的证照已过期，请换证或取消勾选。')
   const data=resetFields(a)
   for(const [field,v] of Object.entries(r.fields))if(field!=='grade'&&!changed.get(k)?.has(field)&&!data[field])data[field]=v
   readings.set(k,{...r,ids,used:true})
  }
 }
 async function apply(){
  if(owner!==studio||dirty||base.rev!==studio.rev)return note('原文已更新，请关闭后重新打开')
  if(unfilled()&&!confirm('还有 '+unfilled()+' 个监理员岗位未选人，空缺岗位不会生成简历或插入证件。继续生成部分草稿吗？')){
   tab=0;draw();showSeat(plan.slots.findIndex((s,i)=>manual(s)&&!people[i]));return
  }
  let ready=false
  await busy('正在核对最终勾选的证明材料…',async()=>{await completeSelection();ready=true})
  if(!ready)return
  if(automatic){
   const d=owner.d,price=d.price?d.price+(d.priceKind==='rate'?'%':' 元'):'未填'
   const checks=chosen().filter(a=>a.checkNames).map(a=>a.checkNames+' 中标通知书和合同请在「证明材料」中核对勾选。')
   const selected=[...subjects().map(a=>a.name),...samples().map(x=>x.label+'（'+x.pages+'页）')].join('、')||'未选'
   const commitments=Object.fromEntries((proposal.commitments||[]).filter(x=>x.selected).map(x=>[x.name,x.text]))
   if(commitments['总监每月驻场']&&!plan.slots.some((s,i)=>s.role==='总监理工程师'&&person(i)))return note('请先选择总监理工程师，或在方案中取消总监驻场承诺')
   const peak=proposal.analysis.fields['高峰期驻场人数']?.[0]
   if(commitments['高峰期驻场人数']&&people.filter(Boolean).length<parseInt(peak.value))return note('所选人员不足 '+peak.value+'，请先选人或在方案中取消高峰期驻场承诺')
   const model=owner.ai&&(proposal.extraDraft||proposal.chapters.some((c,i)=>c.strategy.endsWith('草稿')&&!skipped.has(i)))
   if(!confirm([d.company,...(proposal.checkedStatements||[]),...Object.values(commitments),...Object.entries(verified).map(([k,v])=>k+' '+v),'报价 '+price+'，授权代理人 '+(d.agent||'未填'),'拟选 '+selected,...checks,'拟插入证明 '+(payload().proofs.length+Number(firm))+ ' 组，另附企业固定材料 '+(proposal.fixedOptions||[]).filter(x=>x.selected).reduce((n,x)=>n+x.count,0)+' 页，尚未选入 '+topics.filter(emptyTopic).length+' 项。',model?'向已选模型发送招标条款和编制要求起草文字。':'仅本机生成。','请确认资料、报价和附件归属。生成后仍须复核承诺和缺件。'].join('\n')))return
   let saved
   await busy('正在核实选材、填表和插入证明…',async()=>{
    saved=await api('auto/write',{...payload(),confirmed:true,commitments,statements:proposal.checkedStatements||[],extraLevel:proposal.extraLevel??1,extraDraft:!!proposal.extraDraft,focus:(proposal.focus||[]).map(({source,line})=>({source,line})),legalCard:proposal.legalCard?.selected===false?'':proposal.legalCard?.fingerprint,sampleVersion:proposal.sampleOptions?.version,sampleGroups:proposal.sampleOptions?.items?.filter(x=>x.selected).map(x=>x.id),fixedSelection:Object.fromEntries((proposal.fixedOptions||[]).filter(x=>x.selected).map(x=>[x.slot,x.key])),auditFiles:(proposal.auditOptions||[]).filter(a=>a.selected).map(a=>a.file),facts:verified,firm:firm?proposal.firm.key:'',writing:proposal.writing||{},skipAI:[...skipped],useAI:!!model,cfg:model?cfg:{}})
   })
   if(saved){
    host.close()
    try{await AutoBid.finish(saved.id)}catch(err){toast('候选稿已保存，请在商务标列表打开。'+err.message)}
   }
   return
  }
  if(!people.some(Boolean)&&!projects.size)return note('请至少选择一个人员或一项业绩')
  await busy('正在核对原件、填表并重新编排目录…',async()=>{
   const r=await api('smart/apply',payload())
   await refresh();await openDoc(r.id,0,'edit')
   owner=studio
   report(r.report,true)
  })
 }
 async function click(ev){
  const b=ev.target.closest('[data-act]')
  if(!b||processing)return
  const [op,u,v]=b.dataset.act.split('-'),i=+u
  if(op==='requirements'){tab=-2;draw(true);return}
  if(op==='close'){host.close();return}
  if(op==='retry'){host.close();return open(automatic)}
  if(op==='preview'){
   if(u)return Original.open('f'+u,true,+v||1)
   host.close();$('goLayout')?.click();return
  }
  if(op==='inspect'||op==='cert')return inspect(i,op==='cert')
  if(op==='use'||op==='fill'){
   const a=op==='fill'?person(i):plan.projects[i],r=readings.get(key(a)),data=forms[key(a)]
   for(const [k,x] of Object.entries(r.fields))if(k!=='grade'&&!data[k])data[k]=x
   r.used=true;draw()
   const el=host.querySelector((a.sid?'[data-seat="':'[data-work="')+i+'"]').closest('article').querySelector('.smEdit')
   el.open=true;el.scrollIntoView({block:'center'})
   return
  }
  if(op==='summary'||op==='tab'){tab=op==='summary'?-1:i;draw(true);return}
  if(op==='pick'){
   tab=0;draw()
   showSeat(plan.slots.findIndex((s,i)=>manual(s)&&(!unfilled()||!people[i])))
   return
  }
  if(op==='pictures'){host.close();LivePages.jump();return}
  if(op==='prior'){report(owner.d.smartReview,false);return}
  if(op==='reset')return searchPlan('')
  if(op==='apply')return apply()
  if(op==='restore'){
   if(automatic){if(!confirm('重新匹配将清除本次手动选材与未保存补件，是否继续？'))return;host.close();return open(true)}
   restore()
  }
  if(op==='plan')return busy('正在计算组合…',()=>arrange(u))
  if(op==='excerpt')return Suite.library(x=>{proposal.writing[i]={mode:'history',text:x.body,version:x.version,page:x.page};skipped.add(i);draw()},proposal.chapters[i].title)
  if(op==='choose')return selectSeat(i,+v)
  if(op==='remove')topics[i].selection.uploads.splice(+v,1)
  if(op==='first'){
   const a=plan.projects.find(a=>a.criteriaRank!==-1&&!a.current&&!a.older&&!a.boundary&&!readings.get(key(a))?.review&&a.files['合同'].some(x=>x.local)&&!projects.has(a.code))
   if(!a)return note('未找到其他含本机合同的业绩，可手动选择并拖入证明')
   projects.set(a.code,a.status);draw()
   host.querySelector('[data-work="'+plan.projects.indexOf(a)+'"]').scrollIntoView({block:'center'})
   return
  }
  draw()
 }
 function change(ev){
  const x=ev.target,d=x.dataset
  if(d.lock!==undefined){if(x.checked)locks.add(+d.lock);else locks.delete(+d.lock);return}
  if(d.allow!==undefined){allow=x.checked;return}
  if(d.method!==undefined){
   const j=+d.method
   proposal.writing??={}
   proposal.writing[j]={mode:x.value,text:proposal.writing[j]?.text||''}
   if(['ai','light','full'].includes(x.value))skipped.delete(j);else skipped.add(j)
   draw();return
  }
  if(d.sim!==undefined){const k=d.sim;counts[k]=Math.max(0,Math.min(+x.max,x.step==='1'?Math.floor(+x.value||0):+x.value||0));draw();return}
  if(d.declare!==undefined){const v=proposal.declarations[+d.declare];proposal.checkedStatements=(proposal.checkedStatements||[]).filter(t=>t!==v);if(x.checked)proposal.checkedStatements.push(v);return}
  if(d.extraLevel!==undefined){proposal.extraLevel=+x.value;return}
  if(d.extraDraft!==undefined){proposal.extraDraft=x.checked;return}
  if(d.fact!==undefined){if(x.checked)verified[d.fact]=proposal.facts[d.fact];else delete verified[d.fact];return}
  if(d.commitment!==undefined){proposal.commitments[+d.commitment].selected=x.checked;note('');return}
  if(d.autoCh!==undefined){if(x.checked)skipped.delete(+d.autoCh);else skipped.add(+d.autoCh);return}
   if(d.legalCard!==undefined){
    const basic=proposal.sampleOptions?.items?.find(x=>x.id==='basic')
    if(basic&&x.checked&&!basic.selected){basic.selected=true;proposal.legalCard.selected=true;draw();return}
    proposal.legalCard.selected=x.checked;return
   }
   if(d.audit!==undefined){const a=proposal.auditOptions.find(a=>a.file===Number(d.audit));if(a)a.selected=x.checked;return}
  if(d.sample!==undefined){
   const row=proposal.sampleOptions.items[+d.sample]
   row.selected=x.checked;counts={}
   if(row.id==='basic'&&proposal.legalCard&&!x.checked){proposal.legalCard.selected=false}
   draw();return
  }
  if(d.fixed!==undefined){proposal.fixedOptions[Number(d.fixed)].selected=x.checked;return}
  if(d.firm!==undefined){firm=x.checked;return}
  if(d.upload!==undefined)return upload(+d.upload,x.files)
  if(d.field||x.id==='smQuery')return
  if(d.seat!==undefined)return selectSeat(+d.seat,+x.value)
  else if(d.work!==undefined){
   counts={}
   const a=plan.projects[+d.work]
   if(x.checked)projects.set(a.code,a.status);else projects.delete(a.code)
  }else if(d.status!==undefined){
   const a=plan.projects[+d.status]
   projects.set(a.code,x.value)
   const t=proofs.get(key(a)+'|验收证明')
   if(t&&!t.touched&&!t.uploads.length)proofs.delete(key(a)+'|验收证明')
  }else if(d.grade!==undefined)grades[plan.projects[+d.grade].code]=x.value
  else if(d.count)counts[d.count]=Math.max(0,Math.floor(+x.value))
  else if(d.topic!==undefined){
   const topic=topics[+d.topic],s=topic.selection
   s.touched=true
   const ids=new Set(s.ids)
   if(x.checked)ids.add(+x.value);else ids.delete(+x.value)
   s.ids=[...topic.options.map(f=>f.file).filter(id=>ids.delete(id)),...ids]
   if(!qualification(topic.kind)&&handPicked(topic.a)&&!current(topic.a)){
    return busy('正在核对更换的原件…',async()=>{await refreshPerson(topic);draw()})
   }
  }else return
  draw()
 }
 async function prefill(){
  setupProofs()
  const list=subjects()
  for(const [i,a] of list.entries()){
   const ids=sourceIds(a)
   if(!ids.length)continue
   host.querySelector('.smLoading').textContent='正在核对证照和合同原件 '+(i+1)+' / '+list.length+' …'
   const originals=Object.fromEntries(topics.filter(t=>t.a===a&&!qualification(t.kind)&&t.selection.ids.length).map(t=>[t.kind,t.selection.ids[0]]))
   try{
    const r=await api('smart/inspect',{...base,code:a.code,sid:a.sid,originals,ids})
    if(a.sid&&r.fields.usageExpiry&&r.fields.usageExpiry<plan.date){
     const cert=topics.find(t=>t.a===a&&t.kind==='岗位证书')
     if(cert)cert.selection.ids=[]
     r.notes.push('电子件已过使用期，未附入标书。证面字段仅供核对，请换用有效原件。')
     proposal.notes.push(a.name+' 的电子件使用期已过，已取消该附件，请换用有效原件。')
    }
    const expired=r.fields.expiry&&r.fields.expiry<plan.date
    const basis=plan.criteria.dateBasis
    const old=basis!=='验收日期'&&basis!=='中标或签约日期'&&r.fields.signed&&plan.criteria.floor&&+r.fields.signed.slice(0,4)<=plan.criteria.floor
    if(expired||old){
     proposal.notes.push(a.name+' 的证照或签约日期需复核，已取消预选。')
     if(a.sid)people[people.indexOf(a.sid)]=0
     else projects.delete(a.code)
     continue
    }
    const data=forms[key(a)]={...a.fields}
    for(const [k,v] of Object.entries(r.fields))if(k!=='grade'&&!data[k])data[k]=v
    readings.set(key(a),{...r,ids:sourceIds(a),used:true})
   }catch{proposal.notes.push(a.name+' 未成功识别原件字段，请手工核对。')}
  }
  if(owner.ai){
   host.querySelector('.smLoading').textContent='正在分批核对招标主文件和附件全文…'
   try{proposal.focus=await api('auto/highlight',{...base,cfg})}
   catch{proposal.notes.push('模型未完成条款筛选，以下为本地匹配结果。')}
  }
 }
 async function open(auto=false){
  if(processing||host?.open||!commercial())return
  if((dirty||!studio.id)&&!await saveStudio())return
  automatic=auto===true
  owner=studio;base={doc:studio.id,rev:studio.rev};tab=automatic?-2:0;queries=['','']
  host=document.createElement('dialog');host.id='smDialog';host.setAttribute('aria-label','AI 智能推荐')
  host.classList.toggle('autoPanel',automatic)
  host.oncancel=ev=>{if(processing)ev.preventDefault()}
  host.onclose=ev=>ev.target.remove()
  host.onclick=click;host.onchange=change
  host.oninput=ev=>{
   const x=ev.target,{id,field}=x.dataset
   if(x.dataset.copy!==undefined){proposal.writing[x.dataset.copy].text=x.value;return}
   if(!field)return
   forms[id][field]=x.value
   if(!changed.has(id))changed.set(id,new Set())
   changed.get(id).add(field)
  }
  host.onsubmit=ev=>{
   ev.preventDefault()
   const i=ev.target.dataset.seatSearch
   searchPlan(ev.target.querySelector('input').value.trim(),i==null?null:+i)
  }
  host.ondragover=ev=>{ev.preventDefault();ev.target.closest('[data-drop]')?.classList.add('over')}
  host.ondragleave=ev=>ev.target.closest('[data-drop]')?.classList.remove('over')
  host.ondrop=ev=>{
   ev.preventDefault();ev.stopPropagation()
   const el=ev.target.closest('[data-drop]')
   if(el){el.classList.remove('over');upload(+el.dataset.drop,ev.dataTransfer.files)}
   else note('请拖到对应人员或业绩的证明类别上')
  }
  document.body.append(host)
  host.innerHTML=header()+'<section><div class="smLoading">正在逐页解析主文件和附件，并匹配岗位、业绩和证明原件…</div></section>'
  host.showModal()
  await busy('',async()=>{
   plan=await api(automatic?'auto/plan':'smart/plan',base)
   proposal=plan.proposal;suggested=plan.suggested||[]
   restore();if(automatic)await prefill();draw(true)
  })
 }
 async function refill(){
  const owner=studio
  if((dirty||!owner.id)&&!await saveStudio())return
  const r=await studioJob('正在逐项核对已选原件，只补空格并另存新稿…',()=>api('smart/refill',{doc:owner.id,rev:owner.rev}))
  if(!r||studio!==owner||dirty)return
  await refresh();await openDoc(r.id,0,'edit')
  toast('已按原件补填 '+r.count+' 个单元格，原稿已保留。')
 }
 return {open,refill}
})()
