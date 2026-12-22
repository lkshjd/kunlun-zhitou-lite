const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { fingerprint, prepareWorkspace } = require('../electron/services/review/workspaceStore.cjs');

test('unified workspace builds triage from a 1500-page text layer and Word blocks', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-triage-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const workspace = path.join(folder, 'job');
  const resources = path.resolve(__dirname, '../resources');
  const signal = new AbortController().signal;
  const buildEntry = async (role, type, content, data) => {
    const doc_id = role + '-1';
    const filename = doc_id + '.' + type;
    const filePath = path.join(folder, filename);
    await fs.writeFile(filePath, 'snapshot fixture ' + filename);
    const entry = { doc_id, role, type, filename, hash: await fingerprint(filePath, signal), source: 'raw/' + role + '/' + filename };
    const textFile = 'work/' + role + '/' + doc_id + '/content.md';
    const target = path.join(workspace, textFile);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
    return { document: { ...entry, reviewId: doc_id, filePath }, manifest: { ...entry, content: textFile, ...data } };
  };
  const pages = Array.from({ length: 1500 }, (_, i) => {
    const page = i + 1;
    const body = [2, 3, 6].includes(page) ? '[IMAGE_ONLY_PAGE]' : page === 4 ? '印章' :
      (page < 140 ? '第十二章 投标函\n' : '') + (page < 100 ? 'XXX 待补充 待填写 【请填写】\n' : '') + '本工程实质性响应内容。'.repeat(120);
    return '=== PAGE ' + page + ' ===\n' + body + '\n\n';
  }).join('');
  const [bid, rfp] = await Promise.all([
    buildEntry('bid', 'pdf', pages, { unit_count: 1500, toc: [{ title: '原件书签', start: 1, end: 10 }] }),
    buildEntry('rfp', 'docx', '=== BLOCK 1 ===\n## 资格审查\n请提供【请填写】材料\n\n=== BLOCK 2 ===\n[IMG: media/img_0001.png]\n\n',
      { unit_count: 2, toc: [] }),
  ]);
  await fs.writeFile(path.join(workspace, 'work/manifest.json'), JSON.stringify({ version: 1, documents: [bid.manifest, rfp.manifest] }));
  const events = [];
  await prepareWorkspace({ workspace, documents: [bid.document, rfp.document], resources, directory: folder,
    signal, progress: event => events.push(event) });
  const triage = JSON.parse(await fs.readFile(path.join(workspace, 'work/triage_map.json'), 'utf8'));
  const [pdf, word] = triage.documents;
  assert.equal(pdf.pageCount, 1500);
  assert.equal(pdf.textPageCount, 1497);
  assert.deepEqual(pdf.lowTextPageRanges, ['2-4', '6']);
  assert.deepEqual(pdf.risks.emptyTextPageRanges, ['2-3']);
  assert.equal(pdf.anchors.length, 80);
  assert.deepEqual(pdf.anchors.slice(0, 2), [{ title: '原件书签', at: 1, end: 10 }, { title: '投标函', at: 1 }]);
  assert.deepEqual(pdf.risks.placeholderHits, [1, 5, ...Array.from({ length: 28 }, (_, i) => i + 7)]);
  assert.equal(word.blockCount, 2);
  assert.equal(word.textBlockCount, 1);
  assert.equal(word.pageCount, undefined);
  assert.deepEqual(word.anchors, [{ title: '资格审查', at: 1 }]);
  assert.deepEqual(word.risks.placeholderHits, [1]);
  const elapsed = events.find(event => event.stage === 'triage-ready').duration_ms;
  t.diagnostic('1500 页文字层预检：' + elapsed + ' ms');
  assert.ok(elapsed < 500, '1500 页确定性预检应低于 500 ms');
});
