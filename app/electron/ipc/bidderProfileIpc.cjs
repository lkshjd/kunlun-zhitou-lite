const { ipcMain, dialog, BrowserWindow } = require('electron');
const { registerGuarded } = require('./ipcGuard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createBidderProfileStore } = require('../services/bidderProfileStore.cjs');
const { getBusinessBidUploadsDir } = require('../utils/paths.cjs');
const {
  buildSchemaForPrompt,
  normalizeProfile,
  profileCompletion,
} = require('../services/bidderProfileService.cjs');
const { setBidderProfileOpener } = require('../services/bidderProfileOpener.cjs');

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'];
const DOC_EXTENSIONS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'];

// 项目专属 workspaceStore 缓存，避免每次调用重建
const storeCache = new Map();
function getStore(app, projectId) {
  const key = projectId || '__default__';
  if (!storeCache.has(key)) {
    storeCache.set(key, createBidderProfileStore(app, projectId));
  }
  return storeCache.get(key);
}

// 汇总招标文件解析结果，用于让资料清单随项目自适应。
// 商务标解析结果在 business_bid.json，技术标解析结果在 technical_plan.json，
// 两条链路都要取，否则只做过技术标解析的项目会退化成"列出全部可选材料"。
function collectAnalysisText(store) {
  const parts = [];
  try {
    const state = store.loadBusinessBid() || {};
    parts.push(
      state.fileContent,
      state.projectOverview,
      state.techRequirements,
      state.projectInfo,
      state.qualificationReview,
      state.complianceCheck,
      state.businessScoring,
      state.marginInfo,
    );
    for (const value of Object.values(state.bidAnalysisTasks || {})) {
      parts.push(value?.content);
    }
  } catch { /* 商务标数据缺失时继续取技术标 */ }

  try {
    const plan = store.loadTechnicalPlan ? store.loadTechnicalPlan() : null;
    if (plan && typeof plan === 'object') {
      parts.push(plan.fileContent);
      for (const value of Object.values(plan.bidAnalysisTasks || {})) {
        parts.push(value?.content);
      }
      for (const value of Object.values(plan.techAnalysisTasks || {})) {
        parts.push(value?.content);
      }
    }
  } catch { /* 技术标数据缺失时忽略 */ }

  return parts.filter((part) => typeof part === 'string' && part.trim()).join('\n');
}

function registerBidderProfileIpc(provider) {
  const { app, mainWindow } = provider;
  const collectors = new Map();

  // 未显式传 projectId 时（例如从渲染层入口按钮打开），回退到当前活动项目
  function resolveProjectId(payload) {
    if (payload && Object.hasOwn(payload,'projectId')) {
      const id=payload.projectId;
      if (id && !provider.projectStore.getProject(id)) throw Error('该项目已移除，请重新选择项目。');
      return id || null;
    }
    try {
      return provider.projectStore?.getActiveProjectId?.() || null;
    } catch {
      return null;
    }
  }

  function buildProfilePayload(projectId) {
    const store = getStore(app, projectId);
    const profile = normalizeProfile(store.loadBidderProfile());
    const analysisText = collectAnalysisText(store);
    // schema 只列「必填 + 招标文件真正提到」的项；schemaFull 供"展开全部"用
    const schema = buildSchemaForPrompt({ analysisText, requiredOnly: true });
    const schemaFull = buildSchemaForPrompt({ analysisText, requiredOnly: false });
    return {
      profile,
      schema,
      schemaFull,
      hasAnalysis: Boolean(analysisText.trim()),
      completion: profileCompletion(profile),
      profile_path: store.getBidderProfileFilePath(),
      projectId: projectId || null,
    };
  }

  function openCollector(projectId, options = {}) {
    const { reason = '' } = options;
    const existing=collectors.get(projectId);
    if (existing && !existing.isDestroyed()) {
      // Do not reload the form while someone is still typing.
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return { success: true, reused: true };
    }

    const projectName=projectId ? provider.projectStore.getProject(projectId)?.name : '默认工作区';
    const collectorWindow = new BrowserWindow({
      width: 1020,
      height: 820,
      minWidth: 860,
      minHeight: 620,
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      title: '投标人资料',
      backgroundColor: '#f8fafd',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    collectors.set(projectId,collectorWindow);
    collectorWindow.on('page-title-updated',event=>event.preventDefault());
    collectorWindow.setTitle('投标人资料 · '+projectName);
    collectorWindow.setMenuBarVisibility(false);
    collectorWindow.loadFile(path.join(__dirname, '..', 'bidder', 'collector.html'), {
      query: { projectId: projectId || '' },
    });
    collectorWindow.once('ready-to-show', () => {
      collectorWindow.show();
      if (reason) {
        collectorWindow.webContents.send('bidder-profile:refresh', { reason });
      }
    });
    collectorWindow.on('closed', () => {
      if (collectors.get(projectId)===collectorWindow) collectors.delete(projectId);
    });

    return { success: true, reused: false };
  }

  // 供任务层（解析完成后自动提示）复用同一个窗口
  setBidderProfileOpener((id,options)=>{
    // An archived or unbound workbench document can differ from the native
    // project's last selection. Let the visible page resolve this shortcut.
    if(!id&&options?.reason==='快捷键打开'&&mainWindow&&!mainWindow.isDestroyed()){
      mainWindow.webContents.send('bidder-profile:refresh',{reason:'shortcut'});
      return {success:true};
    }
    return openCollector(id || resolveProjectId(),options);
  });

  registerGuarded('bidder-profile:open', (_event, payload) => {
    return openCollector(resolveProjectId(payload), { reason: payload?.reason || '' });
  });

  registerGuarded('bidder-profile:load', (_event, payload) => {
    return buildProfilePayload(resolveProjectId(payload));
  });

  registerGuarded('bidder-profile:save', (_event, payload) => {
    const projectId=resolveProjectId(payload);
    const store = getStore(app, projectId);
    const profile = normalizeProfile(payload?.profile);
    const saved = store.saveBidderProfile(profile);
    if (saved.success && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bidder-profile:refresh',{projectId,reason:'saved'});
    }
    return {
      success: saved.success,
      message: saved.message,
      profile: saved.profile,
      completion: profileCompletion(saved.profile),
    };
  });

  // 选择证照图片／文件并归档到项目上传目录，返回可用于正文的 asset_url
  registerGuarded('bidder-profile:pick-upload', async (_event, payload) => {
    const projectId = resolveProjectId(payload);
    const key = String(payload?.key || '').trim();
    const label = String(payload?.label || '选择材料');
    if (!key) {
      return { canceled: true, error: '缺少材料标识' };
    }

    const result = await dialog.showOpenDialog({
      title: `选择：${label}`,
      properties: ['openFile'],
      filters: [
        { name: '图片', extensions: IMAGE_EXTENSIONS.map((ext) => ext.replace('.', '')) },
        { name: '文档', extensions: DOC_EXTENSIONS.map((ext) => ext.replace('.', '')) },
        { name: '全部文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths?.length) {
      return { canceled: true };
    }

    const srcPath = result.filePaths[0];
    const ext = path.extname(srcPath).toLowerCase() || '.bin';
    const uploadsDir = getBusinessBidUploadsDir(app);
    const slotDirName = `profile-${(projectId || 'default').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40)}`;
    const batchDir = path.join(uploadsDir, slotDirName);
    fs.mkdirSync(batchDir, { recursive: true });

    // 同一材料重复选择时先清掉旧文件，避免目录里堆积
    try {
      for (const entry of fs.readdirSync(batchDir)) {
        if (entry.startsWith(`${key}-`)) {
          fs.unlinkSync(path.join(batchDir, entry));
        }
      }
    } catch { /* 清理失败不影响新文件写入 */ }

    const fileName = `${key}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}${ext === '.jpeg' ? '.jpg' : ext}`;
    const destPath = path.join(batchDir, fileName);
    fs.copyFileSync(srcPath, destPath);

    const assetUrl = `yibiao-asset://business-bid-uploads/${encodeURIComponent(slotDirName)}/${encodeURIComponent(fileName)}`;
    return {
      canceled: false,
      key,
      asset_url: assetUrl,
      file_name: path.basename(srcPath),
      previewable: IMAGE_EXTENSIONS.includes(ext),
    };
  });

  registerGuarded('bidder-profile:remove-upload', (_event, payload) => {
    const projectId = resolveProjectId(payload);
    const key = String(payload?.key || '').trim();
    if (!key) return { success: false };
    const uploadsDir = getBusinessBidUploadsDir(app);
    const slotDirName = `profile-${(projectId || 'default').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40)}`;
    const batchDir = path.join(uploadsDir, slotDirName);
    try {
      if (fs.existsSync(batchDir)) {
        for (const entry of fs.readdirSync(batchDir)) {
          if (entry.startsWith(`${key}-`)) {
            fs.unlinkSync(path.join(batchDir, entry));
          }
        }
      }
    } catch { /* 忽略删除失败 */ }
    return { success: true };
  });

  registerGuarded('bidder-profile:completion', (_event, payload) => {
    const store = getStore(app, resolveProjectId(payload));
    const profile = normalizeProfile(store.loadBidderProfile());
    return profileCompletion(profile);
  });
}

module.exports = { registerBidderProfileIpc };
