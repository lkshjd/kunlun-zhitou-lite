import {staff} from './staff';
import {team} from './team';
import {evidence,refill,inspect} from './evidence';
import {automaticDraft,smartPlan,applySelection} from './assembly';
import {arrange} from './selection';
import {layout,materials,reformat,formattedBody,fixedFlow} from './localMaterials';
import {profileFor,state,read,save,activate,projectUUID,readValue,put,type Fields} from './records';
import {browse,search,detail,operations,resources} from './catalogApi';
import {runTask,outline,writeChapter,responses} from './tasks';
import {pagination} from './pagination';
import {parseFile,exportWord,source,proof} from './deskFiles';
import {fileInfo} from './storage';
import {kb,offline,retryKnowledge} from './knowledgeApi';
export {projectUUID};
export interface DeskContext {page:string;project:number;studio:number;company:string;role?:'tender'|'bid'}
async function configure(p:Fields,test:boolean){
  const api=window.yibiao!.config,old=await api.load();
  const {url,model,key}=p.cfg;
  if(!url||!model)throw Error('请填写服务地址与模型名称。');
  const target=new URL(url);
  if(!['https:','http:'].includes(target.protocol)||target.username||target.password||target.search||target.hash)throw Error('服务地址应为不含密钥的 HTTP(S) 地址。');
  const same=url===old.base_url?.replace(/\/+$/,'');
  const secret=key||(same?old.api_key:'')||'';
  const provider=same?old.text_model_provider||'custom':'custom';
  if(test){
    const r=await api.listModels({base_url:url,api_key:secret,provider,api_protocol:same?old.api_protocol:'openai-chat'});
    if(!r.success)throw Error(r.message||'连接失败');
    return r.models.includes(model)?'已连接，模型可用':'已连接，服务未列出当前模型';
  }
  const connection={base_url:url,api_key:secret,model_name:model,api_protocol:same?old.api_protocol:'openai-chat' as const};
  await api.save({...old,...connection,text_model_provider:provider,text_model_profiles:{...old.text_model_profiles,[provider]:connection},
    api_key_pool_enabled:same&&old.api_key_pool_enabled});
}
export async function request(route:string,input:unknown,ctx:DeskContext):Promise<unknown>{
  const p=input as Fields;
  if(!window.yibiao)throw Error('请使用昆仑智投桌面应用。');
  const id=p.project??ctx.studio??ctx.project;
  switch(route){
    case 'state':return state();
    case 'bidder/profile':return profileFor(id||0);
    case 'team':return team(p);
    case 'service-status':{
      const [index,library]=await Promise.all([
        window.yibiao.docIndex.health().catch(()=>null),
        kb('resources',{project:id||0,q:'',category:''}).catch(()=>null)
      ]);
      return {index:index?.available,stats:index?.stats,resources:library?.length};
    }
    case 'read':return read(p);
    case 'save':return save(p);
    case 'activate':return activate(p.id);
    case 'config/save':return configure(p,false);
    case 'model':return configure(p,true);
    case 'resources':return resources(p);
    case 'knowledge/list':{
      if(p.retry)retryKnowledge();
      const items=await resources(p);
      return {items,offline:offline()};
    }
    case 'knowledge-import':{
      const r=await kb('parse-original',input as File);
      await put('prefs','kb:'+r.originalVersion,true);
      return {notes:[],...r};
    }
    case 'add':return kb('add',{name:p.name,body:p.body,category:p.category,project:p.project,source:p.source});
    case 'detail':return detail(p.id);
    case 'browse':return browse(p);
    case 'search':return search(p);
    case 'operations':return operations();
    case 'source':return source(p);
    case 'parse-original':return parseFile(input as File,id,ctx.role);
    case 'source/pages':return {text:(await fileInfo(p.version))?.meta.text||''};
    case 'proof':return proof(p);
    case 'export':return exportWord(p);
    case 'volume/build':return (await import('./volume')).buildVolume(p);
    case 'volume/pdf':case 'volume/page':return (await import('./volume')).volumeFile(p,route==='volume/pdf');
    case 'volume/embed':return {rich:p.rich};
    case 'volume/layout':return (await import('./sample')).loadLayout(input as File,ctx.company);
    case 'volume/firm':return (await import('./sample')).firm(p);
    case 'volume/index':return (await import('./sample')).sampleIndex(p);
    case 'volume/sheet':return (await import('./sample')).sampleSheet(p);
    case 'volume/grids':return (await (await import('./sample')).sample(p.token)).grids;
    case 'volume/pagination':return pagination(p);
    case 'business/preview':return layout(p);
    case 'business/reformat':return reformat(p);
    case 'business/audit':{
      const blanks=String(p.data.out||'').match(/[_＿]{2,}|待核实|待补充|\[待填\]/g)||[];
      const issues=blanks.length?['有 '+blanks.length+' 处待填写或核实的内容。']:[];
      const blocks:Fields[]=window.editorBlocks(p.data.rich_out||p.data.out);
      const manual=p.data.layoutChoices?.values||{};
      let count=0,differences=0;
      blocks.forEach((b,i)=>{
        const scope=b.k==='table'?'table':b.k==='p'?'body':'title';
        const style=manual[scope]||{};
        const actual={...b.fmt,align:b.a,font:b.f,pt:b.z&&b.z*.75,multiple:b.l};
        for(const k of Object.keys(style)){
          count++;
          if(String(actual[k]??'')!==String(style[k])){
            differences++;
            if(differences<=12)issues.push('第 '+(i+1)+' 段与已确认的格式设置不一致，请核对。');
          }
        }
      });
      if(!count)issues.push('尚无人工确认的版式要求，请对照招标原件检查。');
      return {count,issues,differences,printedPages:pagination().count};
    }
    case 'auto/plan':case 'smart/plan':return smartPlan(p);
    case 'smart/apply':return applySelection(p);
    case 'smart/refill':return refill(p);
    case 'smart/inspect':return inspect(p);
    case 'suite/arrange':return arrange(p.slots,p.policy);
    case 'auto/write':return automaticDraft(p);
    case 'auto/highlight':{
      const doc=await read({id:p.doc});
      const r:Fields=await runTask({...doc.data,project:doc.project,mode:'招标解析',useAI:true});
      const summary=String(r.text).replace(/\s/g,'');
      return (r.rules||[]).filter((v:Fields)=>v.quote.length>=6&&summary.includes(v.quote.replace(/\s/g,'').slice(0,12)));
    }
    case 'auto/responses':{
      const doc=await read({id:p.doc});
      if(doc.rev!==p.rev)throw Error('正文已更新，请重新打开核对。');
      return {rows:responses(doc.data.tender,doc.data.out,doc.data.bid)};
    }
    case 'business/form':return outline(p,true);
    case 'technical/outline':return outline(p);
    case 'technical/analysis':{
      const r:Fields=await runTask({...p,mode:'招标解析',technical:true});
      const definitions:Record<string,[string,RegExp]>={
        bidMode:['评审方式',/明标|暗标|评审方式/],formatRequirements:['格式要求',/格式|字号|行距|页数|页码|装订/],
        projectOverview:['项目概况',/工程概况|建设规模|建设地点|项目概况/],projectInfo:['项目信息',/项目名称|工期|招标人|截止|服务期/],
        techRequirements:['技术要求',/技术|服务内容|监理大纲/],scoringPoints:['评分细则',/评分|扣分|分值|得分/],
        qualificationReview:['资格审查',/业绩|人员|资质|资格|证书/],discardedBids:['否决风险',/否决|废标|无效/]
      };
      const tasks:Fields={};
      for(const key of p.taskIds||Object.keys(definitions)){
        const [label,pattern]=definitions[key];
        const content=String(r.text).split('\n').filter(line=>pattern.test(line)).join('\n');
        tasks[key]={id:key,status:'success',label,content:content||'未检出对应条款，请核对招标原文。'};
      }
      return {...r,tasks};
    }
    case 'technical/template':{
      const text=(await readValue<{text:string}>('files',p.template.version))?.text||'';
      return {...p.template,chapters:(await outline({tender:text})).chapters};
    }
    case 'business/write':{
      if(p.native===true)return (await import('./nativeActions')).nativeAction('business/assemble',p,id);
      if(p.sampleToken){
        const sample=await (await import('./sample')).sample(p.sampleToken);
        return {text:sample.text,book:p.book};
      }
      const result=await runTask({...p,project:id,mode:'商务标'});
      const tenderLayout=layout(p);
      const fixed=await fixedFlow(p,p.fixedSelection);
      return {...result,tenderLayout,rich:formattedBody(result.text,tenderLayout),fixedFlow:fixed.filter(x=>x.tail)};
    }
    case 'review/local':return runTask({...p,project:id,mode:'标书审核',useAI:false,cfg:{}});
    case 'run':return runTask({...p,project:id});
    case 'chapter/write':return {text:await writeChapter({...p,project:id},p.chapter)};
    case 'review/submit':return (await import('./volume')).submitReview(p);
    default:{
      if(route.startsWith('evidence/'))return evidence(route,p);
      if(route.startsWith('staff/'))return staff(route,id,p);
      if(/^(suite|fixed|template|volume)\//.test(route))return materials(route,p,id,p.company||ctx.company||'');
      if(route.startsWith('technical/')||route==='export/technical-native')return (await import('./technicalTools')).technicalAction(route,p,id);
      return (await import('./nativeActions')).nativeAction(route,p,id);
    }
  }
}
