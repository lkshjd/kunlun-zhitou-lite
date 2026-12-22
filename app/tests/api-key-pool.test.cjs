const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { once } = require('node:events');
const { createApiKeyPool, normalizePool } = require('../electron/services/codex/apiKeyPool.cjs');
const { startCodexProtocolProxy } = require('../electron/services/codex/codexProtocolProxy.cjs');

const primary = 'sk-mock-primary';
const secondary = 'sk-mock-secondary';
const node = { id: 'secondary', api_key: secondary, enabled: true, max_concurrency: 1 };
const config = (baseUrl, nodes = [node]) => ({ base_url: baseUrl, api_key: primary,
  model_name: 'default-model', api_key_pool_enabled: true, api_key_pool: nodes });

async function server(t, handler) {
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    handler(req, res, JSON.parse(Buffer.concat(chunks)));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => {
    upstream.closeAllConnections();
    return new Promise(resolve => upstream.close(resolve));
  });
  return 'http://127.0.0.1:' + upstream.address().port + '/v1';
}

async function start(t, baseUrl, pool) {
  const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: primary, pool });
  t.after(proxy.close);
  return () => fetch(proxy.baseUrl + '/responses', { method: 'POST',
    headers: { Authorization: 'Bearer ' + proxy.apiKey },
    body: JSON.stringify({ model: 'request-model', input: [{ type: 'message', role: 'user', content: 'test' }], stream: true }),
  });
}

test('关闭密钥池或去重后只有主密钥时，原样透传单次请求', async t => {
  const seen = [];
  const baseUrl = await server(t, (req, res, body) => {
    seen.push([req.headers.authorization, body.model]);
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end('{"error":"limited"}');
  });
  const pool = createApiKeyPool();
  const send = await start(t, baseUrl, pool);
  for (const settings of [{ ...config(baseUrl), api_key_pool_enabled: false },
    config(baseUrl, [{ ...node, api_key: primary, base_url: baseUrl + '/responses/' }])]) {
    pool.sync(settings);
    const result = await send();
    assert.equal(result.status, 429);
    assert.equal(await result.text(), '{"error":"limited"}');
  }
  assert.deepEqual(seen, [['Bearer ' + primary, 'request-model'], ['Bearer ' + primary, 'request-model']]);
});

test('最少并发、轮询、节点上限和配置变更后保留在途请求', () => {
  const pool = createApiKeyPool({ now: () => 100 });
  const baseUrl = 'https://models.invalid/v1';
  pool.sync(config(baseUrl));
  const first = pool.acquire(), second = pool.acquire();
  assert.equal(first.node.apiKey, primary);
  assert.equal(second.node.apiKey, secondary);
  pool.sync(config(baseUrl, [{ ...node, label: '备注', max_concurrency: 1 }]));
  assert.equal(pool.acquire({ excludeIds: [first.node.id] }), null);
  const third = pool.acquire();
  assert.equal(third.node.apiKey, primary);
  first.release(); first.release(); second.release(); third.release();
  const next = pool.acquire();
  assert.equal(next.node.apiKey, secondary);
  next.release();
  assert.deepEqual(normalizePool([{ ...node, api_key: '  ' }, { ...node, base_url: 'file:///tmp' },
    { ...node, api_key: '  ' + secondary, max_concurrency: 20 }]), [{ ...node, max_concurrency: 16 }]);
});

for (const [status, protocol] of [[429, 'openai-responses-compat'], [503, 'openai-chat']]) {
  test(status + ' 在下游发头前切换节点，应用备用节点模型', async t => {
    const seen = [];
    const baseUrl = await server(t, (req, res, body) => {
      seen.push([req.url, req.headers.authorization, body.model]);
      if (req.headers.authorization === 'Bearer ' + primary) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'temporary error' } }));
      } else {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('event: response.completed\n\n');
      }
    });
    const pool = createApiKeyPool();
    pool.sync({ ...config(baseUrl, [{ ...node, api_protocol: 'openai-responses-compat', model_name: '备用模型' }]), api_protocol: protocol });
    const send = await start(t, baseUrl, pool);
    for (let i = 0; i < 2; i++) {
      const response = await send();
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'event: response.completed\n\n');
    }
    assert.deepEqual(seen, [[protocol === 'openai-chat' ? '/v1/chat/completions' : '/v1/responses', 'Bearer ' + primary, 'request-model'],
      ['/v1/responses', 'Bearer ' + secondary, '备用模型'], ['/v1/responses', 'Bearer ' + secondary, '备用模型']]);
  });
}

test('连续两次响应流未送达结束事件后冷却 30 秒，已发头的请求不重试', async t => {
  const seen = [];
  const baseUrl = await server(t, (req, res) => {
    const key = req.headers.authorization;
    seen.push(key);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (key === 'Bearer ' + primary) res.end('event: response.created\n\n');
    else {
      res.write('event: response.com');
      res.end('pleted\r\n\r\n');
    }
  });
  let now = 0;
  const pool = createApiKeyPool({ now: () => now });
  pool.sync(config(baseUrl));
  const send = await start(t, baseUrl, pool);
  for (const time of [0, 1, 2, 3, 30_001, 30_002]) {
    now = time;
    await (await send()).text();
  }
  assert.deepEqual(seen.map(key => key === 'Bearer ' + primary ? '主' : '备'), ['主', '备', '主', '备', '备', '主']);
});
