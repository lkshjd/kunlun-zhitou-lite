const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const profile = process.env.KUNLUN_RENDERER_SMOKE_PROFILE || path.join(root, '.cache', 'frontend-renderer-smoke');
app.disableHardwareAcceleration();
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('appData', profile);
const rendererErrors = [];
const calls = [];
let stopReview;
const finding = { req_id:'R1', title:'核对有效期', severity:'general', status:'pass',
  evidence:'有效期和原件一致', bid_pages:[1], rfp_pages:[], evidenceToken:'smoke-token' };
const filterFindings = [
  { req_id: 'R2', title: '重点条款不符合', severity: 'mandatory_star', status: 'fail' },
  { req_id: 'R3', title: '普通条款不符合', severity: 'general', status: 'fail' },
  { req_id: 'R4', title: '重点条款待复核', severity: 'mandatory_star', status: 'needs_human_review' },
  { req_id: 'R5', title: '普通条款缺少证据', severity: 'general', status: 'not_found' },
].map(row => ({ ...row, evidence: '筛选测试', bid_pages: [], rfp_pages: [] }));
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    calls.push({ channel, args });
    return fn(event, ...args);
  });
}
let tenderImports = 0;
const dropPaths = ['拖入的澄清.pdf', '拖入的规范.docx'].map(name => path.join(profile, name));
for (const file of dropPaths) fs.writeFileSync(file, 'drag and drop fixture');
ipcMain.handle('bidder-profile:load', (_,p) => ({projectId:p.projectId,profile:{facts:{}}}));
ipcMain.handle('workbench:store', (_,op) => {
  if(op==='list')return [];
  if(op==='migrated')return true;
  if(op==='prefRead'||op==='binding')return undefined;
  throw Error('Unexpected storage operation '+op);
});
ipcMain.handle('studio:runningStatus', () => ({business:[], technical:[]}));
ipcMain.handle('doc-index:health', () => ({available:false}));
ipcMain.handle('config:load', () => ({}));
ipcMain.handle('project:list', () => []);
ipcMain.handle('project:get-active', () => null);
ipcMain.handle('registry:list', () => []);
handle('review:listRules', () => []);
handle('file:import-document', (_, id, role, agent, multiple, paths) => {
  if (paths) {
    assert.equal(agent, true);
    assert.deepEqual(paths, dropPaths);
    if (role === 'bid') return { success: false, message: '投标文件每次只能添加一份' };
    assert.deepEqual([role, multiple], ['tender', true]);
    return { success: true, documents: paths.map((file, index) => ({
      success: true, file_name: path.basename(file), file_path: file, review_id: 'dropped-' + index,
    })) };
  }
  if (role === 'tender') {
    assert.equal(multiple, true);
    const files = [{ success: true, file_name: '招标正文.pdf', review_id: 'tender-pdf' },
      { success: true, file_name: '技术规范.docx', review_id: 'tender-word' }];
    return { success: true, documents: tenderImports++ ? [{ success: true, file_name: '临时答疑.docx', review_id: 'extra' }] : files };
  }
  assert.equal(role, 'bid');
  assert.equal(agent, true);
  assert.ok(id);
  return { file_name:'测试原件.pdf', success:true, review_id:'bid-1', review_agent:true };
});
handle('file:preview-review-document', (_, id, role, page) => {
  if (role === 'tender') {
    if (id === 'tender-pdf') return { kind: 'image', data: image, page, total: 3 };
    if (typeof page === 'string' && page.startsWith('img:')) return { kind: 'image', data: image };
    const block = Number(page.slice(6));
    return { kind: 'word', block, start: block, end: block, total: 1504,
      blocks: [{ number: block, markdown: block === 1490 ? '验收定位 [IMG: media/img_0001.png]' : '正文' }],
      toc: [{ title: '末章', level: 1, start: 1490, end: 1504 }] };
  }
  assert.deepEqual([id,role,page],['bid-1','bid',1]);
  return { kind:'image', data:image, page, total:2 };
});
handle('file:open-review-document', (_, id, role) => assert.deepEqual([id, role], ['tender-word', 'tender']));
handle('file:preview-review-evidence', (_, token) => {
  assert.equal(token,'smoke-token');
  return { kind:'image', data:image };
});
handle('file:run-review-agent',async(event,id,payload)=>{
  assert.equal(payload.bidId,'bid-1');
  if (payload.tenderIds.length) {
    assert.deepEqual(payload.tenderIds, ['tender-pdf', 'tender-word']);
    event.sender.send('file:review-agent-progress', id, { stage: 'document-map', documents: [
      { doc_id: 'bid-1', reviewId: 'bid-1' }, { doc_id: 'rfp-1', reviewId: 'tender-word' },
      { doc_id: 'rfp-2', reviewId: 'tender-pdf' },
    ] });
    event.sender.send('file:review-agent-progress', id, { stage: 'finding', finding: { ...finding, evidenceToken: undefined,
      title: '混合材料核验', rfp_refs: [{ doc_id: 'rfp-1', label: '规范 §末章', anchor: 'block:1490' },
        { doc_id: 'rfp-2', label: '正文 P3', anchor: 'page:3' },
        { doc_id: 'rfp-1', label: '规范 图0001', anchor: 'img:img_0001.png' }],
    } });
    await new Promise(resolve => setTimeout(resolve, 120));
    return '混合审核完成';
  }
  if (payload.reqId) {
    assert.equal(payload.reqId, 'R1');
    return { finding, summary: '复核完成' };
  }
  if (payload.query === '检查签字') {
    const count = calls.filter(row => row.channel === 'file:run-review-agent' && row.args[1].query === payload.query).length;
    if (count === 1) return new Promise((_, reject) => {
      stopReview = { id, reject };
    });
    return '续审完成';
  }
  assert.equal(payload.query,'核对有效期');
  for (const row of [finding, ...filterFindings]) {
    event.sender.send('file:review-agent-progress', id, { stage: 'finding', finding: row });
  }
  await new Promise(resolve => setTimeout(resolve, 120));
  return '审核完成';
});
handle('file:stop-review-agent', (_, id) => {
  assert.equal(id, stopReview?.id);
  stopReview.reject(new Error('审核已停止'));
  stopReview = undefined;
});
handle('export:review-report',(_,payload)=>{
  assert.deepEqual([payload.bidId, payload.tenderIds], ['bid-1', []]);
  assert.ok(['docx', 'pdf'].includes(payload.format));
  return { success: true, fileName: '审核报告.' + payload.format };
});

async function until(win, expression) {
  for (let i=0;i<100;i++) {
    if (await win.webContents.executeJavaScript(expression)) return;
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  throw new Error('Renderer condition timed out: '+expression+'; '+rendererErrors.join('\n')+'; '+JSON.stringify(calls)+'; '+await win.webContents.executeJavaScript('document.body.innerText'));
}
function click(win,label) {
  return win.webContents.executeJavaScript("document.querySelectorAll('button').forEach(b => { if (b.textContent.trim() === "+JSON.stringify(label)+") b.click(); })");
}

app.whenReady().then(async()=>{
  const win = new BrowserWindow({ show:false, width:1360, height:940,
    webPreferences:{ contextIsolation:true, nodeIntegration:false, preload:path.join(root,'electron','preload.cjs') } });
  win.webContents.on('console-message',details=>{
    if (details.level==='error') rendererErrors.push(details.message);
  });
  win.webContents.on('preload-error',(_event,preload,error)=>rendererErrors.push(preload+': '+error.message));
  win.webContents.on('render-process-gone',(_event,details)=>rendererErrors.push(JSON.stringify(details)));
  await win.loadFile(path.join(root,'dist','index.html'));
  await until(win,"document.title.includes('昆仑智投本地版') && !!document.querySelector('#bidTable') && !!window.yibiao");
  await win.webContents.executeJavaScript("desktopDesk.open('原件审核')");
  await until(win,"!!document.querySelector('.native-root:not([hidden]) .review-workspace')");
  await until(win,"!!document.querySelector('.review-workspace')");
  await win.webContents.executeJavaScript("document.querySelector('button[aria-label=\"上传投标文件\"]').click()");
  await until(win,"document.querySelector('button[aria-label=\"预览投标文件\"]') && document.querySelector('.review-preview img')");
  await win.webContents.executeJavaScript("document.querySelector('textarea[aria-label=审核要求]').focus()");
  await win.webContents.insertText('核对有效期');
  await until(win, "Array.from(document.querySelectorAll('button')).some(b => b.textContent === '开始审核' && !b.disabled)");
  await click(win,'开始审核');
  await until(win,"document.querySelector('.review-findings').textContent.includes('核对有效期')");
  const expectedFilters = [
    ['全部 (5)', ['核对有效期', ...filterFindings.map(row => row.title)]],
    ['★ 废标风险 (1)', ['重点条款不符合']],
    ['其他不符合 (1)', ['普通条款不符合']],
    ['待复核 (2)', ['重点条款待复核', '普通条款缺少证据']],
    ['通过 (1)', ['核对有效期']],
  ];
  await until(win, `JSON.stringify([...document.querySelectorAll('.review-filter')].map(b => b.textContent)) === ${JSON.stringify(JSON.stringify(expectedFilters.map(([label]) => label)))}`);
  for (const [label, titles] of expectedFilters) {
    await click(win, label);
    await until(win, `(() => {
      const list = document.querySelector('.review-findings').textContent;
      return ${JSON.stringify(expectedFilters[0][1])}.every(title =>
        list.includes(title) === ${JSON.stringify(titles)}.includes(title));
    })()`);
  }
  await click(win, '通过 (1)');
  await until(win, "Array.from(document.querySelectorAll('button')).some(b => b.textContent === '导出 Word' && !b.disabled)");
  await click(win,'导出 Word');
  await until(win,"document.querySelector('.review-export-notice').textContent.includes('审核报告.docx')");
  await click(win, '导出 PDF');
  await until(win, "document.querySelector('.review-export-notice').textContent.includes('审核报告.pdf')");
  await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('.review-findings button')).find(b => b.textContent === '证据原图')?.click()");
  await until(win, "!!document.querySelector('img[alt=条款证据原图]')");
  await click(win, '单条复核');
  await until(win, "document.querySelector('.review-notice')?.textContent.includes('已独立复核 R1')");
  await click(win, '全部 (5)');
  await win.webContents.executeJavaScript("document.querySelector('textarea[aria-label=审核要求]').focus()");
  await win.webContents.insertText('检查签字');
  await until(win, "Array.from(document.querySelectorAll('button')).some(b => b.textContent === '发送' && !b.disabled)");
  await click(win, '发送');
  await until(win, "!!document.querySelector('.review-action-stop')");
  assert.ok(stopReview);
  await click(win, '停止');
  await until(win, "!!document.querySelector('.review-retry-action')");
  await click(win, '继续审核');
  await click(win, '追问对话');
  await until(win, "document.querySelector('.review-log-scroll')?.textContent.includes('续审完成')");
  const chooseTender = () => win.webContents.executeJavaScript("document.querySelector('button[aria-label=\"上传招标/答疑文件\"]').click()");
  await chooseTender();
  await until(win, "document.querySelector('.review-files').textContent.includes('技术规范.docx')");
  await chooseTender();
  await until(win, "document.querySelector('.review-files').textContent.includes('临时答疑.docx')");
  await win.webContents.executeJavaScript("document.querySelector('button[aria-label=\"移除招标/答疑文件 临时答疑.docx\"]').click()");
  await until(win, "!document.querySelector('.review-files').textContent.includes('临时答疑.docx')");
  await click(win, '风险审核');
  await click(win, '开始审核');
  await until(win, "document.querySelector('.review-findings')?.textContent.includes('混合材料核验')");
  await click(win, '规范 §末章');
  await until(win, "document.querySelector('.review-word-block.is-highlighted')?.dataset.anchor === 'block:1490'");
  assert.ok(calls.some(row => row.channel === 'file:preview-review-document' && row.args.join('/') === 'tender-word/tender/block:1490'));
  await click(win, '用系统默认软件打开原件');
  await click(win, '正文 P3');
  await until(win, "!!document.querySelector('img[alt=\"招标文件 第 3 页\"]')");
  await click(win, '规范 图0001');
  await until(win, "!!document.querySelector('img[alt=\"img_0001.png\"]')");
  // Attach local files through Chromium so the actual preload resolves native paths.
  const debuggerClient = win.webContents.debugger;
  debuggerClient.attach();
  try {
    await win.webContents.executeJavaScript("document.body.insertAdjacentHTML('beforeend', '<input id=drop-fixture type=file multiple hidden>')");
    const { root: documentRoot } = await debuggerClient.sendCommand('DOM.getDocument');
    const { nodeId } = await debuggerClient.sendCommand('DOM.querySelector', { nodeId: documentRoot.nodeId, selector: '#drop-fixture' });
    await debuggerClient.sendCommand('DOM.setFileInputFiles', { nodeId, files: dropPaths });
    const drop = button => win.webContents.executeJavaScript(`(() => {
      const files = new DataTransfer();
      for (const file of document.querySelector('#drop-fixture').files) files.items.add(file);
      const zone = document.querySelector('button[aria-label="' + ${JSON.stringify(button)} + '"]').closest('.review-file');
      return zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));
    })()`);
    await until(win, "Array.from(document.querySelectorAll('button')).some(b => b.getAttribute('aria-label') === '上传招标/答疑文件' && !b.disabled)");
    assert.equal(await drop('更换投标文件'), false);
    await until(win, "document.querySelector('.graft-notice')?.textContent.includes('投标文件每次只能添加一份')");
    assert.equal(await drop('上传招标/答疑文件'), false);
    await until(win, "['招标正文.pdf','拖入的澄清.pdf','拖入的规范.docx'].every(name => document.querySelector('.review-files').textContent.includes(name))");
  } finally {
    debuggerClient.detach();
  }
  for (const channel of [
    'file:import-document', 'file:preview-review-document', 'file:preview-review-evidence',
    'file:run-review-agent', 'file:stop-review-agent', 'export:review-report',
    'file:open-review-document',
  ]) {
    assert.ok(calls.some(row=>row.channel===channel),channel);
  }
  assert.deepEqual(rendererErrors,[]);
  console.log('Production renderer and real preload passed import, multi-file drop, previews, finding stream, recheck, follow-up, stop/resume, mixed-file jumps and both export fixture formats.');
  win.destroy();
  app.quit();
}).catch(error=>{console.error(error, { calls, rendererErrors });app.exit(1);});
