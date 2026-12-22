const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHistoryReader } = require('../electron/services/technical/historyReader.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = { getPath: key => path.join(dir, key) };
  const primary = path.join(app.getPath('appData'), 'yibiao-workspace');
  const fallback = path.join(app.getPath('userData'), 'workspace');
  function snapshot() {
    return fs.readdirSync(dir, { recursive: true }).sort().map(name => {
      const file = path.join(dir, name);
      const info = fs.lstatSync(file);
      return [name, info.mtimeMs, info.isFile() ? fs.readFileSync(file, 'utf8') : null];
    });
  }
  function checkReadOnly(check) {
    const before = snapshot();
    check(createHistoryReader(app));
    assert.deepEqual(snapshot(), before, '读取前后目录、文件内容和修改时间应一致');
  }
  return { primary, fallback, checkReadOnly };
}

function put(root, name, value) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

test('工作区不存在时不创建目录或索引', t => {
  const { checkReadOnly } = fixture(t);
  checkReadOnly(reader => {
    assert.deepEqual(reader.list(), []);
    assert.equal(reader.read('missing', 'technical'), null);
    assert.equal(reader.read('@legacy', 'business'), null);
  });
});

test('无主工作区时直接读 userData/workspace 根级两册，不迁移', t => {
  const { fallback, checkReadOnly } = fixture(t);
  const technical = { outlineData: { outline: [{ id: 't', title: '工期', content: '六个月' }] } };
  const business = { contentGenerationSections: { b: { title: '报价', content: '原报价' } } };
  put(fallback, 'technical_plan.json', technical);
  put(fallback, 'business_bid.json', business);
  checkReadOnly(reader => {
    const rows = reader.list();
    assert.equal(rows.length, 1);
    assert.ok(rows[0].name && Date.parse(rows[0].updatedAt));
    assert.deepEqual(reader.read(rows[0].id, 'technical'), technical);
    assert.deepEqual(reader.read(rows[0].id, 'business'), business);
  });
});

test('主工作区存在即优先，不从备用工作区补项目或正文', t => {
  const { primary, fallback, checkReadOnly } = fixture(t);
  put(fallback, 'technical_plan.json', { content: '备用' });
  put(fallback, 'projects/index.json', { projects: [{ id: 'p' }] });
  fs.mkdirSync(primary, { recursive: true });
  checkReadOnly(reader => {
    assert.deepEqual(reader.list(), []);
    assert.equal(reader.read('@legacy', 'technical'), null);
  });
});

test('保留没有旧文件甚至没有目录的新项目，项目与根级正文互不串读', t => {
  const { primary, checkReadOnly } = fixture(t);
  const rows = [
    { id: 'p-1', name: '一期', updatedAt: '2026-01-01' },
    { id: 'new_2', name: '新项目', updatedAt: '2026-01-02' },
    { id: 'missing', name: '目录缺失', updatedAt: '2026-01-03' },
  ];
  put(primary, 'projects/index.json', { projects: rows.map(row => ({ ...row, status: 'created' })), activeProjectId: 'new_2' });
  put(primary, 'projects/p-1/technical_plan.json', { content: '一期技术', extra: [1, 2] });
  put(primary, 'projects/p-1/business_bid.json', { content: '一期商务' });
  put(primary, 'projects/new_2/studio.json', { version: 1 });
  put(primary, 'business_bid.json', { content: '根级商务' });
  checkReadOnly(reader => {
    const list = reader.list();
    assert.deepEqual(list.slice(0, 3), rows);
    assert.equal(list.length, 4);
    assert.deepEqual(reader.read('p-1', 'technical'), { content: '一期技术', extra: [1, 2] });
    assert.deepEqual(reader.read('p-1', 'business'), { content: '一期商务' });
    assert.deepEqual(reader.read(list[3].id, 'business'), { content: '根级商务' });
    assert.equal(reader.read(list[3].id, 'technical'), null);
    for (const id of ['new_2', 'missing']) {
      assert.equal(reader.read(id, 'technical'), null);
      assert.equal(reader.read(id, 'business'), null);
    }
  });
});

test('仅允许索引中合法 ID 和指定册别，不跟随项目目录链接', t => {
  const { primary, fallback, checkReadOnly } = fixture(t);
  const invalid = ['..', '../other', '..\\other', 'C:other', 'a/b', 'NUL', '', 1, null];
  put(primary, 'projects/index.json', { projects: [...invalid, 'linked', 'real'].map(id => ({ id })) });
  put(primary, 'projects/real/technical_plan.json', { content: '技术' });
  put(primary, 'projects/other/technical_plan.json', { content: '未登记' });
  put(primary, 'technical_plan.json', { content: '根级' });
  put(fallback, 'technical_plan.json', { content: '外部' });
  fs.symlinkSync(fallback, path.join(primary, 'projects', 'linked'), 'junction');
  checkReadOnly(reader => {
    assert.deepEqual(reader.list().map(row => row.id), ['linked', 'real', '@legacy']);
    for (const id of [...invalid, 'other', 'linked']) assert.equal(reader.read(id, 'technical'), null);
    for (const kind of ['toString', '__proto__', 'technical_plan.json', null, ['technical']]) {
      assert.equal(reader.read('real', kind), null);
    }
  });
});

test('损坏的索引或单册不影响其他可读数据，不尝试修复文件', t => {
  const { fallback, checkReadOnly } = fixture(t);
  put(fallback, 'projects/index.json', '{');
  put(fallback, 'business_bid.json', { content: '旧商务' });
  checkReadOnly(reader => {
    const [legacy] = reader.list();
    assert.deepEqual(reader.read(legacy.id, 'business'), { content: '旧商务' });
  });
  put(fallback, 'projects/index.json', { projects: [{ id: 'p' }] });
  put(fallback, 'projects/p/technical_plan.json', '{');
  put(fallback, 'projects/p/business_bid.json', '\uFEFF{"content":"项目商务"}');
  checkReadOnly(reader => {
    assert.equal(reader.read('p', 'technical'), null);
    assert.deepEqual(reader.read('p', 'business'), { content: '项目商务' });
  });
});
