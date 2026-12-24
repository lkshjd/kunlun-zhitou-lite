const { registerGuarded } = require('./ipcGuard.cjs');

function registerProjectIpc(provider) {
  const getProjectStore = () => provider.projectStore;

  // ===== 项目 CRUD =====
  registerGuarded('project:create', (_event, data) => {
    return getProjectStore().createProject(data || {});
  });

  registerGuarded('project:list', () => {
    return getProjectStore().listProjects();
  });

  registerGuarded('project:get', (_event, projectId) => {
    return getProjectStore().getProject(projectId);
  });

  registerGuarded('project:get-active', () => {
    return getProjectStore().getActiveProjectId();
  });

  registerGuarded('project:set-active', (_event, projectId) => {
    getProjectStore().setActiveProject(projectId);
    return { success: true };
  });

  registerGuarded('project:update', (_event, projectId, updates) => {
    return getProjectStore().updateProject(projectId, updates || {});
  });

  registerGuarded('project:delete', (_event, id) => {
    if (provider.isDraftBusy?.()) throw Error('工作台正在迁移或保存，请稍后再删除项目');
    if (provider.isStudioProjectRunning?.(id)) {
      throw new Error('该项目有商务标或技术标任务正在运行，请先停止后再删除');
    }
    return getProjectStore().deleteProject(id);
  });

  registerGuarded('project:migrate-legacy', () => {
    return getProjectStore().migrateLegacyData();
  });
}

module.exports = { registerProjectIpc };
