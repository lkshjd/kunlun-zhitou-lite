const { encodingDamaged } = require('./review/encoding.cjs');
const { watch } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const severities = new Set(['mandatory_star', 'scored', 'general']);
const statuses = new Set(['pass', 'fail', 'needs_human_review', 'not_found']);
const pagesValid = value => Array.isArray(value) && value.length <= 1000 &&
  value.every(page => Number.isSafeInteger(page) && page > 0);

function validRefs(value, role) {
  return Array.isArray(value) && value.length <= 1000 && value.every(ref =>
    ref && typeof ref.doc_id === 'string' && new RegExp('^' + role + '-[1-9]\\d*$').test(ref.doc_id) &&
    typeof ref.label === 'string' && ref.label.trim() && typeof ref.anchor === 'string' &&
    /^(?:(?:page|block):[1-9]\d*|img:img_\d+\.[a-z0-9]+)$/u.test(ref.anchor));
}

function formatEvidence(value) {
  if (typeof value === 'string') return value.trim() ? value : '';
  const readable = item => typeof item === 'string' ? item : JSON.stringify(item);
  if (Array.isArray(value)) return value.map(readable).filter(item => item.trim()).join('；');
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, item]) => key + '：' + readable(item)).join('；');
  }
  return '';
}

function parseFinding(line) {
  let row;
  let evidence;
  try {
    row = JSON.parse(line.replace(/^\uFEFF/u, ''));
    evidence = formatEvidence(row?.evidence);
  } catch { return null; }
  if (!row || encodingDamaged(row) || typeof row.req_id !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_.:()（）-]{0,79}$/u.test(row.req_id) ||
      !severities.has(row.severity) || !statuses.has(row.status) || !(row.rfp_refs === undefined ? pagesValid(row.rfp_pages) : validRefs(row.rfp_refs, 'rfp')) ||
      !(row.bid_refs === undefined ? pagesValid(row.bid_pages) : validRefs(row.bid_refs, 'bid')) || !evidence) return null;
  const image = typeof row.image_path === 'string' ? row.image_path.replaceAll('\\', '/').replace(/^\.\//u, '') : '';
  const summary = typeof row.summary === 'string' && row.summary.trim();
  const nextAction = row.status !== 'pass' && typeof row.next_action === 'string' && row.next_action.trim();
  const verifyMethod = typeof row.verify_method === 'string' && row.verify_method.trim();
  return {
    req_id: row.req_id, title: typeof row.title === 'string' ? row.title.slice(0, 220) : row.req_id,
    ...(summary ? { summary: summary.slice(0, 220) } : {}),
    ...(nextAction ? { next_action: nextAction.slice(0, 220) } : {}),
    ...(verifyMethod ? { verify_method: verifyMethod.slice(0, 160) } : {}),
    severity: row.severity, status: row.status, rfp_pages: pagesValid(row.rfp_pages) ? [...new Set(row.rfp_pages)] : [],
    bid_pages: pagesValid(row.bid_pages) ? [...new Set(row.bid_pages)] : [],
    ...Object.fromEntries(['rfp_refs', 'bid_refs'].filter(key => row[key] !== undefined).map(key => [key,
      [...new Map(row[key].map(({ doc_id, label, anchor }) => [doc_id + '/' + anchor,
        { doc_id, label: label.trim().slice(0, 160), anchor }])).values()]])),
    evidence: evidence.slice(0, 10000),
    ...(row.visual_basis === 'sheet_only' ? { visual_basis: 'sheet_only' } : {}),
    image_path: /^review\/evidence\/[^/]+\.(?:png|jpe?g|webp)$/iu.test(image) ? image : null,
  };
}

function watchFindings(folder, progress) {
  const file = path.join(folder, 'findings.jsonl');

  let lastStamp;
  let cursor = 0;
  let identity;
  let tail = Buffer.alloc(0);
  let suffix = Buffer.alloc(0);
  let findings = new Map();
  let running;
  let dirty = false;
  let lastInvalid = 0;
  async function readBytes(handle, start, length) {
    const buffer = Buffer.allocUnsafe(length);
    let count = 0;
    while (count < length) {
      const { bytesRead } = await handle.read(buffer, count, length - count, start + count);
      if (!bytesRead) throw new Error('审核结论文件在读取期间发生变化');
      count += bytesRead;
    }
    return buffer;
  }
  async function refresh() {
    const stat = await fs.stat(file).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) return;
    const fileIdentity = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
    const stamp = [fileIdentity, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    if (stamp === lastStamp) return;
    const handle = await fs.open(file, 'r').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!handle) return;
    let append;
    let chunk;
    let nextSuffix;
    try {
      append = identity === fileIdentity && stat.size > cursor &&
        (await readBytes(handle, cursor - suffix.length, suffix.length)).equals(suffix);
      const start = append ? cursor : 0;
      chunk = await readBytes(handle, start, stat.size - start);
      const suffixSize = Math.min(stat.size, 256);
      nextSuffix = chunk.length >= suffixSize ? chunk.subarray(chunk.length - suffixSize) :
        await readBytes(handle, stat.size - suffixSize, suffixSize);
    } finally {
      await handle.close();
    }
    const bytes = append ? Buffer.concat([tail, chunk]) : chunk;
    const newline = bytes.lastIndexOf(10);
    const lines = newline < 0 ? [] : bytes.subarray(0, newline).toString('utf8').split('\n');
    const updates = new Map();
    let invalid = append ? lastInvalid : 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      const finding = parseFinding(line);
      if (finding) updates.set(finding.req_id, finding);
      else invalid++;
    }
    const removed = !append && [...findings.keys()].some(id => !updates.has(id));
    if (removed) progress({ stage: 'findings-reset' });
    for (const [id, row] of updates) {
      if (removed || JSON.stringify(row) !== JSON.stringify(findings.get(id))) {
        progress({ stage: 'finding', finding: row });
      }
      if (append) findings.set(id, row);
    }
    if (invalid !== lastInvalid) progress({ stage: 'findings-warning', count: invalid });
    if (!append) findings = updates;
    lastInvalid = invalid;
    lastStamp = stamp;
    cursor = stat.size;
    identity = fileIdentity;
    tail = Buffer.from(bytes.subarray(newline + 1));
    suffix = Buffer.from(nextSuffix);
  }
  function scan() {
    dirty = true;
    if (!running) {
      running = (async () => {
        try {
          while (dirty) {
            dirty = false;
            await refresh();
          }
        } finally { running = undefined; }
      })();
    }
    return running;
  }
  const notify = () => { void scan().catch(error => progress({ stage: 'watch-warning', detail: error.message })); };
  let watcher;
  try {
    watcher = watch(folder, (_event, name) => { if (!name || String(name) === 'findings.jsonl') notify(); });
    watcher.on('error', () => watcher.close());
  } catch { /* Polling also handles late creation and dropped file events. */ }
  const timer = setInterval(notify, 550);
  timer.unref();
  notify();
  const snapshot = async () => {
    await scan();
    return { findings: [...findings.values()], invalid: lastInvalid };
  };
  return {
    snapshot,
    close: async () => {
      clearInterval(timer);
      watcher?.close();
      return snapshot();
    },
  };
}

module.exports = { parseFinding, watchFindings };
