const {runPython} = require('./pythonBridge.cjs');
const script = require('node:path').join(__dirname, 'docxBridge.py');
async function assemble(buffer, slots, data, signal) {
  const result = await runPython(script, {action:'assemble', buffer:buffer.toString('base64'), slots, data}, signal);
  return {...result, buffer:Buffer.from(result.buffer,'base64')};
}
module.exports = {assemble};
