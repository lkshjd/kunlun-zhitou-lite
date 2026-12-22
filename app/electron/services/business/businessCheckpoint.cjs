const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const stageNames = ['slots', 'extraction', 'selection', 'evidence', 'assemble'];
const checkpointPath = directory => path.join(directory, 'business_checkpoint.json');
const imageDirectory = directory => path.join(directory, 'business_checkpoint_images');
const empty = () => ({ version: 1, templates: [], stages: {} });

function hash(value) {
  return createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
}

function readCheckpoint(directory) {
  try {
    const data = JSON.parse(fs.readFileSync(checkpointPath(directory), 'utf8'));
    if (data?.version === 1 && Array.isArray(data.templates) && data.stages && typeof data.stages === 'object') return data;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return empty();
}

function atomicWrite(file, data) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function writeCheckpoint(directory, state) {
  fs.mkdirSync(directory, { recursive: true });
  atomicWrite(checkpointPath(directory), JSON.stringify(state));
}

function openEvidenceEntries(directory, stored) {
  const folder = imageDirectory(directory);
  const entries = {};
  const pageRefs = new WeakMap();
  const restored = new Map();
  for (const [key, entry] of Object.entries(stored)) {
    if (!Array.isArray(entry?.pages)) continue;
    try {
      entries[key] = { ...entry, pages: entry.pages.map(ref=>{
        if (!ref || !/^[a-f0-9]{64}$/.test(ref.imageHash) ||
            !Number.isSafeInteger(ref.source_doc_id) || ref.source_doc_id < 1 ||
            !Number.isSafeInteger(ref.source_page) || ref.source_page < 1) throw new Error('原件缓存引用无效');
        let data = restored.get(ref.imageHash);
        if (!data) {
          data = fs.readFileSync(path.join(folder, ref.imageHash), 'utf8');
          if (hash(data) !== ref.imageHash) throw new Error('原件缓存校验失败');
          restored.set(ref.imageHash,data);
        }
        const page = {data,source_doc_id:ref.source_doc_id,source_page:ref.source_page};
        pageRefs.set(page,ref);
        return page;
      }) };
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
    }
  }
  return {
    entries,
    snapshot() {
      return Object.fromEntries(Object.entries(entries).map(([key, entry])=>[key, {
        ...entry,
        pages: entry.pages.map(page=>{
          const cached = pageRefs.get(page);
          if (cached) return cached;
          const imageHash = hash(page.data);
          const file = path.join(folder, imageHash);
          if (!fs.existsSync(file)) {
            fs.mkdirSync(folder, { recursive: true });
            atomicWrite(file, page.data);
          } else if (!restored.has(imageHash) && hash(fs.readFileSync(file, 'utf8')) !== imageHash) {
            atomicWrite(file, page.data);
          }
          restored.set(imageHash, page.data);
          const ref = {imageHash,source_doc_id:page.source_doc_id,source_page:page.source_page};
          pageRefs.set(page,ref);
          return ref;
        }),
      }]));
    },
  };
}

function rememberTemplates(directory, templates) {
  const state = readCheckpoint(directory);
  if (hash(state.templates) === hash(templates)) return;
  const fingerprint = list => hash(list.map(({name, sha256}) => [name, sha256]));
  if (fingerprint(state.templates) !== fingerprint(templates)) state.stages = {};
  state.templates = templates;
  writeCheckpoint(directory, state);
}

function checkpointInfo(directory) {
  const state = readCheckpoint(directory);
  return {
    templates: state.templates,
    stages: state.stages.codex ? [state.stages.codex.ready ? 'codex-plan' : 'codex-session'] :
      stageNames.filter(name => state.stages[name]?.key &&
        (name !== 'evidence' || state.stages.evidence.complete || Object.keys(state.stages.evidence.entries || {}).length)),
  };
}

function clearCheckpoint(directory) {
  const { templates } = readCheckpoint(directory);
  if (templates.length) writeCheckpoint(directory, { ...empty(), templates });
  else fs.rmSync(checkpointPath(directory), { force: true });
  const folder = imageDirectory(directory);
  if (!fs.existsSync(folder)) return;
  for (const file of fs.readdirSync(folder)) {
    if (/^[a-f0-9]{64}(?:\.[a-f0-9-]{36}\.tmp)?$/.test(file)) fs.unlinkSync(path.join(folder,file));
  }
}

module.exports = { clearCheckpoint, checkpointInfo, hash, openEvidenceEntries, readCheckpoint, rememberTemplates, stageNames, writeCheckpoint };
