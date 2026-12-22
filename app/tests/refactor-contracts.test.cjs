const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const electron = path.resolve(__dirname, '../electron');
const source = file => fs.readFileSync(path.join(electron, file), 'utf8');
function names(text, pattern) {
  return [...new Set([...text.matchAll(pattern)].map(match => match[1]))].sort();
}
function ipcSurface() {
  const registered = fs.readdirSync(path.join(electron, 'ipc'))
    .filter(file => file.endsWith('.cjs')).map(file => source('ipc/' + file)).join('\n');
  const preload = source('preload.cjs');
  const eventSources = ['ipc', 'services'].flatMap(dir => fs.readdirSync(path.join(electron, dir), { recursive: true })
    .filter(file => file.endsWith('.cjs')).map(file => source(dir + '/' + file))).join('\n');
  return {
    handlers: names(registered, /(?:registerGuarded|ipcMain\.handle)\s*\(\s*['"]([^'"]+)['"]/g),
    listeners: names(registered, /ipcMain\.on\s*\(\s*['"]([^'"]+)['"]/g),
    invoke: names(preload, /ipcRenderer\.invoke\s*\(\s*['"]([^'"]+)['"]/g),
    subscribe: names(preload, /ipcRenderer\.on\s*\(\s*['"]([^'"]+)['"]/g),
    emitted: names(eventSources, /\.send\s*\(\s*['"]([^'"]+:[^'"]+)['"]/g),
    bootHandlers: names(source('main.cjs'), /ipcMain\.handle\s*\(\s*['"]([^'"]+)['"]/g),
    send: names(preload, /ipcRenderer\.send\s*\(\s*['"]([^'"]+)['"]/g),
  };
}
function publicApis() {
  return Object.fromEntries([
    'ipc/index', ...[
      'reviewAgentService', 'fileService', 'reviewSearchService', 'reviewFindings', 'projectStore',
      'registryStore', 'codex/codexRunner', 'ai/listModels', 'ai/imageClient',
    ].map(name => 'services/' + name), 'utils/paths', 'domPolyfills',
  ].map(name => [name, Object.keys(require(path.join(electron, name + '.cjs'))).sort()]));
}

if (process.argv.includes('--capture-baseline')) {
  fs.writeFileSync(path.join(__dirname, 'refactor-contracts.snapshot.json'),
    JSON.stringify({ ipc: ipcSurface(), exports: publicApis() }, null, 2) + '\n');
} else {
  const baseline = require('./refactor-contracts.snapshot.json');
  test('IPC channel lists match the desktop contract', () => {
    assert.deepEqual(ipcSurface(), baseline.ipc);
    for (const channel of baseline.ipc.invoke) assert.ok(baseline.ipc.handlers.includes(channel), channel);
    for (const channel of baseline.ipc.send) assert.ok(baseline.ipc.listeners.includes(channel), channel);
  });
  test('existing backend entry points load and export the same keys', () => {
    assert.deepEqual(publicApis(), baseline.exports);
  });
  test('DOM compatibility types install and remain stable on a second call', () => {
    const { installDomPolyfills } = require('../electron/domPolyfills.cjs');
    installDomPolyfills();
    const first = globalThis.DOMMatrix;
    assert.equal(new first().a, 1);
    installDomPolyfills();
    assert.equal(globalThis.DOMMatrix, first);
  });
  test('project paths share the resolved workspace and keep legacy file names', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kunlun-path-contract-'));
    try {
      const app = { getPath: () => path.join(directory, 'userdata') };
      const api = require('../electron/utils/paths.cjs');
      assert.equal(api.getProjectsDir(app), path.join(api.getWorkspaceDir(app), 'projects'));
      assert.equal(path.basename(api.getDuplicateCheckFilePath(app)), 'duplicate_check.json');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('text cache reuses valid bytes and regenerates corrupted or obsolete output', async () => {
  const { prepareTextLayer } = require('../electron/services/review/textLayerCache.cjs');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kunlun-text-contract-'));
  try {
    fs.mkdirSync(path.join(workspace, 'work'));
    let calls = 0;
    const input = { workspace, side: 'bid', sourceHash: 'pdf', toolHash: 'tool',
      exportText: async output => fs.writeFileSync(path.join(workspace, output), '=== PAGE 1 ===\n正文\n\n' + '\n'.repeat(calls++)) };
    await prepareTextLayer(input);
    await prepareTextLayer(input);
    assert.equal(calls, 1);
    fs.appendFileSync(path.join(workspace, 'work', 'bid_text.txt'), 'broken');
    await prepareTextLayer(input);
    await prepareTextLayer({ ...input, toolHash: 'next' });
    assert.equal(calls, 3);
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('findings tail handles UTF-8 fragments and file truncation', async () => {
  const { watchFindings } = require('../electron/services/reviewFindings.cjs');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kunlun-findings-contract-'));
  const file = path.join(workspace, 'findings.jsonl');
  const events = [];
  const feed = watchFindings(workspace, event => events.push(event));
  try {
    const row = req_id => Buffer.from(JSON.stringify({ req_id, severity: 'general', status: 'pass',
      bid_pages: [1], rfp_pages: [], evidence: '签章' }) + '\n');
    fs.writeFileSync(file, row('first'));
    const bytes = row('second');
    const cut = bytes.indexOf(Buffer.from('签')) + 1;
    fs.appendFileSync(file, bytes.subarray(0, cut));
    assert.equal((await feed.snapshot()).findings.length, 1);
    fs.appendFileSync(file, bytes.subarray(cut));
    assert.deepEqual((await feed.snapshot()).findings.map(item => item.evidence), ['签章', '签章']);
    fs.writeFileSync(file, row('new'));
    assert.deepEqual((await feed.snapshot()).findings.map(item => item.req_id), ['new']);
    assert.ok(events.some(event => event.stage === 'findings-reset'));
  } finally {
    await feed.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('persistent semantic search matches the original CLI and recovers after cancellation', async () => {
  const { execFileSync } = require('node:child_process');
  const { rankReviewPages } = require('../electron/services/reviewSearchService.cjs');
  const resources = path.resolve(__dirname, '../resources');
  const python = path.join(resources, 'ocr-v6/runtime-win-x64/python.exe');
  const embed = path.join(resources, 'review-search/embed.py');
  const pages = ['投标人须提供资质证明。', '工期为三十日，按期竣工。'];
  const queries = ['工期多少天', '投标人资质'];
  const options = { input: JSON.stringify({ pages, queries }), encoding: 'utf8', timeout: 30_000, windowsHide: true };
  const expected = JSON.parse(execFileSync(python, ['-I', '-B', '-u', embed], options));
  const signal = new AbortController().signal;
  assert.deepEqual(await rankReviewPages(pages, queries, signal, resources), expected);
  assert.deepEqual(await rankReviewPages(pages, queries, signal, resources), expected);

  const interrupted = new AbortController();
  const pending = rankReviewPages(pages, queries, interrupted.signal, resources);
  const queued = rankReviewPages(pages, queries, signal, resources);
  interrupted.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(await queued, expected);
});
