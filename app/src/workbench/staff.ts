import {put,readValue,type Fields} from './records';
import {registry,detail} from './catalogApi';
import {scope} from './knowledgeApi';

export function extractRoles(text:string){
  const roles=new Map<string,Fields>();
  for(const quote of text.split(/[。\n；]/).map(v=>v.trim())){
    for(const m of quote.matchAll(/(总监理工程师|专业监理工程师|项目经理|技术负责人|安全员|监理员|造价工程师|项目负责人)(?:[^\d，。]{0,6}(\d+)\s*[人名])?/g)){
      const name=m[1],role=roles.get(name)||{name,count:1,rules:[],checkCount:true};
      if(m[2]){role.count=Math.min(30,Math.max(1,+m[2]));role.checkCount=false}
      const kind=/社保/.test(quote)?'社保':/职称/.test(quote)?'职称':/业绩/.test(quote)?'个人业绩':/注册|证书/.test(quote)?'注册证书':'其他条件';
      if(!role.rules.some((r:Fields)=>r.quote===quote))role.rules.push({kind,value:'',quote,points:0,cap:0,per:false});
      roles.set(name,role);
    }
  }
  return [...roles.values()];
}

// A decision is valid only for the exact tender, role, date and original registry row.
export async function staffRows(id:number,p:Fields){
  const people=(await registry()).filter(a=>a.id.startsWith('s'));
  const fingerprint=await scope(JSON.stringify([p.tender,p.date,p.roles]));
  const storage='verification:'+id+':'+fingerprint;
  const reviews=await readValue<Fields>('prefs',storage)||{};
  const key=(a:Fields,rid:number,i:number)=>JSON.stringify([a.rowKey,a.owner,a.name,a.fields,rid,i]);
  const groups:Fields[][]=p.roles.map((role:Fields,rid:number)=>people.map(a=>{
    const details:Fields[]=role.rules.map((r:Fields,i:number)=>{
      const review=reviews[key(a,rid,i)];
      const ok=review?.verdict==='yes';
      const score=ok&&r.points&&r.quote?.trim()&&p.tender.includes(r.quote)?
        Math.min(+r.cap||+r.points,+r.points*(r.per?review.entries.length:1)):0;
      return {review,score,status:ok?'已核实':review?'排除':'待核实',reason:review?.note||a.snippet,proofs:[]};
    });
    const missing=details.filter((d,i)=>!role.rules[i].points&&d.status!=='已核实');
    const status=missing.some(d=>d.status==='排除')?'排除':missing.length||!details.length?'待核实':'可推荐';
    return {...a,sid:+a.id.slice(1),status,score:details.reduce((n,d)=>n+d.score,0),details,
      verified:details.filter(d=>d.status==='已核实').length,why:missing.map(d=>d.reason||d.status)};
  }).sort((a:Fields,b:Fields)=>Number(b.status==='可推荐')-Number(a.status==='可推荐')||b.score-a.score||b.verified-a.verified));
  return {groups,reviews,storage,key};
}
export async function staff(action:string,id:number,p:Fields){
  const prefs='staff:'+id;
  if(action==='staff/saved')return await readValue('prefs',prefs)||{roles:[]};
  if(action==='staff/extract')return {roles:extractRoles(p.tender),warnings:['按原文提取岗位线索，人数与条件请人工核对。'],review:[]};
  if(!p.roles?.length||p.roles.some((r:Fields)=>!r.name.trim()||!Number.isInteger(r.count)||r.count<1||r.count>30))throw Error('请核实各岗位名称及人数。');
  const {groups,reviews,storage,key}=await staffRows(id,p);
  const role=p.rid||0,rows=groups[role];
  if(action==='staff/candidate'||action==='staff/verify'){
    const person=rows.find(a=>a.sid===p.sid);
    if(!person)throw Error('该人员不在当前台账中，请重新匹配。');
    if(action==='staff/candidate')return {person,leads:[{kind:'常驻台账',label:person.owner,text:person.snippet}]};
    if(person.rowKey!==p.rowKey)throw Error('台账已变化，请重新选择人员。');
    const k=key(person,role,p.idx),v=p.review;
    if(v.verdict==='clear')delete reviews[k];
    else{
      if(!v.confirmed||!v.note.trim()||!v.entries.length)throw Error('请说明核验依据、填写材料编号并确认已核对原件。');
      const projects=new Set<string>();
      for(const entry of v.entries){
        if(!entry.proof.trim())throw Error('请填写材料编号。');
        for(const code of entry.proof.trim().split(/[,，、\s]+/)){
          if(!/^[fu]\d+$/.test(code))throw Error('请引用原件或企业资料编号。');
          const proof=await detail(code);
          if(!proof?.nodes?.length&&!proof?.pages?.length)throw Error('未找到证明 '+code);
        }
        if(v.verdict==='yes'){
          const rule=p.roles[role].rules[p.idx];
          if(rule.kind==='注册证书'&&!entry.permanent&&(!entry.end||entry.end<p.date||entry.start>p.date))throw Error('请检查证书有效期与基准日。');
          if(entry.busy)throw Error('存在任职冲突，请核对后再提交。');
          if(rule.per){
            if(!entry.name||projects.has(entry.name))throw Error('请填写不同的业绩名称。');
            projects.add(entry.name);
          }
        }
      }
      reviews[k]={...v,stamp:new Date().toLocaleString('sv-SE')};
    }
    await put('prefs',storage,reviews);
    return {reason:v.verdict==='clear'?'已撤销':'已保存人工核验记录'};
  }
  if(p.save)await put('prefs',prefs,{tender:p.tender,date:p.date,roles:p.roles});
  const seats:number[]=p.roles.flatMap((r:Fields,index:number)=>Array(r.count).fill(index));
  const used=new Set<number>();
  const confirmed=seats.map(role=>{
    const person=groups[role].find(a=>a.status==='可推荐'&&!used.has(a.sid));
    if(person)used.add(person.sid);
    return {role,person};
  });
  const team=confirmed.map(({role,person})=>{
    person??=groups[role].find(a=>a.status==='待核实'&&!used.has(a.sid));
    if(person)used.add(person.sid);
    return {role,person};
  });
  if(action==='staff/adopt'){
    if(!p.ack||confirmed.some(x=>!x.person))throw Error('人员或资格条件尚未全部核实。');
    const text=confirmed.map(({role,person})=>[p.roles[role].name,person!.name,...person!.details.flatMap((d:Fields)=>d.review?.entries.map((a:Fields)=>a.proof)||[])].join('　')).join('\n');
    return {team:confirmed,text};
  }
  const counts=groups.map(g=>Object.fromEntries(['可推荐','待核实','排除'].map(s=>[s,g.filter(a=>a.status===s).length])));
  const filtered=rows.filter(a=>(!p.status||a.status===p.status)&&(!p.q||a.name.includes(p.q)||p.q==='s'+a.sid||p.q===''+a.sid));
  const offset=p.offset||0;
  return {team,confirmed,counts,rows:filtered.slice(offset,offset+25),total:filtered.length,all:rows.length,
    report:groups.map((g,i)=>p.roles[i].name+'\n'+g.map(a=>[a.name,a.status,a.score+' 分',...a.why].join('　')).join('\n')).join('\n\n')};
}
