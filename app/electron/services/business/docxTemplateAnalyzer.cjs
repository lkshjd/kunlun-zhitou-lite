const {runPython} = require('./pythonBridge.cjs');
const script = require('node:path').join(__dirname, 'docxBridge.py');
async function analyze(buffer, filename, signal) {
  return runPython(script, {action:'analyze', buffer:buffer.toString('base64'), filename}, signal);
}
module.exports = {analyze};
