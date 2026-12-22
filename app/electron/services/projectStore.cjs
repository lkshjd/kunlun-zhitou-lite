const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { getWorkspaceDir, getProjectsDir } = require('../utils/paths.cjs');

function getProjectIndexPath(app) {
  return path.join(getProjectsDir(app), 'index.json');
}

function loadProjectIndex(app) {
  const indexPath = getProjectIndexPath(app);
  try {
    if (!fs.existsSync(indexPath)) {
      return { projects: [], activeProjectId: null };
    }
    const raw = fs.readFileSync(indexPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      activeProjectId: parsed.activeProjectId || null,
    };
  } catch {
    return { projects: [], activeProjectId: null };
  }
}

function saveProjectIndex(app, index) {
  const indexPath = getProjectIndexPath(app);
  const data = JSON.stringify(index, null, 2);
  fs.writeFileSync(indexPath, data, 'utf-8');
}

function getProjectDir(app, projectId) {
  const dir = path.join(getProjectsDir(app), projectId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function createProject(app, { name, bidFileName, bidFilePath } = {}) {
  const index = loadProjectIndex(app);
  const projectId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  // 创建项目专属目录
  getProjectDir(app, projectId);

  const project = {
    id: projectId,
    name: String(name || `招标项目 ${index.projects.length + 1}`).trim(),
    bidFileName: bidFileName || '',
    bidFilePath: bidFilePath || '',
    technicalPlanStep: 'document-analysis',
    businessBidStep: 'document-analysis',
    status: 'created',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  index.projects.push(project);
  index.activeProjectId = projectId;
  saveProjectIndex(app, index);
  return project;
}

function listProjects(app) {
  return loadProjectIndex(app).projects;
}

function getProject(app, projectId) {
  const index = loadProjectIndex(app);
  return index.projects.find((p) => p.id === projectId) || null;
}

function getActiveProjectId(app) {
  return loadProjectIndex(app).activeProjectId;
}

function setActiveProject(app, projectId) {
  const index = loadProjectIndex(app);
  const exists = index.projects.some((p) => p.id === projectId);
  if (!exists) {
    throw new Error(`项目不存在：${projectId}`);
  }
  index.activeProjectId = projectId;
  saveProjectIndex(app, index);
}

function updateProject(app, projectId, updates) {
  const index = loadProjectIndex(app);
  const project = index.projects.find((p) => p.id === projectId);
  if (!project) {
    throw new Error(`项目不存在：${projectId}`);
  }
  const allowed = ['name', 'bidFileName', 'bidFilePath', 'technicalPlanStep', 'businessBidStep', 'status'];
  let changed = false;
  for (const key of allowed) {
    if (updates[key] !== undefined && updates[key] !== project[key]) {
      project[key] = updates[key];
      changed = true;
    }
  }
  if (changed) {
    project.updatedAt = new Date().toISOString();
    saveProjectIndex(app, index);
  }
  return project;
}

function deleteProject(app, projectId) {
  const index = loadProjectIndex(app);
  const project = index.projects.find((p) => p.id === projectId);
  if (!project) {
    throw new Error(`项目不存在：${projectId}`);
  }

  // 删除项目目录
  const projectDir = path.join(getProjectsDir(app), projectId);
  if (fs.existsSync(projectDir)) {
    try {
      fs.rmSync(projectDir, { recursive: true, force: true });
    } catch {
      // 删除失败不阻断
    }
  }

  index.projects = index.projects.filter((p) => p.id !== projectId);
  if (index.activeProjectId === projectId) {
    index.activeProjectId = index.projects[0]?.id || null;
  }
  saveProjectIndex(app, index);
  return { success: true };
}

/**
 * 将旧的单项目数据迁移为一个默认项目。
 * 如果 yibiao-workspace/technical_plan.json 或 business_bid.json 存在，
 * 且 projects/index.json 不存在或为空，则创建一个"默认项目"并迁移数据。
 */
function migrateLegacyData(app) {
  const index = loadProjectIndex(app);
  if (index.projects.length > 0) {
    return null; // 已有项目，无需迁移
  }

  const workspaceDir = getWorkspaceDir(app);
  const legacyTechPath = path.join(workspaceDir, 'technical_plan.json');
  const legacyBizPath = path.join(workspaceDir, 'business_bid.json');
  const hasLegacy = fs.existsSync(legacyTechPath) || fs.existsSync(legacyBizPath);
  if (!hasLegacy) {
    return null; // 无旧数据
  }

  // 创建默认项目
  const projectId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const projectDir = getProjectDir(app, projectId);

  const project = {
    id: projectId,
    name: '默认项目（已迁移）',
    bidFileName: '',
    bidFilePath: '',
    technicalPlanStep: 'document-analysis',
    businessBidStep: 'document-analysis',
    status: 'migrated',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // 迁移旧数据文件到项目目录
  if (fs.existsSync(legacyTechPath)) {
    fs.copyFileSync(legacyTechPath, path.join(projectDir, 'technical_plan.json'));
  }
  if (fs.existsSync(legacyBizPath)) {
    fs.copyFileSync(legacyBizPath, path.join(projectDir, 'business_bid.json'));
  }
  // 迁移其他可能的旧文件
  const legacyFiles = ['duplicate_check.json', 'rejection_check.json'];
  for (const fname of legacyFiles) {
    const src = path.join(workspaceDir, fname);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(projectDir, fname));
    }
  }

  index.projects.push(project);
  index.activeProjectId = projectId;
  saveProjectIndex(app, index);
  return project;
}

function createProjectStore(app) {
  return {
    createProject: (data) => createProject(app, data),
    listProjects: () => listProjects(app),
    getProject: (projectId) => getProject(app, projectId),
    getActiveProjectId: () => getActiveProjectId(app),
    setActiveProject: (projectId) => setActiveProject(app, projectId),
    updateProject: (projectId, updates) => updateProject(app, projectId, updates),
    deleteProject: (projectId) => deleteProject(app, projectId),
    migrateLegacyData: () => migrateLegacyData(app),
    getProjectDir: (projectId) => getProjectDir(app, projectId),
  };
}

module.exports = { createProjectStore };
