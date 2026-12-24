const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { test } = require('node:test');
const { parseFinding, watchFindings } = require('../electron/services/reviewFindings.cjs');
const { activity, streamReviewTurn } = require('../electron/services/reviewAgentService.cjs');

const scoreFixture = { disclaimer: '模拟评分仅供递标前复核参考，非正式评标结果。', disqualifiers: ['R-2 保证金缺失'],
  totalScore: 86.5, maxScore: 100, summary: '已核实投标评分项。', items: [{ category: '商务标', name: '履约能力',
    maxScore: 100, estimatedScore: 86.5, status: 'scored', reason: 'R-1 核验记录', suggestion: '补充业绩证明' }] };

test('SDK events keep a turn alive while an idle stream pauses without another turn', async () => {
  const signal = new AbortController().signal;
  let starts = 0;
  const thread = {
    async runStreamed(_prompt, { signal: turnSignal }) {
      const current = ++starts;
      return { events: (async function* () {
        if (current === 2) await wait(500, undefined, { signal: turnSignal });
        for (let i = 0; i < 6; i++) {
          await wait(20, undefined, { signal: turnSignal });
          yield { type: 'item.updated' };
        }
        yield { type: 'turn.completed' };
      })() };
    },
  };
  const seen = [];
  await streamReviewTurn(thread, '', signal, event => seen.push(event.type), 80);
  assert.equal(seen.length, 7);
  await assert.rejects(streamReviewTurn(thread, '', signal, () => {}, 25), { code: 'REVIEW_SDK_IDLE' });
  assert.equal(starts, 2);
});

test('only full review with findings adds a scoring turn, and recalculation reuses that exact workspace and thread', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-one-turn-'));
  const runtime = process.resourcesPath;
  const calls = [];
  const globalName = '__kunlunReviewSdkTest';
  const services = path.resolve(__dirname, '../electron/services');
  globalThis[globalName] = calls;
  try {
    process.resourcesPath = folder;
    await fs.mkdir(path.join(folder, 'review-harness'));
    await fs.mkdir(path.join(folder, 'review-codex/bin'), { recursive: true });
    await fs.mkdir(path.join(folder, 'ocr-v6'));
    const resources = path.resolve(__dirname, '../resources');
    const python = path.join(resources, 'ocr-v6/runtime-win-x64/python.exe');
    const bundledPackages = path.join(resources, 'review-harness/site-packages');
    // Source installations may put PyMuPDF in the OCR runtime's own site-packages.
    const packages = require('node:fs').existsSync(bundledPackages) ? bundledPackages :
      execFileSync(python, ['-X', 'utf8', '-c', 'import pathlib,pymupdf;print(pathlib.Path(pymupdf.__file__).resolve().parents[1])'], { encoding: 'utf8' }).trim();
    await fs.symlink(path.resolve(__dirname, '../node_modules'), path.join(folder, 'node_modules'), 'junction');
    await fs.symlink(path.dirname(python), path.join(folder, 'ocr-v6/runtime-win-x64'), 'junction');
    await fs.symlink(packages, path.join(folder, 'review-harness/site-packages'), 'junction');
    await fs.cp(path.join(services, 'review'), path.join(folder, 'review'), { recursive: true });
    await fs.cp(path.join(services, 'codex'), path.join(folder, 'codex'), { recursive: true });
    for (const name of ['reviewAgentService.cjs', 'reviewFindings.cjs']) {
      await fs.copyFile(path.join(services, name), path.join(folder, name));
    }
    for (const name of ['review-harness/codex-AGENTS.md', 'review-codex/bin/codex.exe']) {
      await fs.writeFile(path.join(folder, name), 'fixture');
    }
    await fs.copyFile(path.resolve(__dirname, '../resources/review-harness/pdf_tools.py'), path.join(folder, 'review-harness/pdf_tools.py'));
    execFileSync(python, ['-X', 'utf8', '-c', 'import sys;sys.path.insert(0,sys.argv[1]);import pymupdf;d=pymupdf.open();d.new_page();d.save("bid.pdf")', packages],
      { cwd: folder });
    await fs.copyFile(path.join(folder, 'bid.pdf'), path.join(folder, 'rfp.pdf'));
    await fs.writeFile(path.join(folder, 'review-codex-sdk.mjs'), `
      const calls = globalThis.__kunlunReviewSdkTest;
      export class Codex {
        constructor(options) { calls.push(options.config); }
        startThread(options) {
          calls.push('start'); this.cwd = options.workingDirectory;
          this.id = calls.uniqueThreads ? 'native-thread-' + calls.length : 'native-thread';
          return this;
        }
        resumeThread(id, options) { calls.push('resume:' + id); this.cwd = options.workingDirectory; this.id = id; return this; }
        async runStreamed(prompt) {
          const { readFile, writeFile, appendFile } = await import('node:fs/promises');
          const candidate = prompt.includes('本轮只生成模拟评分');
          if (candidate) {
            calls.push({ cwd: this.cwd, prompt });
            if (calls.scoreFailure) return { events: (async function* () { yield { type: 'turn.failed' }; })() };
            const score = SCORE_FIXTURE;
            if (prompt.includes('accepted_findings.json')) {
              const accepted = JSON.parse(await readFile(this.cwd + '/review/accepted_findings.json', 'utf8'));
              if (accepted.map(row => row.req_id).join() !== 'R-1' || accepted[0].evidence !== '修正后的依据') throw new Error('Invalid decision set');
              score.totalScore = 90;
              score.items[0].estimatedScore = 90;
            }
            if (!prompt.includes('禁止写文件')) throw new Error('scoring must use the final response');
            return { events: (async function* () {
              yield { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(score) } };
              yield { type: 'turn.completed' };
            })() };
          }
          for (const role of ['bid', 'rfp']) {
            const text = await readFile(this.cwd + '/work/' + role + '_text.txt', 'utf8');
            if (text !== '=== PAGE 1 ===\\n[IMAGE_ONLY_PAGE]\\n\\n') throw new Error('Invalid export');
          }
          calls.push(prompt);
          if (calls.writeFindings && !prompt.includes('单条独立复核')) {
            calls.reviewWorkspace = this.cwd;
            const row = { req_id: 'R-1', severity: 'scored', status: 'pass', rfp_pages: [1], bid_pages: [1], evidence: '初次核验' };
            await appendFile(this.cwd + '/review/findings.jsonl', JSON.stringify(row) + '\\n' +
              JSON.stringify({ ...row, req_id: 'R-2', status: 'fail', severity: 'mandatory_star' }) + '\\n');
          }
          const threadId = this.id;
          return { events: (async function* () {
            yield { type: 'thread.started', thread_id: threadId };
            if (calls.interrupt) { yield { type: 'turn.failed' }; return; }
            yield { type: 'error', message: 'Reconnecting... 1/5 (network issue)' };
            if (prompt.includes('单条独立复核')) yield { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({
              req_id: 'R-1', severity: 'scored', status: 'pass', rfp_pages: [1], bid_pages: [1], evidence: '独立复核',
            }) } };
            yield { type: 'turn.completed' };
          })() };
        }
      }
    `.replace('SCORE_FIXTURE', JSON.stringify(scoreFixture)));
    const { runReviewAgentJob } = require(path.join(folder, 'reviewAgentService.cjs'));
    const events = [];
    const job = { app: { getPath: () => folder },
      fileService: { getReviewAgentDocument: id => ({ filePath: path.join(folder, id + '.pdf') }) },
      config: { api_key: 'fixture', base_url: 'https://example.invalid/v1', model_name: 'fixture' },
      bidId: 'bid', tenderId: 'rfp', query: '检查签章', signal: new AbortController().signal, progress: event => events.push(event) };
    await runReviewAgentJob(job);
    await runReviewAgentJob({ ...job, query: '补充检查日期' });
    assert.equal(calls.length, 6);
    assert.deepEqual(calls[0].agents, { max_concurrent_threads_per_session: 4 });
    assert.deepEqual(calls[0].features, { multi_agent_v2: true });
    assert.equal(calls[1], 'start');
    assert.match(calls[2], /检查签章/u);
    assert.match(calls[2], /work\/rfp_text\.txt 和 work\/bid_text\.txt/u);
    assert.equal(calls[4], 'resume:native-thread');
    assert.match(calls[5], /补充检查日期/u);
    assert.equal(events.filter(event => event.stage === 'reconnecting' && event.label.includes('1/5')).length, 2);
    assert.equal(events.find(event => event.stage === 'run-summary')?.incomplete, true);
    assert.equal(events.some(event => event.stage === 'round-summary'), false);

    calls.writeFindings = true;
    const initial = await runReviewAgentJob(job);
    assert.equal(calls[7], 'start');
    assert.deepEqual(initial.score, scoreFixture);
    assert.match(initial.scoreSession, /^[a-f0-9]{64}$/u);
    const review = path.join(calls.reviewWorkspace, 'review');
    const triage = JSON.parse(await fs.readFile(path.join(calls.reviewWorkspace, 'work/triage_map.json'), 'utf8'));
    assert.deepEqual(triage.documents.map(doc => [doc.doc_id, doc.pageCount, doc.textPageCount, doc.lowTextPageRanges]),
      [['bid-1', 1, 0, ['1']], ['rfp-1', 1, 0, ['1']]]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(review, 'score.json'), 'utf8')), scoreFixture);
    assert.equal(calls.at(-2), 'resume:native-thread');
    assert.equal(calls.at(-1).cwd, calls.reviewWorkspace);
    assert.match(calls.at(-1).prompt, /禁止打开原件、重新索引/u);
    assert.ok(events.some(event => event.stage === 'scoring'));

    const findingsFile = path.join(review, 'findings.jsonl');
    const findings = await fs.readFile(findingsFile, 'utf8');
    const recalculation = { ...job, scoreSession: initial.scoreSession,
      fileService: { getReviewAgentDocument() { throw new Error('must not read original'); } },
      decisions: { 'R-1': { accepted: true, evidence: '修正后的依据' }, 'R-2': { accepted: false } } };
    assert.equal((await runReviewAgentJob(recalculation)).score.totalScore, 90);
    assert.equal(calls.at(-2), 'resume:native-thread');
    assert.equal(calls.at(-1).cwd, calls.reviewWorkspace);
    assert.equal(await fs.readFile(findingsFile, 'utf8'), findings);
    calls.scoreFailure = true;
    assert.match((await runReviewAgentJob(recalculation)).scoreNotice, /已保留/u);
    assert.equal(JSON.parse(await fs.readFile(path.join(review, 'score.json'), 'utf8')).totalScore, 90);
    assert.equal(await fs.readFile(findingsFile, 'utf8'), findings);

    const failedAuto = await runReviewAgentJob(job);
    assert.match(failedAuto.scoreNotice, /已保留/u);
    assert.match(failedAuto.summary, /2 条核验结论/u);
    const cancelled = new AbortController();
    const stoppedScore = await runReviewAgentJob({ ...job, signal: cancelled.signal,
      progress: event => { if (event.stage === 'scoring') cancelled.abort(); } });
    assert.match(stoppedScore.scoreNotice, /已停止或超时/u);
    const before = calls.length;
    assert.equal((await runReviewAgentJob({ ...job, reqId: 'R-1' })).finding.req_id, 'R-1');
    assert.equal(calls.length - before, 3);

    calls.uniqueThreads = true;
    const threadFile = path.join(folder, 'review-codex-v1/runs', initial.scoreSession + '.thread');
    const threadState = async () => JSON.parse(await fs.readFile(threadFile, 'utf8'));
    const original = await threadState();
    assert.equal(original.query, '检查签章');
    assert.equal(original.completed, true);
    const lastMode = () => calls.at(-2);
    await runReviewAgentJob({ ...job, query: '补充事项', config: { ...job.config, base_url: job.config.base_url + '/' } });
    assert.equal(lastMode(), 'resume:' + original.id);
    assert.equal((await threadState()).turns, original.turns + 1);

    const differentModel = { ...job.config, model_name: 'fixture-next' };
    await assert.rejects(runReviewAgentJob({ ...recalculation, config: differentModel }), /无法续接/u);
    await runReviewAgentJob({ ...job, query: '补充事项', config: differentModel });
    assert.equal(lastMode(), 'start');
    const modelState = await threadState();
    assert.notEqual(modelState.id, original.id);
    assert.equal(modelState.modelKey, JSON.stringify(['fixture-next', job.config.base_url, '']));
    assert.equal(modelState.turns, 1);

    const differentEndpoint = { ...differentModel, base_url: 'https://next.example.invalid/v1/' };
    await runReviewAgentJob({ ...job, query: '补充事项', config: differentEndpoint });
    assert.equal(lastMode(), 'start');
    const endpointState = await threadState();
    assert.notEqual(endpointState.id, modelState.id);
    assert.equal(endpointState.modelKey, JSON.stringify(['fixture-next', 'https://next.example.invalid/v1', '']));
    const differentProtocol = { ...differentEndpoint, api_protocol: 'openai-chat' };
    await runReviewAgentJob({ ...job, query: '补充事项', config: differentProtocol });
    assert.equal(lastMode(), 'start');
    const protocolState = await threadState();
    assert.notEqual(protocolState.id, endpointState.id);
    assert.equal(protocolState.modelKey, JSON.stringify(['fixture-next', 'https://next.example.invalid/v1', 'openai-chat']));

    await fs.writeFile(threadFile, JSON.stringify({ ...protocolState, turns: 8 }));
    await runReviewAgentJob({ ...job, query: '补充事项', config: differentProtocol });
    assert.equal(lastMode(), 'start');
    assert.equal((await threadState()).turns, 1);

    calls.interrupt = true;
    const full = { ...job, config: differentProtocol };
    await assert.rejects(runReviewAgentJob(full), /执行失败/u);
    assert.equal(lastMode(), 'start');
    const interrupted = await threadState();
    assert.equal(interrupted.completed, false);
    calls.interrupt = false;
    const resumeAt = calls.length;
    await runReviewAgentJob(full);
    assert.equal(calls[resumeAt + 1], 'resume:' + interrupted.id);
    assert.equal((await threadState()).completed, true);
    const restartAt = calls.length;
    await runReviewAgentJob(full);
    assert.equal(calls[restartAt + 1], 'start');

    await fs.writeFile(threadFile, JSON.stringify({ id: 'ancient-thread', query: job.query }));
    await runReviewAgentJob({ ...job, query: '补充事项' });
    assert.equal(lastMode(), 'start');
  } finally {
    if (runtime === undefined) delete process.resourcesPath;
    else process.resourcesPath = runtime;
    delete globalThis[globalName];
    await fs.rm(folder, { recursive: true, force: true });
  }
});

test('review progress forwards only allowlisted business activity fields', () => {
  const tool = command => activity({ type: 'item.completed', item: {
    type: 'command_execution', id: 'test', command, aggregated_output: 'C:\\Users\\private', exit_code: 0,
  } });
  assert.equal(tool('pwsh.exe -Command Get-ChildItem'), null);
  assert.deepEqual(tool("pwsh.exe -Command python -X utf8 pdf_tools.py sheet 'raw/bid.pdf' 1 8"), {
    stage: 'tool', key: 'test', action: 'sheet', doc: 'bid', page: 1, last: 8, phase: 'done',
  });
  assert.equal(tool('python pdf_tools.py search raw/rfp.pdf 报价').action, 'search');
});

test('finding evidence accepts structured JSON and formats it as readable text', () => {
  const row = { req_id: 'R-1', severity: 'scored', status: 'pass', rfp_pages: [3], bid_pages: [8] };
  const inputs = [{ 公式: '20 × 2', 合计: 40, 明细: { 页码: 8 } }, ['核对报价表', { 合计: 40 }, ''], {}, []];
  assert.deepEqual(inputs.map(evidence => parseFinding(JSON.stringify({ ...row, evidence }))?.evidence),
    ['公式：20 × 2；合计：40；明细：{"页码":8}', '核对报价表；{"合计":40}', undefined, undefined]);
});

test('findings watcher publishes complete lines only and updates existing cards', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-findings-'));
  const file = path.join(folder, 'findings.jsonl');
  const events = [];
  const feed = watchFindings(folder, event => events.push(event));
  const row = { req_id: 'RFP-3.2.4', severity: 'mandatory_star', status: 'needs_human_review',
    rfp_pages: [6], bid_pages: [19], evidence: '需核验', image_path: '../private.png',
    summary: '原件未列姓名，现有材料不足以确认资格',
    next_action: '建议核查合同专用条款或业主证明原件' };
  const line = JSON.stringify(row);
  const until = async expected => {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (events.filter(event => event.stage === 'finding').length === expected) return;
      await wait(35);
    }
    assert.fail('File event did not publish ' + expected + ' findings.');
  };
  try {
    await fs.writeFile(file, '\uFEFF' + line.slice(0, 50));
    await wait(120);
    assert.equal(events.length, 0);
    await fs.appendFile(file, line.slice(50) + '\n');
    await until(1);
    assert.equal(events.find(event => event.stage === 'finding').finding.image_path, null);
    assert.equal(events.find(event => event.stage === 'finding').finding.summary, row.summary);
    assert.equal(events.find(event => event.stage === 'finding').finding.next_action, row.next_action);
    await fs.appendFile(file, JSON.stringify({ ...row, status: 'pass', image_path: 'review/evidence/bid-page-0019.jpg' }) +
      '\n{invalid row}\n');
    await until(2);
  } finally {
    const output = await feed.close();
    await fs.rm(folder, { recursive: true, force: true });
    assert.equal(output.findings.length, 1);
    assert.equal(output.findings[0].status, 'pass');
    assert.equal(output.findings[0].next_action, undefined);
    assert.equal(output.invalid, 1);
  }
});

test('PDF helpers read, search and render physical pages without pre-processing', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-pdf-tools-'));
  const resources = path.resolve(__dirname, '../resources');
  const python = path.join(resources, 'ocr-v6/runtime-win-x64/python.exe');
  const packages = path.join(resources, 'review-harness/site-packages');
  const tool = path.resolve(__dirname, '../resources/review-harness/pdf_tools.py');
  const run = (...args) => execFileSync(python, ['-X', 'utf8', ...args],
    { cwd: folder, encoding: 'utf8', env: { ...process.env, KUNLUN_PDF_PACKAGES: packages } }).trim();
  try {
    run('-c', [
      'import os,sys;sys.path.insert(0,os.environ["KUNLUN_PDF_PACKAGES"])',
      'import pymupdf',
      'doc=pymupdf.open()',
      'for i in range(8): doc.new_page().insert_text((50,50),"Price "+str(i+1))',
      'doc[1].insert_text((50,70),"废标",fontname="china-s")',
      'doc[4].insert_text((50,70),"无效投标",fontname="china-s")',
      'doc.new_page()',
      'doc.save("bid.pdf")',
    ].join('\n'));
    assert.match(run(tool, 'text', 'bid.pdf', '6', '10'), /Page 8[\s\S]*Price 8/u);
    assert.match(run(tool, 'search', 'bid.pdf', 'PRICE 6'), /Page 6: price6/u);
    assert.deepEqual(JSON.parse(run(tool, 'star-pages', 'bid.pdf')),
      { star_pages: [2, 5], image_only_pages: [9], total_pages: 9 });
    const sheet = run(tool, 'sheet', 'bid.pdf', '1', '8');
    const page = run(tool, 'page', 'bid.pdf', '6', '--dpi', '300', '--crop', '0,0,0.5,0.5');
    assert.ok((await fs.stat(sheet)).size > 5000);
    assert.ok((await fs.stat(page)).size > 2000);
    assert.deepEqual(await fs.readdir(folder), ['bid.pdf', 'review']);
    const sheets = run(tool, 'sheets', 'bid.pdf', '1', '9').split(/\r?\n/u);
    assert.equal(sheets.length, 2);
    assert.match(sheets[0], /sheet-0001-0008/u);
    assert.match(sheets[1], /sheet-0009-0009/u);
    assert.deepEqual(await fs.readdir(path.join(folder, 'review')), ['evidence']);
    run(tool, 'export-text', 'bid.pdf', 'work/bid_text.txt');
    const exported = await fs.readFile(path.join(folder, 'work/bid_text.txt'), 'utf8');
    assert.equal([...exported.matchAll(/^=== PAGE (\d+) ===$/gmu)].length, 9);
    assert.match(exported, /=== PAGE 8 ===\nPrice 8\n\n=== PAGE 9 ===\n\[IMAGE_ONLY_PAGE\]/u);
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
