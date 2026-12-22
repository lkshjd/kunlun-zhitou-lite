const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const [appDirectory, resourcesDirectory] = process.argv.slice(2);
const archive = appDirectory ? path.resolve(appDirectory, 'resources/app.asar') : '';
const resources = resourcesDirectory ? path.resolve(resourcesDirectory) : archive ? path.dirname(archive) : path.join(root, 'resources');
if (archive) assert.ok(fs.statSync(archive).isFile(), 'Packaged app.asar is required');
const cache = path.join(root, '.cache');
fs.mkdirSync(cache, { recursive: true });
assert.equal(fs.realpathSync(cache), cache, 'OCR smoke cache must be local to the project');
const temp = fs.mkdtempSync(path.join(cache, 'ocr-language-'));
assert.equal(path.dirname(fs.realpathSync(temp)), cache);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

function run(program, args) {
  const result = spawnSync(program, args, { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.stderr.trim(), '', 'Unexpected subprocess diagnostics:\n' + result.stderr);
  return result.stdout;
}

try {
  const image = path.join(temp, 'cjk.png');
  const python = path.join(resources, 'ocr-v6', 'runtime-win-x64', 'python.exe');
  const fontFolder = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  run(python, ['-I', '-B', path.join(root, 'tests', 'fixtures', 'create-ocr-fixture.py'), fontFolder, image]);
  const electron = require('electron');
  const probe = path.join(root, 'tests', 'smoke', 'ocr-language.cjs');
  const history = [];
  for (const attempt of [1, 2]) {
    const stdout = run(electron, [probe, image, path.join(temp, 'profile-' + attempt), resources, ...(archive ? [archive] : [])]);
    const line = stdout.split(/\r?\n/u).find(value => value.startsWith('OCR_RESULT '));
    assert.ok(line, stdout);
    history.push(JSON.parse(line.slice('OCR_RESULT '.length)));
    console.log('CJK OCR run ' + attempt + ': clean stderr, confidence cross-check passed, exit 0');
  }
  assert.deepEqual(history[0], history[1]);
  console.log('CJK OCR output, verified fields and pending status match across both fresh processes');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
