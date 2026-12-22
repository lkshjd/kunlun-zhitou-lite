const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs } = require('../electron/services/business/pythonBridge.cjs');
const { runTechnical } = require('../electron/services/technical/codexTechnicalRunner.cjs');

const tender = '质量保证措施满分五分。';
const clause = { title: '质量', quote: tender, detail: '编写质量保证措施' };
const body = '参考质量措施要求每次开工前逐项检测材料规格以及使用性能并建立记录归档保管以供项目验收时查验核对';
const chapter = { id: 'quality', title: '质量', level: 1, mode: 'reference', strength: 'moderate', reference: body };

async function setup(t, outputs, overrides = {}) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'technical-codex-test-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  const calls = [];
  return { calls, run: (input, context) => runTechnical({ input, tender, projectDir, ...overrides, ...context }, {
    async runTurn(options) {
      const file = path.join(options.workspace, 'inputs/request.json');
      const request = JSON.parse(await fs.readFile(file, 'utf8'));
      calls.push({ ...options, request });
      await options.onThreadStarted('thread-' + calls.length);
      const response = outputs.shift();
      if (typeof response === 'function') await response(options.workspace, options);
      else await fs.writeFile(path.join(options.workspace, 'work/output.json'), JSON.stringify(response));
      return { completed: true };
    },
  }) };
}

test('checks verbatim quotes, resumes for unchanged tender and resets when tender changes', async t => {
  const { calls, run } = await setup(t, [{ clauses: [clause, { ...clause, quote: '质量保证措施满分五分!' }] },
    { text: '凭空回答', clauses: [{ ...clause, quote: '文中没有' }] }, { text: '改稿' }]);
  assert.deepEqual((await run({ action: 'analyze' })).clauses, [clause]);
  assert.deepEqual(await run({ action: 'ask', prompt: '质量?', clauses: [clause] }), { text: '凭空回答', clauses: [] });
  assert.equal(calls[1].threadId, 'thread-1');
  assert.deepEqual(calls[1].request.clauses, [clause]);
  await run({ action: 'revise', text: '原文' }, { tender: '新版招文' });
  assert.equal(calls[2].threadId, undefined);
});

test('outline can omit IDs or supply recycled ones, without trusting proposed levels', async t => {
  const { run } = await setup(t, [{ chapters: [
    { title: '部署', level: 6 }, { id: 'model-invented', title: '措施', level: 4 },
  ] }]);
  const { chapters } = await run({ action: 'outline' });
  assert.deepEqual(chapters.map(c=>[c.title,c.level]), [['部署',1],['措施',2]]);
  assert.ok(chapters.every(c=>/^[a-f0-9-]{36}$/.test(c.id)));
});

test('writing tasks receive the ordered whole-book chapter summary without reference bodies', async t => {
  const chapters = [{ ...chapter, id: 'plan', title: '施工部署' }, chapter,
    { ...chapter, id: 'safety', title: '安全措施', level: 2 }];
  const expected = chapters.map(({ id, title, level }) => ({ id, title, level }));
  const { calls, run } = await setup(t, [{ text: '正文' }, { text: '修订' }, { text: '答复', clauses: [clause] },
    { chapters: expected }, { chapters: [{ id: '', title: '新目录', level: 1 }] }]);
  await run({ action: 'generate', chapter: { ...chapter, mode: 'ai_free' }, chapters });
  await run({ action: 'revise', text: '旧正文', chapter, chapters });
  await run({ action: 'ask', prompt: '如何响应质量评分？', chapters });
  const revised = await run({ action: 'reoutline', chapters });
  await run({ action: 'outline', chapters });
  for (const call of calls.slice(0, 4)) assert.deepEqual(call.request.chapters, expected);
  assert.match(calls[0].prompt, /request\.chapters.*本章边界.*Markdown 表格/u);
  assert.deepEqual(revised.chapters, chapters);
  assert.deepEqual(calls[4].request.chapters, []);
});

test('steered work cannot reuse the interrupted output and must write the same result contract', async t => {
  const progress = [];
  const steerer = { steer() {} };
  const { run } = await setup(t, [async (workspace, options) => {
    assert.equal(options.steerer, steerer);
    assert.match(options.steerContext, /work\/output\.json/);
    const output = path.join(workspace, 'work/output.json');
    await fs.writeFile(output, '{"text":"即将被覆盖的旧稿"}');
    await options.onEvent({ type: 'codex.steered', message: '直接收尾' });
    await assert.rejects(fs.access(output), { code: 'ENOENT' });
    await fs.writeFile(output, '{"text":"收尾后的正文"}');
  }], { onProgress: msg => progress.push(msg), steerer });
  assert.deepEqual(await run({ action: 'revise', text: '原文' }), { text: '收尾后的正文' });
  assert.ok(progress.includes('已追加指令：直接收尾'));
});

test('技术标共编工作区的工具从分发目录导入公共 Word 底层', async t => {
  const { run } = await setup(t, [async workspace => {
    const tools = path.join(workspace,'tools');
    assert.deepEqual(await fs.readFile(path.join(tools,'wordCore.py')),
      await fs.readFile(path.resolve(__dirname,'../electron/services/export/wordCore.py')));
    const {python, sitePackages} = resolvePythonRuntime();
    const {stdout} = await promisify(execFile)(python, pythonScriptArgs(path.join(tools,'tech_kit.py'),'status'),
      {cwd:workspace, env:pythonEnvironment(sitePackages), windowsHide:true});
    assert.deepEqual(JSON.parse(stdout).chapters,[]);
    await fs.writeFile(path.join(workspace,'work','reply.md'),'格式工具已就绪。');
  }]);
  assert.equal((await run({action:'chat',prompt:'核对工作区'})).reply,'格式工具已就绪。');
});

test('rejects skipped levels, duplicate or dropped IDs; exact and manual require no model', async t => {
  const { calls, run } = await setup(t, [
    { chapters: [{ id: chapter.id, title: '跳级', level: 2 }] },
    { chapters: [{ id: '', title: '只剩新章', level: 1 }] },
    { chapters: [1, 1].map(level => ({ id: chapter.id, title: '重复', level })) },
  ]);
  assert.deepEqual(await run({ action: 'generate', chapter: { ...chapter, strength: 'exact' } }), { text: body });
  await assert.rejects(run({ action: 'generate', chapter: { ...chapter, mode: 'manual' } }), /手写章节/);
  assert.equal(calls.length, 0);
  const input = { action: 'reoutline', chapters: [chapter] };
  for (const message of [/跳级/, /遗漏/, /重复/]) await assert.rejects(run(input), message);
});

test('checks excerpts against the local index and rewrites on the same thread only once', async t => {
  const output = text => async workspace => {
    await fs.writeFile(path.join(workspace, 'work/output.json'), JSON.stringify({ text }));
    if (text === body) await fs.writeFile(path.join(workspace, 'work/excerpt-audit.jsonl'), '{"doc_id":1,"keyword":"质量"}\n');
  };
  const index = { async info(id) { return { doc_id: id, doc_type: '标书方案', subject: '旧方案' }; },
    async excerpt() { return body; } };
  const outcomes = [output(body), output('重写后的独立质量方案'), output(body), output(body)];
  const { calls, run } = await setup(t, outcomes, { index });
  const input = { action: 'generate', chapter: { ...chapter, mode: 'ai_free' } };
  assert.equal((await run(input)).text, '重写后的独立质量方案');
  assert.equal(calls[1].threadId, 'thread-1');
  await assert.rejects(run(input), /重复/);
  assert.equal(calls.length, 4);
});

test('technical uses the same remote source for its sandbox and host excerpt verification, then resets on fallback', async t => {
  let mode = 'remote', probeCount = 0, proxy;
  const lookups = [];
  const server = http.createServer((req, res) => {
    lookups.push([req.url, req.headers.authorization]);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url.includes('/info') ? {ok:true,doc_id:1,doc_type:'技术资料',subject:'旧方案'} :
      {ok:true,doc_id:1,text:'同一远端资料'}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const { calls, run } = await setup(t, [async (workspace, options) => {
    const bytes = await fs.readFile(path.join(workspace, 'inputs/env.json'), 'utf8');
    assert.doesNotMatch(bytes, /technical-kb-key/);
    const env = JSON.parse(bytes);
    assert.equal(env.kbMode, 'remote');
    assert.equal(options.threadOptions.networkAccessEnabled, true);
    proxy = env.kbBaseUrl;
    await fs.writeFile(path.join(workspace, 'work/excerpt-audit.jsonl'), '{"doc_id":1,"keyword":"质量"}\n');
    await fs.writeFile(path.join(workspace, 'work/output.json'), '{"text":"独立正文"}');
  }, async (workspace, options) => {
    const env = JSON.parse(await fs.readFile(path.join(workspace, 'inputs/env.json'), 'utf8'));
    assert.deepEqual(env, {docIndexRoot:'E:/kb-local',kbMode:'local'});
    assert.equal(options.threadOptions.networkAccessEnabled, false);
    await fs.writeFile(path.join(workspace, 'work/output.json'), '{"text":"新任务"}');
  }], {
    index: { async health() { probeCount++; return {activeMode:mode, indexRevision:'catalog-r1'}; },
      async info() { assert.fail('host must not reuse the mutable auto-router'); } },
    config: {enterprise_kb:{base_url:'http://127.0.0.1:' + server.address().port, api_key:'technical-kb-key',local_root:'E:/kb-local'}},
  });
  const result = await run({action:'generate', chapter:{...chapter,mode:'ai_free'}});
  assert.deepEqual(result.sources, [{docId:1,label:'旧方案',text:'同一远端资料'}]);
  assert.equal(probeCount, 1);
  assert.equal(lookups.length, 2);
  assert.ok(lookups.every(([,auth]) => auth === 'Bearer technical-kb-key'));
  await assert.rejects(fetch(proxy + '/api/v1/browse'));
  mode = 'local';
  await run({action:'revise',text:'原文'});
  assert.equal(calls[1].threadId, undefined);
});
