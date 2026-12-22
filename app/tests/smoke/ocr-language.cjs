const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const root = path.resolve(__dirname, '../..');
const [fixture, profile, resources, archive] = process.argv.slice(process.argv.indexOf(__filename) + 1);
fs.mkdirSync(profile, { recursive: true });
app.setPath('appData', profile);
app.setPath('userData', profile);
Object.defineProperty(process, 'resourcesPath', { value: resources });

app.whenReady().then(async () => {
  const { recognizeImageBuffers } = require(path.join(archive || root, 'electron/services/ocrService.cjs'));
  const result = await recognizeImageBuffers([fs.readFileSync(fixture)]);
  assert.equal(result.succeeded, 1);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  const [evidence] = result.evidence;
  assert.equal(evidence.engine, 'tesseract+ppocr');
  assert.match(evidence.text, /English OCR SAMPLE 2026/u);
  assert.match(evidence.text, /投标人资质审查/u);
  assert.deepEqual(evidence.pending, []);
  assert.deepEqual(evidence.verified.map(({ label, value }) => ({ label, value })), [
    { label: '证书编号', value: 'ABC123456' }, { label: '有效期', value: '2026-11-30' },
  ]);
  process.stdout.write('OCR_RESULT ' + JSON.stringify(result) + '\n', () => app.quit());
}).catch(error => { console.error(error); app.exit(1); });
