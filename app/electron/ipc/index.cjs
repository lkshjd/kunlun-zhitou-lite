const { createServiceContainer } = require('./container.cjs');
const { registerUpdaterIpc } = require('./updaterIpc.cjs');

function registerIpcHandlers(options) {
  const { app, mainWindow } = options;
  setImmediate(() => {
    const { warmReviewRuntime } = require('../services/reviewAgentService.cjs');
    void warmReviewRuntime(app).catch(error => console.warn('Codex 环境预热失败', error.message));
  });
  const services = createServiceContainer(app, mainWindow);
  // Register IPC handlers with lazy service resolution
  const { registerConfigIpc } = require('./configIpc.cjs');
  const { registerAiIpc } = require('./aiIpc.cjs');
  const { registerFileIpc } = require('./fileIpc.cjs');
  const { registerExportIpc } = require('./exportIpc.cjs');
  const { registerProjectIpc } = require('./projectIpc.cjs');
  const { registerBidderProfileIpc } = require('./bidderProfileIpc.cjs');

  require('./docIndexIpc.cjs').registerDocIndexIpc(services);
  require('./registryIpc.cjs').registerRegistryIpc(services);
  require('./reviewRulesIpc.cjs').registerReviewRulesIpc(services);
  require('./studioIpc.cjs').registerStudioIpc(services);
  require('./stylePresetIpc.cjs').registerStylePresetIpc(services);
  registerConfigIpc(services);
  registerAiIpc(services);
  registerFileIpc(services);
  registerExportIpc(services);
  registerProjectIpc(services);
  require('./workbenchIpc.cjs').registerWorkbenchIpc(services);
  registerBidderProfileIpc(services);
  registerUpdaterIpc(options);
}

module.exports = { registerIpcHandlers };
