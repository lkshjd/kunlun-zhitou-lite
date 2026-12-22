import {runProReview,generateProReport} from './reviewProEngine.js';

// Only local, deterministic checks run in this worker. Model requests stay on Electron IPC.
const terms=['投标函|投标书','签字|签章|公章|盖章','法定代表人|授权委托','保证金|保函','投标有效期|报价有效期','密封|副本|份数','联合体','备选方案','资质','业绩|类似工程','项目经理|总监|负责人','证书有效期|开标日期|有效期至','信用|失信','安全生产许可证','限价|控制价|报价','成本价','总价|合计','大写|小写','单价','报价','工期|服务期','质量','★|▲','履约担保|履约保证','承诺','技术标准|规范','项目名称','项目编号|标段编号|招标编号','雷同','雷同','元数据','暗标|有限公司|公司名称'];
const normalize=s=>String(s||'').normalize('NFKC').replace(/\s/g,'');
const escape=s=>s.replace(/[.*+?^$()|[\]\\]/g,'\\$&');
function index(source){
  let page;
  const pages=new Map(),rows=[];
  source.split('\n').forEach((line,i)=>{
    const marker=line.trim().match(/^(?:【第\s*(\d+)\s*页】|\[原文页 (\d+)\]|<!--\s*page\s+(\d+)\s*-->)$/);
    if(marker){page=Number(marker[1]||marker[2]||marker[3]);return}
    if(!line.trim())return;
    pages.set(i+1,page);
    rows.push({line:i+1,page,quote:line.trim().slice(0,300),text:normalize(line)});
  });
  function find(pattern,related=true){
    if(!pattern)return [];
    const result=[],seen=new Set(),re=new RegExp(pattern);
    for(const {line,page,quote,text} of rows){
      const query=text.match(re)?.[0];
      if(!query)continue;
      const k=(page||line)+':'+query;
      if(seen.has(k))continue;
      seen.add(k);result.push({line,page,quote,related,query:query.slice(0,100)});
      if(result.length>=12)break;
    }
    return result;
  }
  function quote(s){
    const q=normalize(s).slice(0,100);
    if(q.length<2)return [];
    const direct=find(escape(q),false);
    if(direct.length)return direct;
    for(const piece of q.split(/[，。；、…“”「」]/).sort((a,b)=>b.length-a.length)){
      if(piece.length<6)break;
      const hits=find(escape(piece));
      if(hits.length)return hits;
    }
    return [];
  }
  return {find,quote,pages};
}
function inspect({tender,bid,scope}){
  const tenderText=tender.replace(/<!--\s*page\s+(\d+)\s*-->/g,'[原文页 $1]');
  const bidText=bid.replace(/<!--\s*page\s+(\d+)\s*-->/g,'[原文页 $1]');
  const report=runProReview({tenderText,bidText,refText:'',bidDeclared:'',bidType:scope||'all'});
  const idx={tender:index(tenderText),bid:index(bidText)};
  for(const item of report.items){
    const id=item.ruleId||'';
    const loc=item.locations={tender:[],bid:[]};
    for(const side of ['tender','bid']){
      loc[side]=(item.evidence?.[side]||[]).map(x=>({...x,page:x.page||idx[side].pages.get(x.line)}));
      if(/^F\d\d$/.test(id))loc[side]=idx[side].find(terms[Number(id.slice(1))-1]);
    }
    if(id==='T01')loc.bid=idx.bid.find('XXX|xxx|【待定】|待定|待填|示例文本|详见附件XXX|略',false);
    else if(id==='T02')loc.bid=idx.bid.find('最优|最好|唯一|绝对|100%保证|行业领先|全国第一|世界一流|业内第一',false);
    else if(id==='T03')loc.bid=idx.bid.find(item.detail.split('：').at(-1).split('、').map(normalize).filter(Boolean).map(escape).join('|'),false);
    else if(id==='S01')loc.tender=idx.tender.quote(item.title.split('：').at(-1).split('（')[0]);
    else if(id.startsWith('G')&&!loc.bid.length)loc.bid=idx.bid.find('工作方法|总体思路|监理措施|控制措施|工作程序|技术措施');
  }
  for(const row of report.weights?.rows||[]){
    const label=row.name.replace(/[（(]\s*$/,'');
    const loc=row.locations={tender:idx.tender.quote(label),bid:idx.bid.quote(label)};
    if(!loc.bid.length&&row.hits?.length)loc.bid=idx.bid.find(row.hits.filter(s=>typeof s==='string'&&s.length>1).map(escape).join('|'));
  }
  let text=generateProReport(report,{projectName:report.elements.projectName||'（未命名项目）'});
  const totals=new Set([...normalize(tender).matchAll(/分值构成\(总(?:分)?(\d+(?:\.\d+)?)分\)/g)].map(x=>+x[1]));
  let scoreWarning='';
  if(scope==='business'&&totals.size===1&&report.weights?.total>[...totals][0]+.01){
    scoreWarning='评分项合计超过招标文件规定的 '+[...totals][0]+' 分，已暂停估分，请按评标办法复核。';
    text=scoreWarning+'\n\n'+(text.match(/## 二、[\s\S]*?(?=## 三、|$)/)?.[0]||'');
  }
  const {weights,items,stats,elements}=report;
  return {text,items,stats,elements,weights,scoreWarning};
}
self.onmessage=({data})=>{
  try{self.postMessage(inspect(data))}
  catch(err){self.postMessage({error:err.message})}
};
