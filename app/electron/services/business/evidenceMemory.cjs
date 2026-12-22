const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

const memoryName = 'evidence-memory.md';
const updateName = 'evidence-memory-update.md';
const limit = 4 * 1024 ** 2;
const marker = /^- \[(原件|缺件|目录)\] (.+)$/u;
const positive = n => Number.isSafeInteger(n) && n > 0;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const clean = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f|<>]/gu, ' ').trim().slice(0, 400) : '';
const date = value => /^\d{4}-\d{2}(?:-\d{2})?$/u.test(value) ? value : '';

async function readRegular(file, max = limit) {
  if (!file) return null;
  const info = await fs.lstat(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > max) throw new Error('原件记忆输入文件异常');
  const data = await fs.readFile(file);
  if (data.length > max) throw new Error('原件记忆输入文件过大');
  return data;
}

function parseLine(line) {
  const match = marker.exec(line);
  if (!match) return null;
  const [, kind, content] = match;
  const fields = content.split('|').map(part => part.trim());
  const [id, page] = fields.map(Number);
  if (kind === '原件' && (!positive(id) || !positive(page))) return null;
  if (kind !== '原件' && !fields[0]) return null;
  return {kind, fields, key: kind === '原件' ? '原件:' + id + ':' + page : kind + ':' + fields[0].normalize('NFKC')};
}

function scopedEvidenceMemory(bytes, indexStatus) {
  // Numeric IDs have meaning only in the catalog snapshot that issued them.
  return bytes.toString('utf8').split(/\r?\n/u).filter(line => {
    const row = parseLine(line);
    return !row || row.fields.at(-1) === indexStatus;
  }).join('\n');
}

async function verifiedPages(layout) {
  const dir = path.join(layout.work, 'renders');
  const safeDir = await fs.lstat(dir).then(info => info.isDirectory()).catch(() => false);
  if (!safeDir || await fs.realpath(dir) !== dir) return new Map();
  const audit = await readRegular(layout.auditFile);
  const verified = new Map();
  for (const line of (audit?.toString('utf8') || '').split(/\r?\n/u)) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!positive(row?.doc_id) || !positive(row?.page) || typeof row.path !== 'string' ||
        !/^renders\/[\w-]+\.(?:png|jpg)$/u.test(row.path) || !/^[a-f0-9]{64}$/u.test(row.sha256)) continue;
    const image = await readRegular(path.join(layout.work, row.path), 40 * 1024 ** 2).catch(() => null);
    if (!image || digest(image) !== row.sha256) continue;
    if (row.path.endsWith('.png') ? image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      : image.subarray(0, 3).toString('hex') !== 'ffd8ff') continue;
    const key = '原件:' + row.doc_id + ':' + row.page;
    if (!verified.has(key)) verified.set(key, new Set());
    verified.get(key).add(row.path);
  }
  return verified;
}

function combine(a, b) {
  return [...new Set([a, b].flatMap(value => (value || '').split('；')).map(value => value.trim()).filter(Boolean))].join('；');
}

async function collect(layout, indexStatus, canRememberMissing, expectedPlanHash) {
  const candidates = new Map();
  const pages = await verifiedPages(layout).catch(() => new Map());
  const put = (key, row) => {
    const old = candidates.get(key);
    if (old?.kind === '原件') {
      row.fields[2] ||= old.fields[2];
      row.fields[3] = combine(old.fields[3], row.fields[3]);
      row.fields[4] = combine(old.fields[4], row.fields[4]);
    }
    candidates.set(key, row);
  };
  const bytes = await readRegular(layout.planFile).catch(() => null);
  if (bytes && (!expectedPlanHash || digest(bytes) === expectedPlanHash)) {
    let plan;
    try { plan = JSON.parse(bytes); } catch { /* preserve usable notes on interrupted partial writes */ }
    if (plan?.version === 1 && Array.isArray(plan.volumes) && plan.images && !Array.isArray(plan.images)) {
      const slots = new Map(plan.volumes.flatMap(volume => Array.isArray(volume?.slots) ? volume.slots : [])
        .filter(slot => slot?.kind === 'C' && typeof slot.id === 'string').map(slot => [slot.id, slot.label]));
      for (const [slot, images] of Object.entries(plan.images)) {
        if (!slots.has(slot) || !Array.isArray(images)) continue;
        for (const image of images) {
          if (!positive(image?.source_doc_id) || !positive(image?.source_page)) continue;
          const {source_doc_id: id, source_page: page} = image;
          const key = '原件:' + id + ':' + page;
          if (!pages.get(key)?.has(image.path)) continue;
          put(key, {kind: '原件', fields: [id, page, date(image.expiry_date), clean(slots.get(slot)) || clean(slot), clean(image.note)]});
        }
      }
    }
  }
  const notes = await readRegular(path.join(layout.work, updateName), 512 * 1024).catch(() => null);
  for (const line of (notes?.toString('utf8') || '').split(/\r?\n/u)) {
    const entry = parseLine(line);
    if (!entry) continue;
    const {kind, key, fields} = entry;
    if (kind === '原件' && pages.has(key)) {
      put(key, {kind, fields: [Number(fields[0]), Number(fields[1]), date(fields[2]), clean(fields[3]), clean(fields[4])]});
    } else if (kind === '目录' || (kind === '缺件' && canRememberMissing)) {
      const label = clean(fields[0]);
      if (label) put(kind + ':' + label.normalize('NFKC') + ':' + indexStatus, {kind, fields: [label, clean(fields[1])]});
    }
  }
  return candidates;
}

function merge(text, rows, indexStatus, today) {
  const lines = text.trimEnd().split(/\r?\n/u);
  const known = new Map();
  for (const [index, line] of lines.entries()) {
    const row = parseLine(line);
    if (!row) continue;
    const key = row.key + ':' + (row.kind === '原件' ? row.fields[6] : row.fields[3]);
    if (!known.has(key)) known.set(key, []);
    known.get(key).push({index, fields: row.fields});
  }
  for (const [key, row] of rows) {
    const existing = known.get(row.kind === '原件' ? key + ':' + indexStatus : key) || [];
    if (row.kind === '原件') {
      for (const old of existing) {
        row.fields[2] ||= date(old.fields[2]);
        row.fields[3] = combine(old.fields[3], row.fields[3]);
        row.fields[4] = combine(old.fields[4], row.fields[4]);
      }
    } else {
      for (const old of existing) row.fields[1] = combine(old.fields[1], row.fields[1]);
    }
    const line = '- [' + row.kind + '] ' + [...row.fields, today, indexStatus].join(' | ');
    if (existing.length) {
      const [first, ...duplicates] = existing;
      const same = first.fields.length === row.fields.length + 2 && first.fields.at(-1) === indexStatus &&
        row.fields.every((field, i) => String(field) === first.fields[i]);
      if (!same) lines[first.index] = line;
      for (const duplicate of duplicates) lines[duplicate.index] = null;
    } else lines.push(line);
  }
  return lines.filter(line => line !== null).join('\n') + '\n';
}

const pending = new Map();

async function persistEvidenceMemory(getFile, layout, {indexStatus, canRememberMissing, expectedPlanHash}) {
  if (!getFile) return;
  if (!(await fs.lstat(layout.work)).isDirectory() || await fs.realpath(layout.work) !== layout.work) return;
  const file = getFile();
  const rows = await collect(layout, indexStatus, canRememberMissing, expectedPlanHash);
  if (!rows.size) return;
  const task = (pending.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const header = '# 公司原件核验记忆\n\n原件：doc_id | 页码 | 有效期 | 槽位/标签 | 备注 | 核验日期 | indexStatus。缺件和目录：检索范围 | 备注 | 日期 | indexStatus。\n';
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = await readRegular(getFile());
      const text = merge(previous?.toString('utf8') || header, rows, indexStatus, new Date().toISOString().slice(0, 10));
      if (previous?.equals(Buffer.from(text))) return;
      if (Buffer.byteLength(text) > limit) throw new Error('原件记忆文件已达大小上限');
      const temp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
      try {
        await fs.writeFile(temp, text, {flag: 'wx', mode: 0o600});
        const latest = await readRegular(getFile());
        if (previous ? !latest?.equals(previous) : latest) continue;
        await fs.rename(temp, getFile());
        return;
      } finally { await fs.rm(temp, {force: true}).catch(() => {}); }
    }
  });
  pending.set(file, task);
  try { await task; } finally { if (pending.get(file) === task) pending.delete(file); }
}

module.exports = {memoryName, updateName, readRegular, persistEvidenceMemory, scopedEvidenceMemory};
