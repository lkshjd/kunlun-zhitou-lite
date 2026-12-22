import {type Fields,projectUUID,readValue} from './records';
import defaultForm from './defaultForm.json';
import {PLANS} from './prompts';
import {search,detail} from './catalogApi';
const categories:Record<string,RegExp>={
  项目概况:/项目名称|建设地点|工程概况|工程名称|建设规模|招标范围|项目编号/,
  投标节点:/截止|开标|工期|有效期|服务期|递交/,价格条款:/限价|金额|费率|保证金|报价|付款/,
  资格要求:/人员|资质|资格|证书|注册|业绩|负责人|总监/,否决风险:/废标|否决|不得|严禁|无效/,
  评分办法:/评分|得分|满分|扣分|加分|\d+分/,文件格式:/字体|行距|暗标|装订|目录|签字|盖章|页码|格式/,
  变更与补遗:/澄清|补遗|修改为|变更为/,合同条款:/合同|索赔|违约|争议/,质量安全:/质量|安全|验收|旁站/,
  证明材料:/证明|复印件|扫描件|证书|营业执照|社保|验收报告|审计报告/
};
function lines(text:string,source:string){
  let page=0;
  return text.split(/\r?\n/).flatMap((s,i)=>{
    const match=s.match(/【第\s*(\d+)\s*页】/);
    if(match){page=Number(match[1]);if(s.trim()===match[0])return [];}
    return s.split(/(?<=[。；！？])/).map(x=>x.trim()).filter(Boolean).map(quote=>({line:i+1,quote,source,page:page||undefined}));
  });
}
export function responses(tender='',out='',extra=''){
  const requirements=[...lines(tender,'tender'),...lines(extra,'bid')];
  let heading='';
  const body=lines(out,'bid').map(line=>{
    if(/^#+\s/.test(line.quote))heading=line.quote.replace(/^#+\s+/,'').trim();
    return {...line,heading};
  });
  const terms=/监理服务期|投标有效期|履约保证金|投标保证金|工期|限价|投标报价|资格证书|审计报告|类似业绩|财务状况|项目经理|总监理工程师|项目负责人|社保|授权委托书|营业执照|资质证书|签字|盖章|质量标准|驻场|身份证明|信用中国|承诺函|开标时间|投标截止/g;
  return requirements.flatMap(ref=>{
    const numbered=/^((?:[（(][一二三四五六七八九十\d]+[)）]|[一二三四五六七八九十]+、|\d+(?:\.\d+)*(?:[、.．)]|\s+)))\s*/.exec(ref.quote);
    const name=ref.quote.slice(numbered?.[0].length||0).trim();
    const keys=name.match(terms)||[];
    if(!name||(!numbered&&!keys.length&&!/应当|必须|须提供|不得|需提供/.test(name)))return [];
    const match=body.find(r=>r.quote.includes(name))||body.find(r=>keys.some(k=>r.quote.includes(k)));
    const status=!match?'缺少响应':/待核实|待补充|[_＿]{2,}/.test(match.quote)?'核对缺件':'待核实';
    const reason=match?'定位到相关表述，请复核内容及证明。':'未找到对应文字，请核对同义表述或扫描件。';
    return [{no:numbered?.[1]||'',name:name.slice(0,65),ref,status,reason,hint:reason,title:match?.heading,match}];
  });
}
function analyse(tender:string,extra=''){
  const rules=[...lines(tender,'tender'),...lines(extra,'bid')].flatMap(x=>{
    const groups=Object.keys(categories).filter(k=>categories[k].test(x.quote));
    return groups.length?[{...x,groups,group:groups[0]}]:[];
  });
  const text=Object.keys(categories).map(g=>{
    const list=rules.filter(x=>x.groups.includes(g)).map(x=>x.quote);
    return list.length?'## '+g+'\n'+list.join('\n'):'';
  }).filter(Boolean).join('\n\n')||tender;
  const limits=rules.filter(r=>/限价/.test(r.quote)).flatMap(r=>{
    const m=r.quote.replaceAll(',','').match(/(\d+(?:\.\d+)?)\s*(万?)元/);
    return m?[{amount:Number(m[1])*(m[2]?10000:1),quote:r.quote}]:[];
  });
  return {text,rules,limits,refs:[],structure:headings(tender)};
}
function headings(text:string){
  return text.split(/\r?\n/).map(s=>s.trim()).filter(s=>/^(第[一二三四五六七八九十百\d]+[章节]|[一二三四五六七八九十]+、|\d+(?:\.\d+)+\s)/.test(s)&&s.length<55)
    .map(title=>({title,level:1,ids:[]}));
}
export async function outline(p:Fields,business=false){
  const mode=business?'商务标':'技术方案';
  const source=headings(p.bid||'').length>=2?p.bid:p.tender||'';
  const raw=headings(source);
  if(business&&/二、投标函附件一监理投标书/.test(source.replace(/\s|【第\d+页】/g,''))){
    const parts=source.slice(source.lastIndexOf('二、投标函')).split(/三、监理大纲/)[0].split(/附件([一二三四五六七八九十])\s*/);
    const forms:Fields[]=[];
    for(let i=1;i<parts.length;i+=2){
      const [title,...body]=parts[i+1].split(/\r?\n/);
      forms.push({title:'附件'+parts[i]+' '+title.slice(0,45),fixedNumber:'',level:1,body:[title.slice(45),...body].join('\n').trim(),ids:[]});
    }
    if(forms.length>=10)return {chapters:forms,formatKind:'supervision-10',formSource:source===p.bid?'bid':'tender',fallback:false};
  }
  let chapters:Fields[]=raw.length>=2?raw:PLANS[mode].split('|').map(title=>({title,level:1,ids:[]}));
  if(business&&raw.length<2){
    const prefs=await readValue<Fields>('prefs','materials:'+(p.company||''));
    chapters=defaultForm.map((c,i)=>({...c,body:prefs?.templates?.['form'+i]?.value??c.body,ids:[]}));
  }
  if(!business&&p.outlineMode==='manual')chapters=[];
  else if(!business&&p.useAI){
    const r=await technical(p,'outline');
    if(r.chapters?.length)chapters=r.chapters.map(c=>({...c,mode:'free',ids:[]}));
  }
  return {chapters,fallback:raw.length<2,formSource:source===p.bid?'bid':'tender',bidMode:p.bidMode||'按招文识别'};
}
async function technical(p:Fields,action:'ask'|'outline'|'analyze'|'generate',prompt?:string,chapter?:Fields){
  const api=window.yibiao!,uuid=projectUUID(p.project);
  if(!uuid)throw Error('请先保存到本地项目，再启用模型。');
  const s=await api.bidStudio.load(uuid);
  if(!s.tender.text)throw Error('请先保存项目招标依据。');
  if(p.tender&&p.tender!==s.tender.text)throw Error('当前招文与项目依据不一致，请先核对项目。');
  const c=chapter?{id:crypto.randomUUID(),title:chapter.title,level:chapter.level||1,mode:'ai_free' as const,strength:'exact' as const,reference:'',guidance:chapter.hint}:undefined;
  return api.technical.run(uuid,{action,chapter:c,prompt:prompt||p.question||''},s.revisions);
}
export async function writeChapter(p:Fields,c:Fields){
  const manual=c.manualText||c.body||c.excerpt||'';
  if(c.mode==='manual'||c.manual)return manual;
  const sources=await Promise.all((c.ids||[]).map(async(id:string)=>{
    const g=await detail(id);
    return g.pages?.map((v:Fields)=>v.body).join('\n')||g.nodes?.[0]?.name||'';
  }));
  if(p.useAI&&(!c.mode||c.mode==='free'||c.mode==='source'&&c.degree!=='full')){
    const result=await technical(p,'generate',[p.question,c.hint,manual,...sources].filter(Boolean).join('\n'),c);
    if(result.text)return result.text;
  }
  const keys=String(c.title).match(/[\u4e00-\u9fa5]{2}/g)||[];
  const refs=lines(p.tender||'','tender').filter(r=>keys.some(k=>r.quote.includes(k))).slice(0,6);
  return [manual,...sources].filter(Boolean).join('\n')||refs.map(x=>'招文依据　'+x.quote).join('\n')||'【待补充】';
}
export async function runTask(p:Fields){
  const {mode='',tender='',bid='',question='',other='',useAI}=p;
  if(mode==='报价测算'){
    if(!p.limit||+p.limit<0||+p.rate>100||+p.rate<0)throw Error('请核对限价和下浮率');
    const price=Number(p.limit)*(1-Number(p.rate)/100);
    return {text:'投标报价　'+price.toFixed(2)+' 元\n扣除已知成本后　'+(price-Number(p.staff)-Number(p.cost)).toFixed(2)+' 元'};
  }
  if(mode==='文件查重'){
    const split=(s:string)=>new Set(lines(s,'').map(x=>x.quote.replace(/\s/g,'')).filter(x=>x.length>=8));
    const original=split(tender),b=split(other),same=[...split(bid)].filter(x=>b.has(x)&&!original.has(x));
    return {text:'已排除招标原文，重复整句共 '+same.length+' 条（八字以上，未比对图片和文件属性）\n'+same.join('\n')};
  }
  if(['问答','工标查询'].includes(mode)){
    if(!question.trim())throw Error('请先输入问题');
    const refs=await search({q:p.query||question});
    let text=refs.map(r=>[r.name,r.snippet].join('\n')).join('\n\n');
    if(useAI)text=(await technical(p,'ask',[p.role,question,bid,text].join('\n'))).text||text;
    return {text:text||'未找到匹配的原件或台账资料。',refs};
  }
  if(mode==='招标解析'||mode==='投标机会'){
    if(!tender.trim())throw Error('请先提供招标文件');
    const a=analyse(tender,bid);
    if(useAI){
      const r=await window.yibiao!.review.autoEvaluate({mode:'parse',tender:tender+'\n'+bid,bid:'',findings:[]});
      a.text=r.text;
    }
    return a;
  }
  if(mode.includes('审')){
    if(!bid.trim())throw Error('请先提供待审文件');
    const a=analyse(tender),respond=lines(bid,'bid');
    const businessChecks=mode==='标书审核'&&p.scope==='business'?responses(tender,bid,p.files?.bid?.appendix?.text):undefined;
    if(mode==='标书审核'){
      const {review}=await import('./review/inspect');
      const result=await review(p,a.rules,respond,businessChecks);
      return {...a,...result};
    }
    const items=a.rules.map(x=>{
      const matched=respond.find(y=>y.quote.includes(x.quote));
      const related=matched||respond.find(y=>y.quote.includes(x.quote.slice(0,7)));
      const dimension=({资格要求:'qualification',价格条款:'price',文件格式:'form',评分办法:'scoring'} as Fields)[x.group]||'responsive';
      return {dimension,title:x.group+' · '+x.quote.slice(0,45),basis:x.quote,
        detail:matched?'找到对应原句，请核对实质响应。':'未找到相同原句，请核对是否已用其他表述响应。',
        severity:matched?'tip':'manual',bidEvidence:related?.quote,locations:{tender:[x],bid:related?[{...related,related:!matched}]:[]}};
    });
    const blanks=respond.filter(y=>/[_＿]{2,}|待补充|待核实|待填写/.test(y.quote));
    if(blanks.length)items.unshift({dimension:'text',severity:'normal',title:'正文有 '+blanks.length+' 处空白或待核实段落',
      basis:'送审前补齐表格、落款及承诺内容。',detail:'请逐处核对，签章预留位置可保留。',bidEvidence:blanks[0].quote,
      locations:{tender:[],bid:blanks.map(x=>({...x,related:false}))}});
    let text=['## '+mode+' · 原文对照','共 '+items.length+' 项，仅作文字定位，结论需人工确认。',...items.map(v=>v.basis+'\n'+v.detail)].join('\n\n');
    if(useAI)text=(await technical(p,'ask',[p.role,question,bid].join('\n'))).text||text;
    return {...a,text,items};
  }
  const chapters:Fields[]=p.chapters||String(p.outline||'').split('\n').filter(Boolean).map(title=>({title}));
  const blocks=mode==='商务标'?['# 投标文件格式']:[];
  for(const c of chapters){
    const business=mode==='商务标';
    let body=business&&!p.useAI&&!c.ids?.length?(c.manualText??c.body??''):await writeChapter(p,c);
    if(business&&body&&!c.manual&&!c.manualText){
      const facts:Fields={'项目名称':p.name,'投标人名称':p.company,'投标人':p.company,'日期':p.signDate};
      for(const [key,value] of Object.entries(facts)){
        if(!value)continue;
        body=body.replace(new RegExp('('+key+'\\s*[:：]\\s*)[_＿]{2,}','g'),(_:string,label:string)=>label+value)
          .replace(new RegExp('[_＿]{2,}\\s*[（(]'+key+'[）)]','g'),()=>value);
      }
    }
    blocks.push('#'.repeat(Math.min(9,(c.level||1)+(business?1:0)))+' '+(c.number||'')+c.title+(body?'\n'+body:''));
  }
  if(mode==='商务标'&&p.roster)blocks.push('## 已核实团队与证明索引\n'+p.roster);
  return {text:blocks.join(mode==='商务标'?'\n':'\n\n')||question||tender,bidMode:p.bidMode,refs:[]};
}
