const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'dist');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kunlun-business-ui-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();

const project = { id: 'project-1', updatedAt:new Date().toISOString(), name: '示例项目' };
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
ipcMain.handle('registry:load', () => ({tables:{people:[],performance:[]}}));
ipcMain.handle('project:list', () => [project]);
ipcMain.handle('project:get-active', () => project.id);
ipcMain.handle('review:listRules', () => []);
ipcMain.handle('registry:list', () => [{ id: 'company-1', name: '示例公司' }]);
ipcMain.handle('export:listPresets', () => []);
ipcMain.handle('business:restoreTemplates', () => ({
  bundle: { token: 'bundle-1', names: ['第一册.docx'] }, stages: ['codex-plan'], missingNames: [],
}));
const fixture = {
  version: 1, revision: 1, tender: { name: '招标文件', text: '招标正文' },
  business: {
    companyId: 'company-1', folder: 'example', files: ['商务标.docx'],
    fields: {}, deadline: '', sources: [
      {slotId:'c1',label:'营业执照',source_doc_id:71,source_page:1},
      {slotId:'c2',label:'投标保证金',source_supplement:'当期/回单.pdf',source_page:2},
    ], people: [],
    exceptions: [
      { label: '联系人', code: 'field', detail: '第一册缺少联系人' },
      { label: '联系人', code: 'conflict', detail: '联系人存在冲突' },
      { label: '项目编号', code: 'field', detail: '项目编号未填写' },
      { label: '联系人', code: 'field', detail: '第二册缺少联系人' },
      { label: '授权日期', code: 'missing', slotId: '第三册#A1', detail: '第三册缺少授权日期' },
      { label: '法人身份证', code: 'evidence-note', status: 'inserted-review', detail: '仅找到正面' },
      { label: '企业业绩', code: 'score-risk', detail: '业绩可能不计分' },
      { label: '获奖材料', code: 'review', detail: '需人工确认' },
      { label: '资质证书', code: 'missing', status: 'inserted-review', detail: '已插入，需确认有效期' },
      { label: '暗标', code: 'blind', detail: '发现公司名称' },
    ],
  },
};
ipcMain.handle('studio:load', () => fixture);
ipcMain.handle('business:loadFieldTemplates', () => ({ revision: 0, items: [] }));
const finish = Promise.withResolvers();
const received = [];
ipcMain.handle('business:run', () => finish.promise);
ipcMain.handle('business:steer', (_, id, message) => {
  received.push([id, message]);
  return true;
});

async function until(evaluate, expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for ${expression}`);
}

async function run() {
  const win = new BrowserWindow({ show: false, width: 1200, height: 900,
    webPreferences: { preload: path.join(root, 'electron', 'preload.cjs'), backgroundThrottling: false } });
  try {
    const evaluate = script => win.webContents.executeJavaScript(script);
    await win.loadFile(path.join(dist, 'index.html'));
    await until(evaluate, "!!document.querySelector('#bidTable')");
    await evaluate("desktopDesk.open('原件审核')");
    await until(evaluate, "!!document.querySelector('.native-root:not([hidden]) .tool-switch')");
    await evaluate("{const s=document.querySelector('.tool-switch');s.value='商务标';s.dispatchEvent(new Event('change',{bubbles:true}));}");
    await until(evaluate, "!!document.querySelector('.biz-retry option[value=evidence]')");

    assert.equal(await evaluate("document.querySelector('.biz-volumes li').textContent"), '第一册.docx');
    await evaluate("document.querySelector('.biz-search input').focus()");
    await win.webContents.insertText('回单');
    await until(evaluate, "document.querySelectorAll('.biz-source-list button').length === 1");
    assert.match(await evaluate("document.querySelector('.biz-source-list button').textContent"), /保证金/);
    win.setSize(720, 860);
    await until(evaluate, "document.querySelector('.biz-volumes').getBoundingClientRect().top >= document.querySelector('.biz-settings').getBoundingClientRect().bottom - 1");
    assert.equal(await evaluate("document.querySelector('.biz-page').scrollWidth <= document.querySelector('.biz-page').clientWidth"), true);
    win.setSize(1200, 900);

    assert.equal(await evaluate("document.querySelector('.biz-output > div > h3').textContent"), '待拍板 · 关键 2 项 · 复核 4 项 · 占位 4 项');
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.biz-issue-priority'), section => [
      section.querySelector('.biz-issue-heading').textContent,
      section.querySelector('p').checkVisibility({ contentVisibilityAuto: true }),
    ])`), [
      ['关键缺件与风险 · 2 项', true],
      ['评分提醒与已插图复核 · 4 项', true],
      ['未填字段与模板占位 · 4 项', false],
    ]);
    assert.equal(await evaluate("document.querySelector('details[data-priority=placeholder]').open"), false);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.biz-issue-group'), group => ({
      label: group.querySelector('summary').textContent, open: group.open,
      visibleDetails: group.querySelector('p').checkVisibility({ contentVisibilityAuto: true }),
    }))`), [{ label: '联系人 · 2 项 未填字段', open: false, visibleDetails: false }]);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.biz-issue-priority > .biz-issue'), row => [
      row.querySelector('strong').textContent, row.querySelector('p').textContent, !!row.querySelector('button'),
    ])`), [
      ['联系人', '联系人存在冲突', false],
      ['暗标', '发现公司名称', false],
      ['法人身份证', '仅找到正面', false],
      ['企业业绩', '业绩可能不计分', false],
      ['获奖材料', '需人工确认', false],
      ['资质证书', '已插入，需确认有效期', false],
      ['项目编号', '项目编号未填写', true],
      ['授权日期', '第三册缺少授权日期', true],
    ]);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.biz-issue-badge'), el => [el.textContent, el.dataset.tone])"), [
      ['需处理', 'danger'], ['暗标风险', 'danger'], ['已装入待复核', 'info'], ['评分风险', 'warning'],
      ['人工复核', 'info'], ['已装入待复核', 'info'], ['未填字段', 'muted'], ['未填字段', 'muted'], ['缺失待补', 'muted'],
    ]);
    assert.equal(await evaluate("document.querySelector('.biz-retry option[value=assemble]').disabled"), false);
    assert.match(await evaluate("document.querySelector('.biz-retry option[value=evidence]').textContent"), /清除已缓存的证据/u);

    await evaluate("document.querySelector('details[data-priority=placeholder] > summary').click()");
    await evaluate("document.querySelector('.biz-issue-group summary').click()");
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.biz-issue-group[open] p'), row => row.textContent)`),
      ['第一册缺少联系人', '第二册缺少联系人']);
    await evaluate("document.querySelector('.biz-issue-group[open] button').click()");
    await until(evaluate, "document.activeElement?.name === '联系人'");
    await evaluate("document.querySelector('.biz-issue-group summary').click()");
    assert.equal(await evaluate("document.querySelector('.biz-issue-group').open"), false);

    assert.equal(await evaluate("!!document.querySelector('.codex-steer')"), false);
    await until(evaluate, "!!document.querySelector('.biz-primary:enabled')");
    await evaluate("document.querySelector('.biz-primary').click()");
    await until(evaluate, "!!document.querySelector('.codex-steer input')");
    await evaluate("document.querySelector('.codex-steer input').focus()");
    await win.webContents.insertText('重点核验人员资质');
    await until(evaluate, "document.querySelector('.codex-steer input').value === '重点核验人员资质'");
    assert.equal(await evaluate("document.querySelector('.codex-steer input').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', isComposing:true, bubbles:true, cancelable:true}))"), false);
    assert.equal(received.length, 0);
    await evaluate("document.querySelector('.codex-steer').requestSubmit()");
    await until(evaluate, "document.querySelector('.codex-steer input').value === ''");
    assert.deepEqual(received[0], [project.id, '重点核验人员资质']);
    await evaluate("document.querySelector('.codex-steer-quick').click()");
    await until(evaluate, "document.querySelector('.codex-steer-quick:enabled') !== null");
    assert.equal(received[1]?.[0], project.id);
    assert.match(received[1][1], /assembly_plan\.json.*exceptions/);
    finish.resolve(fixture.business);
    await until(evaluate, "!document.querySelector('.codex-steer')");
  } finally {
    win.destroy();
  }
}

app.whenReady().then(run).then(() => {
  console.log('Business exception grouping, field shortcut and live steering verified');
  app.exit(0);
}, error => {
  console.error(error);
  app.exit(1);
});
