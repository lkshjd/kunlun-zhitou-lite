import type {BusinessInput} from '../types/studio';
import {projectUUID,type Fields} from './records';
import {readValue,reviewHandle,reportKey,store} from './storage';

export function requireProject(key:number){
  const id=projectUUID(Number(key));
  if(!id)throw Error('请先选择并保存所属项目。');
  return id;
}
export async function assemblySource(key:number,tender:string){
  const uuid=requireProject(key);
  const state=await window.yibiao!.bidStudio.load(uuid);
  if(!tender?.trim()||state.tender.text!==tender)throw Error('当前文稿与项目招标依据不一致，请先到项目管理核对并保存招标依据。');
  return state;
}
export async function assemble(key:number,input:BusinessInput){
  const state=await assemblySource(key,input.tender);
  const projectId=requireProject(key);
  if(input.projectId&&input.projectId!==projectId)throw Error('装配项目已变更。');
  return window.yibiao!.business.run({...input,projectId,tender:state.tender.text});
}

async function exportReview(p:Fields){
  if(!['pdf','docx'].includes(p.format))throw Error('请选择 Word 或 PDF 格式。');
  const {bid,tender,run}=p.source||{};
  if(!bid||!tender||!run||await readValue('prefs',await reportKey(bid,tender))!==run)
    throw Error('审核记录已变化，请打开最近的原件审核结果或重新审核。');
  const [bidId,tenderId]=await Promise.all([reviewHandle(bid,'bid'),reviewHandle(tender,'tender')]);
  if(!bidId||!tenderId)throw Error('请重新载入审核原件。');
  const snapshot=await store<{digest:string}>('reviewSnapshot',{bidId,tenderId,checkOnly:true});
  if(snapshot.digest!==p.source.digest)throw Error('原件复核报告已变化，请重新审核。');
  return window.yibiao!.export.exportReviewReport({bidId,tenderIds:[tenderId],format:p.format,decisions:p.decisions});
}

export async function nativeAction(route:string,p:Fields,project:number){
  const api=window.yibiao!,business=api.business;
  const id=()=>requireProject(project);
  switch(route){
    case 'business/templates/choose':return business.chooseTemplates(id());
    case 'business/templates/restore':return business.restoreTemplates(id());
    case 'business/fields/load':return business.loadFieldTemplates(p.companyId);
    case 'business/fields/save':return business.saveFieldTemplates(p.companyId,p.items,p.revision);
    case 'business/fields/extract':return business.extractFieldTemplates(p.companyId);
    case 'business/supplement/choose':return business.chooseSupplementDir();
    case 'business/format/choose':return business.chooseFormatDocx();
    case 'business/assemble':return assemble(project,p.input||p);
    case 'business/cancel':return business.cancel(id());
    case 'business/steer':return business.steer(id(),p.message);
    case 'business/folder':return business.openFolder(id());
    case 'export/presets':return api.export.listPresets();
    case 'export/preset/save':return api.export.savePreset(p.preset);
    case 'export/preset/delete':return api.export.deletePreset(p.id);
    case 'export/review-report':return exportReview(p);
    case 'registry/save':return api.registry.save(p.companyId,p.kind,p.rows,p.revision);
    case 'registry/import':return api.registry.importFile(p.companyId,p.kind);
    case 'review/rules':return api.review.listRules();
    case 'review/rule/save':return api.review.saveRule(p.rule);
    case 'review/rule/delete':return api.review.deleteRule(p.id);
    default:throw Error('未识别的工作台操作 '+route);
  }
}
