const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, nativeImage } = require('electron');

const fixtureRoot = process.env.KUNLUN_REVIEW_FIXTURES;
const log = process.env.KUNLUN_OCR_EFFICIENCY_LOG;
const profile = path.join(path.dirname(log), 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);

async function run() {
  const pdf = require('./services/pdfToImages.cjs');
  const ocr = require('./services/ocrService.cjs');
  const { createFileService } = require('./services/fileService.cjs');
  const service = createFileService({ app });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(fixtureRoot, 'outline-proof.pdf')] });

  const normal = await service.importDocument();
  assert.ok(normal.success, normal.message);
  assert.equal(normal.review_coverage.length, 2);
  assert.ok(normal.review_evidence.some(item => item.location === 'PDF 第 1 页'));
  assert.ok(normal.review_evidence.some(item => item.location === 'PDF 第 2 页'));

  const source = fs.readFileSync(path.join(fixtureRoot, 'faint.png'));
  const blank = nativeImage.createFromBitmap(Buffer.alloc(240 * 120 * 4, 255), { width: 240, height: 120 }).toPNG();
  const scanCount = 35;
  const tracks = [];
  const batches = [];
  const realBatch = ocr.recognizeImageBuffers;
  let extracted = 0;
  let active = 0;
  let peak = 0;
  ocr.recognizeImageBuffers = async (buffers, options) => {
    batches.push({ size: buffers.length, extracted, reuse: options.batchReuse });
    active += 1;
    peak = Math.max(peak, active);
    try { return await realBatch(buffers, options); }
    finally { active -= 1; }
  };
  pdf.extractReviewPdfPages = async (_filename, save, report) => {
    const pageResults = [];
    for (let page = 1; page <= scanCount; page += 1) {
      report({ stage: 'extracting', page, pages: scanCount });
      extracted = page;
      await save(page === 20 ? blank : source, page);
      pageResults.push({ page, text: '', images: 1, state: 'ocr' });
    }
    return { pages: scanCount, issues: [], pageResults };
  };
  const result = await service.importDocument(state => tracks.push(state));
  assert.ok(result.success, result.message);
  assert.deepEqual(batches.map(item => item.size), [16, 16, 3]);
  assert.ok(batches[0].extracted < scanCount, 'OCR must start before the last PDF page is extracted');
  assert.ok(batches.every(item => item.reuse === batches[0].reuse), 'Deduplication must span the whole PDF');
  assert.equal(peak, 1, 'Only one OCR batch may be in flight');
  assert.equal(result.review_coverage.length, scanCount);
  assert.equal(result.review_evidence.length, scanCount - 1);
  assert.ok(result.review_evidence.every(item => item.location !== 'PDF 第 20 页'));
  assert.ok(result.review_evidence.some(item => item.location === 'PDF 第 35 页'));
  assert.equal(result.review_coverage[19].state, 'pending');
  const ocrEvents = tracks.filter(item => item.stage === 'ocr');
  const last = ocrEvents.at(-1);
  for (const event of ocrEvents) {
    assert.equal(event.readWithoutWarnings + event.readWithWarnings + event.unread, event.done);
    assert.equal(event.pdfPages, scanCount);
    assert.equal(event.total, scanCount);
  }
  assert.equal(last.done, scanCount);
  assert.equal(last.unread, 1);
  assert.ok(last.reused >= scanCount - 2);
  return { realPdfPages: normal.review_coverage.length, batchSizes: batches.map(item => item.size),
    firstBatchStartedAtPage: batches[0].extracted, totals: last };
}

app.whenReady().then(run).then(results => {
  fs.writeFileSync(log, JSON.stringify({ ok: true, ...results }, null, 2));
  app.quit();
}, error => {
  fs.writeFileSync(log, JSON.stringify({ ok: false, error: error.stack }, null, 2));
  app.exit(1);
});
