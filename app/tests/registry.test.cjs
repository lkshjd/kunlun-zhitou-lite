const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');
const { Document, Table, TableRow, TableCell, Paragraph, Packer } = require('docx');
const { createRegistryStore } = require('../electron/services/registryStore.cjs');

test('历年合同：跨表去重、同号隔离、金额与日期不冒用、重复导入不变', async t => {
  const { root, store } = fixture(t);
  const { id } = store.create('模拟单位');
  const file = path.join(root, '历年合同.xlsx');
  const book = XLSX.utils.book_new();
  const header = ['合同编号','建 设 单 位','工 程 名 称','监理费 （万元）','工程投资额/万元','盖章日期'];
  const row = ['KL2025-01','甲方','模拟道路建设工程',1.23456,600,'2025-01-01'];
  for (const [name, data] of [['2025年',[['合同报表'],header,row,row,['KL2025-02','甲方','模拟厂房工程']]],
    ['2026年',[header,['kl2025-02','乙方','模拟桥梁工程'],['','','合计：3']]],['500以上',[header,row]]]) {
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(data),name);
  }
  XLSX.writeFile(book,file);
  await assert.rejects(store.importFile(id,'people',file),/业绩/);
  const first = await store.importFile(id,'performance',file);
  const rows = first.tables.performance.map(r=>r.fields);
  assert.equal(rows.length,3);
  const a = rows.find(r=>r.合同编号==='KL2025-01');
  assert.equal(a['监理费（万元）'],'1.23456');
  assert.ok(!a.签订日期 && !a.合同金额);
  assert.match(a.来源位置,/2025年.*3.*4/);
  assert.equal(rows.filter(r=>r.待核原因?.includes('同号')).length,2);
  assert.equal((await store.importFile(id,'performance',file)).revision,first.revision);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { getPath: () => root };
  return { root, app, store: createRegistryStore(app) };
}

test('company isolation, durable edits, revision conflicts and invalid input', t => {
  const { app, store } = fixture(t);
  const a = store.create(' 甲公司 ');
  const b = store.create('乙公司');
  assert.deepEqual(Object.keys(a.tables), ['company', 'people', 'performance', 'finance', 'equipment']);
  assert.deepEqual(store.list().find(item => item.id === a.id), { id: a.id, name: '甲公司' });
  assert.throws(() => store.create('甲公司'), /已建账/);
  assert.throws(() => store.create(' '), /名称/);
  assert.throws(() => store.load('../outside'), /编号/);
  const row = { id: 'r1', fields: { 姓名: '张三' } };
  const saved = store.save(a.id, 'people', [row], a.revision);
  assert.throws(() => store.save(a.id, 'finance', [], a.revision), /已更新/);
  assert.throws(() => store.save(a.id, '__proto__', [], saved.revision), /分类/);
  assert.throws(() => store.save(a.id, 'people', [row, row], saved.revision), /重复/);
  assert.throws(() => store.save(a.id, 'people', [{ id: 'x', fields: { 数量: 1 } }], saved.revision), /字段/);
  const next = store.save(a.id, 'finance', [{ id: '2', fields: { 年份: '2026' } }], saved.revision);
  assert.deepEqual(createRegistryStore(app).load(a.id).tables.people, [row]);
  assert.deepEqual(store.load(b.id), b);
  assert.deepEqual(store.save(a.id, 'people', [], next.revision).tables.finance, next.tables.finance);
});

test('CSV, XLS and XLSX append only new records across worksheets, preserving formatted IDs and saved edits', async t => {
  const { root, store } = fixture(t);
  const { id } = store.create('甲');
  const csv = path.join(root, '人员.csv');
  fs.writeFileSync(csv, '\uFEFF姓名,编号\r\n张三,001\r\n 张三 ,001\r\n');
  const initial = await store.importFile(id, 'people', csv);
  assert.equal(initial.tables.people.length, 1);
  assert.equal(initial.tables.people[0].fields.编号, '001');
  const book = XLSX.utils.book_new();
  for (const code of ['001', '002']) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['人员清单'], ['编号', '姓名'], [code, '张三']]), code);
  }
  for (const ext of ['xls', 'xlsx']) {
    const file = path.join(root, `人员.${ext}`);
    XLSX.writeFile(book, file);
    const result = await store.importFile(id, 'people', file);
    assert.equal(result.revision, initial.revision + 1);
    assert.deepEqual(result.tables.people.map(row => row.fields.编号), ['001', '002']);
    assert.deepEqual(result.tables.people[0], initial.tables.people[0]);
  }
  const before = store.load(id);
  await assert.rejects(store.importFile(id, 'people', 'bad.exe'), /仅支持/);
  fs.writeFileSync(csv, '姓名,编号\n');
  await assert.rejects(store.importFile(id, 'people', csv), /表头/);
  assert.deepEqual(store.load(id), before);
});

test('DOCX imports multiple tables and keeps edits made during parsing', async t => {
  const { root, store } = fixture(t);
  const a = store.create('甲');
  const file = path.join(root, '设备.docx');
  const children = ['甲', '乙', '甲'].map(name => new Table({
    rows: [['设备', '数量'], [name, '3']].map(values => new TableRow({
      children: values.map(text => new TableCell({ children: [new Paragraph(text)] })),
    })),
  }));
  fs.writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children }] })));
  const pending = store.importFile(a.id, 'equipment', file);
  store.save(a.id, 'equipment', [{ id: 'manual', fields: { 设备: '丙' } }], a.revision);
  const result = await pending;
  assert.deepEqual(result.tables.equipment.map(r => r.fields.设备), ['丙', '甲', '乙']);
  assert.deepEqual(await store.importFile(a.id, 'equipment', file), result);
});

test('IPC exposes only five methods and never accepts a renderer path', async t => {
  const { root, app } = fixture(t);
  const handlers = new Map();
  const electronPath = require.resolve('electron');
  const original = require.cache[electronPath];
  const dialog = { showOpenDialog: async () => ({ canceled: true }) };
  require.cache[electronPath] = { exports: { dialog, ipcMain: { handle: (key, handler) => handlers.set(key, handler) } } };
  try { require('../electron/ipc/registryIpc.cjs').registerRegistryIpc({ app }); }
  finally {
    if (original) require.cache[electronPath] = original;
    else delete require.cache[electronPath];
  }
  assert.deepEqual([...handlers.keys()].sort(), ['registry:create', 'registry:importFile', 'registry:list', 'registry:load', 'registry:save']);
  const invoke = (method, ...args) => handlers.get(`registry:${method}`)({}, ...args);
  const { id } = await invoke('create', '甲');
  assert.equal(await invoke('importFile', id, 'people', 'ignored.csv'), null);
  const file = path.join(root, 'chosen.csv');
  fs.writeFileSync(file, '姓名,编号\n李四,7');
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  const result = await invoke('importFile', id, 'people', 'ignored.csv');
  assert.equal(result.tables.people[0].fields.姓名, '李四');
  assert.deepEqual(await invoke('load', id), result);
});

test('DOCX label paragraphs preserve distinct records and GB18030 CSV preserves Chinese text', async t => {
  const { root, store } = fixture(t);
  const { id } = store.create('甲');
  const file = path.join(root, '人员.docx');
  const children = ['姓名：甲', '岗位：监理', '姓名：乙', '岗位：监理'].map(text => new Paragraph(text));
  fs.writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children }] })));
  const result = await store.importFile(id, 'people', file);
  assert.deepEqual(result.tables.people.map(row => row.fields.姓名), ['甲', '乙']);
  const csv = path.join(root, '人员.csv');
  fs.writeFileSync(csv, require('iconv-lite').encode('姓名,岗位\r\n乙,监理\r\n丙,监理', 'gb18030'));
  const updated = await store.importFile(id, 'people', csv);
  assert.deepEqual(updated.tables.people.map(row => row.fields.姓名), ['甲', '乙', '丙']);
});

test('each company is persisted under appData/yibiao-workspace/company_registries/<id>/registry.json', t => {
  const { root } = fixture(t);
  const app = { getPath: name => path.join(root, name) };
  const store = createRegistryStore(app);
  const a = store.create('甲');
  const b = store.create('乙');
  const saved = store.save(a.id, 'company', [{ id: '1', fields: { 公司名称: '甲' } }], a.revision);
  const workspace = path.join(root, 'appData', 'yibiao-workspace');
  for (const book of [saved, b]) {
    const file = path.join(workspace, 'company_registries', book.id, 'registry.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), book);
  }
  assert.equal(fs.existsSync(path.join(workspace, 'registry')), false);
  assert.equal(createRegistryStore(app).list().length, 2);
});

test('business keys merge only populated fields, retain IDs and skip unchanged reimports', async t => {
  const { root, store } = fixture(t);
  const { id } = store.create('甲');
  const file = path.join(root, '增量.csv');
  for (const [kind, key, value] of [
    ['people', '身份证号', '11010119900101001X'], ['company', '统一社会信用代码', '91310000XXXXXXXXXX'],
    ['finance', '年度', '2025'], ['performance', '合同编号', 'HT-001'], ['equipment', '设备编号', 'SB-001'],
  ]) {
    fs.writeFileSync(file, `${key},备注,数额,原有字段\n${value},保留,100,原值`);
    const initial = await store.importFile(id, kind, file);
    const original = initial.tables[kind][0];
    fs.writeFileSync(file, `${key},备注,数额,新增字段\n${value},  ,0,补充`);
    const result = await store.importFile(id, kind, file);
    assert.equal(result.revision, initial.revision + 1);
    assert.deepEqual(result.tables[kind], [{ id: original.id, fields: { ...original.fields, 数额: '0', 新增字段: '补充' } }]);
    assert.deepEqual(await store.importFile(id, kind, file), result);
  }
});

test('same names and missing IDs never imply identity; matching ID aliases update in the same batch', async t => {
  const { root, store } = fixture(t);
  const { id } = store.create('甲');
  const file = path.join(root, '人员.csv');
  fs.writeFileSync(file, '姓名,身份证号码,岗位\n张三,001,一\n张三,002,二\n张三,,三\n张三,,四');
  const initial = await store.importFile(id, 'people', file);
  assert.equal(initial.tables.people.length, 4);
  fs.writeFileSync(file, '姓名,身份证,岗位\n张三,001,五\n张三,001,六\n张三,,三');
  const result = await store.importFile(id, 'people', file);
  assert.deepEqual(result.tables.people.map(row => row.fields.岗位), ['六', '二', '三', '四']);
  assert.deepEqual(result.tables.people.map(row => row.id), initial.tables.people.map(row => row.id));
  assert.deepEqual(await store.importFile(id, 'people', file), result);
});

test('ambiguous existing keys reject the entire import instead of overwriting either row', async t => {
  const { root, store } = fixture(t);
  const book = store.create('甲');
  const saved = store.save(book.id, 'performance', ['甲', '乙'].map(id => ({
    id, fields: { 合同编号: 'HT-1', 项目名称: id },
  })), book.revision);
  const file = path.join(root, '合同.csv');
  fs.writeFileSync(file, '合同编号,项目名称\nHT-2,新增\nHT-1,更新');
  await assert.rejects(store.importFile(book.id, 'performance', file), /重复业务编号/);
  assert.deepEqual(store.load(book.id), saved);
});
