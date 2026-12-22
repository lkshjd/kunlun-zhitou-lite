const path = require('node:path');
const fs = require('node:fs');

function getUserDataPath(app) {
  return app.getPath('userData');
}

function getConfigFilePath(app) {
  return path.join(getUserDataPath(app), 'user_config.json');
}

function getWorkspaceDir(app) {
  // 把 workspace 目录放在 userData 同级的独立目录下，
  // 避免 Chromium 的 Local Storage / Cache 等频繁临时文件操作
  // 触发杀软扫描，导致 workspace 下的 JSON 文件写入被 EPERM 拦截。
  const appData = app.getPath('appData');
  const newDir = path.join(appData, 'yibiao-workspace');
  // 一次性数据迁移：如果新目录不存在但旧目录有数据，自动迁移
  const oldDir = path.join(getUserDataPath(app), 'workspace');
  if (!fs.existsSync(newDir) && fs.existsSync(oldDir)) {
    try {
      fs.mkdirSync(newDir, { recursive: true });
      for (const entry of fs.readdirSync(oldDir)) {
        const src = path.join(oldDir, entry);
        const dst = path.join(newDir, entry);
        const stat = fs.statSync(src);
        if (stat.isFile()) {
          fs.copyFileSync(src, dst);
        } else if (stat.isDirectory()) {
          copyDirSync(src, dst);
        }
      }
    } catch {
      // 迁移失败不阻断启动，后续会创建新目录
    }
  }
  if (!fs.existsSync(newDir)) {
    fs.mkdirSync(newDir, { recursive: true });
  }
  return newDir;
}

function copyDirSync(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src)) {
    const s = path.join(src, entry);
    const d = path.join(dst, entry);
    const stat = fs.statSync(s);
    if (stat.isFile()) {
      fs.copyFileSync(s, d);
    } else if (stat.isDirectory()) {
      copyDirSync(s, d);
    }
  }
}

function getBusinessBidFilePath(app) {
  return path.join(getWorkspaceDir(app), 'business_bid.json');
}

function getTechnicalPlanFilePath(app) {
  return path.join(getWorkspaceDir(app), 'technical_plan.json');
}

function getDuplicateCheckFilePath(app) {
  return path.join(getWorkspaceDir(app), 'duplicate_check.json');
}

function getRejectionCheckFilePath(app) {
  return path.join(getWorkspaceDir(app), 'rejection_check.json');
}

function getDuplicateCheckDir(app) {
  return path.join(getWorkspaceDir(app), 'duplicate-check');
}

function getGeneratedImagesDir(app) {
  return path.join(getWorkspaceDir(app), 'generated-images');
}

function getImportedImagesDir(app) {
  return path.join(getWorkspaceDir(app), 'imported-images');
}

function getBusinessBidUploadsDir(app) {
  return path.join(getWorkspaceDir(app), 'business-bid-uploads');
}

function getKnowledgeBaseDir(app) {
  return path.join(getWorkspaceDir(app), 'knowledge-base');
}

function getAiLogsDir(app) {
  return path.join(getUserDataPath(app), 'logs', 'ai');
}

// 投标人资料（主体信息 / 报价 / 证照），技术标与商务标共用
function getBidderProfileFilePath(app) {
  return path.join(getWorkspaceDir(app), 'bidder_profile.json');
}

// ===== 项目维度路径函数 =====
// 每个项目有独立的数据目录：yibiao-workspace/projects/<projectId>/

function getProjectsDir(app) {
  const dir = path.join(getWorkspaceDir(app), 'projects');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getProjectDir(app, projectId) {
  if (!projectId) {
    throw new Error('projectId 不能为空');
  }
  const dir = path.join(getProjectsDir(app), projectId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getProjectTechnicalPlanFilePath(app, projectId) {
  return path.join(getProjectDir(app, projectId), 'technical_plan.json');
}

function getProjectBusinessBidFilePath(app, projectId) {
  return path.join(getProjectDir(app, projectId), 'business_bid.json');
}

function getProjectDuplicateCheckFilePath(app, projectId) {
  return path.join(getProjectDir(app, projectId), 'duplicate_check.json');
}

function getProjectRejectionCheckFilePath(app, projectId) {
  return path.join(getProjectDir(app, projectId), 'rejection_check.json');
}

function getProjectGeneratedImagesDir(app, projectId) {
  const dir = path.join(getProjectDir(app, projectId), 'generated-images');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getProjectImportedImagesDir(app, projectId) {
  const dir = path.join(getProjectDir(app, projectId), 'imported-images');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getProjectBusinessBidUploadsDir(app, projectId) {
  const dir = path.join(getProjectDir(app, projectId), 'business-bid-uploads');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getProjectBidderProfileFilePath(app, projectId) {
  return path.join(getProjectDir(app, projectId), 'bidder_profile.json');
}

module.exports = {
  getAiLogsDir,
  getBidderProfileFilePath,
  getBusinessBidFilePath,
  getBusinessBidUploadsDir,
  getDuplicateCheckDir,
  getConfigFilePath,
  getDuplicateCheckFilePath,
  getGeneratedImagesDir,
  getImportedImagesDir,
  getKnowledgeBaseDir,
  getRejectionCheckFilePath,
  getTechnicalPlanFilePath,
  getWorkspaceDir,
  getUserDataPath,
  // 项目维度路径
  getProjectsDir,
  getProjectDir,
  getProjectTechnicalPlanFilePath,
  getProjectBusinessBidFilePath,
  getProjectBidderProfileFilePath,
  getProjectDuplicateCheckFilePath,
  getProjectRejectionCheckFilePath,
  getProjectGeneratedImagesDir,
  getProjectImportedImagesDir,
  getProjectBusinessBidUploadsDir,
};
