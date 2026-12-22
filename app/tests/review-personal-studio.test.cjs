const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require('adm-zip');
const { documentJobId, resolveDocuments } = require('../electron/services/review/documentWorkspace.cjs');
const { fingerprint } = require('../electron/services/review/workspaceStore.cjs');
const { loadReport } = require('../electron/services/reviewReportExport.cjs');

const handlers = new Map();
let destination, html;
const electron = {
  nativeImage: undefined,
  ipcMain: { handle(name, fn) { assert.ok(!handlers.has(name), name); handlers.set(name, fn); } },
  app: { getPath: () => os.tmpdir() },
  dialog: { showSaveDialog: async () => ({ filePath: destination }) },
  BrowserWindow: class {
    static fromWebContents() { return null; }
    async loadURL(url) { html = Buffer.from(url.split(',')[1], 'base64').toString(); }
    webContents = { printToPDF: async () => Buffer.from('mock PDF') };
    destroy() {}
  },
};
require.cache[require.resolve('electron')] = { exports: electron };
const invoke = (channel, payload) => handlers.get(channel)({}, payload);
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'review-studio-'));
  t.after(async () => { handlers.clear(); await fs.rm(root, { recursive: true, force: true }); });
  return { root, app: { getPath: key => { assert.equal(key, 'userData'); return root; } } };
}

test('rule IPC persists ordered upserts, validates items and never overwrites damaged data', async t => {
  const { root, app } = await setup(t);
  const { registerReviewRulesIpc } = require('../electron/ipc/reviewRulesIpc.cjs');
  registerReviewRulesIpc({ app });
  const presets = require('../electron/services/review/presets.json');
  const initial = await invoke('review:listRules');
  assert.equal(initial.length, 6);
  assert.deepEqual(initial.map(rule => ({ label: rule.name, prompt: rule.items[0].prompt })), presets);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'review_rules.json'), 'utf8')), initial);
  const updated = { ...initial[0], name: '已修改的预设' };
  await invoke('review:saveRule', updated);
  handlers.clear(); registerReviewRulesIpc({ app });
  assert.deepEqual((await invoke('review:listRules'))[0], updated);
  for (const preset of initial) await invoke('review:deleteRule', preset.id);
  handlers.clear(); registerReviewRulesIpc({ app });
  assert.deepEqual(await invoke('review:listRules'), []);
  const rule = { id: 'r1', name: '签章', category: '商务', items: [{ id: 'a', name: '公章', prompt: '核对落款' }] };
  assert.deepEqual(await invoke('review:saveRule', rule), [rule]);
  const second = { ...rule, id: 'r2' };
  await invoke('review:saveRule', second);
  const edit = { ...rule, name: '签章核验' };
  assert.deepEqual(await invoke('review:saveRule', edit), [edit, second]);
  handlers.clear(); registerReviewRulesIpc({ app });
  assert.deepEqual(await invoke('review:listRules'), [edit, second]);
  for (const items of [[], [rule.items[0], rule.items[0]], [{ ...rule.items[0], prompt: ' ' }]]) {
    await assert.rejects(invoke('review:saveRule', { ...rule, items }), /规则/);
  }
  assert.deepEqual(await invoke('review:deleteRule', 'r1'), [second]);
  const file = path.join(root, 'review_rules.json');
  await fs.writeFile(file, '{');
  await assert.rejects(invoke('review:saveRule', rule), /规则/);
  assert.equal(await fs.readFile(file, 'utf8'), '{');
});

test('report IPC scopes decisions to latest task rows and preserves multi-file references and originals', async t => {
  const { root, app } = await setup(t);
  const names = { b: '投标.pdf', a: '答疑.pdf', w: '技术.docx' };
  for (const name of Object.values(names)) await fs.writeFile(path.join(root, name), name);
  const fileService = { async getReviewAgentDocument(id, role) {
    assert.equal(role, id === 'b' ? 'bid' : 'tender');
    return { filePath: path.join(root, names[id]) };
  } };
  const docs = await resolveDocuments(fileService, 'b', ['a', 'w'], fingerprint);
  const job = path.join(root, 'review-codex-v1', 'jobs', documentJobId(docs));
  const folder = path.join(job, 'review');
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(path.join(job, 'work'));
  await fs.writeFile(path.join(job, 'work/manifest.json'), JSON.stringify({ documents: docs.map(doc => ({ ...doc, unit_count: 9 })) }));
  const base = { req_id: 'RFP-3.2.4', severity: 'mandatory_star', status: 'pass', title: '原始标题', evidence: '原始依据',
    rfp_refs: docs.slice(1).map(doc => ({ doc_id: doc.doc_id, anchor: doc.type === 'pdf' ? 'page:1' : 'block:2',
      label: doc.type === 'pdf' ? '答疑 P1' : '技术 第2块' })), bid_pages: [2, 3] };
  const rows = [base, { ...base, status: 'fail', next_action: '补盖公章' },
    { ...base, req_id: '缺件', status: 'not_found', title: '补附件' },
    { ...base, req_id: '复核', status: 'needs_human_review', title: '核原文' },
    { ...base, req_id: '通过', title: '已通过项目', summary: '已核实' },
    { ...base, req_id: '剔除', status: 'fail', title: '不应导出' }];
  const input = rows.map(row => JSON.stringify(row)).join('\n');
  const findings = path.join(folder, 'findings.jsonl');
  await fs.writeFile(findings, input);
  const longEvidence = '人工通过依据'.repeat(45) + '结尾核验';
  const decisions = {
    [base.req_id]: { accepted: true, title: '新标题<&>', evidence: '新依据', status: 'pass', severity: 'general', bid_pages: [55] },
    通过: { accepted: true, evidence: longEvidence }, 剔除: { accepted: false },
    陌生: { accepted: true, title: '伪造结论' }, 缺件: { title: '非法修改' },
  };
  const source = { folder, bid: { name: names.b, pageCount: 9 } };
  assert.deepEqual((await loadReport(source)).counts, [5, 2, 2, 1]);
  const report = await loadReport(source, new Date(), decisions);
  assert.deepEqual(report.counts, [4, 1, 2, 1]);
  assert.equal(report.rows[0].severity, 'mandatory_star');
  assert.equal(report.rows[0].evidence, '新依据');
  assert.equal(report.rows[0].summary, '新依据');
  assert.doesNotMatch(JSON.stringify(report.actions), /已通过项目|不应导出/);
  require('../electron/ipc/exportIpc.cjs').registerExportIpc({ app, fileService });
  const save = (format, overrides = decisions) => invoke('export:review-report', { bidId: 'b', tenderIds: ['w', 'a'], format, decisions: overrides });
  for (const format of ['docx', 'pdf']) {
    destination = path.join(root, '输出.' + format);
    const result = await save(format);
    assert.equal(result.success, true, result.message);
    const content = format === 'pdf' ? html : new AdmZip(destination).readAsText('word/document.xml');
    assert.match(content, /行动清单.*需修正内容（1 条）.*新标题&lt;&amp;&gt;.*补盖公章.*需补充材料（1 条）.*补附件.*需澄清事项（1 条）.*核原文.*新依据/su);
    for (const part of ['人工通过依据', '结尾核验', '技术.docx', '答疑.pdf', '答疑 P1', '技术 第2块', '投标 P2–P3']) assert.ok(content.includes(part), part);
    assert.doesNotMatch(content, /不应导出|伪造结论|非法修改|原始标题|P55/u);
  }
  for (const name of Object.values(names)) {
    destination = path.join(root, name);
    assert.match((await save(path.extname(name).slice(1))).message, /不能覆盖/);
    assert.equal(await fs.readFile(destination, 'utf8'), name);
  }
  destination = path.join(root, '空.pdf');
  assert.equal((await save('pdf', Object.fromEntries(rows.map(row => [row.req_id, { accepted: false }])))).success, false);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  assert.equal(await fs.readFile(findings, 'utf8'), input);
});
