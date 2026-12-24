// The main process owns all paths. A renderer can name a record or an attachment, never a directory.
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {getWorkspaceDir} = require('../utils/paths.cjs');

const hash = data => createHash('sha256').update(data).digest('hex');
const projectKey = id => Number(createHash('sha256').update(id).digest().readBigUInt64BE() >> 12n) || 1;
const positive = n => Number.isSafeInteger(n) && n > 0;
function fileKey(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(key)) throw Error('附件标识无效。');
  return key;
}
async function loadJson(file) {
  try {return JSON.parse(await fs.readFile(file, 'utf8'));}
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    if (error instanceof SyntaxError) throw Error('工作台存储已损坏，未覆盖原文件。');
    throw error;
  }
}
async function atomic(file, text) {
  await fs.mkdir(path.dirname(file), {recursive:true});
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp,text,{flag:'wx',flush:true});
    await fs.rename(tmp,file);
  } finally {await fs.rm(tmp,{force:true});}
}
async function fileDigest(file) {
  const h = createHash('sha256');
  for await (const bytes of createReadStream(file)) h.update(bytes);
  return h.digest('hex');
}

function createWorkbenchStore(app, projects) {
  const base = path.join(getWorkspaceDir(app),'workbench');
  const shared = {dir:base,key:0};
  const directories = () => [shared,...projects.listProjects().map(({id}) => {
    if (!/^[a-z0-9_-]{1,80}$/i.test(id)) throw Error('项目标识无效。');
    return {dir:path.join(path.dirname(base),'projects',id,'workbench'), key:projectKey(id), id};
  })];
  let tail = Promise.resolve(), writes = 0;
  async function execute(op,p={},owner=0) {
    if (['list','read','fileInfo','fileRead','prefRead','migrated','binding'].includes(op)) return dispatch(op,p,owner);
    writes++;
    const next = tail.then(()=>dispatch(op,p,owner));
    tail = next.catch(()=>{}).finally(()=>{writes--;});
    return next;
  }
  const locations = new Map();
  async function catalog(dir) {
    const saved = await loadJson(path.join(dir,'catalog.json'));
    if (!saved) return {schema:1, documents:{}};
    if (saved.schema!==1 || !saved.documents || typeof saved.documents!=='object') throw Error('不支持的工作台目录，未写入。');
    return saved;
  }
  async function publish(dir, index) {
    await atomic(path.join(dir,'catalog.json'),JSON.stringify(index));
  }
  async function locate(id, all) {
    if (!positive(id)) throw Error('文稿编号无效。');
    const cached = locations.get(id);
    if (cached && all.some(x=>x.dir===cached)) return cached;
    for (const {dir} of all) {
      if ((await catalog(dir)).documents[id]) {locations.set(id,dir);return dir;}
    }
  }
  function versionPath(dir,digest) {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw Error('文稿版本索引损坏。');
    return path.join(dir,'documents',digest+'.json');
  }
  async function readVersion(dir,version) {
    const file=versionPath(dir,version.hash);
    const bytes=await fs.readFile(file);
    if (hash(bytes)!==version.hash) throw Error('文稿校验失败，请从历史版本或备份恢复。');
    return JSON.parse(bytes);
  }
  async function read({id,version}) {
    const dir=await locate(id,directories());
    if (!dir) return;
    const doc=(await catalog(dir)).documents[id];
    const [current,...old]=doc.versions;
    const selected=version?doc.versions.find(v=>v.rev===version):current;
    if (!selected) return;
    const row=await readVersion(dir,selected);
    return {...row,history:old.map(v=>({id:v.rev,stamp:v.stamp}))};
  }
  async function save(row,importing) {
    const {id,project,kind,data,rev,name,stamp,created}=row;
    if (!positive(id)||!positive(rev)||!data||typeof data!=='object'||typeof name!=='string'||
        typeof kind!=='string'||!(project===0||positive(project))) throw Error('文稿信息无效。');
    const all=directories(), key=kind==='project'?id:project;
    const scope=all.find(x=>x.key===key);
    if (!scope&&!importing) throw Error('项目已移除，无法保存。');
    // Keep legacy rows of a removed project archived. They must not create a new project.
    const dir=scope?.dir||base;
    const previous=await locate(id,all);
    if (previous && previous!==dir) throw Error('文稿所属项目不一致。');
    const index=await catalog(dir), prior=index.documents[id];
    if (prior && (prior.summary.kind!==kind || prior.summary.project!==project)) throw Error('文稿类型或项目冲突。');
    const versions=prior?.versions||[];
    const current=versions[0]?.rev||0;
    if (!importing && rev!==current+1) throw Error('文档版本已更新，请重新打开。');
    const serialized=JSON.stringify(row), digest=hash(serialized);
    const same=versions.find(v=>v.rev===rev);
    if (same) {
      if (same.hash!==digest) throw Error('旧稿和本地版本冲突，原始数据均已保留。');
      await readVersion(dir,same);
      return;
    }
    if (scope?.id) await archiveFiles(dir,serialized);
    await atomic(versionPath(dir,digest),serialized);
    const version={rev,stamp,hash:digest};
    if (importing) await readVersion(dir,version);
    versions.push(version);
    versions.sort((a,b)=>b.rev-a.rev);
    const {author,dept,mode,step,status,deadline,owner}=data;
    const summary={id,project,kind,rev,name,stamp,created,author,dept,mode,step,status,deadline,owner,written:!!data.out};
    index.documents[id]={versions,summary:current>rev?prior.summary:summary};
    await publish(dir,index);
    locations.set(id,dir);
    return {id,rev,stamp};
  }
  async function list() {
    const data=await Promise.all(directories().map(async ({dir})=>{
      const index=await catalog(dir);
      return Object.values(index.documents).map(({summary})=>{
        locations.set(summary.id,dir);
        return summary;
      });
    }));
    return data.flat();
  }
  async function prefs({key,value,migrating},writing) {
    if (typeof key!=='string'||!key||key.length>4096) throw Error('无效的工作台设置。');
    const match=/^(?:team|staff|verification|pins):(\d+)(?:$|:)/.exec(key);
    const scope=match?directories().find(x=>x.key===Number(match[1])):shared;
    if (!scope&&!migrating) {
      if (!writing) return;
      throw Error('项目已移除。');
    }
    const dir=scope?.dir||base;
    const file=path.join(dir,'preferences',hash(key)+'.json');
    const existing=await loadJson(file);
    if (!writing) return existing?.value;
    if (migrating && existing) return;
    const text=JSON.stringify({key,value});
    if (dir!==base) await archiveFiles(dir,text);
    await atomic(file,text);
    if (migrating && hash(await fs.readFile(file))!==hash(text)) throw Error('资料迁移校验失败。');
  }
  function migrationFile(origin) {
    if (!origin || typeof origin!=='string') throw Error('无效的迁移来源。');
    return path.join(base,'migration',hash(origin)+'.json');
  }
  async function binding({project,expected,entry},write) {
    const scope=directories().find(x=>x.id&&x.key===project);
    if (!scope) throw Error('所属项目不存在。');
    const index=await catalog(scope.dir);
    if (!write) return index.binding;
    if (expected!==(index.binding?.version||0)) throw Error('主稿绑定已变更，请刷新后重试。');
    const current=index.documents[entry?.docId]?.summary;
    if (!current || current.project!==project || current.kind!=='doc' || current.mode!=='技术方案') throw Error('仅可绑定本项目的技术稿。');
    if (entry.docRev!==current.rev) throw Error('技术稿版本已更新，请重新核对。');
    if (![entry.nativeRevision,entry.tenderRevision].every(n=>Number.isSafeInteger(n)&&n>=0)
        || !/^[a-f0-9]{64}$/.test(entry.digest) || !Array.isArray(entry.sections)) throw Error('主稿修订信息无效。');
    index.binding={...entry,version:expected+1};
    await publish(scope.dir,index);
    return index.binding;
  }
  async function dispatch(op,p,owner) {
    switch(op) {
      case 'binding': return binding(p,false);
      case 'bind': return binding(p,true);
      case 'list': return list();
      case 'read': return read(p);
      case 'save': return save(p.row,false);
      case 'importRow': return save(p.row,true);
      case 'prefRead': return prefs(p,false);
      case 'prefSave': return prefs(p,true);
      case 'migrated': return !!(await loadJson(migrationFile(p.origin)));
      case 'finishMigration': return atomic(migrationFile(p.origin), JSON.stringify({origin:p.origin,counts:p.counts,date:new Date().toISOString()}));
      default: return files.execute(op,p,owner);
    }
  }
  const files=createAttachmentStore(base,directories);
  const archiveFiles=files.archive;
  return {execute,busy:()=>writes>0,attachment:files.attachment,release:files.release};
}

function createAttachmentStore(base,directories) {
  const pending=new Map(), readers=new Map(), limit=2*1024*1024;
  const folder=(dir,key)=>path.join(dir,'attachments',fileKey(key));
  const safeName=name=>typeof name==='string'&&name.length>0&&name.length<=255&&
    !/[<>:"/\\|?*\u0000-\u001f]|[. ]$/.test(name)&&!/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
  async function find(key) {
    // Shared originals are the common case. Do not rescan projects for every chunk.
    function* roots(){
      yield base;
      for(const row of directories())if(row.dir!==base)yield row.dir;
    }
    for (const dir of roots()) {
      const root=folder(dir,key);
      const info=await loadJson(path.join(root,'meta.json'));
      if (info) {
        if (!safeName(info.name)||info.key!==key) throw Error('附件记录损坏。');
        return {info,root,file:path.join(root,'original',info.name)};
      }
    }
  }
  async function attachment(key) {
    const result=await find(key);
    if (!result || await fileDigest(result.file)!==result.info.digest) throw Error('未找到完整附件，请重新导入。');
    return result.file;
  }
  async function archive(dir,text) {
    // Also finds references in serialized rich text, versioned proof pages and sample layouts.
    const keys=new Set(text.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi));
    for (const key of keys) {
      const root=folder(dir,key);
      if (await exists(path.join(root,'meta.json'))) continue;
      const src=folder(base,key);
      if (!await exists(path.join(src,'meta.json'))) continue; // chapter/row UUID, not an attachment
      const info=await loadJson(path.join(src,'meta.json'));
      if (!safeName(info.name)||info.key!==key) throw Error('附件记录损坏。');
      const original=path.join(src,'original',info.name);
      const target=path.join(root,'original',info.name);
      await fs.mkdir(path.dirname(target),{recursive:true});
      // Immutable files. A project backup remains readable without the shared directory.
      try {await fs.link(original,target);}
      catch(error) {
        if (error.code==='EEXIST') {
          if (await fileDigest(target)!==info.digest) throw Error('项目已有同名但内容不同的附件。');
        } else if (['EXDEV','ENOTSUP','EPERM','ENOSYS','EMLINK'].includes(error.code)) {
          await fs.copyFile(original,target,fs.constants.COPYFILE_EXCL);
        } else throw error;
      }
      await atomic(path.join(root,'meta.json'),JSON.stringify(info));
    }
  }
  async function exists(name) {
    try {await fs.access(name);return true;} catch(e) {if (e.code==='ENOENT') return false;throw e;}
  }
  async function begin({key,name,type,size,modified,meta},owner) {
    fileKey(key);
    if (!safeName(name)||!Number.isSafeInteger(size)||size<0||size>2**33) throw Error('附件名称或大小无效。');
    const token=randomUUID(), root=path.join(base,'incoming',token), file=path.join(root,'original',name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,Buffer.alloc(0),{flag:'wx'});
    const {review,importToken,...persisted}=meta||{};
    pending.set(token,{owner,root,file,info:{key,name,size,modified,type,meta:persisted},offset:0,digest:createHash('sha256')});
    return token;
  }
  async function abort(token) {
    const entry=pending.get(token);
    if (!entry) return;
    pending.delete(token);
    await fs.rm(entry.root,{recursive:true,force:true});
  }
  async function release(owner) {
    for (const [token,entry] of pending) if (entry.owner===owner) await abort(token);
    for (const [token,entry] of readers) if (entry.owner===owner) readers.delete(token);
  }
  async function execute(op,p,owner) {
    if (op==='fileBegin') return begin(p,owner);
    if (op==='fileInfo') {
      const file=await find(p.key);
      if (!file) return;
      const stat=await fs.stat(file.file,{bigint:true});
      if (stat.size!==BigInt(file.info.size)) throw Error('附件不完整，请从备份恢复。');
      const stamp=[stat.ino,stat.mtimeNs,stat.ctimeNs,stat.size].join('.');
      return {...file.info,stamp};
    }
    if (op==='fileRead') {
      const token=p.reader&&fileKey(p.reader);
      let r=token&&readers.get(token);
      if (!r) {
        const result=await find(p.key);
        if (!result || token&&p.offset!==0 || !Number.isSafeInteger(p.offset)||p.offset<0||p.offset>=result.info.size)
          throw Error('附件或读取位置无效。');
        if ((await fs.stat(result.file)).size!==result.info.size || (p.digest&&p.digest!==result.info.digest))
          throw Error('附件不完整，请从备份恢复。');
        if (!token&&await fileDigest(result.file)!==result.info.digest) throw Error('附件校验失败。');
        r={...result,owner,offset:p.offset,digest:createHash('sha256')};
      }
      if (r.owner!==owner||r.info.key!==p.key||r.offset!==p.offset) throw Error('附件读取顺序错误。');
      if (token) readers.delete(token);
      const handle=await fs.open(r.file,'r');
      try {
        const length=Math.min(limit,r.info.size-p.offset);
        const part=Buffer.alloc(length);
        const {bytesRead}=await handle.read(part,0,length,p.offset);
        if (length!==bytesRead) throw Error('附件不完整，请从备份恢复。');
        if (token) {
          r.digest.update(part);r.offset+=bytesRead;
          if (r.offset===r.info.size) {
            if (r.digest.digest('hex')!==r.info.digest) throw Error('附件校验失败，请从备份恢复。');
          } else readers.set(token,r);
        }
        return new Uint8Array(part.buffer,part.byteOffset,bytesRead);
      } finally {await handle.close();}
    }
    const entry=pending.get(p.token);
    if (!entry||entry.owner!==owner) throw Error('附件上传已失效，请重试。');
    if (op==='fileAbort') return abort(p.token);
    const {info,root,file,digest}=entry;
    if (op==='fileChunk') {
      if (p.offset!==entry.offset) throw Error('附件写入位置错误。');
      if (!(p.bytes instanceof Uint8Array)||!p.bytes.length||p.bytes.length>limit||entry.offset+p.bytes.length>info.size) throw Error('附件分块大小错误。');
      await fs.appendFile(file,p.bytes);
      digest.update(p.bytes);entry.offset+=p.bytes.length;
      return entry.offset;
    }
    if (op!=='fileFinish') throw Error('未知的附件操作。');
    if (entry.offset!==info.size) throw Error('附件尚未写入完整。');
    info.digest=digest.digest('hex');
    if (await fileDigest(file)!==info.digest) throw Error('附件写入校验失败。');
    const existing=await find(info.key);
    if (existing) {
      await abort(p.token);
      if (existing.info.digest!==info.digest||existing.info.name!==info.name||
          await fileDigest(existing.file)!==info.digest) throw Error('附件版本冲突，请保留原件并核实。');
      return;
    }
    await atomic(path.join(root,'meta.json'),JSON.stringify(info));
    const destination=folder(base,info.key);
    await fs.mkdir(path.dirname(destination),{recursive:true});
    await fs.rename(root,destination);
    pending.delete(p.token);
  }
  return {execute,attachment,archive,release};
}

module.exports = {createWorkbenchStore};
