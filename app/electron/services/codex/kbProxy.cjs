const http = require('node:http');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const get = /^\/api\/v1\/(?:health|browse|virtual-tree|files\/[1-9]\d*\/(?:info|excerpt|sheet|render))$/u;
const post = /^\/api\/v1\/(?:search|query|batch-match|files\/batch-sheet)$/u;
const maxBody = 1024 * 1024;

async function withKbProxy(kbConfig, fn) {
  const base = new URL(kbConfig.base_url.trim());
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('企业知识库地址无效');
  }
  const upstream = base.href.replace(/\/+$/u, '');
  const lifetime = new AbortController();
  const server = http.createServer(async (req, res) => {
    const send = (status, error) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error }));
    };
    const route = req.url?.split('?', 1)[0] || '';
    const allowed = req.method === 'GET' ? get : req.method === 'POST' ? post : null;
    if (!allowed?.test(route)) { send(403, '只允许请求企业知识库只读接口'); return; }
    const cancelled = new AbortController();
    const cancel = () => cancelled.abort();
    res.once('close', cancel);
    try {
      const headers = { Accept: 'application/json', ...(kbConfig.api_key ? { Authorization: 'Bearer ' + kbConfig.api_key } : {}) };
      let body;
      if (req.method === 'POST') {
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > maxBody) { send(413, '企业知识库请求过大'); req.resume(); return; }
          chunks.push(chunk);
        }
        try { body = JSON.parse(Buffer.concat(chunks)); }
        catch { send(400, '企业知识库请求须为 JSON'); return; }
        if (route.endsWith('/query') && (typeof body?.sql !== 'string' || !/^\s*(SELECT|WITH)\b/iu.test(body.sql))) {
          send(403, '仅允许只读 SQL 查询'); return;
        }
        // The KB query endpoint must also enforce SQLite read-only authorization (including WITH).
        headers['Content-Type'] = 'application/json';
      }
      const signal = AbortSignal.any([lifetime.signal, cancelled.signal, AbortSignal.timeout(30000)]);
      const reply = await fetch(upstream + req.url, { method: req.method, redirect: 'error', headers, signal,
        body: body === undefined ? undefined : JSON.stringify(body) });
      res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') || 'application/json' });
      if (reply.body) await pipeline(Readable.fromWeb(reply.body), res, { signal });
      else res.end();
    } catch {
      if (!res.headersSent && !res.destroyed) send(502, '企业知识库不可达或请求超时');
      else if (!res.writableEnded) res.destroy();
    } finally { res.removeListener('close', cancel); }
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
    });
    return await fn({ proxyUrl: 'http://127.0.0.1:' + server.address().port });
  } finally {
    lifetime.abort();
    if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

module.exports = { withKbProxy };
