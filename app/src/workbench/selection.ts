import {extractRoles,staffRows} from './staff';
import {registry} from './catalogApi';
import {readValue,type Fields} from './records';
import {scope} from './knowledgeApi';
import {indexPdf} from './evidence';

const personLabels:Record<string,string>={certificate:'证书名称',number:'证书编号',training:'监理培训证号',titleNo:'职称证号',major:'专业',expiry:'有效期至',usageExpiry:'电子件使用期至',title:'职称',education:'学历',school:'毕业学校',age:'年龄',gender:'性别',years:'工作年限',tenure:'监理年限',certLevel:'证书级别',experience:'主要工作经历'};
const projectLabels:Record<string,string>={projectName:'项目名称',owner:'委托人',scale:'建设规模',quality:'质量等级',contact:'联系人',amount:'合同价格',fee:'监理费',accepted:'验收日期',location:'项目所在地',signed:'合同签订日期',start:'开始日期',end:'完成日期',type:'工程类型',chief:'总监理工程师',scope:'承担的工作',address:'委托人地址',phone:'委托人电话',duration:'监理服务期限',description:'项目描述',remarks:'备注',award:'中标价'};
const mapped=(f:Fields,labels:Fields)=>Object.fromEntries(Object.entries(labels).map(([k,label])=>[k,f[label]||'']));
function files(required:string[],node:Fields){
  const list:Fields=Object.fromEntries(required.map(k=>[k,[]]));
  const source=node.fields.source_file_id||node.fields.来源编号;
  const category=node.fields.材料类别||node.fields.文件类别||node.fields.证书名称||'';
  const kind=required.find(k=>category.includes(k))||(/注册|监理工程师/.test(category)&&required.includes('岗位证书')?'岗位证书':'');
  if(kind&&/^(?:f)?\d+$/.test(source)){
    const file=Number(String(source).replace(/^f/,''));
    list[kind].push({file,label:node.name+' · '+category,priority:0,local:false,hints:'台账来源，请在勾选前查看原件。'});
  }
  return {required,available:Object.values(list).filter(x=>x.length).length,attached:{},files:list};
}

export async function selectionPlan(doc:Fields){
  const d=doc.data;
  const saved=await readValue<Fields>('prefs','staff:'+doc.project);
  const date=new Date().toLocaleDateString('sv-SE');
  const plan=saved?.tender===d.tender&&saved?.roles?.length?saved:{tender:d.tender,roles:extractRoles(d.tender||''),date};
  const {groups}=await staffRows(doc.project,plan);
  const eligible=(a:Fields)=>!d.company||a.owner===d.company;
  const slots:Fields[]=plan.roles.flatMap((role:Fields,i:number)=>{
    const options=groups[i].filter(eligible).map(a=>({
      ...files(['岗位证书','职称证','学历证'],a),sid:a.sid,rowKey:a.rowKey,name:a.name,status:a.status,score:a.score,
      verified:a.verified,why:a.why,fields:{...mapped(a.fields,personLabels),expiry:a.fields.有效期至||a.fields.有效期||''},hits:a.snippet.includes(role.name),
      reason:[a.owner,'本机台账，证明须核实']
    }));
    return Array.from({length:role.count},()=>({role:role.name,options,rules:role.rules}));
  });
  const used=new Set<number>();
  for(const s of slots){
    const best=s.options.find((a:Fields)=>a.status==='可推荐'&&!used.has(a.sid));
    if(best){s.recommended=best.sid;used.add(best.sid)}
  }
  const projects=(await registry()).filter(a=>a.id.startsWith('p')&&eligible(a)).map(a=>({
    ...files(['中标通知书','合同','验收证明'],a),code:a.id,rowKey:a.rowKey,name:a.name,status:'未定',
    hits:[a.owner],kinds:[],levels:[],ownerKnown:true,fields:{...mapped(a.fields,projectLabels),projectName:a.name,amount:a.fields.合同金额||a.fields.合同价格||'',owner:a.fields.委托人||a.fields.建设单位||'',signed:a.fields.合同签订日期||a.fields.签订日期||''}
  }));
  const version=await scope(JSON.stringify([doc.rev,slots,projects]));
  return {version,slots,projects,criteria:{terms:[]},bands:{},suggested:[],total:slots[0]?.options.length||0,found:projects.length,date:plan.date};
}

export function arrange(slots:Fields[][],policy:string){
  const used=new Set<number>();
  return slots.map(group=>{
    const options=group.filter(a=>!used.has(a.sid)&&!a.expired&&a.status!=='排除'&&(a.status==='可推荐'||a.allow));
    const rank=(a:Fields)=>policy==='score'?a.score:policy==='proof'?-a.lack:Number(a.status==='可推荐')*10-Number(a.unknown)-Number(a.busy);
    const best=options.sort((a,b)=>rank(b)-rank(a))[0];
    if(best)used.add(best.sid);
    return best?.sid||0;
  });
}

export async function selectedMaterials(doc:Fields,p:Fields){
  const plan=await selectionPlan(doc);
  if(plan.version!==p.version)throw Error('台账或岗位条件已变化，请重新打开选材。');
  const chosen:{key:string;role:string;entry:Fields;values:Fields}[]=[];
  const missing:string[]=[],uploads:Fields[]=[],blocks:string[]=[];
  const clean=(v:string)=>String(v||'').replace(/[|\r\n]+/g,' ');
  for(const [i,choice] of (p.people||[]).entries()){
    if(!choice.sid)continue;
    const s=plan.slots[i],entry=s?.options.find((a:Fields)=>a.sid===choice.sid);
    if(!entry||entry.status==='排除'||chosen.some(x=>x.entry.sid===choice.sid))throw Error('请检查人员资格或重复任职。');
    chosen.push({key:'s'+entry.sid,role:s.role,entry,values:{...entry.fields,...choice.fields}});
  }
  const people=chosen.length;
  for(const choice of p.projects||[]){
    const entry=plan.projects.find(a=>a.code===choice.code);
    if(!entry)throw Error('请重新选择业绩。');
    chosen.push({key:'p:'+entry.code,role:choice.status,entry,values:{...entry.fields,...choice.fields}});
  }
  if(people)blocks.push('## 拟委任的主要人员汇总表','|序号|姓名|本项目任职|证书名称|专业|备注|',
    ...chosen.slice(0,people).map(({entry,role,values},i)=>'|'+[i+1,entry.name,role,values.certificate,values.major,entry.status==='可推荐'?'':'待核实'].map(x=>clean(String(x))).join('|')+'|'));
  for(const {key,role,entry,values} of chosen){
    const labels=entry.sid?personLabels:projectLabels;
    blocks.push('## '+(entry.sid?'主要人员简历表':'类似项目情况表')+' · '+clean(entry.name),
      entry.sid?'|姓名|'+clean(entry.name)+'|\n|岗位|'+clean(role)+'|':'|履约状态|'+clean(role)+'|');
    for(const [k,label] of Object.entries(labels))if(values[k])blocks.push('|'+label+'|'+clean(values[k])+'|');
    for(const kind of entry.required){
      if(kind==='验收证明'&&role==='在建')continue;
      const proofs=(p.proofs||[]).filter((x:Fields)=>x.target===key&&x.kind===kind);
      if(!proofs.length)missing.push(entry.name+' · '+kind);
      for(const proof of proofs){
        const upload=proof.upload||await indexPdf(entry.name+' · '+kind,proof.ids);
        const original=await readValue<Fields>('files',upload.key);
        if(!original?.file)throw Error('未找到上传的证明材料。');
        uploads.push({name:original.file.name,key:upload.key,count:original.count,mode:'after',tail:true,subject:key,kind,
          evidenceLinks:[{target:key,name:entry.name,kind}]});
      }
    }
  }
  const report={people,changed:people,projects:chosen.length-people,newProjects:chosen.length-people,added:uploads.length,
    pages:uploads.reduce((n,x)=>n+x.count,0),removed:0,pending:chosen.filter(x=>x.entry.sid&&x.entry.status!=='可推荐').length,
    warnings:['请核实人员、业绩及证明。新增表格在正文末尾，上传的附件在整卷末尾。'],missing};
  const evidence={company:doc.data.company,source:doc.data.tenderVersion,people:chosen.slice(0,people).map(x=>x.entry.sid),
    projects:chosen.slice(people).map(x=>({code:x.entry.code,name:x.entry.name,status:x.role}))};
  return {text:blocks.join('\n'),report,uploads,evidence};
}
