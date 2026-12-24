const {registerGuarded} = require('./ipcGuard.cjs');
const {createWorkbenchStore} = require('../services/workbenchStore.cjs');

// A packaged (file://) window has no Vite proxy. Mirror only its five local 8766 routes.
// The renderer cannot supply a destination, path, headers, credentials or redirect policy.
const knowledgeRoutes=new Set(['resources','add','detail','parse-original','source']);
async function knowledge({route,data,filename}) {
  if (!knowledgeRoutes.has(route)) throw Error('未知的知识库操作。');
  const origin='http://127.0.0.1:8766';
  const headers={Origin:origin,'X-Kunlun':'1'};
  let body;
  if (route==='parse-original') {
    if (!(data instanceof Uint8Array)||typeof filename!=='string'||!filename.trim()) throw Error('知识库文件无效。');
    headers['X-Filename']=encodeURIComponent(filename);
    body=data;
  } else {
    headers['Content-Type']='application/json';
    body=JSON.stringify(data);
  }
  const response=await fetch(origin+'/api/'+route,{method:'POST',headers,body,redirect:'error',
    signal:AbortSignal.timeout(route==='resources'?10000:120000)});
  return {status:response.status,type:response.headers.get('Content-Type')||'application/octet-stream',
    body:new Uint8Array(await response.arrayBuffer())};
}

// IPC progress can still be queued when invoke() resolves. Reconcile with the
// exact same persisted, validated findings that the original report exporter reads.
async function reviewSnapshot(services,{bidId,tenderId,checkOnly}) {
  const {resolveReviewReportSource}=require('../services/reviewAgentService.cjs');
  const {parseFinding}=require('../services/reviewFindings.cjs');
  const fs=require('node:fs/promises'),path=require('node:path');
  const {createHash}=require('node:crypto');
  const {folder}=await resolveReviewReportSource(services.app,services.fileService,bidId,undefined,[tenderId]);
  const read=name=>fs.readFile(path.join(folder,name),'utf8').catch(error=>{
    if (error.code==='ENOENT') return '';
    throw error;
  });
  const [text,score]=await Promise.all([read('findings.jsonl'),read('score.json')]);
  const digest=createHash('sha256').update(text).update('\0').update(score).digest('hex');
  if (checkOnly) return {digest};
  const latest=new Map();
  let invalid=0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed=parseFinding(line);
    if (!parsed) {invalid++;continue;}
    const {image_path,...finding}=parsed;
    latest.set(parsed.req_id,finding);
  }
  return {digest,findings:[...latest.values()],invalid};
}

function registerWorkbenchIpc(services) {
  let storage;
  const owners=new WeakSet();
  const migrating=new Set();
  services.isDraftBusy=()=>migrating.size>0||storage?.busy();
  registerGuarded('workbench:store',async ({sender,senderFrame},op,p={})=>{
    if (sender.isDestroyed()||services.mainWindow.isDestroyed()) return;
    if (sender!==services.mainWindow.webContents || senderFrame!==sender.mainFrame) throw Error('仅可从本机工作台访问文稿。');
    if (op==='reviewSnapshot') return reviewSnapshot(services,p);
    if (op==='knowledge') {
      if (!senderFrame.url.startsWith('file:')) throw Error('仅打包的桌面应用可用此入口。');
      return knowledge(p);
    }
    storage??=createWorkbenchStore(services.app,services.projectStore);
    if (!owners.has(sender)) {
      const release=()=>{
        migrating.delete(sender);
        void storage.release(sender).catch(e=>console.warn('临时附件清理失败',e.message));
      };
      owners.add(sender);
      sender.once('destroyed',release);
      sender.on('render-process-gone',release);
      sender.on('did-start-navigation',(event,_url,inPlace,mainFrame)=>{
        if ((event.isMainFrame??mainFrame)&&!(event.isSameDocument??inPlace)) release();
      });
    }
    if (op==='migrationStart') { migrating.add(sender);return; }
    if (op==='migrationEnd') { migrating.delete(sender);return; }
    if (op==='fileReview'||op==='fileTender') {
      const file=await storage.attachment(p.key);
      if (!/\.(docx|pdf)$/i.test(file)) throw Error('请选择 Word 或 PDF 原件。');
      if (op==='fileTender') return services.importStoredTender({sender},p.id,file);
      if (!['bid','tender'].includes(p.role)) throw Error('请指定原件用途。');
      return services.fileService.importDocument(undefined,p.role,true,false,[file]);
    }
    return storage.execute(op,p,sender);
  });
}
module.exports={registerWorkbenchIpc};
