const { registerGuarded } = require('./ipcGuard.cjs');

function registerDocIndexIpc(services) {
  registerGuarded('doc-index:health', (_event, ...args) => services.docIndexService.health(...args));
  registerGuarded('doc-index:search', (_event, ...args) => services.docIndexService.search(...args));
  registerGuarded('doc-index:info', (_event, ...args) => services.docIndexService.info(...args));
  registerGuarded('doc-index:sheet', (_event, ...args) => services.docIndexService.sheet(...args));
  registerGuarded('doc-index:render', (_event, ...args) => services.docIndexService.render(...args));
  registerGuarded('doc-index:virtualTree', (_event, ...args) => services.docIndexService.virtualTree(...args));
}

module.exports = { registerDocIndexIpc };
