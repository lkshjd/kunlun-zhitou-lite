const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { evaluateReview } = require('../electron/services/review/evaluateReview.cjs');
const { createConfigStore } = require('../electron/services/configStore.cjs');

test('parse and score pass separate inputs to an isolated read-only Codex turn', async () => {
  const roots = [];
  const app = { getPath: () => os.tmpdir() };
  const runTurn = async ({ workspace, threadOptions, prompt }) => {
    roots.push(workspace);
    assert.equal(threadOptions.sandboxMode, 'read-only');
    const file = name => path.join(workspace, 'inputs', name);
    assert.equal(await fs.readFile(file('tender.txt'), 'utf8'), '技术方案满分 5 分');
    if (roots.length === 1) {
      await assert.rejects(fs.access(file('bid.txt')), { code: 'ENOENT' });
      assert.match(prompt, /不要给投标人打分/);
    } else {
      assert.equal(await fs.readFile(file('bid.txt'), 'utf8'), '质量控制措施');
      const rows = JSON.parse(await fs.readFile(file('findings.json'), 'utf8'));
      assert.deepEqual(rows, [{ req_id: 'R-8', title: '签署', evidence: '未见签章' }]);
      assert.match(prompt, /商务标、技术标评分/);
    }
    return { text: '  模拟结果 ', completed: true };
  };
  const options = { app, config: {}, runTurn };
  const parse = { mode: 'parse', tender: '技术方案满分 5 分' };
  assert.deepEqual(await evaluateReview(parse, options), { text: '模拟结果' });
  assert.deepEqual(await evaluateReview({ ...parse, mode: 'score', bid: '质量控制措施',
    findings: [{ req_id: 'R-8', title: '签署', evidence: '未见签章', evidenceToken: 'private-token' }] }, options), { text: '模拟结果' });
  assert.notEqual(roots[0], roots[1]);
  for (const root of roots) await assert.rejects(fs.access(root), { code: 'ENOENT' });
  await assert.rejects(evaluateReview({ ...parse, mode: 'score' }, options), /投标/);
  await assert.rejects(evaluateReview(parse, { ...options, runTurn: async () => ({ completed: false }) }), /结果/);
});

test('legacy vision config is ignored without changing the main or image model profile', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unified-model-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createConfigStore({ getPath: () => root });
  await fs.writeFile(store.getConfigFilePath(), JSON.stringify({ model_name: 'main', api_key: 'test',
    base_url: 'https://model.invalid/v1', review_vision: { api_key: 'retired' } }));
  const config = store.load();
  assert.equal(config.model_name, 'main');
  assert.equal(config.api_key, 'test');
  assert.equal(config.api_protocol, 'openai-responses-compat');
  assert.equal(Object.hasOwn(config, 'review_vision'), false);
  store.save({ review_vision: { enabled: true }, image_model: { provider: 'custom', model_name: 'image',
    base_url: config.base_url, api_key: config.api_key } });
  const saved = store.load();
  assert.equal(saved.image_model.api_key, saved.api_key);
  assert.equal(Object.hasOwn(saved, 'review_vision'), false);
});
