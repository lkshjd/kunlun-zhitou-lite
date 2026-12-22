const { registerGuarded } = require('./ipcGuard.cjs');
const { testImageModel } = require('../services/ai/imageClient.cjs');

function registerAiIpc() {
  registerGuarded('ai:test-image-model', (_event, config) => testImageModel(config));
}

module.exports = { registerAiIpc };
