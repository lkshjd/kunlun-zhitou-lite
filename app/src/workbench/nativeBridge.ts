import type {DesktopBridge,ReviewRule} from '../types/electron-api';
import type {Chapter,TechnicalPreferences} from '../types/technical';
import type {Fields} from './records';

type Index = DesktopBridge['docIndex'];
export async function indexPage(api:Index,id:number,input:number,formal=false,meta?:{page_count:number|null}){
  if(!Number.isSafeInteger(id)||id<1)throw Error('请核对原件编号。');
  const info=meta||await api.info(id);
  const count=info.page_count;
  const total=Number.isSafeInteger(count)&&count!>0?count!:1;
  if(formal&&(!Number.isSafeInteger(input)||input<1||input>total))throw Error('请核对原件页数。');
  const page=Number.isFinite(input)?Math.min(total,Math.max(1,Math.trunc(input))):1;
  let thumbnail=false,result;
  try{result=await api.render(id,page)}
  catch(error){
    if(formal)throw Error('第 '+page+' 页高清原件不可用，未加入组卷。');
    if(!/RENDER_FAIL|渲染|高清|预览|render|图片|原页/i.test(String(error)+' '+(error as Fields)?.code))throw error;
    result=await api.sheet(id,page,page);
    thumbnail=true;
  }
  if(result.doc_id!==id||result.first_page!==page||result.last_page!==page)throw Error('返回的原件或页码不一致，请重新加载。');
  const match=/^data:(image\/(?:png|jpeg|webp|gif));base64,([a-z0-9+/=]+)$/i.exec(result.data);
  if(!match)throw Error('原件预览数据不可用。');
  return {page,total,jpeg:match[2],mime:match[1],thumbnail,hits:[],marks:[]};
}

export type BidderFacts=Record<string,string>;
const compact=(v:string)=>String(v||'').normalize('NFKC').replace(/\s/g,'');
export function matchedFacts(company:string,facts:BidderFacts={}):BidderFacts{
  return !company||compact(facts.bidder_name)===compact(company)?facts:{};
}
export function bidderFields(p:Fields,profile:BidderFacts={}){
  const f=matchedFacts(p.company,profile);
  const name=p.company||f.bidder_name;
  return {'项目名称':p.name,'投标人名称':name,'投标人全称':name,'投标人':name,
    '法定代表人':f.legal_rep,'法定代表人姓名':f.legal_rep,'注册地址':f.address,'地址':f.address,
    '统一社会信用代码':f.credit_code,'联系电话':f.contact_phone,'联系人':f.contact_person,'日期':p.signDate};
}
export function fillBidder(input:string,p:Fields,profile?:BidderFacts){
  let text=input;
  for(const [key,value] of Object.entries(bidderFields(p,profile))){
    if(!value)continue;
    // A preceding Chinese word denotes a different field, e.g. “招标人地址”.
    text=text.replace(new RegExp('((?:^|[^\\u4e00-\\u9fff])'+key+'[ \\t]*[:：][ \\t]*)[_＿]{2,}','gm'),(_,label:string)=>label+value)
      .replace(new RegExp('[_＿]{2,}[ \\t]*[（(]'+key+'[）)]','g'),()=>String(value));
  }
  return text;
}
export function reviewPrompts(rules:ReviewRule[],keys:string[]=[]){
  const selected=new Set(keys);
  const prompts:string[]=[];
  for(const rule of rules)for(const item of rule.items){
    if(selected.delete(JSON.stringify([rule.id,item.id])))prompts.push('【'+rule.category+' / '+rule.name+'】'+item.name+'：'+item.prompt);
  }
  if(selected.size)throw Error('选中的审核规则已变更，请重新选择。');
  return prompts;
}

type Heading=Pick<Chapter,'title'|'level'|'id'>;
export function nativeChapter(item:Fields,id?:string):Chapter{
  const mode=item.manual||item.mode==='manual'?'manual':
    ['source','reference'].includes(item.mode)||(!item.mode&&item.ids?.length)?'reference':'ai_free';
  const strength=item.degree==='full'?'exact':item.degree||item.strength;
  const words=Number(item.words??item.targetWords);
  return {id:id||item.nativeId||item.id||crypto.randomUUID(),title:String(item.title||'技术方案').trim(),
    level:Math.min(6,Math.max(1,Math.floor(Number(item.level)||1))),mode,
    strength:strength==='light'||strength==='exact'?strength:'moderate',
    reference:mode==='reference'?String(item.excerpt??item.reference??item.body??''):'',
    ...(words>0&&Number.isSafeInteger(words)?{targetWords:words}:{}),
    ...(item.hint||item.guidance?{guidance:String(item.hint||item.guidance)}:{})};
}
// Match affirmative instructions for this volume, not mentions of a blind
// alternative or a different volume. A selected blind template always applies.
export function tenderBlind(tender:string=''){
  return String(tender).split(/[。；;，,！？\n]/u).some(line=>{
    const s=compact(line);
    if(!/暗标|匿名评审/u.test(s)||/(?:不采用|不实行|无需|不按|非|不适用|如果|若|如采用|如为|如实行|如按|或|□暗标|暗标[:)]?否)/u.test(s))return false;
    if(/是否/u.test(s)&&!/(?:是|√|☑)$/u.test(s))return false;
    return /(?:技术(?:标|方案|文件|部分|卷)|施工组织设计|监理大纲)[^商务明。]{0,18}(?:暗标|匿名评审)/u.test(s)||
      /^(?:本项目|本次招标|本工程|评审方式|评标方式|评审方法|投标文件)?(?:的)?(?:采用|实行|按|以|为|:|“|\(|☑|√)*(?:暗标|匿名评审)/u.test(s);
  });
}
export function requiresBlind(d:Fields){
  if(d.stylePreset?.blind||d.stylePreset?.strictBlind||d.bidMode==='暗标')return true;
  return d.bidMode!=='明标'&&tenderBlind(d.tender);
}

export async function hash(value:unknown){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export function technicalPrefs(d:Fields):TechnicalPreferences{
  const prefs:TechnicalPreferences={};
  for(const k of ['targetPages','maxPages'] as const){
    if(!d[k]||d[k]==='0')continue;
    const n=Number(d[k]);
    if(!Number.isInteger(n)||n<1||n>4000)throw Error('页数应为 1–4000 的整数，留空表示不限制。');
    prefs[k]=n;
  }
  if(prefs.targetPages&&prefs.maxPages&&prefs.targetPages>prefs.maxPages)throw Error('目标页数不能超过页数上限。');
  if(['concise','standard','detailed'].includes(d.length))prefs.length=d.length;
  const density=d.tables??d.tableDensity;
  if(['none','light','moderate','heavy'].includes(density))prefs.tableDensity=density==='heavy'?'moderate':density;
  return prefs;
}

// Older drafts may predate the page-limit check. Keep their entered values
// available for correction, while blocking publication of invalid settings.
export function writingSettings(d:Fields){
  try{return {preferences:technicalPrefs(d),error:''}}
  catch(reason){
    const preferences=technicalPrefs({...d,targetPages:undefined,maxPages:undefined});
    for(const k of ['targetPages','maxPages'] as const){
      const n=Number(d[k]);
      if(Number.isFinite(n)&&n)preferences[k]=n;
    }
    return {preferences,error:reason instanceof Error?reason.message:String(reason)};
  }
}

// Keep logical chapter identity on reorder. A nested heading inside an existing chapter
// remains inside its Word file unless it is also present in the outline.
export function technicalSections(outline:Fields[],blocks:Fields[],previous:Heading[],prefix?:string){
  const unused=[...outline],used=new Set<string>();
  const parts:{chapter:Chapter;blocks:Fields[];source:Fields;sourceIndex?:number}[]=[];
  const titleOf=(b:Fields)=>b.r?.map((r:Fields)=>r.t||'').join('').trim()||'';
  const matched=blocks.some(b=>/^h[1-6]$/.test(b.k)&&outline.some(c=>c.title?.trim()===titleOf(b)));
  function add(source:Fields,sourceIndex=outline.indexOf(source)){
    const key=String(source.nativeId||source.id||'');
    const old=previous.find(c=>c.id===key&&!used.has(key))||
      previous.find(c=>c.title===source.title&&!used.has(c.id));
    // Unbound drafts have no mapping in the project. Keep IDs repeatable for
    // every tool request against the same revision, including duplicated titles.
    const valid=/^[a-zA-Z0-9_-]{1,80}$/.test(key)&&!used.has(key)&&!(key in Object.prototype)&&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(key);
    let id=old?.id||(valid?key:'');
    let index=parts.length;
    while(!id||used.has(id))id=prefix?prefix+'_'+index++:crypto.randomUUID();
    const chapter=nativeChapter(source,id);
    used.add(id);
    const part={chapter,blocks:[] as Fields[],source,sourceIndex};
    parts.push(part);
    return part;
  }
  if(!blocks.length)for(const c of outline)add(c);
  for(const b of blocks){
    if(/^h[1-6]$/.test(b.k)&&titleOf(b)){
      const title=titleOf(b),level=Number(b.k[1]);
      const i=unused.findIndex(c=>c.title?.trim()===title);
      if(i>=0||!matched||!parts.length||level<=parts.at(-1)!.chapter.level){
        const original=i>=0?unused.splice(i,1)[0]:undefined;
        add({...original,title,level},original?outline.indexOf(original):-1);
        continue;
      }
    }
    if(!parts.length){
      if(b.k==='p'&&!titleOf(b)&&!b.r?.some((r:Fields)=>r.jpeg))continue;
      add(!matched&&outline.length===1?outline[0]:{title:'技术方案',level:1});
    }
    parts.at(-1)!.blocks.push(b);
  }
  return parts;
}

export function syncKind({id,binding,native,nativeRevision,tenderRevision,digest,matches}:{
  id:number;binding?:{docId:number;digest:string;nativeRevision:number;tenderRevision:number};
  native:boolean;nativeRevision:number;tenderRevision:number;digest:string;matches:boolean;
}){
  if(!matches)return 'mismatch';
  if(!binding)return native?'existing':'first';
  if(id!==binding.docId)return 'other';
  if(tenderRevision!==binding.tenderRevision)return 'conflict';
  const change=binding.digest!==digest;
  if(nativeRevision!==binding.nativeRevision)return change?'conflict':'native';
  return change?'desk':'synced';
}
