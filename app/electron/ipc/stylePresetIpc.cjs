const { registerGuarded } = require('./ipcGuard.cjs');
const { createStylePresetStore } = require('../services/export/styleStore.cjs');

function registerStylePresetIpc(services) {
  const store = createStylePresetStore(services.app);
  registerGuarded('export:listPresets', () => store.list());
  registerGuarded('export:savePreset', (_event, preset) => store.save(preset));
  registerGuarded('export:deletePreset', (_event, id) => store.remove(id));
}

module.exports = { registerStylePresetIpc };
