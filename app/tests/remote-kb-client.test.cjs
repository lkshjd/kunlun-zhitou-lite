const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createConfigStore } = require('../electron/services/configStore.cjs');
const { createDocIndexService } = require('../electron/services/docIndexService.cjs');
const { createRemoteKbClient } = require('../electron/services/remoteKbClient.cjs');

const key = 'mock-kb-secret';
const page = { doc_id: 17, first_page: 1, last_page: 1, clamped: true, data: 'data:image/png;base64,AA==' };
const file = { doc_id: 17, relative_path: '证件/执照.pdf', file_name: '执照.pdf', doc_type: '证照', subject: '甲',
  page_count: 3, expiry_date: '2029-02-01', snippet: '核验摘要' };
const healthy = { available: true, source_mounted: true, index_revision: 'kb-r1', stats: { files: 31, ocr_done: 8 } };

async function server(t, handle) {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      auth: req.headers.authorization, accept: req.headers.accept, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null };
    calls.push(call);
    const response = handle(call, res);
    if (!response) return;
    res.writeHead(response.status || 200, { 'Content-Type': 'application/json' });
    const { status, ...json } = response;
    res.end(JSON.stringify({ ok: true, ...json }));
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + srv.address().port;
  const close = async () => {
    if (srv.listening) await new Promise(resolve => { srv.close(resolve); srv.closeAllConnections(); });
  };
  t.after(close);
  return { baseUrl, calls, close };
}

test('all remote endpoints preserve the library contract and use Bearer auth', async t => {
  const groups = [{ name: '技术资料', count: 13 }, { name: '证照', count: 19 }];
  const { baseUrl, calls } = await server(t, (call, res) => {
    switch (call.path) {
      case '/api/v1/health': return healthy;
      case '/api/v1/browse': return { dirs: [{ name: '子目录', path: '证件/子目录', file_count: 7 }], files: [{ ...file, ext: '.pdf' }] };
      case '/api/v1/search': return { items: call.body.category === '技术资料' ? [
        { ...file, doc_id: 18, doc_type: '技术资料' }, { ...file, doc_id: 19, doc_type: '技术资料' },
      ] : call.body.category === '标书方案' ? [{ ...file, doc_id: 18, doc_type: '标书方案' }] : [file] };
      case '/api/v1/files/17/info': return { ...file, brief: '完整说明', evidence: [{ page: 1, text: '证件原文' }] };
      case '/api/v1/files/19/info': return { doc_id: 19, doc_type: '技术资料', evidence: null };
      case '/api/v1/files/17/excerpt': return { text: '原文片段' };
      case '/api/v1/files/17/sheet': return page;
      case '/api/v1/files/17/render': return { ...page, data: '/preview.png' };
      case '/preview.png': res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0])); return;
      case '/api/v1/files/batch-sheet': return { data: page.data, items: [{ index: 1, doc_id: 17, page: 1 }], skipped: [] };
      case '/api/v1/virtual-tree': return { groups, items: [{ ...file, relative_path: '方案/实施方案.v2.docx', category: '技术资料' }] };
      default: return { ok: false, status: 404 };
    }
  });
  const api = createRemoteKbClient({ baseUrl: baseUrl + '/// ', apiKey: key });
  const health = await api.health();
  assert.deepEqual([health.available, health.sourceMounted, health.indexRevision, health.stats, health.activeMode, health.baseUrl],
    [true, true, 'kb-r1', healthy.stats, 'remote', baseUrl]);
  assert.equal(health.incrementalSupported, false);
  const dir = await api.browseDir({ prefix: '证件/在职', limit: 9 });
  assert.equal(dir.dirs[0].file_count, 7);
  assert.equal(dir.files[0].kind, 'pdf');
  const [hit] = await api.search({ keyword: ' 执照 ', type: '证照', after: '2025-01', minPages: 1, maxPages: 4, limit: 3 });
  assert.deepEqual([hit.doc_id, hit.sample_path, hit.doc_type, hit.subject, hit.brief, hit.page_count, hit.expiry_date],
    [17, file.relative_path, file.doc_type, file.subject, file.snippet, file.page_count, file.expiry_date]);
  assert.deepEqual((await api.search({ keyword: '方案', type: '标书方案' })).map(x => x.doc_id), [18, 19]);
  const info = await api.info(17);
  assert.deepEqual(info.copies, [{ path: file.relative_path }]);
  assert.deepEqual(info.evidence, [{ page: 1, text: '证件原文' }]);
  assert.equal(info.brief, '完整说明');
  assert.deepEqual((await api.info(19)).evidence, []);
  assert.equal(await api.excerpt(17, '质量 & 工期'), '原文片段');
  assert.deepEqual(await api.sheet(17, 1, 5), page);
  const items = [{ doc_id: 17, page: 1 }];
  assert.equal((await api.batchSheet(items)).items[0].index, 1);
  assert.deepEqual(await api.render(17, 1), page);
  const tree = await api.virtualTree({ view: 'solution', type: '技术资料', subject: '甲', offset: 5, limit: 10 });
  assert.equal(tree.total, 13);
  assert.deepEqual(tree.groups, groups);
  assert.deepEqual([tree.items[0].subject, tree.items[0].sample_path, tree.items[0].doc_type, tree.items[0].brief],
    ['实施方案.v2', '方案/实施方案.v2.docx', '技术资料', '']);
  assert.equal((await api.virtualTree({ view: 'credit' })).total, 32);
  assert.equal((await api.virtualTree({ view: 'credit', type: '未知' })).total, 0);
  assert.ok(calls.every(c => c.auth === 'Bearer ' + key));
  const at = endpoint => calls.find(c => c.path === '/api/v1/' + endpoint);
  assert.deepEqual(at('browse').query, { prefix: '证件/在职', limit: '9' });
  assert.equal(at('search').method, 'POST');
  assert.deepEqual(at('search').body, { keyword: '执照', category: '证照', after: '2025-01', min_pages: 1, max_pages: 4, limit: 3 });
  assert.deepEqual(calls.filter(c => c.path === '/api/v1/search').map(c => c.body.category).sort(), ['技术资料', '标书方案', '证照'].sort());
  assert.deepEqual(at('files/17/excerpt').query, { keyword: '质量 & 工期', max_chars: '12000' });
  assert.deepEqual(at('files/17/sheet').query, { first: '1', last: '5' });
  assert.equal(at('files/17/sheet').accept, 'application/json');
  assert.deepEqual(at('files/batch-sheet').body, { items });
  assert.deepEqual(at('files/17/render').query, { page: '1', mode: 'print' });
  assert.deepEqual(at('virtual-tree').query, { view: 'solution', type: '技术资料', subject: '甲', offset: '5', limit: '10' });
});

test('errors stay readable, timeout is distinct from caller abort, and empty key sends no auth', async t => {
  const { baseUrl, calls } = await server(t, call => call.path.endsWith('health') ? undefined :
    { status: 401, ok: false, error: '请核对密钥', code: 'UNAUTHORIZED' });
  const api = createRemoteKbClient({ baseUrl });
  await assert.rejects(api.info(17), { message: '企业知识库：请核对密钥', code: 'UNAUTHORIZED' });
  assert.equal(calls[0].auth, undefined);
  assert.match((await api.health({ timeoutMs: 30 })).message, /超时/);
  const controller = new AbortController();
  const pending = api.health({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('auto shares a cached probe, routes to remote, then independently falls back to the configured local root', async t => {
  const { baseUrl, calls, close } = await server(t, call => call.path.endsWith('/health') ? healthy : { items: [file] });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-kb-local-'));
  const localRoot = path.join(dir, 'catalog');
  const localApp = path.join(localRoot, 'app');
  await fs.mkdir(localApp, { recursive: true });
  await fs.writeFile(path.join(localApp, 'catalog.py'), 'import sqlite3\nfrom pathlib import Path\nROOT=Path.cwd()\ndef connect(writable):\n assert not writable\n db=sqlite3.connect(":memory:")\n db.execute("create table document(id)")\n return db\n');
  await fs.writeFile(path.join(localApp, 'docidx.py'), 'def search(db,args):\n assert db.execute("PRAGMA query_only").fetchone()[0]\n return [dict(doc_id=25, subject=args.keyword)]\n');
  const config = { mode: 'auto', base_url: baseUrl, api_key: key, local_root: localRoot };
  const api = createDocIndexService({ getConfig: () => ({ enterprise_kb: config }), root: path.join(dir, 'wrong'), probeTimeoutMs: 800 });
  t.after(async () => { await api.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const [health, hits] = await Promise.all([api.health(), api.search({ keyword: '资料' })]);
  assert.equal(health.activeMode, 'remote');
  assert.equal(hits[0].doc_id, 17);
  assert.equal((await api.health()).activeMode, 'remote');
  assert.equal(calls.filter(c => c.path.endsWith('/health')).length, 1);
  await close();
  // Different credentials must not reuse the previous successful probe.
  config.api_key = 'other';
  const fallback = await api.health();
  assert.equal(fallback.available, true);
  assert.equal(fallback.activeMode, 'local');
  assert.match(fallback.fallbackReason, /本地索引/);
  assert.deepEqual(await api.search({ keyword: '本机材料' }), [{ doc_id: 25, subject: '本机材料' }]);
  config.mode = 'remote';
  assert.equal((await api.health()).activeMode, 'remote');
  assert.equal((await api.health()).available, false);
  await assert.rejects(api.search({ keyword: '不会回退' }), /无法连接/);
  config.mode = 'local';
  assert.equal((await api.health()).fallbackReason, undefined);
  config.mode = 'remote'; config.base_url = '';
  assert.equal((await api.health()).activeMode, 'local');
});

test('config migration fills defaults and partial updates preserve unrelated KB settings', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-kb-config-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createConfigStore({ getPath: () => dir });
  await fs.writeFile(store.getConfigFilePath(), '{}');
  assert.deepEqual(store.load().enterprise_kb,
    { mode: 'auto', base_url: 'http://127.0.0.1:8300', api_key: '', local_root: 'D:/doc-index' });
  store.save({ enterprise_kb: { mode: 'remote', base_url: ' http://kb.invalid/// ', api_key: key, local_root: 'E:/catalog' } });
  store.save({ enterprise_kb: { mode: 'unsupported' } });
  assert.deepEqual(store.load().enterprise_kb,
    { mode: 'auto', base_url: 'http://kb.invalid', api_key: key, local_root: 'E:/catalog' });
});
