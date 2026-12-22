const { dialog } = require('electron');
const { registerGuarded } = require('./ipcGuard.cjs');
const { createRegistryStore } = require('../services/registryStore.cjs');

function registerRegistryIpc(services) {
  const store = createRegistryStore(services.app);
  registerGuarded('registry:list', () => store.list());
  registerGuarded('registry:create', (_event, name) => store.create(name));
  registerGuarded('registry:load', (_event, companyId) => store.load(companyId));
  registerGuarded('registry:importFile', async (_event, companyId, kind) => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '导入公司台账', properties: ['openFile'],
      filters: [{ name: '台账文件', extensions: ['xlsx', 'xls', 'csv', 'docx'] }],
    });
    if (canceled || !filePaths.length) return null;
    return store.importFile(companyId, kind, filePaths[0]);
  });
  registerGuarded('registry:save', (_event, companyId, kind, rows, revision) => store.save(companyId, kind, rows, revision));
}

module.exports = { registerRegistryIpc };
