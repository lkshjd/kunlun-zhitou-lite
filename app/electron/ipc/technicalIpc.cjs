const fs = require('node:fs/promises');
const path = require('node:path');
const {dialog} = require('electron');
const {registerGuarded} = require('./ipcGuard.cjs');
const {createChapterStore} = require('../services/technical/chapterStore.cjs');
const {getGeneratedImagesDir} = require('../utils/paths.cjs');

async function illustration(services,prompt,signal) {
  if (!prompt?.trim()) throw new Error('请输入配图要求');
  const image = await require('../services/ai/imageClient.cjs').generateImageWithConfig(services.app, services.configStore.load(), {title:'技术标配图',prompt,signal});
  signal.throwIfAborted();
  if (!image.success || !/^image\/(?:png|jpeg|webp)$/i.test(image.mime_type) ||
    path.dirname(image.file_path)!==getGeneratedImagesDir(services.app)) throw new Error('模型未返回有效的配图');
  const bytes = await fs.readFile(image.file_path,{signal});
  return {image:`data:${image.mime_type};base64,${bytes.toString('base64')}`};
}

function registerTechnicalIpc(services,studio,tasks, { runTechnical = require('../services/technical/codexTechnicalRunner.cjs').runTechnical } = {}) {
  const store = createChapterStore(studio);
  const senderTasks = new WeakMap();
  registerGuarded('technical:read',(_,project,id,revision)=>store.read(project,id,revision));
  registerGuarded('technical:create',(_,chapter,text,stylePreset)=>require('../services/technical/wordExport.cjs').createChapter({
    title:chapter.title,level:chapter.level,text,stylePreset,
  }));
  registerGuarded('technical:restyle',(_,buffer,stylePreset)=>
    require('../services/technical/wordExport.cjs').styleChapter(Buffer.from(buffer),stylePreset));
  registerGuarded('technical:save',(_,id,data,revision,edits)=>store.save(id,data,revision,edits));
  registerGuarded('technical:undo', (_,id,revision) => store.undo(id,revision));
  registerGuarded('technical:export',async (_,id,revision)=>{
    const {buffer,issues} = await store.build(id,revision);
    if (issues.some(i=>i.code==='blind')) return {issues};
    const {canceled,filePath} = await dialog.showSaveDialog({defaultPath:'技术标.docx',filters:[{name:'Word',extensions:['docx']}]});
    if (canceled || !filePath) return {issues};
    store.check(id,revision);
    await fs.writeFile(filePath,buffer);
    return {path:filePath,issues};
  });
  registerGuarded('technical:cancel',({sender},id)=>{
    const job=tasks.get(id);
    if (job?.sender!==sender || job.controller.signal.aborted) return false;
    job.controller.abort();
    return true;
  });
  registerGuarded('technical:steer', ({sender}, id, message) => {
    const task = tasks.get(id);
    if (task?.sender !== sender || task.controller.signal.aborted) return false;
    return task.steerer?.steer(message) ?? false;
  });
  registerGuarded('technical:run',async ({sender},id,input,revision)=>{
    if (tasks.has(id)) throw new Error('本项目正在运行技术标任务');
    const {tender,technical,business: businessResult,revisions} = store.check(id,revision);
    revision = revisions;
    const chat = input.action === 'chat';
    const undoSnapshot = chat ? store.snapshot(id,revision) : undefined;
    const controller = new AbortController();
    const signal = controller.signal;
    const local = ['image', 'search'].includes(input.action) || (input.action === 'generate' &&
      input.chapter?.mode === 'reference' && input.chapter.strength === 'exact');
    const steerer = local ? undefined : require('../services/codex/codexRunner.cjs').createCodexSteerer();
    tasks.set(id,{sender,controller,steerer});
    let owner = senderTasks.get(sender);
    if (!owner) {
      const controllers = new Set();
      const stop = () => { for (const controller of controllers) controller.abort(); };
      owner = {controllers,stop};
      senderTasks.set(sender,owner);
      sender.once('destroyed',stop);
    }
    owner.controllers.add(controller);
    try {
      const result = input.action==='image' ? await illustration(services,input.prompt,signal) :
        await runTechnical({input,tender:tender.text,signal,steerer,
          projectDir:studio.directory(id), index:services.docIndexService,config:services.configStore.load(), technical,
          ...(chat ? { readChapter: chapterId => store.read(id,chapterId,revision),
            blindKeywords: [businessResult?.companyName, ...(businessResult?.people ?? []).map(person=>person.name)]
              .filter(word=>typeof word === 'string' && word.trim()) } : {}),
          onProgress:(message,activity)=>{
            if (!sender.isDestroyed()) sender.send('technical:progress',{projectId:id,message,...(activity && {activity})});
          },
        });
      signal.throwIfAborted();
      const current = store.check(id,revision);
      if (chat) {
        const changed = result.outlineChanged || result.clausesChanged || result.edits.length > 0;
        const state = changed ? await store.save(id, { ...technical, chapters:result.chapters,
          clauses:result.clauses, analysis:result.analysis,
          ...(technical?.stale && result.clauses.length ? {stale:false} : {}),
        }, revision, result.edits, { undoSnapshot, signal }) : current;
        return { ...result, state, canUndo: store.canUndo(id,state.revisions) };
      }
      return result;
    } catch (error) {
      if (signal.aborted) throw new Error('已停止技术标任务');
      if (error.name?.startsWith('AI_')) throw new Error('模型请求或输出校验失败，请检查模型设置与输入长度');
      throw error;
    } finally {
      steerer?.close();
      tasks.delete(id);
      owner.controllers.delete(controller);
      if (!owner.controllers.size) {
        sender.removeListener('destroyed',owner.stop);
        senderTasks.delete(sender);
      }
    }
  });
}
module.exports = {registerTechnicalIpc};
