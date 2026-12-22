const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, dialog } = require('electron');
const { exportReviewReport } = require('../electron/services/reviewReportExport.cjs');
const { withReviewPdf } = require('../electron/services/pdfToImages.cjs');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'review-report-smoke-'));
app.on('window-all-closed', () => {});
async function run() {
  const rows = ['fail', 'not_found', 'needs_human_review', 'pass', 'fail'].map((status, index) => ({
    status, req_id: 'R-' + index, title: '条款' + index, severity: 'general', evidence: '依据' + index,
    rfp_pages: [1], bid_pages: [2],
  }));
  fs.writeFileSync(path.join(folder, 'findings.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
  const filePath = path.join(folder, 'report.pdf');
  dialog.showSaveDialog = async () => ({ filePath });
  const result = await exportReviewReport({ folder, bid: { name: '投标.pdf', pageCount: 3 } }, null, 'pdf', {
    'R-0': { accepted: true, title: '更正标题', evidence: '更正证据' }, 'R-4': { accepted: false },
  });
  assert.equal(result.success, true, result.message);
  await withReviewPdf(filePath, async pdf => {
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      pages.push((await page.getTextContent()).items.map(item => item.str).join('').replace(/\s/gu, ''));
    }
    assert.match(pages[0], /行动清单.*需修正内容.*更正标题.*更正证据.*需补充材料.*条款1.*需澄清事项.*条款2/u);
    assert.doesNotMatch(pages.join(''), /条款0|条款4|依据0|依据4/u);
    console.log('Review PDF verified:', pdf.numPages, 'pages');
  });
}
app.whenReady().then(run).finally(() => fs.rmSync(folder, { recursive: true, force: true }))
  .then(() => app.exit(0), error => { console.error(error); app.exit(1); });
