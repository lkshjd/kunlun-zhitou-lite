// 商务标三个入口共用项目、编辑器和送审原件。模型设置只在本次操作中传递。
const AutoBid=(()=>{
 let last
 function entries(){
  const modes=[
   ['auto','sparkles','AI 一键生成商务标','核对推荐方案后，自动填表、组卷和审核'],
   ['guided','list-checks','分步智能编写','逐步解析招文、调整目录和章节写法'],
   ['manual','file-pen-line','手动新建商务标','从空白正文开始，按需插入资料']]
  return '<div class="autoModes">'+modes.map(([id,icon,title,hint])=>`<button data-path="${id}" onclick="AutoBid.begin('${id}')"><span>${I(icon)}</span><div><b>${title}</b><small>${hint}</small></div>${I('chevron-right')}</button>`).join('')+'</div>'
 }
 function begin(kind){
  if(kind==='manual'){
   popup('新建空白商务标',field('标书名称','manualTitle',active()?.name||'','请输入项目或标书名称')+'<p class="hint">'+e(active()?'保存到当前项目，沿用该项目的招标依据。':'首次保存时将新建同名项目。')+'</p>',btn('进入正文','AutoBid.blank()','file-pen-line','primary'))
   $('manualTitle').focus();return
  }
  go('商务标',{doc:{data:{creation:kind}}})
 }
 function blank(){
  const name=get('manualTitle').trim()
  if(!name)return toast('请填写标书名称')
  go('商务标',{doc:{name,data:{creation:'manual',step:4,out:'',rich_out:Paper.header+JSON.stringify({k:'p',r:[]})}}})
 }
 function setup(d){
  return `<h3>一键生成设置</h3><button type="button" onclick="Suite.library()">企业标书库与业绩识别</button><div class="fields">
   <div><label>报价方式</label><select data-key="priceKind"><option value="money">金额（元）</option><option value="rate" ${d.priceKind==='rate'?'selected':''}>费率（%）</option></select></div>
   <div><label>已核定报价（可留空）</label><input data-key="price" type="number" min="0" step="0.01" placeholder="仅填写数字，不自动推算" value="${e(d.price)}"></div>
   <div><label>授权代理人</label><input data-key="agent" value="${e(d.agent)}" placeholder="按授权文件填写"></div>
   <div><label>落款日期</label><input type="date" data-key="signDate" value="${e(d.signDate)}"></div></div>
   <p class="autoInfo">启用模型时，将分批发送招标主文件和附件的全部可读文字，提取商务要求。人员与业绩在本机匹配。确认选材后另存候选稿，自动检查附件和整卷。关闭模型时保留模板与原文。</p>`
 }
 async function prepare(){
  const s=studio,d=s.d
  if(!s.title.trim()||!d.tender.trim()||!d.company?.trim())return toast('请填写项目名称、投标单位并提供招标文件')
  if(s.failed?.size)return toast('文件导入未完成，请重新导入或手工更正文本')
  if(!s.companies.includes(d.company.trim()))return toast('请从资信库选择投标单位，或改用分步编写')
  if(s.project){
   const projectFile=(await api('read',{id:s.project})).data
   if(s!==studio)return
   if(projectFile.tender&&(projectFile.tender!==d.tender||projectFile.tenderVersion&&projectFile.tenderVersion!==d.tenderVersion)){
    if(!confirm('新招标文件与所属项目不同。要为本次编制新建独立项目吗？原项目将保留。'))return
    TenderLayout.replace('tender',d.tender,d.tenderName,d.tenderVersion,false,true);return
   }
  }
  d.company=d.company.trim()
  return Smart.open(true)
 }
 function appendix(d){
  if(d.bid?.trim())return {name:d.bidName||'招标附件',version:d.bidVersion,text:d.bid}
 }
 const place=r=>(r.source==='bid'?'附件':'主文件')+(r.page?'第 '+r.page+' 页':'第 '+r.line+' 行')
 function jump(r){
  const k=r.source,name=studio.d[k+'Name'],version=studio.d[k+'Version']
  return name&&version?btn(place(r),'Original.file(studio.d['+str(k+'Name')+'],studio.d['+str(k+'Version')+'],studio.d['+str(k)+'],'+(r.page||1)+','+str(r.query||'')+')','','refPage'):'<small>'+e(place(r))+'</small>'
 }
 function overview(a){
  return '<article class="smCard tenderOverview"><h3>招标要求核对</h3>'+
   a.coverage.map(x=>'<p><b>'+(x.source==='bid'?'招标附件':'招标主文件')+'</b>　'+(x.pages?x.pages+' 页':'无页码')+' · '+fmt(x.chars)+' 字 · 扫描 '+fmt(x.sections)+' 段 · 匹配 '+fmt(x.matched)+' 段</p>').join('')+
   '<small>按提取的文字逐页核对。页数包含仅有标题或图片的页面，匹配数不等于合格项数。</small>'+
   Object.entries(a.fields).map(([name,rows])=>rows.map(r=>'<div class="reqField"><b>'+e(name)+'</b><span class="'+(rows.length>1?'smWarn':'')+'">'+e(r.value)+'</span>'+jump(r)+'</div>').join('')).join('')+
   a.alerts.map(x=>'<p class="smWarn">'+e(x)+'</p>').join('')+'</article>'
 }
 function requirements(f){
  const a=f.analysis
  const groups=[...new Set(a.rules.flatMap(r=>r.groups))]
  const rows=[...a.rules,...(f.focus||[])]
  const routes=(a.routes||[]).map((g,i)=>'<button type="button" class="routeChoice" onclick="AutoBid.route('+i+')"><b>'+e(g.name)+'</b><span>'+e(g.targets.join('、')||'未匹配到专用章节，需核对')+'</span><small>'+g.ids.length+' 段 ›</small></button>').join('')
  routeRows=a.routes||[]
  const tasks=(a.obligations||[]).map(item=>'<details class="reqTask"><summary>'+e(item.name)+' · '+item.ids.length+' 处</summary><p>'+e(item.hint)+'</p>'+item.ids.map(i=>'<p>'+jump(a.rules[i])+' '+e(a.rules[i].quote)+'</p>').join('')+'</details>').join('')
  const before=tasks?'<article class="smCard"><h3>编制前核对材料和承诺</h3><p>展开查看招标依据，逐项确认适用条件。涉及承诺的事项请核准后再写入正文。</p>'+tasks+'</article>':''
  return overview(a)+responses(a.responseTasks||[])+before+'<article class="smCard"><h3>招标要求对应章节</h3>'+routes+'</article><article class="smCard"><h3>逐条查看招标原文</h3>'+
   '<div class="reqFilter"><select aria-label="要求类别" onchange="AutoBid.filterRows()"><option value="">全部类别</option>'+groups.map(k=>'<option>'+e(k)+'</option>').join('')+(f.focus?.length?'<option>模型标记</option>':'')+'</select><input type="search" placeholder="搜索条款或页码" aria-label="搜索招标要求" oninput="AutoBid.filterRows()"></div>'+
   '<small id="reqCount">'+a.rules.length+' 段</small><div id="reqRows">'+rows.map((r,i)=>'<div data-groups="'+e(r.groups?.join(' ')||'模型标记')+'" '+(i>=a.rules.length?'hidden':'')+'><div class="smLine"><small>'+e(r.groups?.join(' · ')||'模型标记')+'</small>'+jump(r)+'</div><p>'+e(r.quote)+'</p></div>').join('')+'</div></article>'
 }
 let routeRows=[]
 function route(index){
  const route=routeRows[index]
  const ids=new Set(route.ids)
  document.querySelector('.reqFilter select').selectedIndex=0
  document.querySelector('.reqFilter input').value=''
  Array.from($('reqRows').children).forEach((el,i)=>el.hidden=!ids.has(i))
  $('reqCount').textContent=route.name+' · '+ids.size+' 段'
  document.querySelector('.reqFilter').scrollIntoView({block:'start'})
 }
 function filterRows(){
  const k=document.querySelector('.reqFilter select').value,q=document.querySelector('.reqFilter input').value.replace(/\s/g,'')
  let n=0
  for(const el of $('reqRows').children){
   el.hidden=!(k?el.dataset.groups.split(' ').includes(k):el.dataset.groups!=='模型标记')||!el.textContent.replace(/\s/g,'').includes(q)
   if(!el.hidden)n++
  }
  $('reqCount').textContent=n+' 段'
 }

 function responses(rows){
  if(!rows.length)return ''
  return '<article class="smCard responseList"><h3>逐条响应 · '+rows.length+' 项</h3><p>按原文编号检查，专项要求单列。插入原件后仍须核对内容。</p>'+rows.map(x=>'<div><b>'+e(x.no)+' '+e(x.name)+'</b>'+(x.ref?jump(x.ref):'')+(x.status?'<span class="'+(['缺少响应','核对缺件'].includes(x.status)?'smWarn':'')+'">'+e(x.status)+' · '+e(x.reason)+(x.pages?' · '+x.pages+' 页证明':'')+'</span>'+(x.title?btn('定位正文','AutoBid.focusTitle('+str(x.title)+')','', 'compact'):''):'')+'</div>').join('')+'</article>'
 }
 function focusTitle(t){
  const node=Array.from($('writer').querySelectorAll('h1,h2,h3,h4,h5,h6,h7,h8,h9')).find(x=>x.textContent.trim()===t)
  if(!node)return toast('标题可能已编辑，请重新检查')
  modal.close();node.scrollIntoView({block:'center'});getSelection().collapse(node,0)
  node.animate([{background:'#ffe789'},{background:'transparent'}],{duration:2100})
 }
 async function review(){
  const s=studio
  if((dirty||!s.id)&&!await saveStudio())return
  const result=await api('auto/responses',{doc:s.id,rev:s.rev})
  if(studio===s&&!dirty)popup('商务要求与正文对照',responses(result.rows)||'<p>未识别到独立编号，请打开整卷检查核对原文。</p>',btn('整卷检查','modal.close();AutoBid.check()'))
 }
 function summary(plan,chosen,skipped,firm,ai,verified){
  const f=plan.proposal,d=studio.d
  return `${overview(f.analysis)}<article class="smCard"><h3>${e(d.company)}</h3><p>报价　${d.price?e(d.price)+(d.priceKind==='rate'?'%':' 元'):'未填写'}　代理人　${e(d.agent||'未填写')}　落款　${e(d.signDate||'未填写')}</p>
   ${Object.entries(f.facts).map(([k,v])=>`<label class="smPick"><input type="checkbox" data-fact="${e(k)}" ${verified[k]?'checked':''}>按招标要求填入${e(k)}　${e(v)}</label>`).join('')}
   ${f.commitments?.length?'<h3>驻场承诺 · 逐项确认后写入</h3><small>请先核准人员和进场安排。未勾选的承诺不写入，违约处罚条件另行核对。</small>'+f.commitments.map((x,i)=>'<div class="reqPromise"><label class="smPick"><input type="checkbox" data-commitment="'+i+'" '+(x.selected?'checked':'')+'>'+e(x.text)+'</label><small>写入「'+e(x.target)+'」</small> '+jump(x.ref)+'</div>').join(''):''}
   ${f.declarations?.length?'<details class="reqTask"><summary>诚信投标声明 · 按事实逐条确认</summary><p>参考企业样稿整理，勾选后才写入。涉及总监的声明请在选人后确认。</p>'+f.declarations.map((v,i)=>'<label class="smPick"><input type="checkbox" data-declare="'+i+'" '+(f.checkedStatements?.includes(v)?'checked':'')+'>'+e(v)+'</label>').join('')+'</details>':''}
   ${ai&&f.draftTarget?'<label class="smPick"><input type="checkbox" data-extra-draft '+(f.extraDraft?'checked':'')+'>AI 起草「'+e(f.draftTarget)+'」的材料组织说明，保留招标原表</label><select aria-label="补充说明写作程度" data-extra-level>'+['简短概述','标准说明','详细说明'].map((t,i)=>'<option value="'+i+'" '+((f.extraLevel??1)===i?'selected':'')+'>'+t+'</option>').join('')+'</select>':''}
   ${f.firm.key?`<label class="smPick"><input type="checkbox" data-firm ${firm?'checked':''}>附企业资质和营业执照 · ${f.firm.count} 页</label>${(f.firm.sourceFiles||[]).map((id,i)=>`<button data-act="preview-${id}-1" class="link compact">查看${i?'营业执照':'资质原件'}</button>`).join('')}`:'<p>未登记本单位固定证照，可在选材核对中拖入。</p>'}
   ${f.sampleOptions?.items?.length?'<h3>企业模板中心 · 按本项目选用</h3><small>取自哈密手写稿。只选本次适用的内容，核对设备投入、财务指标和制度版本。旧报价、签章、社保及信用截图不会带入。</small>'+f.sampleOptions.items.map((x,i)=>'<label class="smPick"><input type="checkbox" data-sample="'+i+'" '+(x.selected?'checked':'')+'>'+e(x.label)+'　'+e(x.source)+'</label>').join(''):''}
   ${f.legalCard?`<label class="smPick"><input type="checkbox" data-legal-card ${f.legalCard.selected!==false?'checked':''}>在法定代表人身份证明页插入 ${e(f.legalCard.name)} 的身份证正反面 · 有效期至 ${e(f.legalCard.end)}</label><button data-act="preview-${f.legalCard.file}-1" class="link compact">查看法人证件</button>`:''}
   ${f.fixedOptions?.length?'<h3>企业固定材料</h3>'+f.fixedOptions.map((a,i)=>'<label class="smPick"><input type="checkbox" data-fixed="'+i+'" '+(a.selected?'checked':'')+(a.expired?' disabled':'')+'>'+e(a.name)+' · '+a.count+' 页 '+(a.expired?'已过期':a.expiry?'有效期至 '+e(a.expiry):'')+'</label>').join(''):''}
   ${(f.auditOptions||[]).map(a=>`<label class="smPick"><input type="checkbox" data-audit="${a.file}" ${a.selected?'checked':''}>附 ${a.year} 年审计报告</label><button data-act="preview-${a.file}-1" class="link compact">核对原件</button>`).join('')}
   ${f.notes.filter(w=>!f.analysis.alerts.includes(w)).map(w=>'<p class="smWarn">'+e(w)+'</p>').join('')}</article>
   ${f.focus?'<p class="autoInfo">模型核对全文后标记 '+f.focus.length+' 段，请在「招标要求」中查看。</p>':''}
   <article class="smCard"><h3>拟选人员与业绩</h3>${chosen.map(x=>'<p>'+e(x)+'</p>').join('')||'<p>未选入人员和业绩，可切换上方标签手动选取。</p>'}
   <p>已识别的证照和合同字段会带入空白栏，可在各标签中核对原件。候选按岗位约束及类似工程证明筛选。请核对任职、签约单位、等级和履约状态。</p></article>
   <article class="smCard"><h3>目录与编写方式 · ${f.chapters.length} 节</h3>
   <p>${ai?'可逐章选择人工、历史稿或 AI 起草。投标函与指定承诺原文保留。':'本次仅本机填表，未开启模型写作。'}</p>
   ${f.chapters.map((c,i)=>{
     const freely=c.strategy.endsWith('草稿')
     const w=f.writing?.[i]||{mode:ai?'ai':'keep'}
     const modes={keep:'保留原文',manual:'人工编写',history:'参考历史稿',...(ai?{light:'AI 轻度整理原文',ai:'AI 依据招文起草',full:'AI 展开说明'}:{})}
     return '<div class="autoChapter"><span>'+e(c.title)+'</span>'+(freely?'<select data-method="'+i+'">'+Object.entries(modes).map(([k,v])=>'<option value="'+k+'" '+(w.mode===k?'selected':'')+'>'+v+'</option>').join('')+'</select>':'<small>'+e(c.strategy)+'</small>')+'</div>'+(freely&&['manual','history'].includes(w.mode)?(w.mode==='history'?'<button data-act="excerpt-'+i+'">选取历史原页</button>':'')+'<textarea rows="6" data-copy="'+i+'">'+e(w.text)+'</textarea>':'')
   }).join('')}</article>`
 }
 async function finish(id){
  await refresh()
  const doc=await api('read',{id})
  dirty=false
  await startStudio('商务标',doc)
  history.replaceState(null,'','#doc-'+id)
  await check()
 }
 async function check(){
  if(jobLock)return
  const s=studio,d=s.d
  if((dirty||!s.id)&&!await saveStudio())return
  last=null
  const rev=s.rev
  const r=await studioJob('核对原件并生成带目录的整卷…',async()=>{
   const started=Date.now()
   const ticker=setInterval(()=>{$('busy').dataset.elapsed=Math.floor((Date.now()-started)/1000)+' 秒'},1000)
   try{
   const items=d.supplements?.[d.book?'bound':'flow']||[]
   const data={name:s.title,text:d.out,company:d.company,tender:d.tender,rich:d.book?undefined:d.rich_out||Paper.serialize(),items,token:d.book?.token}
   const proof=await api('evidence/audit',{...data,source:d.tenderVersion,tender:[d.tender,d.bid].filter(Boolean).join("\n"),chapters:d.chapters,evidence:d.evidence,pins:d.pins,roster:d.roster})
   const packet=await api('review/submit',data)
   const {text,...info}=packet
   const input={mode:'标书审核',scope:'business',tender:d.tender,tenderName:d.tenderName,tenderVersion:d.tenderVersion,bid:text,files:{bid:{...info,appendix:appendix(d),sourceDoc:s.id,sourceRev:rev}},question:''}
   $('busy').textContent='整卷 '+info.count+' 页，正在运行 Windows 商务分册规则…'
   const audit=await api('run',{...input,useAI:false})
   const responses=await api('auto/responses',{doc:s.id,rev})
   return {proof,info,input,audit,responses}
   }finally{clearInterval(ticker);delete $('busy').dataset.elapsed}
  })
  if(!r){
   popup('候选稿已保留，检查未完成','<p>'+e($('toast').innerText||'请核实附件、排版环境和招标文件')+'</p>',btn('检查补件','modal.close();Volume.open()')+btn('重新检查','modal.close();AutoBid.check()','','primary'))
   return
  }
  if(dirty||s!==studio||s.rev!==rev)return toast('正文已修改，请重新检查')
  last={...r,s,rev}
  show()
 }
 function show(){
  const {s,proof,info,audit}=last,report=s.d.smartReview||{}
  const gaps=proof.cards.map(c=>[c.name,c.slots.filter(x=>x.required&&!x.included.length).map(x=>x.kind)]).filter(v=>v[1].length)
  const notes=[...new Set([...(report.warnings||[]),...(report.pending?['有 '+report.pending+' 人仍须核实任职资格。']:[]),...proof.problems,...info.fallback.map(n=>'附件位置需核对　'+n)])]
  const blanks=(s.d.out.match(/[_＿]{2,}|待核实|待补充|需核实/g)||[]).length
  const items=audit.items||[]
  popup('商务标候选稿 · 本地检查',`<div class="autoReview"><h3>${e(s.title)}</h3>
   <p>整卷 ${info.count} 页 · ${report.people||0} 人 · ${report.projects||0} 项业绩 · ${s.d.supplements?.[s.d.book?'bound':'flow']?.length||0} 组附件</p>
   ${s.d.rich_out?.includes('"proofKey"')?btn('查看正文中的证明图片（'+$('writer').querySelectorAll('.proofPicture').length+' 张）','modal.close();LivePages.jump()','file-search','primary'):''}
   <p>生成时确认　${e(Object.entries(report.applied||{}).map(([k,v])=>k+' '+v).join(' · ')||'按原表填写')}</p>
   ${Object.values(report.approvedCommitments||{}).map(t=>'<p>已确认写入　'+e(t)+'</p>').join('')}
   ${report.corrected?.length?'<p>组卷前已按确认值补齐　'+e([...new Set(report.corrected)].join('、'))+'</p>':''}
   <p>本次生成时模型起草　${e(report.generated?.join('、')||'无')}。请复核承诺、报价、签章与空白栏。</p>
   <p class="autoInfo">Windows 商务分册规则发现 ${items.length} 项问题，缺 ${proof.missing} 项关联材料，检测到 ${blanks} 处空白或核实标记。另有 ${info.imagePages} 页文字较少，请核对原图。本次未调用外部模型审核。</p>
   ${responses(last.responses.rows)}
   <details open><summary>商务响应核对 · 文字线索不代表合格</summary>
   ${ (audit.businessChecks||[]).map(x=>'<p>'+jump(x.ref)+' <b>'+e(x.name)+' · '+e(x.status)+'</b>　'+e(x.hint)+'</p>').join('')||'<p>未定位到可自动核对的条款，请查看原文。</p>'}</details>
   <details open><summary>附件缺口与核对提醒</summary>${gaps.map(([n,k])=>'<p>'+e(n)+'　'+e(k.join('、'))+'</p>').join('')}${notes.map(n=>'<p>'+e(n)+'</p>').join('')}</details>
   <details open><summary>规则审核 · ${items.length} 项</summary>${items.map(x=>'<p><b>'+e(x.title)+'</b><br>'+e(x.suggestion||x.detail)+'</p>').join('')}</details>
   <p>Word 导出可编辑正文。整卷 PDF 在「组卷与补件」中预览并导出。</p></div>`,
   btn('查看正文','modal.close()')+btn('导出 Word','modal.close();studioExport()')+btn('核对选材','modal.close();openEvidence()')+btn('组卷与补件','modal.close();Volume.open()')+btn('定位审核问题','AutoBid.locate()','','primary'))
 }
 function locate(){
  if(!last||studio!==last.s||dirty||studio.rev!==last.rev)return toast('原稿已更改，请重新检查')
  const {text,...result}=last.audit
  go('标书审核',{doc:{name:studio.title+' · 本地审核',data:{...last.input,out:text,result}}})
  last=null
 }
 return {jump,focusTitle,review,route,appendix,requirements,filterRows,entries,begin,blank,setup,prepare,summary,finish,check,locate}
})()
