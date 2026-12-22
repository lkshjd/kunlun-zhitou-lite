const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');

const output = process.env.KUNLUN_REVIEW_UI_OUTPUT;
app.setPath('userData', path.join(output, 'profile'));
for (const [channel, result] of [['project:list', []], ['project:get-active', null], ['app:get-version', '0.1.0'], ['config:load', {}]]) {
  ipcMain.handle(channel, () => result);
}

const documents = { bid: '某监理服务项目投标文件.pdf', tender: '某监理服务项目招标文件.pdf' };
ipcMain.handle('file:import-document', (_event, _id, role) => ({
  success: true, file_name: documents[role], file_path: 'C:/test/' + role + '.pdf',
  review_id: role, review_agent: true, review_coverage: [], message: 'PDF 已导入。',
}));
let requests = 0;
let release;
let stop;
let previewFailed = false;
let exportCalls = 0;
const digest = value => createHash('sha256').update(value).digest('hex');
const target = process.env.KUNLUN_REVIEW_UI_ASAR;
const originals = { bid: path.join(output, '模拟投标文件.pdf'), tender: path.join(output, '模拟招标文件.pdf') };
for (const role of ['bid', 'tender']) fs.writeFileSync(originals[role], role);
const jobId = digest(JSON.stringify([digest('bid'), digest('tender')]));
const folder = path.join(app.getPath('userData'), 'review-codex-v1', 'jobs', jobId, 'review');
fs.mkdirSync(folder, { recursive: true });
const reportRows = Array.from({ length: 42 }, (_, index) => ({
  req_id: 'RPT-' + String(index + 1).padStart(3, '0'), title: '模型简称', severity: index % 4 === 0 ? 'mandatory_star' : 'general',
  status: ['fail', 'needs_human_review', 'not_found', 'pass', 'pass', 'pass'][index % 6],
  summary: '原件未列总监姓名，现有材料无法闭环',
  next_action: '对照合同专用条款和业主证明原件',
  evidence: '已核对合同协议书与所附证明。\n本轮新增 5 条。\nreview/coverage.json scan_complete findings.jsonl C:\\Users\\private\\input.pdf',
  rfp_pages: [21], bid_pages: [index + 2, index + 3],
}));
reportRows.at(-1).summary = '最后一条结果保留且正确合并';
fs.writeFileSync(path.join(folder, 'findings.jsonl'), [
  { ...reportRows[0], summary: '旧条款结果不得出现在报告里' }, ...reportRows,
].map(row => JSON.stringify(row)).join('\n') + '\n');
require(path.join(target, 'electron/ipc/exportIpc.cjs')).registerExportIpc({
  app, fileService: { getReviewAgentDocument(id, role) {
    assert.equal(id, role);
    return { filePath: originals[role], pageCount: role === 'bid' ? 1291 : 110 };
  } },
});
dialog.showSaveDialog = async (_parent, options) => {
  assert.match(options.defaultPath, /标书合规审阅报告\.pdf$/u);
  exportCalls++;
  return { canceled: false, filePath: path.join(output, '合规报告验收.pdf') };
};
ipcMain.handle('file:preview-review-evidence', (_event, token) => {
  assert.equal(token, 'evidence-token');
  return { kind: 'image', data: process.env.KUNLUN_REVIEW_UI_PAGE };
});
ipcMain.handle('file:preview-review-document', (_event, id, role, page) => {
  assert.equal(id, role);
  if (page === 7 && !previewFailed) {
    previewFailed = true;
    throw new Error('C:\\Users\\private\\file.pdf');
  }
  return { kind: 'image', page, total: 1291, name: documents[role], data: process.env.KUNLUN_REVIEW_UI_PAGE };
});
ipcMain.handle('file:run-review-agent', async ({ sender }, id, payload) => {
  assert.equal(payload.bidId, 'bid');
  assert.equal(payload.tenderId, 'tender');
  if (payload.reqId) {
    assert.equal(payload.reqId, 'REQ-002');
    assert.equal(payload.query, '');
    return { finding: {
      req_id: 'REQ-002', title: '资格审查', status: 'pass', severity: 'mandatory_star',
      rfp_pages: [2], bid_pages: [7], evidence: '高清原件已独立复核。',
    } };
  }
  assert.match(payload.query, /项目经理/u);
  requests++;
  const event = state => sender.send('file:review-agent-progress', id, state);
  event({ stage: 'document-ready', doc: 'bid' });
  event({ stage: 'round-summary', round: 99, added: 0 });
  event({ stage: 'tool', key: 'shell', phase: 'running', label: 'Get-ChildItem', detail: 'C:\\Users\\private' });
  event({ stage: 'tool', key: 'sheet-' + requests, phase: 'done', action: 'sheet', doc: 'bid', page: 1, last: 8,
    detail: 'pwsh.exe -Command Get-ChildItem' });
  event({ stage: 'tool', key: 'image-' + requests, phase: 'running', action: 'page', doc: 'bid', page: 7 });
  const finding = { req_id: 'REQ-001', title: '项目经理资格', status: 'pass', severity: 'general',
    rfp_pages: [2], bid_pages: [7], evidence: '证书原件已核对。', evidenceToken: 'evidence-token', visual_basis: 'sheet_only' };
  event({ stage: 'finding', finding });
  if (requests === 1) {
    event({ stage: 'retry', label: '请求审核模型', attempt: 3, attempts: 3, detail: '模型服务限流。' });
    await new Promise(resolve => setTimeout(resolve, 140));
    throw new Error('模型服务限流，请稍后继续审核。\nGet-ChildItem C:\\Users\\private');
  }
  event({ stage: 'finding', finding: { ...finding, req_id: 'REQ-002', title: '资格审查',
    summary: '合同协议书未列总监姓名，现有材料无法闭环',
    verify_method: '全文检索＋原图复核',
    next_action: '建议核查合同专用条款或业主证明原件',
    evidence: '引用证书末页，并与合同协议书逐项交叉核对。',
    bid_pages: [7, 8, 9, 10, 11, 12],
    status: 'needs_human_review', severity: 'mandatory_star' } });
  event({ stage: 'tool', key: 'eval', phase: 'running', label: '执行命令' });
  return new Promise(resolve => {
    release = () => resolve('# 标书审核报告\n\n项目经理资格材料已核对。');
    stop = () => resolve('');
  });
});
ipcMain.handle('file:stop-review-agent', () => stop());

async function run() {
  const target = process.env.KUNLUN_REVIEW_UI_ASAR;
  const window = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false,
    webPreferences: { preload: path.join(target, 'electron/preload.cjs'), sandbox: false } });
  const evaluate = script => window.webContents.executeJavaScript(script);
  async function waitFor(script) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(script)) return;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw new Error('界面状态未出现：' + script);
  }
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  async function capture(name) {
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const frame = await window.webContents.capturePage();
    fs.writeFileSync(path.join(output, name + '.png'), frame.toPNG());
  }
  await window.loadFile(path.join(target, 'dist/index.html'));
  const nav = '[...document.querySelectorAll(".app-tabs button")].find(el=>el.textContent.includes("标书审核"))';
  await waitFor('Boolean(' + nav + ')');
  await evaluate(nav + '.click()');
  await click('button[aria-label="上传投标文件"]');
  await waitFor('document.querySelector(".review-preview-pane img")?.alt.includes("投标文件 第 1 页")');
  await click('button[aria-label="上传招标/答疑文件"]');
  await waitFor('!document.querySelectorAll(".review-preview-sources button")[1]?.disabled');
  await click('.review-preview-sources button:nth-child(2)');
  await waitFor('document.querySelector(".review-preview-pane img")?.alt.includes("招标文件 第 1 页")');
  assert.equal(await evaluate('document.querySelector(".review-page-heading").offsetHeight'), 60);
  await evaluate(`(() => {
    const field = document.querySelector(".review-request");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "复核项目经理注册证书");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click('.review-composer-row > button');
  await waitFor('document.querySelector(".review-notice")?.textContent.includes("限流")');
  assert.equal(await evaluate('document.querySelector(".review-execution").open'), false);
  await click('.review-execution summary');
  await waitFor('document.querySelector(".review-execution").open && document.querySelector(".review-timeline").textContent.includes("精查投标文件 P7 高清原图")');
  assert.match(await evaluate('document.querySelector(".review-timeline").textContent'), /快扫投标文件 P1–P8 缩略图/u);
  assert.doesNotMatch(await evaluate('document.querySelector(".review-workspace").textContent'), /pwsh|Get-ChildItem|C:\\Users/u);
  assert.doesNotMatch(await evaluate('document.querySelector(".review-timeline").textContent'), /第 99 轮/u);
  await click('.review-finding-pages button:nth-of-type(2)');
  await waitFor('Boolean(document.querySelector(".review-preview-pane [role=alert]"))');
  assert.equal(await evaluate('document.querySelector(".review-finding").classList.contains("is-selected")'), true);
  await capture('failed');
  await click('.review-preview-pane button');
  await waitFor('document.querySelector(".review-preview-pane img")?.complete');
  assert.match(await evaluate('document.querySelector(".review-preview-pane img").alt'), /第 7 页/u);
  await click('button[aria-label="下一页"]');
  await waitFor('document.querySelector(".review-preview-pane img")?.alt.includes("第 8 页")');
  await click('.review-preview-sources button:nth-child(3)');
  await waitFor('document.querySelector(".review-preview-pane img")?.alt === "条款证据原图"');
  await click('.review-execution summary');
  await click('.review-retry-action');
  await waitFor('document.querySelectorAll(".review-finding").length === 2 && document.querySelector(".review-finding").classList.contains("tone-danger")');
  assert.match(await evaluate('document.querySelector(".review-finding-summary").textContent'), /未列总监姓名/u);
  assert.match(await evaluate('document.querySelector(".review-finding-next").textContent'), /核查合同专用条款/u);
  assert.equal(await evaluate('document.querySelector(".review-finding-details").open'), false);
  await click('.review-finding-details > summary');
  assert.equal(await evaluate('document.querySelector(".review-finding-details").open'), true);
  assert.match(await evaluate('document.querySelector(".review-finding-details").textContent'), /核验方式\s*全文检索＋原图复核/u);
  await click('.review-finding-details > summary');
  assert.equal(await evaluate('document.querySelectorAll(".review-finding:first-of-type .review-page-pill").length'), 7);
  assert.equal(await evaluate('document.querySelector(".review-more-pages").textContent'), '+2 页');
  await click('.review-more-pages');
  assert.equal(await evaluate('document.querySelectorAll(".review-finding:first-of-type .review-page-pill").length'), 9);
  await click('.review-more-pages');
  assert.match(await evaluate('document.querySelector(".review-visual-note").textContent'), /基于缩略图/u);
  assert.equal(await evaluate('document.querySelector(".review-single-recheck").disabled'), true);
  await click('.filter-risk');
  await waitFor('document.querySelectorAll(".review-finding").length === 1');
  await click('.filter-all');
  await click('.review-finding:first-of-type .review-page-pill:nth-child(2)');
  await waitFor('document.querySelector(".review-preview-pane img")?.alt.includes("第 7 页")');
  await capture('running-preview');
  window.setContentSize(760, 780);
  await waitFor('getComputedStyle(document.querySelector(".review-body")).gridTemplateColumns.split(" ").length === 1');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".review-log")).display'), 'none');
  await capture('narrow');
  await click('.review-mobile-switch button');
  await waitFor('getComputedStyle(document.querySelector(".review-log")).display!=="none"');
  assert.equal(await evaluate('document.querySelector(".review-composer").getBoundingClientRect().bottom <= innerHeight'), true);
  release();
  await waitFor('document.querySelector(".review-current").textContent.includes("审核完成")');
  await waitFor('document.querySelector(".review-finding:first-of-type .review-single-recheck")?.disabled === false');
  assert.match(await evaluate('document.querySelector(".review-finding:first-of-type").textContent'), /REQ-002/u);
  await click('.review-finding:first-of-type .review-single-recheck');
  try {
    await waitFor('document.querySelector(".review-notice")?.textContent.includes("已独立复核") && document.querySelector(".review-findings").textContent.includes("高清原件已独立复核")');
  } catch (error) {
    throw new Error(error.message + ' ' + await evaluate('document.querySelector(".review-notice")?.textContent + " " + document.querySelector(".review-findings")?.textContent'));
  }
  await click('.review-heading-actions button:last-child');
  await waitFor('document.querySelector(".review-notice")?.textContent.includes("报告已导出")');
  assert.equal(exportCalls, 1);
  assert.match(fs.readFileSync(path.join(output, '合规报告验收.pdf')).subarray(0, 8).toString(), /^%PDF-/u);
  await click('.review-board-tabs button:nth-child(2)');
  await waitFor('document.querySelectorAll(".review-entry-user").length === 1');
  await evaluate(`(() => {
    const field = document.querySelector(".review-request");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "复核项目经理");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click('.review-composer-row > button');
  await waitFor('document.querySelectorAll(".review-entry-user").length === 2');
  await click('.review-composer-row > button');
  await waitFor('document.querySelector(".review-current").textContent.includes("审核已停止")');
  assert.equal(requests, 3);
}

app.whenReady().then(run).then(() => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ ok: true }));
  app.exit(0);
}, error => {
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ ok: false, error: error.stack }));
  app.exit(1);
});
