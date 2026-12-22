const test = require('node:test');
const assert = require('node:assert/strict');
const { applyFields, readTemplates } = require('../src/features/business/fieldTemplates.ts');

test('无模板、空库或未套用时保留原有装配字段', () => {
  assert.deepEqual(readTemplates(null), []);
  assert.deepEqual(readTemplates('[]'), []);
  const fields = { 投标报价: '200', 联系人: '李工' };
  assert.deepEqual(applyFields(fields, {}, {}), { fields, added: {} });
});

test('模板仅补空白，不带入历史报价、日期和空值', () => {
  const manual = { 电话: '   ', 联系人: '李工' };
  const result = applyFields(manual, {}, { 电话: '123', 联系人: '赵工', 投标报价: '100', 投标日期: '昨日', 传真: '' });
  assert.deepEqual(result.fields, { 电话: '123', 联系人: '李工' });
  assert.deepEqual(result.added, { 电话: '123' });
  assert.equal(manual.电话, '   ');
});

test('切换和撤销只移除上次自动填入且未经修改的内容', () => {
  const a = applyFields({}, {}, { 联系人: '甲', 电话: '123', 传真: '456' });
  const b = applyFields({...a.fields, 联系人: '丙'}, a.added, { 联系人: '乙', 电话: '789' });
  assert.deepEqual(b.fields, { 联系人: '丙', 电话: '789' });
  assert.deepEqual(applyFields(b.fields, b.added, {}).fields, { 联系人: '丙' });
});

test('手填值优先于模板中的同义表头，保留不同用途的地址', () => {
  const manual = {统一社会信用代码:'手填', 通讯地址:'收件处'};
  const result = applyFields(manual, {}, {企业统一社会信用代码:'历史', 注册地址:'注册地'});
  assert.deepEqual(result.added, {注册地址:'注册地'});
});

test('新旧企业模板均跳过项目岗位，保留企业固定信息和本次手填值', () => {
  const company = { 注册地址: '示例', 法定代表人: '甲', 注册监理工程师人数: '30' };
  const roles = { 技术负责人: '乙', '项目技术 负责人姓名': '丙', 项目总监: '丁', 项目经理: '戊' };
  const fields = {...company, ...roles};
  assert.deepEqual(readTemplates(JSON.stringify([{name:'企业', fields}, {name:'人员', fields:roles}])),
    [{name:'企业', fields:company}]);
  assert.deepEqual(applyFields({项目总监:'本次指定'}, {}, fields),
    {fields:{项目总监:'本次指定', ...company}, added:company});
});

test('模板库接受字段组并拒绝损坏的字段和特殊键', () => {
  const library = [{ name: '基本信息', fields: { 地址: '示例' } }];
  assert.deepEqual(readTemplates(JSON.stringify(library)), library);
  for (const raw of ['{', 'null', '[{}]', '[{"name":"A","fields":{"__proto__":"x"}}]', '[{"name":"A","fields":{"地址":1}}]']) {
    assert.throws(() => readTemplates(raw));
  }
});
