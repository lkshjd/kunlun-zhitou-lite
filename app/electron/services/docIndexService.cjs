const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { addAbortListener } = require('node:events');
const { readFileSync, rmSync } = require('node:fs');
const { stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolvePythonRuntime, pythonEnvironment, isolatedPathSetup } = require('./business/pythonBridge.cjs');
const { createRemoteKbClient } = require('./remoteKbClient.cjs');

const disabledReason = '当前 doc-index 未提供增量命令，无法更新索引。';
const maxResponseBytes = 64 * 1024 ** 2;
const workerFailure = Symbol('worker failure');

function integer(value, label, min = 1, max = 99999999) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}须为 ${min} 至 ${max} 的整数`);
  return value;
}

function text(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 2048) throw new Error(`${label}格式不正确`);
  return value.trim() || undefined;
}

function createLocalIndex({ root, idleMs = 30000, timeoutMs = 60000, tempRoot = os.tmpdir() }) {
  // Read through Electron's fs so Python need not resolve paths inside app.asar.
  const reader = readFileSync(path.join(__dirname, 'docIndexReader.py'), 'utf8').replace(/^\uFEFF/, '');
  let worker;
  let idleTimer;
  let tail = Promise.resolve();
  let nextId = 0;
  let disposed = false;
  const children = new Set();

  function settle(current, error, result) {
    const { pending } = current;
    if (!pending) return;
    current.pending = null;
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort', pending.abort);
    if (error) pending.reject(error);
    else pending.resolve(result);
  }

  function stop(current, error) {
    if (worker === current) worker = undefined;
    settle(current, error);
    current.child.kill();
  }

  function start() {
    const scratch = path.resolve(tempRoot, `yibiao-doc-index-${randomUUID()}`);
    const { python, sitePackages } = resolvePythonRuntime();
    const entry = isolatedPathSetup + 'sys.path.insert(0,os.getcwd())\n' + reader;
    const child = spawn(python, ['-B', '-X', 'utf8', '-u', '-c', entry, scratch], {
      cwd: path.join(root, 'app'), env: pythonEnvironment(sitePackages), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const current = { child, pending: null };
    const unavailable = new Error('索引读取器已退出，请检查 Python 和索引安装目录', { cause: workerFailure });
    const protocolError = new Error('索引返回内容异常，请检查安装', { cause: workerFailure });
    let chunks = [];
    let bytes = 0;

    child.stdout.on('data', chunk => {
      if (worker !== current) return;
      const newline = chunk.indexOf(10);
      const part = newline === -1 ? chunk : chunk.subarray(0, newline);
      bytes += part.length;
      if (bytes > maxResponseBytes) return stop(current, protocolError);
      chunks.push(part);
      if (newline === -1) return;

      let reply;
      try { reply = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
      catch { return stop(current, protocolError); }
      chunks = [];
      bytes = 0;
      // There is exactly one outstanding request, so any extra line is a protocol error.
      if (!current.pending || reply?.id !== current.pending.id || newline !== chunk.length - 1
        || !(typeof reply.error === 'string' || Object.hasOwn(reply, 'result'))) {
        return stop(current, protocolError);
      }
      settle(current, typeof reply.error === 'string' ? new Error(`读取材料失败：${reply.error}`) : null, reply.result);
    });
    child.on('error', () => stop(current, unavailable));
    child.stdin.on('error', () => stop(current, unavailable));
    child.stdout.on('error', () => stop(current, unavailable));
    children.add(current);
    current.closed = new Promise(resolve => {
      child.once('close', () => {
        children.delete(current);
        if (worker === current) worker = undefined;
        settle(current, unavailable);
        // Python deletes its temporary previews on EOF. Also clean up after a forced exit.
        try { rmSync(scratch, { recursive: true, force: true }); } catch { /* OS may already be shutting down. */ }
        resolve();
      });
    });
    return current;
  }

  function request(command, args, signal) {
    signal?.throwIfAborted();
    if (disposed) throw new Error('索引读取器已关闭');
    clearTimeout(idleTimer);
    const current = worker ??= start();
    const { child } = current;
    child.ref();
    child.stdin.ref();
    child.stdout.ref();
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => stop(current, new Error('读取索引超时，请重试')), timeoutMs);
      const abort = () => stop(current, signal.reason);
      current.pending = { id, resolve, reject, timer, signal, abort };
      signal?.addEventListener('abort', abort, { once: true });
      child.stdin.write(JSON.stringify({ id, command, args }) + '\n');
    });
  }

  function releaseWhenIdle() {
    if (!worker) return;
    const current = worker;
    const { child } = current;
    child.unref();
    child.stdin.unref();
    child.stdout.unref();
    idleTimer = setTimeout(() => {
      if (worker !== current) return;
      worker = undefined;
      child.stdin.end();
    }, idleMs);
    idleTimer.unref();
  }

  function read(command, args = {}, signal) {
    // Queue work in Node so each request gets a full execution timeout, even
    // when several callers are queued behind a large preview.
    const result = tail.then(async () => {
      try {
        return await request(command, args, signal);
      } catch (error) {
        if (error.cause !== workerFailure || disposed) throw error;
        // All commands are read-only. Replay the interrupted request once.
        return await request(command, args, signal);
      } finally {
        releaseWhenIdle();
      }
    });
    tail = result.catch(() => {});
    return result;
  }
  const docId = id => integer(id, '材料编号', 1, Number.MAX_SAFE_INTEGER);
  return {
    dispose() {
      disposed = true;
      clearTimeout(idleTimer);
      for (const { child } of children) {
        child.ref();
        child.stdout.ref();
      }
      if (worker) stop(worker, new Error('索引读取器已关闭'));
      return Promise.all([...children].map(current => current.closed));
    },
    async health({ signal } = {}) {
      const flags = { incrementalSupported: false, incrementalReason: disabledReason, activeMode: 'local' };
      try {
        const health = await read('health', {}, signal);
        const version = async suffix => stat(path.join(root, 'documents.sqlite3' + suffix), {bigint: true})
          .then(file => [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].map(String).join(':')).catch(() => null);
        const [db, wal] = await Promise.all([version(''), version('-wal')]);
        return { ...flags, ...health, ...(db ? {indexRevision: JSON.stringify([path.resolve(root), db, wal])} : {}) };
      }
      catch (error) {
        signal?.throwIfAborted();
        return { ...flags, available: false, sourceMounted: false, message: error.message };
      }
    },
    async search({ keyword, type, after, minPages, maxPages, limit = 20 } = {}, { signal } = {}) {
      keyword = text(keyword, '关键词');
      if (!keyword) throw new Error('请输入检索关键词');
      if (after !== undefined && (typeof after !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(after))) throw new Error('起始月份须为 YYYY-MM');
      if (minPages !== undefined) integer(minPages, '最少页数');
      if (maxPages !== undefined) integer(maxPages, '最多页数');
      if (minPages > maxPages) throw new Error('最少页数不能超过最多页数');
      return read('search', { keyword, type: text(type, '分类') ?? null, after: after ?? null,
        min_pages: minPages, max_pages: maxPages, limit: integer(limit, '条数', 1, 1000) }, signal);
    },
    async browseDir({ prefix = '', limit = 100 } = {}, { signal } = {}) {
      if (typeof prefix !== 'string' || prefix.length > 2048 || /[\x00-\x1f:*?"<>|]/.test(prefix)) {
        throw new Error('目录须为索引内的相对路径');
      }
      prefix = prefix.replace(/\\/g, '/');
      if (prefix.startsWith('/') || prefix.includes('//') || prefix.split('/').some(part => /^[. ]+$/.test(part))) {
        throw new Error('目录须为索引内的相对路径');
      }
      return read('browseDir', { prefix: prefix.replace(/\/$/, ''), limit: integer(limit, '条数', 1, 1000) }, signal);
    },
    async info(id, { signal } = {}) { return read('info', { doc_id: docId(id) }, signal); },
    async excerpt(id, keyword, info, { signal } = {}) {
      signal?.throwIfAborted();
      const item = info?.doc_id === id ? info : await this.info(id, { signal });
      if (item.doc_type !== '标书方案' || !Array.isArray(item.evidence)) return '';
      const snippets = item.evidence.map(row=>row?.text).filter(s=>typeof s==='string' && s.trim());
      const match = snippets.findIndex(s=>s.includes(keyword));
      return snippets.slice(Math.max(0,match)).join('\n').slice(0,12000);
    },
    async sheet(id, first, last, { signal } = {}) {
      integer(first, '起始页');
      integer(last, '结束页');
      if (last < first || last - first >= 64) throw new Error('请选择连续的 1 至 64 页');
      return read('sheet', { doc_id: docId(id), pages: `${first}-${last}` }, signal);
    },
    async batchSheet(items, { signal } = {}) {
      if (!Array.isArray(items) || items.length < 1 || items.length > 6) throw new Error('请选择 1 至 6 个候选页');
      const pages = Array.from(items, item => ({
        doc_id: docId(item?.doc_id),
        page: integer(item?.page, '页码'),
      }));
      return read('batchSheet', { items: pages }, signal);
    },
    async render(id, page, { signal } = {}) { return read('render', { doc_id: docId(id), page: integer(page, '页码') }, signal); },
    async virtualTree({ view, type, subject, offset = 0, limit = 30, expiryBefore, minPages } = {}, { signal } = {}) {
      if (!['credit', 'solution'].includes(view)) throw new Error('请选择资信或方案目录');
      if (expiryBefore !== undefined) {
        if (typeof expiryBefore !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(expiryBefore)
          || !Number.isFinite(Date.parse(expiryBefore)) || !new Date(expiryBefore).toISOString().startsWith(expiryBefore)) throw new Error('截止日期无效');
      }
      if (minPages !== undefined) integer(minPages, '最少页数');
      return read('virtualTree', { view, type: text(type, '分类'), subject: text(subject, '主体'), expiryBefore, minPages,
        offset: integer(offset, '起点', 0), limit: integer(limit, '条数', 1, 1000) }, signal);
    },
    async incremental() { throw new Error(disabledReason); },
  };
}

async function waitForProbe(pending, signal) {
  if (!signal) return pending;
  signal.throwIfAborted();
  let listener;
  const aborted = new Promise((_, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); });
  try { return await Promise.race([pending, aborted]); }
  finally { listener[Symbol.dispose](); }
}

function createDocIndexService({ root = 'D:/doc-index', getConfig, probeTimeoutMs = 1500, probeCacheMs = 15000, ...options } = {}) {
  if (!getConfig) return createLocalIndex({ root, ...options });
  const local = new Map();
  const lifecycle = new AbortController();
  let remote;

  function getLocal(directory) {
    if (!local.has(directory)) local.set(directory, createLocalIndex({ root: directory, ...options }));
    return local.get(directory);
  }

  async function resolveBackend(signal) {
    signal?.throwIfAborted();
    lifecycle.signal.throwIfAborted();
    const { mode = 'auto', base_url, api_key, local_root } = getConfig()?.enterprise_kb ?? {};
    const directory = local_root || root;
    const baseUrl = base_url?.trim().replace(/\/+$/u, '');
    if (mode === 'local' || !baseUrl) return { client: getLocal(directory) };
    if (!remote || remote.baseUrl !== baseUrl || remote.apiKey !== api_key) {
      remote = { baseUrl, apiKey: api_key, client: createRemoteKbClient({ baseUrl, apiKey: api_key }), expires: 0 };
    }
    const target = remote;
    if (mode === 'remote') return { client: target.client };
    if (!target.pending && target.expires <= Date.now()) {
      target.pending = target.client.health({ timeoutMs: probeTimeoutMs, signal: lifecycle.signal }).then(health => {
        target.health = health;
        target.expires = Date.now() + probeCacheMs;
        return health;
      }).finally(() => { target.pending = undefined; });
    }
    const health = target.pending ? await waitForProbe(target.pending, signal) : target.health;
    lifecycle.signal.throwIfAborted();
    signal?.throwIfAborted();
    return health.available ? { client: target.client, health } : { client: getLocal(directory), baseUrl,
      fallbackReason: '企业知识库未就绪，已切换到本地索引。' + (health.message ? ' ' + health.message : '') };
  }

  const dispatch = (method, optionIndex) => async (...args) => {
    const passed = args[optionIndex] ?? {};
    const signal = passed.signal ? AbortSignal.any([passed.signal, lifecycle.signal]) : lifecycle.signal;
    const { client } = await resolveBackend(signal);
    args[optionIndex] = { ...passed, signal };
    // Do not replay a failed operation on another backend: its document IDs may refer to different originals.
    return client[method](...args);
  };

  return {
    get root() { return getConfig()?.enterprise_kb?.local_root || root; },
    async health(options = {}) {
      const { client, health, fallbackReason, baseUrl } = await resolveBackend(options.signal);
      const signal = options.signal ? AbortSignal.any([options.signal, lifecycle.signal]) : lifecycle.signal;
      const result = health ?? await client.health({ ...options, signal });
      return fallbackReason ? { ...result, baseUrl, fallbackReason } : result;
    },
    browseDir: dispatch('browseDir', 1), search: dispatch('search', 1), info: dispatch('info', 1),
    excerpt: dispatch('excerpt', 3), sheet: dispatch('sheet', 3), batchSheet: dispatch('batchSheet', 1),
    render: dispatch('render', 2), virtualTree: dispatch('virtualTree', 1),
    async incremental() { throw new Error(disabledReason); },
    async dispose() {
      lifecycle.abort();
      await Promise.all([...local.values()].map(client => client.dispose()));
      local.clear();
    },
  };
}

module.exports = { createDocIndexService };
