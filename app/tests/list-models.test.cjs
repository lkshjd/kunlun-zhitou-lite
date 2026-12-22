const test = require('node:test');
const assert = require('node:assert/strict');
const { listModels } = require('../electron/services/ai/listModels.cjs');

const config = { base_url: ' https://relay.invalid/v1/// ', api_key: ' fake-secret ' };
const google = { ...config, base_url: 'https://google.invalid/v1beta', provider: 'google-ai-studio' };
const ok = (body) => ({ ok: true, json: async () => body });

function checkFailure(result) {
  assert.equal(result.success, false);
  assert.deepEqual(result.models, []);
  assert.ok(result.message);
  assert.doesNotMatch(JSON.stringify(result), /fake-secret|\.invalid|upstream/);
}

test('中转站使用 Bearer，保留原始 ID，去重排序', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => ok({
    data: [{ id: ' z ' }, null, { id: 1 }, 'z', ' ', { id: 'models/a' }],
  }));
  const result = await listModels(config);
  assert.equal(result.success, true);
  assert.deepEqual(result.models, ['models/a', 'z']);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://relay.invalid/v1/models');
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer fake-secret');
  assert.equal(options.headers['x-goog-api-key'], undefined);
});

test('Google 仅在请求头传密钥，分页保持原地址并去除 models/ 前缀', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => ok({ models: [{ name: 'models/b' }] }));
  request.mock.mockImplementationOnce(async () => ok({ models: [{ name: 'models/a' }], nextPageToken: 'x&y' }));
  assert.deepEqual((await listModels(google)).models, ['a', 'b']);
  assert.deepEqual(request.mock.calls.map(call => call.arguments[0]), [
    'https://google.invalid/v1beta/models', 'https://google.invalid/v1beta/models?pageToken=x%26y',
  ]);
  for (const { arguments: [, options] } of request.mock.calls) {
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { 'x-goog-api-key': 'fake-secret' });
  }
});

test('精确识别 Google 主机名，不误判相似域名', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => ok({ models: ['models/z', 'models/a', 'a'] }));
  const host = 'generativelanguage.googleapis.com';
  const result = await listModels({ ...config, base_url: `https://${host}/v1beta` });
  assert.deepEqual(result.models, ['a', 'z']);
  await listModels({ ...config, base_url: `https://${host}.invalid/v1` });
  assert.equal(request.mock.calls[0].arguments[1].headers['x-goog-api-key'], 'fake-secret');
  assert.equal(request.mock.calls[1].arguments[1].headers.Authorization, 'Bearer fake-secret');
});

test('缺少参数或非法地址不发送请求', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => ok([]));
  for (const override of [{ api_key: ' ' }, { base_url: '' }, { base_url: 'file:///tmp' }, { base_url: 'https://user@relay.invalid' }]) {
    checkFailure(await listModels({ ...config, ...override }));
  }
  assert.equal(request.mock.callCount(), 0);
});

test('HTTP、网络、解析异常和空列表均返回安全错误', async (t) => {
  const fail = async () => { throw new Error('upstream fake-secret'); };
  const request = t.mock.method(globalThis, 'fetch', fail);
  for (const response of [{ ok: false, status: 403, statusText: 'fake-secret' }, { ok: true, json: fail }, ok({ error: 'fake-secret' }), ok([])]) {
    request.mock.mockImplementationOnce(async () => response);
    checkFailure(await listModels(config));
  }
  checkFailure(await listModels(config));
});

test('15 秒超时覆盖响应体读取，并中止请求', async (t) => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const json = t.mock.fn(() => new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  }));
  const request = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json }));
  const pending = listModels(google);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(json.mock.callCount(), 1);
  const { signal } = request.mock.calls[0].arguments[1];
  assert.deepEqual(timeout.mock.calls[0].arguments, [15000]);
  assert.equal(signal, controller.signal);
  controller.abort();
  const result = await pending;
  checkFailure(result);
  assert.match(result.message, /超时/);
});
