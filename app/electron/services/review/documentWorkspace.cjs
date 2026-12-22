const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { exec, runtimeEnvironment } = require('../codex/runtimeManager.cjs');

const harness = path.resolve(__dirname, '../../../review-harness');

function describeDocument(document, role, index, hash, reviewId) {
  const filename = path.basename(document.filePath);
  const type = path.extname(filename).slice(1).toLowerCase();
  const doc_id = role + '-' + (index + 1);
  return { doc_id, role, filename, type, hash, reviewId, filePath: document.filePath,
    source: 'raw/' + role + '/' + doc_id + '.' + type };
}

async function resolveDocuments(fileService, bidId, tenderIds, fingerprint, signal) {
  const get = async (reviewId, role) => {
    const file = await fileService.getReviewAgentDocument(reviewId, role);
    return { file, reviewId, hash: await fingerprint(file.filePath, signal) };
  };
  const [bid, ...tenders] = await Promise.all([get(bidId, 'bid'),
    ...tenderIds.map(id => get(id, 'tender'))]);
  tenders.sort((a, b) => a.hash.localeCompare(b.hash) || a.file.filePath.localeCompare(b.file.filePath));
  return [describeDocument(bid.file, 'bid', 0, bid.hash, bidId),
    ...tenders.map(({ file, hash, reviewId }, index) => describeDocument(file, 'rfp', index, hash, reviewId))];
}

function documentJobId(documents) {
  const hashes = documents.map(item => item.hash);
  return createHash('sha256').update(hashes[0] + hashes.slice(1).sort().join('')).digest('hex');
}

async function resolveDocumentJobId(documents, directory, legacyKey) {
  if (documents.length <= 2 && documents.every(item => item.type === 'pdf')) {
    const previous = legacyKey([documents[0].hash, documents[1]?.hash ?? null]);
    for (const file of [path.join(directory, 'runs', previous + '.thread'),
      path.join(directory, 'jobs', previous, 'review', 'findings.jsonl')]) {
      try { await fs.access(file); return previous; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return documentJobId(documents);
}

async function installTools(workspace, resources) {
  await Promise.all([
    fs.copyFile(path.join(resources, 'review-harness/pdf_tools.py'), path.join(workspace, 'pdf_tools.py')),
    ...['doc_ingest.py', 'doc_tools.py', 'codex-AGENTS.md'].map(name =>
      fs.copyFile(path.join(harness, name), path.join(workspace, name === 'codex-AGENTS.md' ? 'AGENTS.md' : name))),
  ]);
}

const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
async function ingest(workspace, resources, directory, entries, signal) {
  await fs.mkdir(workspace, { recursive: true });
  await installTools(workspace, resources);
  const input = path.join(workspace, 'documents.json');
  const manifest = path.join(workspace, 'work/manifest.json');
  const old = await json(manifest).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (old?.version === 1 && old.documents.length === entries.length && old.documents.every((doc, index) =>
    Object.entries(entries[index]).every(([key, value]) => doc[key] === value))) return old;
  await fs.writeFile(input, JSON.stringify(entries), 'utf8');
  const { env, python } = runtimeEnvironment(resources, directory);
  try {
    await exec(python, ['-B', '-X', 'utf8', 'doc_ingest.py', input], { cwd: workspace, env, windowsHide: true, signal });
  } finally {
    await fs.rm(input, { force: true });
  }
  return json(manifest);
}

const pending = new Map();
const prepared = new Map();
function preparedKey(directory, hash) {
  return path.join(directory, 'document-cache', hash);
}

async function prepareDocuments({ workspace, documents, resources, directory, signal, snapshot }) {
  const entries = await Promise.all(documents.map(async ({ reviewId, filePath, ...document }) => {
    const target = path.join(workspace, document.source);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await snapshot(filePath, target, document.hash, signal);
    return document;
  }));
  const manifest = await ingest(workspace, resources, directory, entries, signal);
  for (const document of manifest.documents.filter(item => item.type === 'docx')) {
    prepared.set(preparedKey(directory, document.hash), { workspace, entry: document });
  }
  return manifest;
}

async function prepareWordPreview(document, hash, app) {
  const directory = path.join(app.getPath('userData'), 'review-codex-v1');
  const workspace = preparedKey(directory, hash);
  if (prepared.has(workspace)) return prepared.get(workspace);
  if (!pending.has(workspace)) {
    const job = (async () => {
      const { filePath, reviewId, ...entry } = describeDocument(document, 'bid', 0, hash);
      const manifest = await ingest(workspace, process.resourcesPath, directory, [{ ...entry, source: filePath }]);
      const result = { workspace, entry: manifest.documents[0] };
      prepared.set(workspace, result);
      return result;
    })().finally(() => pending.delete(workspace));
    pending.set(workspace, job);
  }
  return pending.get(workspace);
}

const blockIndexes = new Map();
async function previewWord({ workspace, entry }, anchor) {
  const content = path.join(workspace, entry.content);
  let index = blockIndexes.get(content);
  if (!index) {
    index = await json(path.join(path.dirname(content), 'blocks.json'));
    if (blockIndexes.size >= 12) blockIndexes.delete(blockIndexes.keys().next().value);
    blockIndexes.set(content, index);
  }
  if (anchor.startsWith('img:')) {
    const name = anchor.slice(4);
    if (!entry.images.includes(name)) throw new Error('找不到所选图片。');
    const mime = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif',
      '.bmp': 'bmp', '.webp': 'webp', '.tif': 'tiff', '.tiff': 'tiff' }[path.extname(name)];
    const bytes = await fs.readFile(path.join(path.dirname(content), 'media', name));
    if (!mime || mime === 'tiff') {
      const converted = path.join(workspace, 'preview', entry.doc_id + '-' + name + '.jpg');
      await fs.mkdir(path.dirname(converted), { recursive: true });
      const { env, python } = runtimeEnvironment(process.resourcesPath, workspace);
      const temp = converted + '.' + randomUUID() + '.jpg';
      try {
        await exec(python, ['-B', '-X', 'utf8', 'doc_tools.py', 'image', entry.doc_id, name, '--crop', '0,0,1,1', '--output', temp],
          { cwd: workspace, env, windowsHide: true });
        const jpeg = await fs.readFile(temp);
        return { kind: 'image', data: 'data:image/jpeg;base64,' + jpeg.toString('base64') };
      } finally { await fs.rm(temp, { force: true }); }
    }
    return { kind: 'image', data: 'data:image/' + mime + ';base64,' + bytes.toString('base64') };
  }
  const total = index.offsets.length;
  const requested = Number(anchor.slice(6));
  const block = Math.max(1, Math.min(requested, total));
  const start = Math.max(1, block - 2);
  const end = Math.min(total, block + 5);
  const blocks = [];
  if (total) {
    const [first] = index.offsets[start - 1];
    const [last, length] = index.offsets[end - 1];
    const data = Buffer.alloc(last + length - first);
    const file = await fs.open(content);
    try {
      for (let read = 0; read < data.length;) {
        const { bytesRead } = await file.read(data, read, data.length - read, first + read);
        if (!bytesRead) throw new Error('文档预览内容不完整。');
        read += bytesRead;
      }
    } finally { await file.close(); }
    for (let number = start; number <= end; number++) {
      const [offset, length] = index.offsets[number - 1];
      const markdown = data.toString('utf8', offset - first, offset - first + length).replace(/^=== BLOCK \d+ ===\n/u, '');
      blocks.push({ number, markdown });
    }
  }
  return { kind: 'word', total, block, start, end, blocks, toc: entry.toc };
}

module.exports = { resolveDocuments, documentJobId, resolveDocumentJobId, prepareDocuments, prepareWordPreview, previewWord };
