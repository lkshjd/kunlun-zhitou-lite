const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { withKbProxy } = require('../electron/services/codex/kbProxy.cjs');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs, isolatedPathSetup } = require('../electron/services/business/pythonBridge.cjs');

const exec = promisify(execFile);
const secret = 'mock-only-kb-key';
const doc = (doc_id, doc_type) => ({ doc_id, doc_type, relative_path: '合同/原件.pdf', page_count: 1 });

test('proxy and real Python use one remote catalog for retrieval, matching and audited previews', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-kb-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const dir of ['inputs', 'tools', 'work']) await fs.mkdir(path.join(root, dir));
  const services = path.join(__dirname, '../electron/services');
  for (const file of ['codex/doc_tools.py', 'docIndexReader.py', 'business/docxTemplate.py', 'business/mergeDocx.py',
    'export/templateStyle.py', 'export/paragraphFormat.py', 'business/cli/docx_kit.py']) {
    await fs.copyFile(path.join(services, file), path.join(root, 'tools', path.basename(file)));
  }
  const { python, sitePackages } = resolvePythonRuntime();
  const options = { env: pythonEnvironment(sitePackages), windowsHide: true, cwd: root };
  const py = async (source, ...args) => (await exec(python, ['-B', '-X', 'utf8', '-c', isolatedPathSetup + source, ...args], options)).stdout.trim();
  const [print, view, sheet] = JSON.parse(await py([
    'import io,json,base64', 'from PIL import Image', 'def encode(n, kind):', ' f=io.BytesIO()',
    ' Image.new("RGB",(n,n),"green").save(f,kind)', ' return base64.b64encode(f.getvalue()).decode()',
    'print(json.dumps([encode(8,"JPEG"),encode(4,"JPEG"),encode(7,"PNG")]))',
  ].join('\n')));
  const png = 'data:image/png;base64,' + sheet;
  const jpeg = 'data:image/jpeg;base64,' + print;
  const script = path.join(root, 'tools/doc_tools.py');
  const cli = async (command, args) => JSON.parse((await exec(python, pythonScriptArgs(script, command, JSON.stringify(args)), options)).stdout);
  const work = relative => path.join(root, 'work', relative);
  const calls = [];
  let matchOffline = false;
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const query = Object.fromEntries(url.searchParams);
    calls.push({ pathname: url.pathname, query, body, auth: req.headers.authorization });
    const reply = (status, json) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: status === 200, ...json }));
    };
    if (req.headers.authorization !== 'Bearer ' + secret) return reply(401, { error: '未认证' });
    const route = url.pathname.split('/').at(-1);
    if (route === 'browse') return reply(200, { dirs: [{ name: '合同' }], files: [doc(17, '合同')] });
    if (route === 'search') return reply(200, { items: [doc(25, '标书方案'), ...(body.category === '技术资料' ? [doc(26, '技术资料')] : [])] });
    if (route === 'info') {
      const id = Number(url.pathname.split('/')[4]);
      return reply(200, { ...doc(id, id === 26 ? '技术资料' : '证照'), subject: '测试文件' });
    }
    if (route === 'excerpt') return reply(200, { doc_id: 26, label: '旧方案', text: '质量控制原文' });
    if (route === 'query') return reply(200, { rows: [{ name: '合同' }], truncated: true });
    if (route === 'batch-match') {
      if (matchOffline) return reply(502, { error: '暂不可用' });
      const people = body.mode === 'people';
      return reply(200, { items: [{ id: people ? 'p2' : 'f1', doc_score: 1,
        docs: { [people ? '身份证' : '合同']: [{ doc_id: 17, pages: 1 }] }, missing: [people ? '学历' : '验收'] }] });
    }
    if (route === 'render') return reply(200, { doc_id: 17, first_page: 1, last_page: 1, clamped: true, mime: 'image/jpeg',
      data: jpeg, ...(query.page === '7' ? {} : { view_mime: 'image/jpeg', view_data: 'data:image/jpeg;base64,' + view }) });
    if (route === 'sheet') return reply(200, { doc_id: 17, first_page: 1, last_page: 1, clamped: true, data: png });
    if (route === 'batch-sheet') return reply(200, { items: [{ index: 1, doc_id: 17, page: 1, relative_path: '合同/原件.pdf' }], data: png });
    return reply(404, { error: '未找到' });
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { srv.close(resolve); srv.closeAllConnections(); }));
  const kb = { base_url: 'http://127.0.0.1:' + srv.address().port, api_key: secret };
  const registry = { tables: { people: [
    { id: 'p1', fields: { 姓名: '李明', 专业: '铁路' } }, { id: 'p2', fields: { 姓名: '王强8204', 专业: '铁路' } },
    { id: 'p3', fields: { 姓名: '周明', 专业: '房建' } },
  ], performance: [
    { id: 'f1', fields: { 项目名称: '铁路工程监理', 项目简称: '铁路、监理一标', 合同号: 'HT01', 总监: '王强8204', 签订日期: '2025-05', 合同金额: '300万' } },
    { id: 'f2', fields: { 项目名称: '旧项目', 签订日期: '2019-05', 合同金额: '300万' } },
  ] } };
  await fs.writeFile(path.join(root, 'inputs/registry.json'), JSON.stringify(registry));
  let proxy;
  await withKbProxy(kb, async ({ proxyUrl }) => {
    proxy = proxyUrl;
    for (const route of ['/health', '/api/v10/browse', '/api/v1/files/%2f/info', '/api/v1/unknown']) {
      assert.equal((await fetch(proxy + route)).status, 403);
    }
    assert.equal((await fetch(proxy + '/api/v1/browse', { method: 'DELETE' })).status, 403);
    assert.equal((await fetch(proxy + '/api/v1/query', { method: 'POST', body: '{"sql":"DELETE FROM document"}' })).status, 403);
    assert.equal(calls.length, 0);
    await fs.writeFile(path.join(root, 'inputs/env.json'), JSON.stringify({ kbMode:'remote', kbBaseUrl:proxy, docIndexRoot:path.join(root, 'not-a-local-index') }));
    assert.equal((await cli('browse', { prefix: '在职/证件', limit: 8 })).files[0].doc_id, 17);
    assert.deepEqual(calls.at(-1).query, { prefix:'在职/证件', limit:'8' });
    assert.deepEqual((await cli('search', { keyword:'施工', type:'标书方案' })).map(row => [row.doc_id, row.doc_type]),
      [[25, '标书方案'], [26, '技术资料']]);
    assert.deepEqual(await cli('sql', { query:'SELECT name FROM archive', limit:1 }), { rows:[{name:'合同'}], truncated:true });
    assert.equal((await cli('info', {doc_id:26})).doc_type, '技术资料');
    assert.deepEqual(await cli('excerpt', {doc_id:26,keyword:'质量 控制',max_chars:12}), {doc_id:26,label:'旧方案',text:'质量控制原文'});
    assert.deepEqual(JSON.parse(await fs.readFile(work('excerpt-audit.jsonl'), 'utf8')), {doc_id:26,keyword:'质量 控制'});
    await assert.rejects(cli('excerpt', { doc_id:17 }));
    const people = await cli('match-people', { must:['铁路'], as_of:'2026-01-01',limit:1 });
    assert.equal(people.total_matched, 2);
    assert.deepEqual(people.items.map(x => [x.id,x.doc_score,x.docs.身份证[0].doc_id,x.missing]), [['p2',1,17,['学历']]]);
    const performance = await cli('match-performance', {after:'2024',min_amount:200});
    assert.deepEqual(performance.items.map(x => [x.id,x.doc_score,x.missing]), [['f1',1,['验收']]]);
    const batches = calls.filter(c => c.pathname.endsWith('/batch-match')).map(c => c.body);
    assert.deepEqual(batches, [
      {mode:'people',as_of:'2026-01-01',candidates:[{id:'p1',name:'李明',raw_name:'李明'},{id:'p2',name:'王强',raw_name:'王强8204'}]},
      {mode:'performance',candidates:[{id:'f1',name:'铁路工程监理',keywords:['铁路','监理一标'],contract_no:'HT01',director:'王强'}]},
    ]);
    matchOffline = true;
    const partial = await cli('match-people', {must:['铁路']});
    assert.match(partial.index_note, /仅返回台账/);
    assert.deepEqual(partial.items.map(x => x.doc_score), [0,0]);
    const rendered = await cli('render', {doc_id:17,page:9});
    assert.equal(calls.at(-1).query.mode, 'both');
    assert.match(rendered.path, /\.jpg$/);
    assert.match(rendered.view_path, /\.view\.jpg$/);
    const original = await fs.readFile(work(rendered.path));
    assert.equal(original.toString('base64'), print);
    assert.equal((await fs.readFile(work(rendered.view_path))).toString('base64'), view);
    assert.deepEqual(JSON.parse(await fs.readFile(work('render-audit.jsonl'), 'utf8')), {doc_id:17,page:1,path:rendered.path,
      sha256:createHash('sha256').update(original).digest('hex')});
    const fallback = await cli('render', {doc_id:17,page:7});
    assert.equal(fallback.view_path, fallback.path);
    assert.match((await cli('sheet', {doc_id:17,pages:'1-12'})).path, /\.png$/);
    assert.deepEqual(calls.at(-1).query, {first:'1',last:'12'});
    const batch = await cli('batch-sheet', {items:[{doc_id:17,page:1}]});
    assert.deepEqual(batch.legend, ['[1] doc_id=17 | 合同/原件.pdf | P1']);
    assert.equal((await fs.readFile(work('render-audit.jsonl'), 'utf8')).trim().split('\n').length, 2);
    const assembled = await py(['import json,sys', 'sys.path.insert(0,"tools")', 'from docx_kit import evidence',
      'from docxTemplate import word_image', 'entry=evidence({"images":{"c":[json.loads(sys.argv[1])]}})["c"][0]',
      'assert entry["data"].startswith("data:image/jpeg;base64,")', 'print(bool(word_image(entry)))'].join('\n'),
    JSON.stringify({source_doc_id:17,source_page:1,path:rendered.path}));
    assert.equal(assembled, 'True');
    assert.ok(calls.every(call => call.auth === 'Bearer ' + secret));
  });
  await assert.rejects(fetch(proxy + '/api/v1/browse'));
});
