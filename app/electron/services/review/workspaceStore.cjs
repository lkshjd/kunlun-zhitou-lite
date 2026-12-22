const { createHash, randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { prepareTextLayer } = require('./textLayerCache.cjs');
const { exec, runtimeEnvironment } = require('../codex/runtimeManager.cjs');
const { parseFinding } = require('../reviewFindings.cjs');
const { resolveDocuments, resolveDocumentJobId, prepareDocuments } = require('./documentWorkspace.cjs');
const reviewPlaybook = path.resolve(__dirname, '../../../review-harness/codex-AGENTS.md');

function jobKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

async function resolveReviewReportSource(app, fileService, bidId, tenderId, tenderIds) {
  if (Array.isArray(tenderIds)) {
    const documents = await resolveDocuments(fileService, bidId, tenderIds, fingerprint);
    const directory = path.join(app.getPath('userData'), 'review-codex-v1');
    const workspace = path.join(directory, 'jobs', await resolveDocumentJobId(documents, directory, jobKey));
    const manifest = await fs.readFile(path.join(workspace, 'work/manifest.json'), 'utf8');
    const files = JSON.parse(manifest).documents.map(doc => ({ name: doc.filename,
      ...(doc.type === 'pdf' ? { pageCount: doc.unit_count } : { blockCount: doc.unit_count }) }));
    return { folder: path.join(workspace, 'review'), bid: files[0], tenders: files.slice(1),
      originalPaths: documents.map(document => document.filePath) };
  }
  const [bid, tender] = await Promise.all([fileService.getReviewAgentDocument(bidId, 'bid'),
    tenderId ? fileService.getReviewAgentDocument(tenderId, 'tender') : null]);
  const hashes = await Promise.all([fingerprint(bid.filePath), tender && fingerprint(tender.filePath)]);
  const workspace = path.join(app.getPath('userData'), 'review-codex-v1', 'jobs', jobKey(hashes));
  const describe = async (document, file) => {
    if (!document) return null;
    const pageCount = document.pageCount ?? await require('../pdfToImages.cjs')
      .withReviewPdf(path.join(workspace, 'raw', file), pdf => pdf.numPages);
    return { name: path.basename(document.filePath), pageCount };
  };
  const [bidInfo, tenderInfo] = await Promise.all([describe(bid, 'bid.pdf'), describe(tender, 'rfp.pdf')]);
  return { folder: path.join(workspace, 'review'), bid: bidInfo, tender: tenderInfo,
    originalPaths: [bid.filePath, ...(tender ? [tender.filePath] : [])] };
}

async function importLegacyResults(directory, review, hashes, query, model, baseUrl) {
  const current = path.join(review, 'findings.jsonl');
  if (await fs.stat(current).catch(error => { if (error.code !== 'ENOENT') throw error; })) return null;
  for (const oldQuery of new Set([query, ''])) {
    const oldId = jobKey([...hashes, oldQuery, baseUrl, model]);
    const source = path.join(directory, 'jobs', oldId, 'review');
    const content = await fs.readFile(path.join(source, 'findings.jsonl'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!content?.trim()) continue;
    const copyIfPresent = async name => {
      try { await fs.copyFile(path.join(source, name), path.join(review, name)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    };
    const images = new Set(content.split('\n').map(line => parseFinding(line)?.image_path).filter(Boolean));
    if (images.size) await fs.mkdir(path.join(review, 'evidence'), { recursive: true });
    await Promise.all([...images].map(image => copyIfPresent(path.join('evidence', path.basename(image)))));
    await fs.writeFile(current, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
    return { query: oldQuery };
  }
  return null;
}

async function digestFile(file, signal) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file, { signal })) hash.update(data);
  return hash.digest('hex');
}


const documentDigests = new Map();
function fileStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
async function fingerprint(file, signal) {
  signal?.throwIfAborted();
  const stamp = fileStamp(await fs.stat(file, { bigint: true }));
  const cached = documentDigests.get(file);
  if (cached?.stamp === stamp) return cached.hash;
  const hash = await digestFile(file, signal);
  if (fileStamp(await fs.stat(file, { bigint: true })) !== stamp) {
    throw new Error('原件在读取期间发生变化，请重新导入。');
  }
  if (documentDigests.size >= 128) documentDigests.delete(documentDigests.keys().next().value);
  documentDigests.set(file, { stamp, hash });
  return hash;
}

async function snapshot(source, target, expected, signal) {
  const staged = target + '.' + randomUUID() + '.tmp';
  try {
    if (await fingerprint(target, signal) === expected) return;
    throw new Error('审核原件快照已变化。请重新选择文件。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    await fs.copyFile(source, staged);
    if (await digestFile(staged, signal) !== expected) throw new Error('原件在读取期间发生变化，请重新导入。');
    await fs.rename(staged, target);
    await fs.chmod(target, 0o444);
  } finally { await fs.rm(staged, { force: true }).catch(() => {}); }
}

const headingLine = /^[ \t]*(?:#{1,6}[ \t]+)?(?:第[一二三四五六七八九十百\d]+[章节篇部分][ \t　：:、]*|[（(]?[一二三四五六七八九十百\d]+(?:[.．][0-9]+)*[、.．）) \t　]+)?((?:封[ \t　]*面|目[ \t　]*录|投标函|报价|投标报价|开标一览|资格审查|资格证明|资格条件|营业执照|财务审计|财务状况|审计报告|人员|拟派人员|拟投入人员|项目管理机构|业绩|类似业绩|监理大纲|技术标|技术文件|技术方案|商务标|投标保证金)[^\r\n]{0,55}?)[ \t]*\r?$/gmu;
const placeholder = /\bX{3,}\b|待补充|待填写|【\s*请填写\s*】/iu;

function ranges(units) {
  const result = [];
  for (let i = 0; i < units.length; i++) {
    const first = units[i];
    while (units[i + 1] === units[i] + 1) i++;
    result.push(first === units[i] ? String(first) : first + '-' + units[i]);
  }
  return result;
}

function summarizeDocument(entry, content) {
  const pdf = entry.type === 'pdf';
  const markers = pdf ? /^=== PAGE ([1-9]\d*) ===\r?$/gmu : /^=== BLOCK ([1-9]\d*) ===\r?$/gmu;
  const lowText = [], emptyText = [], placeholders = [];
  const anchors = new Map();
  const addAnchor = (title, at, end) => {
    title = title.trim().slice(0, 100);
    const key = at + ':' + title;
    if (title && anchors.size < 80 && !anchors.has(key)) anchors.set(key, { title, at, ...(end === undefined ? {} : { end }) });
  };
  for (const { title, start, end } of (entry.toc ?? []).slice(0, 80)) addAnchor(title, start, end);
  let unitCount = 0;
  let textCount = 0;
  let previous;
  const scan = (marker, end) => {
    const unit = Number(marker[1]);
    unitCount = Math.max(unitCount, unit);
    const body = content.slice(marker.index + marker[0].length, end).trim();
    const plain = pdf ? (body === '[IMAGE_ONLY_PAGE]' ? '' : body) : body.replace(/\[IMG: media\/[^\]]+\]/gu, '');
    let characters = 0;
    for (const match of plain.matchAll(/[\p{L}\p{N}]/gu)) if (++characters === 30) break;
    if (characters) textCount++;
    if (pdf && characters < 30) lowText.push(unit);
    if (pdf && !plain) emptyText.push(unit);
    if (placeholders.length < 30 && placeholder.test(plain)) placeholders.push(unit);
    if (anchors.size < 80) for (const match of plain.matchAll(headingLine)) {
      addAnchor(match[1], unit);
      if (anchors.size >= 80) break;
    }
  };
  for (const marker of content.matchAll(markers)) {
    if (previous) scan(previous, marker.index);
    previous = marker;
  }
  if (previous) scan(previous, content.length);
  const { doc_id, role, type, filename, source } = entry;
  return { doc_id, role, type, filename, source, content: entry.content,
    ...(pdf ? { pageCount: entry.unit_count ?? unitCount, textPageCount: textCount, lowTextPageRanges: ranges(lowText) } :
      { blockCount: entry.unit_count ?? unitCount, textBlockCount: textCount }),
    anchors: [...anchors.values()].sort((a, b) => a.at - b.at),
    risks: { placeholderHits: placeholders, ...(pdf ? { emptyTextPageRanges: ranges(emptyText).filter(range => range.includes('-')).slice(0, 30) } : {}) } };
}

async function writeTriageMap(workspace, documents, signal, progress) {
  const began = performance.now();
  const summaries = await Promise.all(documents.map(async entry => summarizeDocument(entry,
    await fs.readFile(path.join(workspace, entry.content), { encoding: 'utf8', signal }))));
  const output = path.join(workspace, 'work/triage_map.json');
  const staged = output + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(staged, JSON.stringify({ version: 1, lowTextThreshold: 30,
      note: '页码为物理页。Word 使用文本块。无文字层或低文字仅是验图线索，不能直接判为空白或缺失。',
      documents: summaries }, null, 2) + '\n', { signal });
    signal?.throwIfAborted();
    await fs.rename(staged, output);
  } finally { await fs.rm(staged, { force: true }).catch(() => {}); }
  progress({ stage: 'triage-ready', duration_ms: Math.round(performance.now() - began) });
}

async function prepareWorkspace({ workspace, bid, tender, bidHash, rfpHash, documents, resources, directory, signal, progress, elapsed }) {
  if (documents) {
    const began = performance.now();
    const manifest = await prepareDocuments({ workspace, documents, resources, directory, signal, snapshot });
    await writeTriageMap(workspace, manifest.documents, signal, progress);
    return Math.round(performance.now() - began);
  }
  const stageDocument = async (doc, name, hash) => {
    if (!doc) return;
    const began = performance.now();
    progress({ stage: 'document-start', doc: name });
    await snapshot(doc.filePath, path.join(workspace, 'raw', name + '.pdf'), hash, signal);
    progress({ stage: 'document-ready', doc: name, duration_ms: Math.round(performance.now() - began), elapsed_ms: elapsed() });
  };
  const harness = path.join(resources, 'review-harness');
  await Promise.all([stageDocument(bid, 'bid', bidHash), stageDocument(tender, 'rfp', rfpHash),
    fs.copyFile(path.join(harness, 'pdf_tools.py'), path.join(workspace, 'pdf_tools.py')),
    fs.copyFile(reviewPlaybook, path.join(workspace, 'AGENTS.md')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return fs.copyFile(path.join(harness, 'codex-AGENTS.md'), path.join(workspace, 'AGENTS.md'));
    })]);
  const textStarted = performance.now();
  const { python, env } = runtimeEnvironment(resources, directory);
  const toolHash = await digestFile(path.join(workspace, 'pdf_tools.py'), signal);
  const exportText = (side, sourceHash) => prepareTextLayer({ workspace, side, sourceHash, toolHash,
    exportText: output => exec(python, ['-X', 'utf8', 'pdf_tools.py', 'export-text',
      'raw/' + side + '.pdf', output], { cwd: workspace, env, windowsHide: true, signal }) });
  const textExports = await Promise.allSettled([exportText('bid', bidHash), ...(tender ? [exportText('rfp', rfpHash)] : [])]);
  signal.throwIfAborted();
  const failedExport = textExports.find(result => result.status === 'rejected');
  if (failedExport) throw new Error('无法提取 PDF 文字层，请检查原件和本地审阅工具。', { cause: failedExport.reason });
  const inputs = [['bid', bid], ['rfp', tender]].flatMap(([role, doc]) => doc ? [{
    doc_id: role + '-1', role, type: 'pdf', filename: path.basename(doc.filePath),
    source: 'raw/' + role + '.pdf', content: 'work/' + role + '_text.txt',
  }] : []);
  await writeTriageMap(workspace, inputs, signal, progress);
  return Math.round(performance.now() - textStarted);
}

module.exports = { jobKey, resolveReviewReportSource, importLegacyResults, fingerprint, prepareWorkspace };
