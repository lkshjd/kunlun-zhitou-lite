const {runPython} = require('./pythonBridge.cjs');
const script = require('node:path').join(__dirname, 'docxBridge.py');
async function mergeDocx(buffers, signal) {
  const result = await runPython(script, {action:'merge', buffers:buffers.map(b=>b.toString('base64'))}, signal);
  return Buffer.from(result.buffer, 'base64');
}
module.exports = {mergeDocx};
