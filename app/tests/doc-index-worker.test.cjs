const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDocIndexService } = require('../electron/services/docIndexService.cjs');
const { resolvePythonRuntime } = require('../electron/services/business/pythonBridge.cjs');

test('business Python prefers an explicit override, then bundled resources, then PATH', () => {
  const shipped = path.resolve('installed-resources');
  const app = path.resolve(__dirname, '../resources');
  const repository = path.resolve(__dirname, '../../runtime/resources');
  const python = root => path.join(root, 'ocr-v6', 'runtime-win-x64', 'python.exe');
  const packages = root => path.join(root, 'review-harness', 'site-packages');
  const present = new Set([python(shipped), python(app), python(repository), packages(shipped), packages(app), packages(repository)]);
  const resolve = env => resolvePythonRuntime({env, resourcesPath: shipped, exists: candidate => present.has(candidate)});
  assert.deepEqual(resolve({YIBIAO_PYTHON:'override-python'}), {python:'override-python', sitePackages:packages(shipped)});
  for (const origin of [shipped, app, repository]) {
    assert.deepEqual(resolve({}), {python:python(origin), sitePackages:packages(origin)});
    present.delete(python(origin));
    present.delete(packages(origin));
  }
  present.add(packages(repository));
  assert.deepEqual(resolve({}), {python:'python', sitePackages:packages(repository)});
  present.clear();
  assert.deepEqual(resolve({}), {python:'python', sitePackages:undefined});
});

function fixture(t, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-index-worker-test-'));
  const dir = path.join(root, 'app');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'catalog.py'), `
import sqlite3
from pathlib import Path
ROOT = Path("offline")

def connect(writable):
    assert not writable
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE document(id INTEGER PRIMARY KEY)")
    return db
`);
  fs.writeFileSync(path.join(dir, 'docidx.py'), `
import os
import time
from pathlib import Path

def search(db, args):
    assert db.execute("PRAGMA query_only").fetchone() == (1,)
    print("诊断日志")
    if args.keyword == "crash-once" and not Path("crashed").exists():
        Path("crashed").touch()
        os._exit(23)
    if args.keyword == "slow":
        Path("running").write_text(str(os.getpid()))
        time.sleep(30)
    if args.keyword == "bad":
        raise ValueError("材料不可用")
    return {"pid": os.getpid(), "keyword": args.keyword}
`);
  const api = createDocIndexService({ root, ...options });
  t.after(async () => {
    await api.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { api, dir };
}

async function until(predicate) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail('Timed out waiting for the worker');
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

test('doc-index worker reuses one process and isolates each response', async t => {
  const { api } = fixture(t);
  const keywords = ['营业执照', '人员证书\n注册', '审计报告'];
  const responses = await Promise.all(keywords.map(keyword => api.search({ keyword })));
  assert.deepEqual(responses.map(reply => reply.keyword), keywords);
  assert.equal(new Set(responses.map(reply => reply.pid)).size, 1);
  await assert.rejects(api.search({ keyword: 'bad' }), /材料不可用/);
  assert.equal((await api.search({ keyword: '合同' })).pid, responses[0].pid);
});

test('health exposes a new index revision when the on-disk catalog changes without an unmount', async t => {
  const {api, dir} = fixture(t);
  const db = path.join(dir, '..', 'documents.sqlite3');
  fs.writeFileSync(db, 'first snapshot');
  const before = await api.health();
  assert.equal(before.available, true);
  assert.equal(typeof before.indexRevision, 'string');
  assert.equal((await api.health()).indexRevision, before.indexRevision);
  fs.appendFileSync(db, ' added records');
  assert.notEqual((await api.health()).indexRevision, before.indexRevision);
});

test('doc-index worker replays a read interrupted by a process crash', async t => {
  const { api } = fixture(t);
  const before = await api.search({ keyword: '合同' });
  const [replayed, queued] = await Promise.all([
    api.search({ keyword: 'crash-once' }),
    api.search({ keyword: '财务' }),
  ]);
  assert.equal(replayed.keyword, 'crash-once');
  assert.notEqual(replayed.pid, before.pid);
  assert.equal(queued.pid, replayed.pid);
});

test('doc-index worker exits when idle and starts again on demand', async t => {
  const { api } = fixture(t, { idleMs: 150 });
  const before = await api.search({ keyword: '合同' });
  await until(() => !isRunning(before.pid));
  assert.notEqual((await api.search({ keyword: '合同' })).pid, before.pid);
});

test('doc-index worker terminates on dispose and rejects pending and queued reads', async t => {
  const { api, dir } = fixture(t);
  const marker = path.join(dir, 'running');
  const active = assert.rejects(api.search({ keyword: 'slow' }), /已关闭/);
  const queued = assert.rejects(api.search({ keyword: '合同' }), /已关闭/);
  await until(() => fs.existsSync(marker) && fs.statSync(marker).size > 0);
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  await api.dispose();
  await Promise.all([active, queued]);
  await until(() => !isRunning(pid));
});

test('doc-index worker recovers for queued reads after a request times out', { timeout: 30000 }, async t => {
  // Exercise the real worker, but keep Windows Python cold starts out of the request clock.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { api, dir } = fixture(t, { timeoutMs: 1500 });
  const before = await api.search({ keyword: '合同' });
  const marker = path.join(dir, 'running');
  const timedOut = assert.rejects(api.search({ keyword: 'slow' }), /超时/);
  const queued = api.search({ keyword: '财务' });
  await until(() => fs.existsSync(marker) && fs.statSync(marker).size > 0);
  assert.equal(Number(fs.readFileSync(marker, 'utf8')), before.pid);
  t.mock.timers.tick(1499);
  assert.equal(await Promise.race([timedOut.then(() => 'expired'), delay(10, 'pending')]), 'pending');
  t.mock.timers.tick(1);
  await timedOut;
  const recovered = await queued;
  assert.notEqual(recovered.pid, before.pid);
  assert.equal(recovered.keyword, '财务');
  await until(() => !isRunning(before.pid));
});

test('aborting an active index read terminates Python and skips reads queued for the same run', async t => {
  const { api, dir } = fixture(t);
  const controller = new AbortController();
  const marker = path.join(dir, 'running');
  const options = { signal: controller.signal };
  const active = assert.rejects(api.search({ keyword: 'slow' }, options), { name: 'AbortError' });
  const queued = assert.rejects(api.search({ keyword: 'slow' }, options), { name: 'AbortError' });
  await until(() => fs.existsSync(marker) && fs.statSync(marker).size > 0);
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  controller.abort();
  await Promise.all([active, queued]);
  assert.notEqual((await api.search({ keyword: '新一轮' })).pid, pid);
  await until(() => !isRunning(pid));
});
