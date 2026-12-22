const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { publishExport } = require('../electron/services/business/publishExport.cjs');

function failure(code) {
  return Object.assign(new Error(code), { code });
}

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'publish-export-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const staging = path.join(folder, 'staging');
  const destination = path.join(folder, 'export');
  const files = { '第一分册.docx': '测试文件', '装配核验清单.json': '{"sources":[]}' };
  await fs.mkdir(staging);
  await Promise.all(Object.entries(files).map(([name, contents]) => fs.writeFile(path.join(staging, name), contents)));
  async function verify(directory) {
    for (const [name, contents] of Object.entries(files)) {
      assert.equal(await fs.readFile(path.join(directory, name), 'utf8'), contents);
    }
  }
  return { staging, destination, verify };
}

test('Windows 临时文件锁解除后以目录重命名发布', async t => {
  const { staging, destination, verify } = await fixture(t);
  const pauses = [];
  let attempts = 0;
  await publishExport(staging, destination, undefined, {
    wait: async duration => pauses.push(duration),
    io: {
      rename: async (...args) => {
        const code = ['EPERM', 'EBUSY', 'EACCES'][attempts++];
        if (code) throw failure(code);
        return fs.rename(...args);
      },
      cp: () => assert.fail('重命名恢复后无需复制'),
    },
  });
  assert.deepEqual(pauses, [100, 200, 400]);
  assert.equal(attempts, 4);
  await verify(destination);
  await assert.rejects(fs.access(staging), { code: 'ENOENT' });
});

test('锁持续时按完整退避序列重试再复制，临时目录清理失败仍返回成品', async t => {
  const { staging, destination, verify } = await fixture(t);
  const pauses = [];
  let attempts = 0;
  let cleanups = 0;
  await publishExport(staging, destination, undefined, {
    wait: async duration => pauses.push(duration),
    io: {
      ...fs,
      rename: async () => { attempts++; throw failure('EPERM'); },
      rm: async () => { cleanups++; throw failure('EBUSY'); },
    },
  });
  assert.deepEqual(pauses, [100, 200, 400, 800, 1500, 2000]);
  assert.equal(attempts, 7);
  assert.equal(cleanups, 1);
  await verify(destination);
  await verify(staging);
});

test('复制兜底失败时保留已生成文件并报告恢复路径', async t => {
  const { staging, destination, verify } = await fixture(t);
  await assert.rejects(publishExport(staging, destination, undefined, {
    wait: async () => {},
    io: {
      rename: async () => { throw failure('EPERM'); },
      cp: async () => { throw failure('ENOSPC'); },
      rm: () => assert.fail('发布失败时必须保留暂存文件'),
    },
  }), error => error.message.includes(staging) && error.cause?.code === 'ENOSPC');
  await verify(staging);
});
