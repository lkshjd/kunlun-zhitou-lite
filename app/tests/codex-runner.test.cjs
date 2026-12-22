const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCodexSteerer, runCodexTurn } = require('../electron/services/codex/codexRunner.cjs');

async function fixture(t, stream) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-common-test-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const calls = [];
  const thread = { async runStreamed(prompt, { signal }) { return { events: stream(prompt, signal) }; } };
  const options = { workspace, runtimeDir: workspace, prompt: 'run',
    config: { base_url: 'http://localhost/v1', api_key: 'mock', model_name: 'mock' } };
  const dependencies = {
    runtimeOptions: () => ({ codexPathOverride: process.execPath, env: { CODEX_HOME: workspace } }),
    startCodexProtocolProxy: async () => {
      calls.push('proxy');
      return { baseUrl: 'http://localhost:1', apiKey: 'local', async close() { calls.push('close'); } };
    },
    createReviewClient: async () => ({ startThread: () => { calls.push('new'); return thread; },
      resumeThread: id => { calls.push(id); return thread; } }),
  };
  return { calls, run: patch => runCodexTurn({ ...options, ...patch }, dependencies) };
}

test('resumes a thread, delivers reconnect notices, captures final text and closes proxy', async t => {
  const { calls, run } = await fixture(t, async function* () {
    yield { type: 'thread.started', thread_id: 'saved-thread' };
    yield { type: 'error', message: 'Reconnecting... 1/5' };
    yield { type: 'item.completed', item: { type: 'agent_message', text: '完成' } };
    yield { type: 'turn.completed' };
  });
  const seen = [];
  assert.deepEqual(await run({ threadId: 'previous', onThreadStarted: id => seen.push(id), onEvent: e => seen.push(e.type) }),
    { text: '完成', threadId: 'saved-thread', completed: true });
  assert.deepEqual(seen, ['saved-thread', 'thread.started', 'error', 'item.completed', 'turn.completed']);
  assert.deepEqual(calls, ['proxy', 'previous', 'close']);
});

test('fatal error and idle abort both close the proxy', async t => {
  const fatal = await fixture(t, async function* () { yield { type: 'turn.failed', error: { message: 'upstream failed' } }; });
  await assert.rejects(fatal.run(), /upstream failed/);
  assert.deepEqual(fatal.calls, ['proxy', 'new', 'close']);
  const waiting = await fixture(t, async function* (_, signal) {
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await assert.rejects(waiting.run({ idleTimeoutMs: 15, idleMessage: '暂停' }), { code: 'REVIEW_SDK_IDLE', message: '暂停' });
  assert.deepEqual(waiting.calls, ['proxy', 'new', 'close']);
});

test('queues steer before the thread ID, coalesces messages, then resumes under one proxy', { timeout: 2000 }, async t => {
  const steerer = createCodexSteerer();
  for (const invalid of [null, {}, '', ' ', '字'.repeat(2001)]) assert.throws(() => steerer.steer(invalid), /2000/);
  const active = Promise.withResolvers();
  const allowId = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const events = [];
  let runs = 0;
  const { calls, run } = await fixture(t, async function* (prompt, signal) {
    if (++runs === 1) {
      assert.equal(prompt, 'run');
      active.resolve(signal);
      await allowId.promise;
      yield { type: 'item.completed', item: { type: 'agent_message', text: '不保留的上一轮' } };
      yield { type: 'thread.started', thread_id: 'same-thread' };
      assert.fail('interrupted child must be closed before reading the next event');
    } else if (runs === 2) {
      assert.match(prompt, /先核验签章\s+再收口/u);
      assert.deepEqual(calls, ['proxy', 'new', 'same-thread']);
      const cancelled = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      resumed.resolve(signal);
      await cancelled;
    } else {
      assert.match(prompt, /补充最新要求/u);
      assert.match(prompt, /写入最终结果/u);
      yield { type: 'item.completed', item: { type: 'agent_message', text: '最终稿' } };
      yield { type: 'turn.completed' };
    }
  });
  const result = run({ steerer, steerContext: '写入最终结果', onEvent: event => events.push(event) });
  const childSignal = await active.promise;
  assert.equal(steerer.steer('  先核验签章  '), true);
  assert.equal(steerer.steer('再收口'), true);
  assert.equal(childSignal.aborted, false);
  allowId.resolve();
  const second = await resumed.promise;
  assert.equal(childSignal.aborted, true);
  assert.equal(second.aborted, false);
  assert.equal(steerer.steer('补充最新要求'), true);
  assert.deepEqual(await result, { text: '最终稿', threadId: 'same-thread', completed: true });
  assert.deepEqual(calls, ['proxy', 'new', 'same-thread', 'same-thread', 'close']);
  assert.deepEqual(events.filter(e => e.type === 'codex.steered').map(e => e.message), ['先核验签章\n\n再收口', '补充最新要求']);
  assert.equal(steerer.steer('迟来的补充'), false);
});

test('external stop aborts the resumed child and never starts another one', { timeout: 2000 }, async t => {
  const steerer = createCodexSteerer();
  const controller = new AbortController();
  const running = Promise.withResolvers();
  let turns = 0;
  const { calls, run } = await fixture(t, async function* (_, signal) {
    if (++turns === 1) {
      yield { type: 'thread.started', thread_id: 'resume-me' };
    }
    const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    running.resolve();
    await stopped;
  });
  const started = Promise.withResolvers();
  const pending = run({ signal: controller.signal, steerer, onEvent(event) {
    if (event.type === 'thread.started') {
      steerer.steer('继续查资格');
      started.resolve();
    }
  } });
  await started.promise;
  await running.promise;
  assert.equal(turns, 2);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls, ['proxy', 'new', 'resume-me', 'close']);
});
