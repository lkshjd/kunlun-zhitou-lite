const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const electron = path.resolve(__dirname, '..', 'electron');
const files = fs.readdirSync(electron, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(cjs|mjs|js)$/u.test(entry.name))
  .map(entry => path.join(entry.parentPath, entry.name))
  .sort();

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log('Syntax checked ' + files.length + ' Electron JS files');
