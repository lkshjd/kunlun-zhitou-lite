import type {Fields} from '../records';
import {reviewPrompts} from '../nativeBridge';
import {fileInfo,reviewHandle,put,reportKey,store} from '../storage';
import type {ReviewFinding,ReviewReference} from '../../types/electron-api';

function inspect(tender:string,bid:string,scope:string):Promise<Fields>{
  const worker=new Worker(new URL('./rules.worker.js',import.meta.url),{type:'module'});
  return new Promise<Fields>((resolve,reject)=>{
    worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
    worker.onerror=e=>reject(Error(e.message||'本地审核规则加载失败'));
    worker.postMessage({tender,bid,scope});
  }).finally(()=>worker.terminate());
}
async function handle(p:Fields,k:'bid'|'tender'){
  const version=p.files?.[k]?.version||p[k+'Version'];
  const info=version&&await fileInfo(version);
  if(!info||info.meta.text!==p[k]||!(/\.(pdf|docx)$/i.test(info.name)))return;
  return reviewHandle(version,k);
}
function reviewStatus(run:string,label?:string){
  window.dispatchEvent(new CustomEvent('kunlun:review-progress',{detail:{run,label}}));
}
function references(items:ReviewReference[]|undefined,rows:Fields[]){
  if(!items?.length)return rows;
  const refs=items.flatMap((item):Fields[]=>{
    if(/^block:[1-9]\d*$|^img:img_\d+\.[a-z0-9]+$/.test(item.anchor))return [{anchor:item.anchor,label:item.label}];
    const page=Number(/^page:(\d+)$/.exec(item.anchor)?.[1]);
    return page?[{page,label:item.label}]:[];
  });
  return refs.length?refs:rows;
}
export async function review(p:Fields,rules:Fields[],respond:Fields[],businessChecks?:Fields[]){
  const {tender='',bid='',scope='all',question=''}=p;
  const result=await inspect(tender,bid,scope);
  const localOnly=!p.useAI;
  const reports=[result.text];
  if(localOnly){
    const label=({technical:'技术标',business:'商务标',all:'全本'} as Fields)[scope]||'全本';
    reports[0]=reports[0].replace(/^# 投标文件审核报告/m,'# 投标文件审核报告\n\n本地规则审核 · '+label+' · 未调用外部模型');
  }
  result.parsers={tender:p.files?.tender?.name||p.tenderName||'输入文字',bid:p.files?.bid?.name||'输入文字'};
  if(businessChecks?.length)reports.push('## 商务响应核对（文字匹配不代表合格）\n'+businessChecks.map(x=>[x.name,x.status,x.hint].join(' · ')).join('\n'));
  const blanks=respond.filter(y=>/[_＿]{2,}|待补充|待核实|待填写/.test(y.quote));
  if(blanks.length&&!result.items.some((x:Fields)=>x.ruleId==='T01')){
    result.items.push({dimension:'text',severity:'manual',title:'正文有 '+blanks.length+' 处空白或待核实段落',
      basis:'送审前补齐表格、落款及承诺内容。',detail:'请逐处核对，签章预留位置可保留。',bidEvidence:blanks[0].quote,
      locations:{tender:[],bid:blanks}});
    reports.push('## 待人工核对\n'+blanks.map(x=>(x.page?'第 '+x.page+' 页':'第 '+x.line+' 行')+'　'+x.quote).join('\n'));
  }
  if(!p.useAI&&p.ruleKeys?.length)reports.push('本次仅运行本地检查。所选规则库要求需要启用模型复核。');
  const groups:Fields={};
  result.ai={groups};
  if(p.useAI)try{
    const labels:Fields={rejectionCheck:'废标项',substantiveCheck:'实质性响应',scoringCheck:'评分点覆盖',typoCheck:'错别字',logicCheck:'逻辑谬误'};
    const checks:string[]=p.checks||Object.keys(labels);
    const extra=p.ruleKeys?.length?reviewPrompts(await window.yibiao!.review.listRules(),p.ruleKeys):[];
    if(!checks.length&&!question.trim()&&!extra.length)throw Error('请选择模型复核项目或填写审核要求。');
    const [bidId,tenderId]=await Promise.all([handle(p,'bid'),handle(p,'tender')]);
    if(bidId&&tenderId){
      const label=({technical:'仅技术标',business:'仅商务标'} as Fields)[scope]||'全本';
      const query=[label,checks.map(k=>labels[k]).filter(Boolean).join('、'),question,...extra].filter(Boolean).join('\n');
      const seen=new Map<string,ReviewFinding>();
      const bidKey=p.files?.bid?.version||p.bidVersion,tenderKey=p.files?.tender?.version||p.tenderVersion;
      const run=crypto.randomUUID();
      await put('prefs',await reportKey(bidKey,tenderKey),run);
      reviewStatus(run,'正在启动原件复核…');
      const response=await window.yibiao!.file.runReviewAgent(run,{bidId,tenderIds:[tenderId],query},ev=>{
        if(ev.label)reviewStatus(run,ev.label);
        if(ev.finding)seen.set(ev.finding.req_id||ev.finding.title,ev.finding);
      }).finally(()=>reviewStatus(run));
      const r=typeof response==='string'?{summary:response}:response;
      if(r.finding)seen.set(r.finding.req_id||r.finding.title,r.finding);
      try{
        const source=await store<{digest:string;findings:ReviewFinding[];invalid:number}>('reviewSnapshot',{bidId,tenderId});
        for(const finding of source.findings)seen.set(finding.req_id,finding);
        if(source.findings.length)result.nativeReport={bid:bidKey,tender:tenderKey,run,digest:source.digest};
        if(source.invalid||!source.findings.length){
          result.ai.error=source.invalid?'存在未能解析的审核结论，请继续核对。':'未形成可核验的原件结论，请继续复核。';
        }
      }catch{
        result.ai.error='无法校验原件审核记录，仅展示收到的反馈，请重新复核。';
      }
      if(result.ai.error)reports.push(result.ai.error);
      if(r.summary)reports.push('## 模型复核\n'+r.summary);
      for(const v of seen.values()){
        const k=v.severity==='scored'?'scoringCheck':v.severity==='mandatory_star'?'rejectionCheck':
          /错别字|错字/.test(v.title)?'typoCheck':/逻辑/.test(v.title)?'logicCheck':'substantiveCheck';
        const group=groups[k+'Result']??={status:'success',findings:[]};
        const locate=(rows:Fields[],pages:number[])=>pages.flatMap(page=>{
          const row=rows.find(x=>x.page===page&&x.quote.length>=5);
          return row?[{...row,related:true}]:[{page,related:true}];
        });
        group.findings.push({title:v.title,requirement:v.title,bidEvidence:v.evidence,
          severity:v.status==='pass'?'low':v.status==='fail'?'high':'normal',needsManualConfirm:!['pass','fail'].includes(v.status),
          locations:{tender:references(v.rfp_refs,locate(rules,v.rfp_pages||[])),bid:references(v.bid_refs,locate(respond,v.bid_pages||[]))}});
        reports.push(v.title+'\n'+v.evidence);
      }
      if(checks.includes('scoringCheck')){
        const score=r.score;
        result.scoreReport=score?[score.summary,score.disclaimer,...score.items.map(x=>
          x.name+'　'+(x.estimatedScore??'待核')+' / '+(x.maxScore??'待核')+' 分\n'+x.reason+'\n'+x.suggestion)].join('\n\n'):r.scoreNotice||'';
        if(result.scoreReport)reports.push(result.scoreReport);
      }
    }else if(scope==='all'&&checks.includes('scoringCheck')&&!question.trim()&&!extra.length){
      result.scoreReport=(await window.yibiao!.review.autoEvaluate({mode:'score',tender,bid,findings:[]})).text;
      reports.push('## 模型评分\n'+result.scoreReport);
      if(checks.length>1)result.ai.error='当前文字稿仅完成模型评分。其他模型复核项目需要导入两份原件。';
    }else throw Error('分册或指定要求的模型复核需要两份 Word 或 PDF 原件，已保留本地规则结果。');
  }catch(error){
    result.ai.error='模型复核未完成。'+(error instanceof Error?error.message:String(error));
    reports.push(result.ai.error);
  }
  return {...result,localOnly,text:reports.join('\n\n'),businessChecks};
}
