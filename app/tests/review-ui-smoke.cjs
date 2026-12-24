const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');

const output = process.env.KUNLUN_REVIEW_UI_OUTPUT;
const profile = path.join(output, 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);

const sourceLine = '投标文件中已提供项目经理的注册证书及资格证明。';
const rateLine = '下浮率在2%＜a≤10%区间进行投报，百分数保留二位小数';
const rateBid = Array.from({ length: 16 }, (_, index) => '## PDF 第 ' + (index + 1) + ' 页正文\n' +
  (index === 2 ? '二、投标函\n投标下浮率 2.00% 计取监理费用。'
    : index === 11 ? '六、工程监理投标报价书\n投报监理报价下浮率：2.00%' : '施工材料和实施方案。')).join('\n\n');
const reviewContent = Array.from({ length: 16 }, (_, index) => '## PDF 第 ' + (index + 1) + ' 页正文\n\n' +
  (index === 6 ? sourceLine : '本页描述施工现场运输路线和基坑开挖注意事项。')).join('\n\n');
const selections = [
  { success: false, message: '已取消选择' },
  { success: false, message: '已取消选择' },
  { success: false, message: '无法读取示例文件' },
  { success: true, file_content: reviewContent, file_name: '监理服务项目投标文件（含资格证明与商务响应）.pdf',
    file_path: 'C:/test/bid.pdf', review_id: 'ui-smoke', review_coverage: [{ page: 7, state: 'pending' }], message: '1 页待核验。' },
];
const { registerFileIpc } = require('./ipc/fileIpc.cjs');
registerFileIpc({ fileService: {
  importDocument(report, role) {
    const next = selections.shift();
    return typeof next === 'function' ? next(report, role) : next;
  },
  retryReviewPdfPage(id, page) {
    assert.equal(id, 'ui-smoke');
    assert.equal(page, 7);
    return { success: true, file_content: reviewContent, review_coverage: [{ page: 7, state: 'ocr' }] };
  },
} });
let reviewCalls = 0;
let conditionCalls = 0;
let releaseTenderPlan;
ipcMain.handle('ai:chat', (_event, request) => {
  const input = request.messages.at(-1).content;
  if (request.messages[0].content.includes('从招标文件中逐条提取')) {
    assert.ok(input.includes(rateLine));
    return new Promise(resolve => { releaseTenderPlan = () =>
      resolve(JSON.stringify({ items: [{ title: '投标报价下浮率', source: 'D1', quote: rateLine }] })); });
  }
  if (request.messages[0].content.includes('先找可以推翻')) {
    conditionCalls += 1;
    assert.match(input, /投标函所填投标报价下浮率/u);
    assert.match(input, /投报监理报价下浮率：2\.00%/u);
    return '{"items":[]}';
  }
  if (!input.includes(sourceLine)) return '{"items":[]}';
  reviewCalls += 1;
  assert.ok(input.includes(sourceLine));
  assert.ok([...input.matchAll(/^\[E\d+\] PDF 第/gmu)].length <= 8);
  const source = input.match(/^\[(E\d+)\] PDF 第 7 页正文/mu)?.[1];
  assert.ok(source);
  return JSON.stringify({ items: [{ title: '资格材料', source, quote: sourceLine, verdict: '符合' }] });
});
ipcMain.handle('project:list', () => []);
ipcMain.handle('project:get-active', () => null);
ipcMain.handle('app:get-version', () => '0.1.0');
ipcMain.handle('config:load', () => ({}));
const { registerExportIpc } = require('./ipc/exportIpc.cjs');
registerExportIpc({});

let saves = 0;
const savePaths = ['取消', '页面导出的审核报告', '页面导出的审核报告.pdf', '章节和表格.docx', '章节和表格.pdf'];
dialog.showSaveDialog = async (_parent, options) => {
  assert.match(options.defaultPath, /标书审核报告\.(docx|pdf)$/u);
  const target = savePaths[saves++];
  return target === '取消' ? { canceled: true } : { canceled: false, filePath: path.join(output, target) };
};

async function run() {
  const window = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: false } });
  const evalJs = async script => {
    try { return await window.webContents.executeJavaScript(script); }
    catch (error) { throw new Error(script + '\n' + error.message, { cause: error }); }
  };
  const errors = [];
  window.webContents.on('render-process-gone', (_event, details) => errors.push(details.reason));
  async function waitFor(script) {
    for (let attempt = 0; attempt < 75; attempt += 1) {
      if (await evalJs(script)) return;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error('界面状态未出现：' + script);
  }
  async function capture(name) {
    await evalJs('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const screenshot = await window.webContents.capturePage();
    fs.writeFileSync(path.join(output, name + '.png'), screenshot.toPNG());
  }
  const choose = label => evalJs('document.querySelector(' + JSON.stringify('button[aria-label="' + label + '"]') + ').click()');
  await window.loadFile(path.join(__dirname, '../dist/index.html'));
  async function goTo(section) {
    if (section==='标书审核') await evalJs("desktopDesk.open('原件审核')");
    else await evalJs("document.querySelector('.native-toolbar button').click();go('项目管理')");
    await waitFor(section==='标书审核' ? "!!document.querySelector('.native-root:not([hidden]) .review-workspace')" : "!!document.querySelector('.native-root[hidden]')");
  }
  const setRequest = value => evalJs(`(() => {
    const field = document.querySelector(".review-request");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor("!!document.querySelector('#bidTable')");
  await evalJs("desktopDesk.open('原件审核')");
  await waitFor("!!document.querySelector('.review-workspace')");
  await waitFor('Boolean(document.querySelector(".review-empty"))');
  assert.equal(await evalJs('document.querySelector(".review-request").disabled'), true);

  await choose('上传招标/答疑文件');
  await waitFor(`document.querySelector('button[aria-label="上传招标/答疑文件"]')?.disabled === false`);
  await choose('上传投标文件');
  await waitFor('document.querySelector("button[aria-label=上传投标文件]")?.disabled === false');
  assert.equal(await evalJs('document.querySelectorAll(".review-entry").length'), 0);
  await capture('empty-wide');

  await choose('上传投标文件');
  await waitFor('Boolean(document.querySelector(".review-entry-error[role=alert]"))');
  assert.ok(await evalJs('document.querySelector(".review-entry-error").textContent.includes("无法读取示例文件")'));
  const errorHeight = await evalJs('document.querySelector(".review-entry-error").getBoundingClientRect().height');
  assert.ok(errorHeight < 110);
  await choose('上传投标文件');
  await waitFor('Boolean(document.querySelector(".review-retry select"))');
  await evalJs('document.querySelector(".review-retry button").click()');
  await waitFor('!document.querySelector(".review-retry select")');
  await evalJs('document.querySelector(".review-template").click()');
  assert.ok(await evalJs('document.activeElement === document.querySelector(".review-request")'));
  await evalJs(`(() => {
    const field = document.querySelector(".review-request");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "核查项目经理的注册证书及资格证明");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await evalJs('document.querySelector(".review-composer-row>.review-action").click()');
  await waitFor('Boolean(document.querySelector(".review-entry-review .bid-report-card button"))');
  await evalJs('document.querySelector(".review-entry-review .bid-report-card button").click()');
  await waitFor('document.querySelector(".bid-paper-content")?.textContent.includes("审核结果")');
  const reportText = await evalJs('document.querySelector(".bid-paper-content").textContent');
  assert.match(reportText, /混合检索（关键词与语义）/u);
  assert.match(reportText, /PDF 第 7 页/u);
  assert.equal(reviewCalls, 1);
  const exportButton = label => `[...document.querySelectorAll('.review-export-buttons button')].find(button=>button.textContent===${JSON.stringify(label)})`;
  await evalJs(exportButton('导出 Word') + '.click()');
  await waitFor(exportButton('导出 Word') + '?.disabled === false');
  assert.equal(await evalJs('document.querySelector(".review-export-notice").textContent'), '');
  await evalJs(exportButton('导出 Word') + '.click()');
  await waitFor('document.querySelector(".review-export-notice").textContent.includes(".docx")');
  await evalJs(exportButton('导出 PDF') + '.click()');
  await waitFor('document.querySelector(".review-export-notice").textContent.includes(".pdf")');
  assert.ok(fs.statSync(path.join(output, '页面导出的审核报告.docx')).size > 1000);
  assert.ok(fs.statSync(path.join(output, '页面导出的审核报告.pdf')).size > 1000);

  const content = '## 审核结果\n\n初步检查覆盖资格材料、商务响应和技术文件。\n\n### 资格材料\n\n' +
    '| 项目 | 证据 | 结论 |\n| --- | --- | --- |\n' + Array.from({ length: 29 }, (_, index) =>
      `| 证书 ${index + 1} | 投标文件第 ${index + 7} 页，原件编号 HX-${2026000 + index} | 已核对 |`).join('\n') +
    '\n\n## 待核验清单\n\n- 核对授权书签发日期。\n- 对照原件确认盖章。\n';
  for (const format of ['docx', 'pdf']) {
    const payload = { format, content, fileName: '长报告排版验证.pdf', timestamp: Date.now() };
    const exported = await evalJs('window.yibiao.export.exportReviewReport(' + JSON.stringify(payload) + ')');
    assert.equal(exported.success, true, exported.message);
  }
  await evalJs('document.querySelector("[aria-label=关闭审核报告]").click()');
  await waitFor('!document.querySelector(".bid-paper-dialog")');

  let releaseTenderFile;
  let releaseBidFile;
  let reportTenderProgress;
  const tenderCounts = { stage: 'ocr', name: '招标条件.pdf', pdfPages: 110, done: 27, total: 1193, parallel: 10,
    readWithoutWarnings: 5, readWithWarnings: 18, unread: 4, reused: 12 };
  const draft = '核对投标报价';
  await setRequest(draft);
  selections.push(
    (report, role) => {
      assert.equal(role, 'tender');
      reportTenderProgress = report;
      report(tenderCounts);
      return new Promise(resolve => { releaseTenderFile = () => resolve({
        success: true, file_content: '## PDF 第 10 页正文\n' + rateLine, file_name: '招标条件.pdf', file_path: 'C:/test/tender.pdf',
      }); });
    },
    (report, role) => {
      assert.equal(role, 'bid');
      report({ stage: 'queued', name: '报价投标书.pdf' });
      return new Promise(resolve => { releaseBidFile = () => resolve({
        success: true, file_content: rateBid, file_name: '报价投标书.pdf', file_path: 'C:/test/rate.pdf',
      }); });
    },
  );
  await choose('上传招标/答疑文件');
  await waitFor(`document.querySelector('[aria-label="招标/答疑文件导入进度"]')?.textContent.includes('已处理图片 27 / 1193 张')`);
  const tenderProgress = await evalJs(`document.querySelector('[aria-label="招标/答疑文件导入进度"]').textContent`);
  assert.match(tenderProgress, /PDF 共 110 页/u);
  assert.match(tenderProgress, /读出且无需复核 5 张/u);
  assert.match(tenderProgress, /读出但需复核 18 张/u);
  assert.match(tenderProgress, /未读出文字 4 张/u);
  assert.match(tenderProgress, /本批初识最多 10 路/u);
  assert.match(tenderProgress, /复用结果 12 张/u);
  await waitFor('!document.querySelector(\'button[aria-label="更换投标文件"]\')?.disabled');
  await choose('更换投标文件');
  await waitFor(`document.querySelector('[aria-label="投标文件导入进度"]')?.textContent.includes('等待解析')`);
  await capture('upload-two-files');
  assert.ok(releaseTenderFile && releaseBidFile);

  await goTo('项目管理');
  await waitFor('!document.querySelector(".review-workspace")');
  reportTenderProgress({ ...tenderCounts, done: 28, readWithoutWarnings: 6 });
  await goTo('标书审核');
  await waitFor(`document.querySelector('[aria-label="招标/答疑文件导入进度"]')?.textContent.includes('已处理图片 28 / 1193 张')`);
  assert.match(await evalJs(`document.querySelector('[aria-label="投标文件导入进度"]').textContent`), /等待解析/u);
  assert.ok(await evalJs('document.querySelector(".review-entry-review .bid-report-card button") !== null'));
  assert.equal(await evalJs('document.querySelector(".review-request").value'), draft);

  await goTo('项目管理');
  await waitFor('!document.querySelector(".review-workspace")');
  releaseTenderFile();
  releaseBidFile();
  for (let attempt = 0; !releaseTenderPlan && attempt < 75; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  assert.equal(typeof releaseTenderPlan, 'function', '招标文件在其他栏目时继续提取审核条件');

  await goTo('标书审核');
  await waitFor(`document.querySelector('[aria-label="招标/答疑文件导入进度"]')?.textContent.includes('提取审核条件')`);
  await waitFor(`Boolean(document.querySelector('.review-file-name[title="报价投标书.pdf"]'))`);
  assert.ok(await evalJs(`Boolean(document.querySelector('.review-file-name[title="招标条件.pdf"]'))`));
  assert.equal(await evalJs('document.querySelector(".review-composer-row>.review-action").disabled'), true);
  await waitFor('Boolean(document.querySelector(".review-entry-tender-analysis"))');
  await goTo('项目管理');
  releaseTenderPlan();
  await goTo('标书审核');
  await waitFor('Boolean(document.querySelector(".review-entry-tender-analysis")?.textContent.includes("投标报价下浮率"))');
  assert.equal(await evalJs('document.querySelector(".review-request").value'), draft);
  await evalJs('document.querySelector(".review-composer-row>.review-action").click()');
  await waitFor(`Boolean(document.querySelector(".review-entry-review .bid-report-card button")) &&
    document.querySelector(".review-composer-row>.review-action")?.textContent.includes("开始审核")`);
  await evalJs('[...document.querySelectorAll(".review-entry-review .bid-report-card button")].at(-1).click()');
  await waitFor('document.querySelector(".bid-paper-content")?.textContent.includes("投标实际填写 2.00%")');
  assert.match(await evalJs('document.querySelector(".bid-paper-content").textContent'), /不符｜\[T1\]/u);
  assert.equal(conditionCalls, 1);
  await evalJs('document.querySelector("[aria-label=关闭审核报告]").click()');
  await waitFor('!document.querySelector(".bid-paper-dialog")');

  window.setContentSize(1040, 720);
  await waitFor('window.innerWidth <= 1040');
  const layout = await evalJs(`(() => {
    const page = document.querySelector('.review-workspace');
    const composer = document.querySelector('.review-composer').getBoundingClientRect();
    return { scrollWidth: page.scrollWidth, clientWidth: page.clientWidth, bottom: composer.bottom, height: window.innerHeight };
  })()`);
  assert.ok(layout.scrollWidth <= layout.clientWidth + 2, JSON.stringify(layout));
  assert.ok(layout.bottom <= layout.height + 2, JSON.stringify(layout));
  assert.deepEqual(errors, []);
  await capture('report-compact');
  window.destroy();
  return { cancel: 'both uploads stayed quiet', errorHeight, layout };
}

app.whenReady().then(run).then(result => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ ok: true, ...result }, null, 2));
  app.quit();
}, error => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ ok: false, error: error.stack }, null, 2));
  app.exit(1);
});
