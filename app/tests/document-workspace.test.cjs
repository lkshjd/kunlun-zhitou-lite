const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { resolveDocuments, documentJobId, resolveDocumentJobId, previewWord } = require('../electron/services/review/documentWorkspace.cjs');
const { fingerprint, jobKey, prepareWorkspace, resolveReviewReportSource } = require('../electron/services/review/workspaceStore.cjs');
const { loadReport, reportHtml } = require('../electron/services/reviewReportExport.cjs');

const resources = path.resolve(__dirname, '../resources');
const python = path.join(resources, 'ocr-v6/runtime-win-x64/python.exe');
const packages = path.join(resources, 'review-harness/site-packages');

test('mixed originals produce a stable workspace, ordered Word media, bounded previews and source-specific reports', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-mixed-review-'));
  const app = { getPath: () => folder };
  const directory = path.join(folder, 'review-codex-v1');
  const run = (cwd, ...args) => execFileSync(python, ['-B', '-X', 'utf8', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, PYTHONPATH: packages, KUNLUN_PDF_PACKAGES: packages },
  }).trim();
  try {
    run(folder, path.resolve(__dirname, 'fixtures/word-review-fixture.py'), folder);
    run(folder, '-c', [
      "import sys,os;sys.path.insert(0,os.environ['KUNLUN_PDF_PACKAGES']);import pymupdf", 'p = pymupdf.open()', 'p.new_page().insert_text((30, 50), "Bid content")',
      'p.new_page()', 'p.set_toc([[1,"Main",1]])', 'p.save("bid.pdf")',
      'q = pymupdf.open()', 'q.new_page().insert_text((30, 50), "Tender Amendment")', 'q.save("answer.pdf")',
    ].join('; '));
    const fileService = { getReviewAgentDocument: id => ({ filePath: path.join(folder, id) }) };
    const documents = await resolveDocuments(fileService, 'bid.pdf', ['sample.docx', 'answer.pdf'], fingerprint);
    const reordered = await resolveDocuments(fileService, 'bid.pdf', ['answer.pdf', 'sample.docx'], fingerprint);
    assert.deepEqual(documents, reordered);
    const digest = createHash('sha256').update(documents[0].hash + documents.slice(1).map(doc => doc.hash).sort().join('')).digest('hex');
    assert.equal(documentJobId(documents), digest);
    const old = await resolveDocuments(fileService, 'bid.pdf', ['answer.pdf'], fingerprint);
    const legacyId = jobKey(old.map(doc => doc.hash));
    assert.equal(await resolveDocumentJobId(old, directory, jobKey), documentJobId(old));
    await fs.mkdir(path.join(directory, 'runs'), { recursive: true });
    await fs.writeFile(path.join(directory, 'runs', legacyId + '.thread'), 'saved-thread');
    assert.equal(await resolveDocumentJobId(old, directory, jobKey), legacyId);
    const workspace = path.join(directory, 'jobs', digest);
    await fs.mkdir(workspace, { recursive: true });
    const stages = [];
    await prepareWorkspace({ workspace, documents, resources, directory, progress: event => stages.push(event.stage), elapsed: () => 0 });
    assert.ok(stages.includes('triage-ready'));
    const manifest = JSON.parse(await fs.readFile(path.join(workspace, 'work/manifest.json'), 'utf8'));
    assert.deepEqual(manifest.documents.map(doc => doc.doc_id), ['bid-1', 'rfp-1', 'rfp-2']);
    const [bid] = manifest.documents;
    assert.equal(bid.unit_count, 2);
    assert.deepEqual(bid.toc, [{ level: 1, title: 'Main', start: 1, end: 2 }]);
    assert.match(await fs.readFile(path.join(workspace, bid.content), 'utf8'), /=== PAGE 2 ===\n\[IMAGE_ONLY_PAGE]/);
    const entry = manifest.documents.find(doc => doc.type === 'docx');
    const tenderPdf = manifest.documents.find(doc => doc.role === 'rfp' && doc.type === 'pdf');
    assert.equal(entry.image_count, 2);
    assert.equal(entry.unit_count, 1504);
    assert.deepEqual(entry.toc.map(({ start, end }) => [start, end]), [[1, 1504], [4, 1504]]);
    const text = await fs.readFile(path.join(workspace, entry.content), 'utf8');
    assert.match(text, /正文前 \[IMG: media\/img_0001.png].*?\| 合并列.*?\| 左\\\|值<br>下一段 \| 右侧 \[IMG: media\/img_0002.png]/s);
    const word = await previewWord({ workspace, entry }, 'block:1490');
    assert.equal(word.blocks.length, 8);
    assert.equal(word.blocks[2].number, 1490);
    assert.match(word.blocks[2].markdown, /1486 张原稿/);
    const picture = await previewWord({ workspace, entry }, 'img:img_0001.png');
    const image = await fs.readFile(path.join(workspace, entry.content, '../media/img_0001.png'));
    assert.equal(picture.data, 'data:image/png;base64,' + image.toString('base64'));
    const sheet = run(workspace, 'doc_tools.py', 'sheet', entry.doc_id, '1', '8');
    const crop = run(workspace, 'doc_tools.py', 'image', entry.doc_id, 'img_0001.png', '--crop', '0,0,0.5,0.5');
    const pixels = run(workspace, '-c', [
      "import sys,os;sys.path.insert(0,os.environ['KUNLUN_PDF_PACKAGES']);from PIL import Image", 'import sys,json', 'sheet=Image.open(sys.argv[1])', 'crop=Image.open(sys.argv[2])',
      'print(json.dumps([sheet.size,crop.size,crop.getpixel((0,0))]))',
    ].join('; '), sheet, crop);
    const [sheetSize, cropSize, color] = JSON.parse(pixels);
    assert.deepEqual(sheetSize, [1464, 1020]);
    assert.deepEqual(cropSize, [48, 36]);
    assert.ok(color[2] >= 245 && color[0] <= 5, 'first embedded image should be blue');
    assert.equal(run(workspace, 'doc_tools.py', 'image', entry.doc_id, 'img_0001.png'),
      await fs.realpath(path.join(workspace, entry.content, '../media/img_0001.png')));
    const source = await resolveReviewReportSource(app, fileService, 'bid.pdf', undefined, ['answer.pdf', 'sample.docx']);
    await fs.mkdir(source.folder, { recursive: true });
    await fs.writeFile(path.join(source.folder, 'findings.jsonl'), JSON.stringify({
      req_id: 'R1', title: '范围', severity: 'general', status: 'pass', evidence: '跨文件佐证',
      rfp_refs: [{ doc_id: entry.doc_id, anchor: 'block:1490', label: '技术规范 第 1490 块' },
        { doc_id: tenderPdf.doc_id, anchor: 'page:1', label: '答疑 P1' }],
      bid_refs: [{ doc_id: 'bid-1', anchor: 'page:1', label: '投标 P1' }],
    }) + '\n');
    const report = await loadReport(source);
    assert.deepEqual(report.rows[0].pages, ['技术规范 第 1490 块', '答疑 P1', '投标 P1']);
    assert.match(reportHtml(report), /sample\.docx.*answer\.pdf|answer\.pdf.*sample\.docx/s);
  } finally {
    // Workspace snapshots are read-only on Windows.
    for (const name of await fs.readdir(folder, { recursive: true })) {
      if (/\.(pdf|docx)$/iu.test(name)) await fs.chmod(path.join(folder, name), 0o666);
    }
    await fs.rm(folder, { recursive: true, force: true });
  }
});
