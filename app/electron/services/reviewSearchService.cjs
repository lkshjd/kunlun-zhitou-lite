const path = require('node:path');
const { spawn } = require('node:child_process');

const workerPath = path.join(__dirname, 'search', 'worker.py').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const idleMs = 300_000;
const requestMs = 480_000;
const pools = new Map();
const failed = () => new Error('本地语义检索未完成');

function reviewSearchCacheDirectory() {
  if (process.type !== 'browser') return undefined;
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'review-agent-v1', 'search-vectors');
}

function createPool(resourcesPath) {
  const executable = path.join(resourcesPath, 'ocr-v6', 'runtime-win-x64', 'python.exe');
  const modelDirectory = path.join(resourcesPath, 'review-search');
  const queue = [];
  let worker;
  let active;
  let idleTimer;
  let output = '';

  function stop() {
    if (!worker) return;
    const old = worker;
    worker = undefined;
    output = '';
    old.kill();
  }

  function settle(request, error, value) {
    clearTimeout(request.timer);
    request.signal.removeEventListener('abort', request.abort);
    if (error) request.reject(error);
    else request.resolve(value);
  }

  function complete(error, value) {
    const request = active;
    active = undefined;
    if (request) settle(request, error, value);
    advance();
  }

  function start() {
    const child = spawn(executable, ['-I', '-B', '-u', workerPath, modelDirectory], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    worker = child;
    child.stdout.setEncoding('utf8');
    const broken = () => {
      if (worker !== child) return;
      stop();
      complete(failed());
    };
    child.on('error', broken);
    child.on('close', broken);
    child.stdin.on('error', broken);
    child.stdout.on('data', chunk => {
      if (worker !== child || !active) return;
      output += chunk;
      if (output.length > 2e6) return broken();
      const newline = output.indexOf('\n');
      if (newline < 0) return;
      const line = output.slice(0, newline);
      if (output.slice(newline + 1).trim()) return broken();
      output = '';
      let response;
      try { response = JSON.parse(line); } catch { return broken(); }
      if (response?.error) return complete(failed());
      if (!Array.isArray(response?.rankings) || response.rankings.length !== active.queryCount) {
        return complete(new Error('本地语义检索结果不完整'));
      }
      complete(undefined, response.rankings);
    });
    return child;
  }

  function setReferenced(child, referenced) {
    const method = referenced ? 'ref' : 'unref';
    child[method]();
    child.stdin[method]?.();
    child.stdout[method]?.();
  }

  function advance() {
    if (active) return;
    clearTimeout(idleTimer);
    active = queue.shift();
    if (!active) {
      if (worker) setReferenced(worker, false);
      idleTimer = setTimeout(() => { stop(); pools.delete(resourcesPath); }, idleMs);
      idleTimer.unref();
      return;
    }

    try {
      const child = worker || start();
      setReferenced(child, true);
      child.stdin.write(active.payload + '\n', 'utf8');
    } catch {
      stop();
      complete(failed());
    }
  }

  function cancel(request, error) {
    if (active === request) {
      stop();
      complete(error);
      return;
    }
    const index = queue.indexOf(request);
    if (index >= 0) {
      queue.splice(index, 1);
      settle(request, error);
    }
  }

  return {
    stop,
    enqueue(payload, queryCount, signal) {
      return new Promise((resolve, reject) => {
        const request = { payload, queryCount, signal, resolve, reject };
        request.abort = () => cancel(request, signal.reason);
        request.timer = setTimeout(() => cancel(request, failed()), requestMs);
        signal.addEventListener('abort', request.abort, { once: true });
        queue.push(request);
        advance();
      });
    },
  };
}

process.once('exit', () => { for (const pool of pools.values()) pool.stop(); });

function rankReviewPages(pages, queries, signal, resourcesPath = process.resourcesPath,
    cacheDirectory = reviewSearchCacheDirectory()) {
  if (!Array.isArray(pages) || !Array.isArray(queries) ||
      !pages.length || pages.length > 25000 || !queries.length || queries.length > 2500 ||
      pages.some(text => typeof text !== 'string') || queries.some(text => typeof text !== 'string' || text.length > 3000) ||
      pages.reduce((size, page) => size + page.length, 0) > 12e6) {
    throw new Error('语义检索输入过大或无法读取');
  }
  signal.throwIfAborted();
  let pool = pools.get(resourcesPath);
  if (!pool) {
    pool = createPool(resourcesPath);
    pools.set(resourcesPath, pool);
  }
  return pool.enqueue(JSON.stringify({ pages, queries, cacheDirectory }), queries.length, signal);
}

module.exports = { rankReviewPages };
