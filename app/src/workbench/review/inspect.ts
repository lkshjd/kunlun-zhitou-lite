import {readValue,type Fields} from '../records';
import type {ReviewFinding} from '../../types/electron-api';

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
  const f=version&&await readValue<Fields>('files',version);
  if(!f||f.text!==p[k])return;
  if(f.review&&f.role===k)return f.review;
  if(!/\.(pdf|docx)$/i.test(f.file.name)||f.snapshot)return;
  return (await window.yibiao!.file.importDocument(undefined,k,true,false,[f.file])).review_id;
}
export async function review(p:Fields,rules:Fields[],respond:Fields[],businessChecks?:Fields[]){
  const {tender='',bid='',scope='all',question=''}=p;
  const result=await inspect(tender,bid,scope);
  const reports=[result.text];
  result.parsers={tender:p.files?.tender?.name||p.tenderName||'输入文字',bid:p.files?.bid?.name||'输入文字'};
  if(businessChecks?.length)reports.push('## 商务响应核对（文字匹配不代表合格）\n'+businessChecks.map(x=>[x.name,x.status,x.hint].join(' · ')).join('\n'));
  const blanks=respond.filter(y=>/[_＿]{2,}|待补充|待核实|待填写/.test(y.quote));
  if(blanks.length&&!result.items.some((x:Fields)=>x.ruleId==='T01')){
    result.items.push({dimension:'text',severity:'manual',title:'正文有 '+blanks.length+' 处空白或待核实段落',
      basis:'送审前补齐表格、落款及承诺内容。',detail:'请逐处核对，签章预留位置可保留。',bidEvidence:blanks[0].quote,
      locations:{tender:[],bid:blanks}});
    reports.push('## 待人工核对\n'+blanks.map(x=>(x.page?'第 '+x.page+' 页':'第 '+x.line+' 行')+'　'+x.quote).join('\n'));
  }
  const groups:Fields={};
  result.ai={groups};
  if(p.useAI)try{
    const labels:Fields={rejectionCheck:'废标项',substantiveCheck:'实质性响应',scoringCheck:'评分点覆盖',typoCheck:'错别字',logicCheck:'逻辑谬误'};
    const checks:string[]=p.checks||Object.keys(labels);
    if(!checks.length&&!question.trim())throw Error('请选择模型复核项目或填写审核要求。');
    const [bidId,tenderId]=await Promise.all([handle(p,'bid'),handle(p,'tender')]);
    if(bidId&&tenderId){
      const label=({technical:'仅技术标',business:'仅商务标'} as Fields)[scope]||'全本';
      const query=[label,checks.map(k=>labels[k]).filter(Boolean).join('、'),question].filter(Boolean).join('\n');
      const seen=new Map<string,ReviewFinding>();
      const response=await window.yibiao!.file.runReviewAgent(crypto.randomUUID(),{bidId,tenderIds:[tenderId],query},ev=>{
        if(ev.finding)seen.set(ev.finding.req_id||ev.finding.title,ev.finding);
      });
      const r=typeof response==='string'?{summary:response}:response;
      if(r.finding)seen.set(r.finding.req_id||r.finding.title,r.finding);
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
          locations:{tender:locate(rules,v.rfp_pages||[]),bid:locate(respond,v.bid_pages||[])}});
        reports.push(v.title+'\n'+v.evidence);
      }
      if(checks.includes('scoringCheck')){
        const score=r.score;
        result.scoreReport=score?[score.summary,score.disclaimer,...score.items.map(x=>
          x.name+'　'+(x.estimatedScore??'待核')+' / '+(x.maxScore??'待核')+' 分\n'+x.reason+'\n'+x.suggestion)].join('\n\n'):r.scoreNotice||'';
        if(result.scoreReport)reports.push(result.scoreReport);
      }
    }else if(scope==='all'&&checks.includes('scoringCheck')&&!question.trim()){
      result.scoreReport=(await window.yibiao!.review.autoEvaluate({mode:'score',tender,bid,findings:[]})).text;
      reports.push('## 模型评分\n'+result.scoreReport);
      if(checks.length>1)result.ai.error='当前文字稿仅完成模型评分。其他模型复核项目需要导入两份原件。';
    }else throw Error('分册或指定要求的模型复核需要两份 Word 或 PDF 原件，已保留本地规则结果。');
  }catch(error){
    result.ai.error='模型复核未完成。'+(error instanceof Error?error.message:String(error));
    reports.push(result.ai.error);
  }
  return {...result,text:reports.join('\n\n'),businessChecks};
}
