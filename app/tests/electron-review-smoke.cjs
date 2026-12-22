const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, dialog, BrowserWindow } = require('electron');

const fixtures = process.env.KUNLUN_REVIEW_FIXTURES;
const log = process.env.KUNLUN_REVIEW_SMOKE_LOG;
const profile = path.join(path.dirname(log), 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('appData', profile);
app.setPath('userData', profile);

async function run() {
  const { createFileService } = require('./services/fileService.cjs');
  const fileService = createFileService({ app });
  const tests = [];

  async function select(name, callback = () => fileService.importDocument()) {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(fixtures, name)] });
    const result = await callback();
    assert.ok(result.success, name + ': ' + result.message);
    return result;
  }

  const image = await select('faint.png');
  assert.match(image.file_content, /A1075B2906/u);
  assert.match(image.file_content, /待核验/u);
  assert.equal(image.review_evidence[0].engine, 'tesseract+ppocr');
  assert.ok(image.review_evidence[0].pending.some(field => field.label === '证书编号'));
  assert.ok(image.review_evidence[0].fields.find(field => field.label === '证书编号')?.box.length === 4);
  tests.push('关键字段冲突可见，PP-OCR 保留坐标');

  const pdf = await select('outline-proof.pdf');
  assert.equal(pdf.review_coverage.length, 2);
  assert.match(pdf.file_content, /PDF 第 1 页/u);
  assert.match(pdf.file_content, /PDF 第 2 页/u);
  assert.ok(pdf.review_coverage.every(item => ['ocr', 'pending'].includes(item.state)));
  assert.ok(pdf.review_evidence.some(item => item.location === 'PDF 第 1 页'));
  assert.ok(pdf.review_evidence.some(item => item.location === 'PDF 第 2 页'));
  tests.push('混合 PDF 和纯矢量 PDF 都保留页码及 OCR 证据');

  const importEvents = [];
  const dialogTitles = [];
  dialog.showOpenDialog = async options => {
    dialogTitles.push(options.title);
    return { canceled: false, filePaths: [path.join(fixtures, 'outline-proof.pdf')] };
  };
  let firstAccepted;
  const started = new Promise(resolve => { firstAccepted = resolve; });
  const tenderImport = fileService.importDocument(state => {
    importEvents.push({ role: 'tender', ...state });
    if (state.stage === 'accepted') firstAccepted();
  }, 'tender');
  await started;
  const bidImport = fileService.importDocument(state => importEvents.push({ role: 'bid', ...state }), 'bid');
  assert.ok((await Promise.all([tenderImport, bidImport])).every(result => result.success));
  assert.deepEqual(dialogTitles, ['选择招标/答疑文件', '选择投标文件']);
  const queued = importEvents.findIndex(event => event.role === 'bid' && event.stage === 'queued');
  const tenderDone = importEvents.findIndex(event => event.role === 'tender' && event.stage === 'assembling');
  const bidStart = importEvents.findIndex(event => event.role === 'bid' && event.stage === 'accepted');
  assert.ok(queued >= 0 && queued < tenderDone && tenderDone < bidStart);
  const ocrEvents = importEvents.filter(event => event.stage === 'ocr');
  assert.ok(ocrEvents.some(event => event.pdfPages === 2 && event.total > 0));
  assert.ok(ocrEvents.some(event => event.done > 0 && event.reused > 0));
  for (const event of ocrEvents) {
    assert.equal(event.readWithoutWarnings + event.readWithWarnings + event.unread, event.done);
    assert.equal(event.readWithWarnings + event.unread, event.pending);
  }
  tests.push('两个文件可在解析前选好，OCR 按顺序运行并分别报告页数与图片数');

  assert.ok(pdf.review_id);
  const pending = pdf.review_coverage.find(item => item.state === 'pending');
  assert.ok(pending, '测试 PDF 应有至少一页待核验');
  const retry = await fileService.retryReviewPdfPage(pdf.review_id, pending.page);
  assert.ok(retry.success, retry.message);
  assert.equal(retry.review_coverage.length, 2);
  const otherPage = pdf.review_evidence.filter(item => item.location !== 'PDF 第 ' + pending.page + ' 页');
  assert.equal(otherPage.length, 1);
  assert.ok(retry.review_evidence.some(item => item.location === otherPage[0].location && item.text === otherPage[0].text));
  assert.equal((await fileService.retryReviewPdfPage('unknown', pending.page)).success, false);
  tests.push('PDF 按页高分辨率复识，保留其他页的证据');

  const word = await select('header-proof.docx');
  assert.match(word.file_content, /BODY-MARKER/u);
  assert.match(word.file_content, /HEADER-MARKER/u);
  assert.match(word.file_content, /Word 页眉 header1/u);
  assert.ok(word.review_evidence.some(item => /Word 页眉/u.test(item.location)));
  tests.push('Word 页眉文字及扫描图均参与审查');

  const rejection = await select('outline-proof.pdf', () => fileService.importRejectionCheckDocument('bid'));
  assert.equal(rejection.review_coverage.length, 2);
  tests.push('本地废标检查入口复用扫描页证据');

  const { registerFileIpc } = require('./ipc/fileIpc.cjs');
  registerFileIpc({ fileService });
  const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: false } });
  const errors = [];
  win.webContents.on('console-message', (_event, details) => {
    if (details?.level === 'error' || details?.level === 3) errors.push(details.message);
  });
  await win.loadFile(path.join(__dirname, '../dist/index.html'));
  const root = await win.webContents.executeJavaScript('document.querySelector("#root")?.childElementCount || 0');
  assert.ok(root, '应用界面未加载完毕：' + errors.join(' | '));
  const rejected = await win.webContents.executeJavaScript('window.yibiao.file.retryReviewPdfPage("unknown", 1)');
  assert.equal(rejected.success, false);
  win.destroy();
  tests.push('Electron 可以加载包含分批审查模块的界面');

  return { tests, pages: pdf.review_coverage, profile };
}

app.whenReady().then(run).then(result => {
  fs.writeFileSync(log, JSON.stringify({ ok: true, ...result }, null, 2));
  app.quit();
}, error => {
  fs.writeFileSync(log, JSON.stringify({ ok: false, error: error.stack }, null, 2));
  app.exit(1);
});
