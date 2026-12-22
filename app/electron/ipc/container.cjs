function createServiceContainer(app, mainWindow) {
  let docIndex;
  // Lazy service factories - created only when first needed
  let _configStore, _fileService, _projectStore;

  function getConfigStore() {
    if (!_configStore) {
      const { createConfigStore } = require('../services/configStore.cjs');
      _configStore = createConfigStore(app);
    }
    return _configStore;
  }

  function getProjectStore() {
    if (!_projectStore) {
      const { createProjectStore } = require('../services/projectStore.cjs');
      _projectStore = createProjectStore(app);
      try { _projectStore.migrateLegacyData(); } catch { /* migrate failure non-blocking */ }
    }
    return _projectStore;
  }

  function getFileService() {
    if (!_fileService) {
      const { createFileService } = require('../services/fileService.cjs');
      _fileService = createFileService({ app, configStore: getConfigStore() });
    }
    return _fileService;
  }

  return {
    app,
    mainWindow,
    get docIndexService() {
      if (!docIndex) {
        docIndex = require('../services/docIndexService.cjs').createDocIndexService({ getConfig: () => getConfigStore().load() });
        app.once('will-quit', event => {
          event.preventDefault();
          void docIndex.dispose().then(() => app.quit());
        });
      }
      return docIndex;
    },
    get configStore() { return getConfigStore(); },
    get fileService() { return getFileService(); },
    get projectStore() { return getProjectStore(); },
  };
}

module.exports = { createServiceContainer };
