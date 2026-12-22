const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { peopleRecords } = require('../electron/services/kunlunPeople.cjs');

const id = '11010519491231002X';
const other = '110105194912310038';
const header = ['姓名', '身份证号码', '证书名称', '证书编号', '有效期至', '所属公司'];
function workbook(rows, name = '清单') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return book;
}

test('双层表头与专业明细跨表聚合，不展开虚高范围', () => {
  const book = workbook([
    [null, null, '安全员', null, '一级建造师', null],
    ['姓名', '身份证号', '培训证号', '有效期至', '注册号', '专业'],
    ['甲', id.toLowerCase(), 'A01', '2099.1.2', 'B02', '建筑'],
  ], '汇总');
  book.Sheets.汇总['!merges'] = ['C1:D1', 'E1:F1'].map(XLSX.utils.decode_range);
  const detail = XLSX.utils.aoa_to_sheet([['序号', '别名', '社保情况', null, null, null, '身份证号码', '注册证专业1'],
    [1, '甲', '社保', null, null, null, id, '市政']]);
  detail['!ref'] = 'A1:XFD1048576';
  XLSX.utils.book_append_sheet(book, detail, '一级建造师');
  const rows = peopleRecords(book, '合成.xlsx');
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.待核原因, '');
  assert.equal(row.身份证号, id);
  assert.equal(row.证书名称, '安全员；一级建造师');
  assert.equal(row.安全员有效期至, '2099-01-02');
  assert.match(row.证书明细, /B02.*市政/);
  assert.equal(row.来源位置, '汇总!3；一级建造师!2');
  assert.equal(row.来源文件, '合成.xlsx');
  assert.ok(Object.values(row).every(value => typeof value === 'string'));
});

test('缺号、数字精度丢失、错误校验位及同号异名均独立待核', () => {
  const book = workbook([header, ...[null, null, Number(other), id.slice(0, 17) + '0', id, id]
    .map((value, i) => [i === 5 ? '乙' : '甲', value, '安全员', `A${i}`, '长期'])]);
  const rows = peopleRecords(book, '合成.xlsx');
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => row.待核原因 && row.导入标识 && !row.证书名称));
  assert.equal(new Set(rows.map(row => row.导入标识)).size, 6);
  assert.deepEqual(peopleRecords(book, '合成.xlsx'), rows);
});

test('同名不同号不合并，共用同类证号时双方待核', () => {
  const book = workbook([header, ['甲', id, '安全员', 'A1', '长期'], ['甲', other, '安全员', 'A2', '长期']]);
  const rows = peopleRecords(book, '合成.xlsx');
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => !row.待核原因));
  book.Sheets.清单.D3.v = 'A1';
  assert.ok(peopleRecords(book, '合成.xlsx').every(row => row.待核原因.includes('证号归属冲突')));
});

test('缺证、过期、无效日期、其他公司和无证名册不进入可用证书', () => {
  for (const [number, date, company, sheet] of [[null, '长期'], ['A1', '2001.1.1'], ['A1', '2099.2.29'],
    ['A1', null], ['A1', '长期', '其他公司'], ['A1', '长期', '', '无证人员']]) {
    const [row] = peopleRecords(workbook([header, ['甲', id, '安全员', number, date, company]], sheet), '合成.xlsx');
    assert.ok(row.待核原因 && row.导入标识 && !row.证书名称);
  }
});

test('默认读入的 Excel 日期序列按工作簿日期系统解析', () => {
  const book = workbook([header, ['甲', id, '安全员', 'A1', 73051, '本公司']]);
  const bytes = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const loaded = XLSX.read(bytes, { type: 'buffer' });
  assert.equal(peopleRecords(loaded, '合成.xlsx')[0].安全员有效期至, '2100-01-01');
  loaded.Workbook.WBProps.date1904 = true;
  assert.equal(peopleRecords(loaded, '合成.xlsx')[0].安全员有效期至, '2104-01-03');
});

test('支部和部门仅豁免集团本身，混列其他法人仍待核', () => {
  const company = '新疆昆仑工程咨询管理集团有限公司';
  for (const field of ['支部', '部门', '支部/分公司', '所属部门']) {
    for (const value of [company, '第一分公司', '甲有限公司', '乙有限责任公司', `${company}、丙有限\n责任公司`]) {
      const book = workbook([[...header, field], ['甲', id, '安全员', 'A1', '长期', company, value]]);
      const [row] = peopleRecords(book, '合成.xlsx');
      if (value === company || value === '第一分公司') assert.equal(row.待核原因, '');
      else assert.ok(row.待核原因.includes('其他公司') && row.导入标识 && !row.证书名称);
    }
  }
});
