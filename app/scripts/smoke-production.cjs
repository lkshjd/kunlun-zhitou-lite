const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { extractRawText } = require('mammoth');
const { app, BrowserWindow } = require('electron');
const root = path.resolve(__dirname, '..');
const profile = path.join(root, '.cache', 'frontend-production-smoke-profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('appData', profile);
app.disableHardwareAcceleration();
process.env.APPDATA = profile;
process.env.KUNLUN_DEV_RESOURCES = path.join(root, 'resources');
delete process.env.ELECTRON_RENDERER_URL;
const errors = [];
app.on('web-contents-created', (_, contents) => {
  contents.on('console-message', msg => {
    if (msg.level === 'error') errors.push(msg.message);
  });
  contents.on('preload-error', (_, preload, error) => errors.push(preload + ': ' + error.message));
});
require('../electron/main.cjs');
const sleep = () => new Promise(resolve => setTimeout(resolve, 100));
async function until(window, expression) {
  for (let i = 0; i < 300; i++) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await sleep();
  }
  const state = await window.webContents.executeJavaScript(`JSON.stringify({ title: document.title,
    alerts: [...document.querySelectorAll('[role=alert]')].map(el => el.innerText), text: document.body.innerText.slice(0, 700) })`);
  throw new Error('Timed out: ' + expression + '\n' + state + '\n' + errors.join('\n'));
}
app.whenReady().then(async () => {
  for (let i = 0; i < 100 && !BrowserWindow.getAllWindows().length; i++) await sleep();
  const [window] = BrowserWindow.getAllWindows();
  assert.ok(window);
  const run = expression => window.webContents.executeJavaScript(expression);
  const wait = expression => until(window, expression);
  async function capture(name) {
    await run('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
    const image = await window.webContents.capturePage();
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(root, '.cache', name+'.png'), image.toPNG());
  }
  const nav = '.native-toolbar .tool-switch';
  async function switchTool(name) {
    await run(`{ const select=document.querySelector('${nav}'); select.value=${JSON.stringify(name)};select.dispatchEvent(new Event('change',{bubbles:true})); }`);
    await wait(`document.querySelector('${nav}').value === ${JSON.stringify(name)}`);
  }
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope + ' button:enabled')})]
    .find(b => b.textContent.trim() === ${JSON.stringify(label)} && b.getClientRects().length)`;
  async function click(scope, label) {
    const target = button(scope, label);
    await wait(`!!${target}`);
    await run(`${target}.click()`);
  }
  async function fill(selector, text) {
    const field = `document.querySelector(${JSON.stringify(selector + ':enabled')})`;
    await wait(`!!${field}?.getClientRects().length`);
    await run(`${field}.focus(); ${field}.select()`);
    await window.webContents.insertText(text);
    await wait(`${field}?.value === ${JSON.stringify(text)}`);
  }

  await wait(`document.title.includes('昆仑智投本地版') && !!document.querySelector('#bidTable') && !!window.yibiao?.technical?.read && !!document.querySelector('#root .tool-content')`);
  assert.ok(window.webContents.getURL().endsWith('/dist/index.html'));
  await run("desktopDesk.open('原件审核')");
  await wait("!!document.querySelector('.native-root:not([hidden]) .tool-switch')");
  assert.equal(await run("document.querySelectorAll('.app-header,.app-tabs,.app-shell').length"), 0);
  assert.equal(fs.existsSync(path.join(root,'dist','legacy')),false);
  assert.deepEqual(await run("[...document.querySelectorAll('.tool-switch option')].map(b=>b.value)"),
    ['商务标','技术方案','原件审核','系统设置','常驻台账','历史项目','原件索引']);
  await wait("document.querySelector('.tool-switch').value === '原件审核' && document.querySelector('.review-workspace')?.getBoundingClientRect().height > 300");
  for (const label of ['上传投标文件', '上传招标/答疑文件']) {
    await wait(`!!document.querySelector('.review-workspace button[aria-label="${label}"]:enabled')?.getClientRects().length`);
  }
  assert.equal(await run(`document.querySelector('.review-workspace').textContent.includes('PDF 检索与 OCR')`), false);

  assert.equal(await run(`[...document.querySelectorAll('.native-toolbar button')].filter(b=>b.textContent==='投标人资料').length`), 1);
  assert.equal(await run(`!!document.querySelector('#yb-bidder-profile-entry')`), false);
  await wait(`!!document.querySelector('.review-scope input:enabled')`);
  await run(`document.querySelector('.review-scope input').click()`);
  await wait(`document.querySelector('.review-library input:checked')` + ' !== null');
  await run(`document.querySelector('.review-library summary').click()`);
  await wait(`document.querySelector('.review-library input:checked')?.getClientRects().length > 0`);
  await run(`document.querySelector('.review-library input:checked').click()`);
  await run(`document.querySelector('.review-library summary').click()`);
  await wait(`!document.querySelector('.review-scope input:checked')`);
  await capture('review-smoke');
  await switchTool('技术方案');
  await wait(`!!document.querySelector('.studio-toolbar')`);
  if (await run(`!!document.querySelector('.studio-new')`)) await run(`document.querySelector('.studio-new').click()`);
  const projectName = `园区道路改造工程（${Date.now()}）`;
  const tender = '本项目为园区道路改造工程。技术标须明确工期安排和施工质量控制措施。';
  await fill('.studio-toolbar input[aria-label="新项目名称"]', projectName);
  await click('.studio-toolbar', '新建项目');
  await wait(`document.querySelector('.studio-toolbar select option:checked')?.textContent === ${JSON.stringify(projectName)}`);
  const id = await run(`document.querySelector('.studio-toolbar select').value`);
  assert.ok(id);
  const project = JSON.stringify(id);
  const load = () => run(`window.yibiao.bidStudio.load(${project})`);
  await click('.studio-intro', '粘贴正文');
  await fill('.studio-draft textarea[aria-label="招标正文"]', tender);
  await click('.studio-draft', '使用此招文');
  await wait(`document.querySelector('.tech-reader article')?.textContent.includes(${JSON.stringify(tender)})`);
  const initial = await load();
  assert.equal(initial.tender.text, tender);
  assert.equal(initial.technical?.chapters.length ?? 0, 0);

  await click('.tech-bar', '章节精修');
  await click('.technical-outline', '新增章节');
  const chapterTitle = '施工质量控制';
  const reference = '道路基层施工前，测量组按设计标高复核中线、边线与横坡，试验员核对进场材料的检验报告。按施工段设置取样点，逐段记录压实度和含水率。每道工序完成后，由质量负责人复核验收记录并签字归档。';
  // Let the new chapter finish loading before editing and committing its title.
  await wait(`!!${button('.tech-bar', '编写本章')}`);
  const titleInput = '.technical-outline input[aria-label="章节名称"]';
  await fill(titleInput, chapterTitle);
  await run(`document.querySelector(${JSON.stringify(titleInput)}).blur()`);
  await wait(`document.querySelector('.technical-outline .to-select')?.title === ${JSON.stringify(chapterTitle)}`);
  await click('.technical-outline', '参考');
  await click('.technical-outline', '原文');
  await fill('.technical-outline textarea[aria-label="参考原文"]', reference);
  // 新章首次读取完成后再推进项目版本，避免读写竞争。
  await wait(`!!${button('.tech-bar', '编写本章')}`);
  await click('.tech-bar', '保存');
  await wait(`document.querySelector('.tech-state')?.textContent.startsWith('版本 ') && !!${button('.tech-bar', '编写本章')}`);
  const saved = await load();
  assert.ok(saved.revision > initial.revision);
  assert.equal(saved.technical.chapters.length, 1);
  const chapter = saved.technical.chapters[0];
  assert.deepEqual([chapter.title, chapter.mode, chapter.strength, chapter.reference],
    [chapterTitle, 'reference', 'exact', reference]);

  // 原文模式走真实生成和保存路径，不需要模型或登录。
  await click('.tech-bar', '编写本章');
  await wait(`document.querySelector('.tech-status[role=status]')?.textContent === '已保存 1 章'`);
  const generated = await load();
  assert.ok(generated.revision > saved.revision);
  assert.ok(generated.technical.documents[chapter.id]?.token);
  const bytes = await run(`window.yibiao.technical.read(${project}, ${JSON.stringify(chapter.id)}, ${generated.revision})`);
  const { value } = await extractRawText({ buffer: Buffer.from(bytes) });
  assert.ok(value.includes(reference), `保存的 Word 正文与参考原文不符：${value}`);
  await wait(`document.querySelector('.word-pane .word-editor')?.getBoundingClientRect().height > 0`);
  const pane = name => `document.querySelector('.tech-views button[aria-label="${name}"]')`;
  const width = `document.querySelector('.tech-paper').clientWidth`;
  await wait(`!!document.querySelector('.word-editor canvas, .word-editor svg')`);
  await sleep();
  await capture('studio-smoke');
  const before = await run(width);
  await run(`window.smokeEditor = document.querySelector('.word-editor'); void 0`);
  for (const scale of [125, 0]) {
    await run(`(() => {
      const select = document.querySelector('.word-tools select');
      select.value = '${scale}'; select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await wait(`document.querySelector('.word-tools select').value === '${scale}'`);
    assert.ok(await run(`window.smokeEditor === document.querySelector('.word-editor')`));
  }
  await run(`${pane('章节目录')}.click()`);
  await wait(`${width} > ${before}+200`);
  await run(`${pane('章节目录')}.click()`);
  await wait(`${width} === ${before}`);
  const [w,h] = window.getContentSize();
  window.setContentSize(1040,720);
  await wait(`innerWidth<1220 && !document.querySelector('.technical-assistant').getClientRects().length`);
  assert.ok(await run(`${width} >= 740`));
  await capture('studio-compact');
  await run(`${pane('智能协作者')}.click()`);
  await wait(`document.querySelector('.technical-assistant').clientWidth >= 280 && !document.querySelector('.technical-outline').clientWidth`);
  await fill('.technical-assistant textarea', '复核质量指标');
  await run(`${pane('章节目录')}.click()`);
  await wait(`!document.querySelector('.technical-assistant').clientWidth`);
  await run(`${pane('智能协作者')}.click()`);
  await wait(`document.querySelector('.technical-assistant textarea').value === '复核质量指标' && document.querySelector('.technical-assistant').clientWidth`);
  assert.ok(await run(`window.smokeEditor === document.querySelector('.word-editor')`));
  window.setContentSize(w,h);

  // 历史阅读器使用旧版项目数据，在本次新建的隔离项目中准备一份旧版章节。
  const legacy = { outlineData: { outline: [{ id: '1', title: '历史施工方案' }] },
    contentGenerationSections: { '1': { content: '旧版技术标只读正文' } } };
  const legacyFile = require('../electron/utils/paths.cjs').getProjectTechnicalPlanFilePath(app, id);
  fs.writeFileSync(legacyFile, JSON.stringify(legacy), { flag: 'wx' });
  await switchTool('历史项目');
  await wait(`!!document.querySelector('.studio-history select option[value="${id}"]')`);
  await run(`(() => {
    const select = document.querySelector('.studio-history select');
    select.value = ${project};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(`document.querySelector('.history-reader article[aria-label="历史施工方案"]')?.textContent.includes('旧版技术标只读正文')`);
  assert.ok(await run(`document.querySelector('.studio-history header').innerText.includes('只读')`));
  assert.equal(await run(`document.querySelectorAll('.studio-history :is(input, textarea, [contenteditable=true], .word-editor)').length`), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(legacyFile, 'utf8')), legacy);
  assert.equal((await load()).revision, generated.revision);
  // Isolated profile and fake model directory: exercise the real preload without a paid request.
  await run(`window.yibiao.config.save({review_vision:{reuse_text_model:false}})`);
  const originalFetch = global.fetch;
  let imageRequests = 0;
  global.fetch = async (url, init) => {
    if (String(url) === 'https://models.invalid/v1/images/generations') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-key');
      assert.equal(JSON.parse(init.body).model, 'alias');
      imageRequests++;
      return Response.json({data:[{b64_json:'fixture'}]});
    }
    assert.equal(String(url), 'https://models.invalid/v1/models');
    return Response.json({models:['alias','flux-demo','qwen-vl', ...Array.from({length:300},(_,i)=>`base-${i}`)]});
  };
  await switchTool('系统设置');
  for (const [i, title, first] of [[1,'主','alias'],[3,'生图','flux-demo']]) {
    const scope = `.model-settings fieldset:nth-of-type(${i})`;
    await wait(`!!document.querySelector('${scope} input')`);
    await run(`(() => { const s=document.querySelector('${scope} select'); s.value='custom'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await fill(`input[aria-label="${title}模型地址"]`, 'https://models.invalid/v1');
    await fill(`input[aria-label="${title}模型 API 密钥"]`, 'fixture-key');
    await click(scope,'获取模型');
    await wait(`document.querySelector('${scope} [role=option]')?.textContent === '${first}'`);
    if (i===3) await capture('model-picker-smoke');
    await fill(`input[aria-label="${title}模型名称"]`, 'ALIAS');
    await wait(`document.querySelectorAll('${scope} [role=option]').length === 1`);
    await run(`document.querySelector('${scope} [role=option]').click()`);
    await wait(`document.querySelector('${scope} [role=combobox]').value === 'alias'`);
  }
  assert.equal(await run(`!!document.querySelector('.model-key-warning')`),false);
  assert.equal(await run("document.querySelectorAll('.model-settings fieldset').length"), 4);
  await click('.model-test', '测试生图模型');
  await wait(`document.querySelector('.model-test span')?.textContent === '已通过测试'`);
  assert.equal(imageRequests, 1);
  const saveSettings = async () => {
    await click('.model-settings footer','保存设置');
    await wait(`document.querySelector('.model-settings footer [role=status]')?.textContent.includes('已保存')`);
  };
  await saveSettings();
  const readConfig = () => run('window.yibiao.config.load()');
  const shared = await readConfig();
  assert.equal(Object.hasOwn(shared, 'review_vision'), false);
  for (const [profile, model] of [[shared, shared.model_name], [shared.image_model, shared.image_model.model_name]]) {
    assert.equal(profile.base_url, 'https://models.invalid/v1');
    assert.equal(profile.api_key, 'fixture-key');
    assert.equal(model, 'alias');
  }
  await fill('input[aria-label="生图模型地址"]','https://other.invalid/v1');
  await wait(`document.querySelector('[aria-label="生图模型 API 密钥"]').value === ''`);
  await fill('input[aria-label="生图模型 API 密钥"]','fixture-key');
  await wait(`!!document.querySelector('.model-key-warning') && !!document.querySelector('.model-test button:enabled')`);
  await saveSettings();
  assert.equal((await readConfig()).image_model.base_url, 'https://other.invalid/v1');
  global.fetch = originalFetch;
  assert.deepEqual(errors, []);
  console.log('Production React smoke passed: review uploads, project, tender, chapter save, DOCX readback, read-only history and model settings.');
  app.exit(0);
}).catch(error => { console.error(error, errors); app.exit(1); });
