const { contextBridge, ipcRenderer, webUtils } = require('electron');

const bridge = {
  appName: '昆仑智投',
  platform: process.platform,
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  getLatestVersion: () => ipcRenderer.invoke('app:get-latest-version'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  checkUpdate: () => ipcRenderer.invoke('app:check-update'),
  startUpdate: () => ipcRenderer.invoke('app:start-update'),
  quitAndInstall: () => ipcRenderer.invoke('app:quit-and-install'),
  onUpdateProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app:update-progress', listener);
    return () => ipcRenderer.removeListener('app:update-progress', listener);
  },
  onUpdateDownloaded: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app:update-downloaded', listener);
    return () => ipcRenderer.removeListener('app:update-downloaded', listener);
  },
  onUpdateError: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app:update-error', listener);
    return () => ipcRenderer.removeListener('app:update-error', listener);
  },
  workbench: {
    store: (op,payload) => ipcRenderer.invoke('workbench:store',op,payload),
  },
  docIndex: {
    health: () => ipcRenderer.invoke('doc-index:health'),
    search: (options) => ipcRenderer.invoke('doc-index:search', options),
    info: (id) => ipcRenderer.invoke('doc-index:info', id),
    sheet: (id, first, last) => ipcRenderer.invoke('doc-index:sheet', id, first, last),
    render: (id, page) => ipcRenderer.invoke('doc-index:render', id, page),
    virtualTree: (options) => ipcRenderer.invoke('doc-index:virtualTree', options),
  },
  registry: {
    list: () => ipcRenderer.invoke('registry:list'),
    create: (name) => ipcRenderer.invoke('registry:create', name),
    load: (companyId) => ipcRenderer.invoke('registry:load', companyId),
    importFile: (companyId, kind) => ipcRenderer.invoke('registry:importFile', companyId, kind),
    save: (companyId, kind, rows, revision) => ipcRenderer.invoke('registry:save', companyId, kind, rows, revision),
  },
  review: {
    listRules: () => ipcRenderer.invoke('review:listRules'),
    saveRule: (rule) => ipcRenderer.invoke('review:saveRule', rule),
    deleteRule: (id) => ipcRenderer.invoke('review:deleteRule', id),
    autoEvaluate: (payload) => ipcRenderer.invoke('review:auto-evaluate', payload),
  },
  bidStudio: {
    importTender: (id, droppedFile) => {
      if (droppedFile !== undefined) {
        return ipcRenderer.invoke('studio:importTender', id, webUtils.getPathForFile(droppedFile));
      }
      return ipcRenderer.invoke('studio:importTender', id);
    },
    runningStatus: () => ipcRenderer.invoke('studio:runningStatus'),
    load: id => ipcRenderer.invoke('studio:load', id),
    save: (id, patch, revision) => ipcRenderer.invoke('studio:save', id, patch, revision),
  },
  history: {
    list: () => ipcRenderer.invoke('history:list'),
    read: (id,kind) => ipcRenderer.invoke('history:read',id,kind),
  },
  technical: {
    read: (project,id,revision) => ipcRenderer.invoke('technical:read',project,id,revision),
    create: (chapter,text,stylePreset) => ipcRenderer.invoke('technical:create',chapter,text,stylePreset),
    restyle: (bytes,stylePreset) => ipcRenderer.invoke('technical:restyle',bytes,stylePreset),
    save: (id,data,revision,edits) => ipcRenderer.invoke('technical:save',id,data,revision,edits),
    export: (id,revision) => ipcRenderer.invoke('technical:export',id,revision),
    run: (id,input,revision) => ipcRenderer.invoke('technical:run',id,input,revision),
    undo: (id,revision) => ipcRenderer.invoke('technical:undo',id,revision),
    cancel: id => ipcRenderer.invoke('technical:cancel',id),
    steer: (id, message) => ipcRenderer.invoke('technical:steer', id, message),
    onProgress: callback => {
      const listener = (_, state) => callback(state);
      ipcRenderer.on('technical:progress', listener);
      return () => ipcRenderer.removeListener('technical:progress', listener);
    },
  },
  business: {
    loadFieldTemplates: id => ipcRenderer.invoke('business:loadFieldTemplates', id),
    saveFieldTemplates: (id, items, revision) => ipcRenderer.invoke('business:saveFieldTemplates', id, items, revision),
    extractFieldTemplates: id => ipcRenderer.invoke('business:extractFieldTemplates', id),
    cancel: id => ipcRenderer.invoke('business:cancel', id),
    steer: (id, message) => ipcRenderer.invoke('business:steer', id, message),
    chooseTemplates: id => ipcRenderer.invoke('business:chooseTemplates', id),
    chooseSupplementDir: () => ipcRenderer.invoke('business:chooseSupplementDir'),
    chooseFormatDocx: () => ipcRenderer.invoke('business:chooseFormatDocx'),
    restoreTemplates: id => ipcRenderer.invoke('business:restoreTemplates', id),
    run: input => ipcRenderer.invoke('business:run', input),
    openFolder: id => ipcRenderer.invoke('business:openFolder', id),
    onProgress: callback => {
      const listener = (_, state) => callback(state);
      ipcRenderer.on('business:progress', listener);
      return () => ipcRenderer.removeListener('business:progress', listener);
    },
  },
  config: {
    load: () => ipcRenderer.invoke('config:load'),
    save: (config) => ipcRenderer.invoke('config:save', config),
    listModels: (config) => ipcRenderer.invoke('config:list-models', config),
    openConfigFolder: () => ipcRenderer.invoke('config:open-config-folder'),
  },
  ai: {
    testImageModel: (config) => ipcRenderer.invoke('ai:test-image-model', config),
  },
  file: {
    importDocument: (callback, role, useAgent, multiple, droppedFiles) => {
      if (droppedFiles !== undefined && useAgent === true) {
        const paths = droppedFiles.map(file => webUtils.getPathForFile(file));
        return ipcRenderer.invoke('file:import-document', undefined, role, true, multiple, paths);
      }
      if(typeof callback!=='function') return ipcRenderer.invoke('file:import-document', undefined, role, useAgent, ...(multiple ? [multiple] : []));
      const id=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
      const listener=(_event,source,state)=>{if(source===id)callback(state);};
      ipcRenderer.on('file:bid-import-progress',listener);
      return ipcRenderer.invoke('file:import-document',id,role,useAgent,...(multiple ? [multiple] : [])).finally(()=>ipcRenderer.removeListener('file:bid-import-progress',listener));
    },
    rankReviewPages: (id, pages, queries) => ipcRenderer.invoke('file:rank-review-pages', id, pages, queries),
    cancelRankReviewPages: id => ipcRenderer.invoke('file:cancel-rank-review-pages', id),
    runReviewAgent: (id, payload, callback) => {
      const listener = (_event, source, state) => { if (source === id) callback?.(state); };
      ipcRenderer.on('file:review-agent-progress', listener);
      return ipcRenderer.invoke('file:run-review-agent', id, payload)
        .finally(() => ipcRenderer.removeListener('file:review-agent-progress', listener));
    },
    stopReviewAgent: id => ipcRenderer.invoke('file:stop-review-agent', id),
    steerReviewAgent: (id, message) => ipcRenderer.invoke('file:steer-review-agent', id, message),
    previewReviewDocument: (reviewId, role, page) => ipcRenderer.invoke('file:preview-review-document', reviewId, role, page),
    openReviewDocument: (reviewId, role) => ipcRenderer.invoke('file:open-review-document', reviewId, role),
    previewReviewEvidence: token => ipcRenderer.invoke('file:preview-review-evidence', token),
    retryReviewPdfPage: (reviewId, page, callback) => {
      const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      const listener = (_event, requestId, state) => { if (requestId === id) callback?.(state); };
      ipcRenderer.on('file:bid-import-progress', listener);
      return ipcRenderer.invoke('file:retry-review-pdf-page', reviewId, page, id)
        .finally(() => ipcRenderer.removeListener('file:bid-import-progress', listener));
    },
  },
  export: {
    listPresets: () => ipcRenderer.invoke('export:listPresets'),
    savePreset: preset => ipcRenderer.invoke('export:savePreset', preset),
    deletePreset: id => ipcRenderer.invoke('export:deletePreset', id),
    exportReviewReport: (payload) => ipcRenderer.invoke('export:review-report', payload),
  },
  bidderProfile: {
    open: (payload) => ipcRenderer.invoke('bidder-profile:open', payload || {}),
    load: (payload) => ipcRenderer.invoke('bidder-profile:load', payload || {}),
    save: (payload) => ipcRenderer.invoke('bidder-profile:save', payload || {}),
    pickUpload: (payload) => ipcRenderer.invoke('bidder-profile:pick-upload', payload || {}),
    removeUpload: (payload) => ipcRenderer.invoke('bidder-profile:remove-upload', payload || {}),
    completion: (payload) => ipcRenderer.invoke('bidder-profile:completion', payload || {}),
    onRefresh: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('bidder-profile:refresh', listener);
      return () => ipcRenderer.removeListener('bidder-profile:refresh', listener);
    },
  },
  project: {
    create: (data) => ipcRenderer.invoke('project:create', data),
    list: () => ipcRenderer.invoke('project:list'),
    get: (projectId) => ipcRenderer.invoke('project:get', projectId),
    getActiveId: () => ipcRenderer.invoke('project:get-active'),
    setActive: (projectId) => ipcRenderer.invoke('project:set-active', projectId),
    update: (projectId, updates) => ipcRenderer.invoke('project:update', projectId, updates),
    remove: (projectId) => ipcRenderer.invoke('project:delete', projectId),
    migrateLegacy: () => ipcRenderer.invoke('project:migrate-legacy'),

  },
};

contextBridge.exposeInMainWorld('yibiao', bridge);
contextBridge.exposeInMainWorld('yibiaoBridge', bridge);  // 别名：避免渲染层 const yibiao 与 contextBridge 冲突

contextBridge.exposeInMainWorld('yibiaoClient', {
  appName: bridge.appName,
  platform: bridge.platform,
});
