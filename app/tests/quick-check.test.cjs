const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { quickCheck, moneyUpper, normalizeBidAmount } = require('../electron/services/business/quickCheck.cjs');

test('金额提取保留精确到分的小写值，拒绝多个小写金额和非金额', () => {
  for (const [value, expected] of [
    ['人民币壹拾壹万元整（¥110000.00）', '110000.00'],
    ['￥１１０，０００（大写：人民币壹拾壹万元整）', '110000.00'],
    ['小写：人民币 1,005.125 元；大写：壹仟零伍元壹角叁分', '1005.13'],
    ['0', '0.00'],
    ['¥100（¥200）', ''],
    ['2026年12月31日', ''],
    ['人民币壹拾万元整', ''],
  ]) assert.equal(normalizeBidAmount(value), expected, value);
});

const bids = (letter, table) => quickCheck({ documents: [
  { name: '02-投标函.docx', text: letter }, { name: '05-报价表.docx', text: table },
] });

test('元转大写：跨组补零、分角、千分位和十进制四舍五入', () => {
  for (const [input, expected] of [
    [0, '零元整'], [0.05, '零元伍分'], [10.5, '壹拾元伍角'], [1.005, '壹元零壹分'],
    ['１，０００．０１', '壹仟元零壹分'], ['10001', '壹万零壹元整'], [100000001, '壹亿零壹元整'],
    [123456789.12, '壹亿贰仟叁佰肆拾伍万陆仟柒佰捌拾玖元壹角贰分'],
    ['9999.999', '壹万元整'], ['1,2', ''], ['', ''], [NaN, ''],
  ]) assert.equal(moneyUpper(input), expected, String(input));
});

test('跨分册按标段而非顺序核对，区分大小写错误、跨表差一分和保证金', () => {
  const letter = '第一标段：￥1,000.01（大写：壹仟元零壹分），税率：6%；第二标段：￥200（大写：贰佰元整）；第三标段：￥300（大写：叁佰元整）。\n投标保证金￥999（大写：壹元整）';
  const table = '第3标段：300元\n第1标段：含税金额 1000.01 元\n第二标段：200';
  assert.deepEqual(bids(letter, table), []);
  const issues = bids(letter.replace('贰佰', '叁佰'), table.replace('1000.01', '1000.02'));
  assert.deepEqual(issues.map(x => x.code), ['amount-case', 'amount-mismatch']);
  assert.match(issues[0].detail, /第二标段.*贰佰元整/);
  assert.match(issues[1].detail, /第一标段.*1,000.01.*1000.02/);
});

test('含税价优先于不含税价，空金额不借用后续保证金', () => {
  const letter = '第一标段：￥106（大写：壹佰零陆元整）';
  const table = '第一标段：不含税金额：100元，税额：6元，含税金额：106元';
  assert.deepEqual(bids(letter, table), []);
  assert.equal(bids(letter, table.replace('106元', '107元'))[0].code, 'amount-mismatch');
  assert.deepEqual(bids('第一标段：￥（大写： ）；投标保证金￥300', table).map(x => x.code), ['placeholder']);
  assert.deepEqual(bids('第一标段：￥106（大写：一百零六元）', table).map(x => x.code), ['amount-case']);
});

test('单一总价支持大写在前、圆正和分册内独立校验', () => {
  const letter = '人民币（大写）壹佰圆正（小写）￥100.00元';
  assert.deepEqual(bids(letter, '投标总价：100元'), []);
  assert.deepEqual(bids(letter, '报价：101元（大写：壹佰元整）').map(x => x.code), ['amount-case', 'amount-mismatch']);
});

test('占位、空表、缺件、有效日历日和暗标关键词按开关检查', () => {
  const documents = [{ name: '技术标', text: '（项目名称） {{姓名}} ___ 待填写\n甲 方设计、A+B\n投标日期：2026年2月28日\n授权日期：2026/02/29\n落款日期：2026.03.01', emptyTables: 2 }];
  const input = { documents, deadline: '2026-02-28T18:00', blind: true, fields: { 投标人名称: '甲方设计', 项目名称: '技术标' }, keywords: ['', 'A+B'], missing: ['授权书'] };
  const results = quickCheck(input);
  assert.deepEqual(results.map(x => x.code), ['placeholder', 'empty-table', 'late-date', 'blind', 'missing']);
  assert.match(results[2].detail, /2026.03.01/);
  assert.match(results[3].detail, /甲方设计/);
  assert.match(results[3].detail, /a\+b/i);
  assert.deepEqual(quickCheck(input), results);
  for (const item of results) assert.deepEqual(Object.keys(item), ['code', 'label', 'detail']);
  const signed = [{ name: '技术标', text: '甲乙有限公司（盖单位章）2026年3月1日' }];
  assert.deepEqual(quickCheck({ documents: signed }), []);
  assert.equal(quickCheck({ documents: signed, blind: true })[0].code, 'blind');
});

test('投标函的未来履约节点和无标签日期不触发晚于截止日', () => {
  const documents = [{
    name: '02-投标函和投标函附录.docx',
    text: [
      '计划服务期：2026年12月1日至2027年12月31日；计划竣工日期：2028年5月31日',
      '计划开工日期 | 2026年12月1日 | 完工日期 | 2028年5月31日',
      '工期：截至2028年5月31日；交货期至2028年6月30日；质保期：2028年12月31日',
      '投标有效期至：2027年1月31日；授权有效期至：2027年2月28日',
      '2028年6月30日',
    ].join('\n'),
  }];
  assert.deepEqual(quickCheck({ documents, deadline: '2026-11-30' }), []);
});

test('按日期字段识别逾期，在同一文档按日去重', () => {
  const documents = [
    {
      name: '02-投标函和投标函附录.docx',
      text: [
        '计划竣工日期：2028年5月31日，投标日期：2026年12月1日',
        '计划开工 | 投标日期 | ２０２６／１２／０１',
        '落款日期：2026.12.01',
        '法定代表人（签字或盖章）：张某\n2026年12月2日',
        '投标保证金缴纳日期 | 2026年12月3日',
      ].join('\n'),
    },
    { name: '03-授权委托书.docx', text: '授权日期：\n2026-12-01，竣工日期：2028年5月31日' },
  ];
  assert.deepEqual(quickCheck({ documents, deadline: '2026-11-30' }).map(issue => [issue.code, issue.detail]), [
    ['late-date', '02-投标函和投标函附录.docx：2026年12月1日 晚于 2026-11-30'],
    ['late-date', '02-投标函和投标函附录.docx：2026年12月2日 晚于 2026-11-30'],
    ['late-date', '02-投标函和投标函附录.docx：2026年12月3日 晚于 2026-11-30'],
    ['late-date', '03-授权委托书.docx：2026-12-01 晚于 2026-11-30'],
  ]);
});

const root = path.join(__dirname, '../../docs/11-其它材料(1)');
test('真实目录：空模板不误读容量、表号；填充三标段后比对含税列', { skip: !fs.existsSync(root) && '未附本地 DOCX 样本' }, () => {
  const documents = fs.readdirSync(root).filter(name => /^\d\d-.*\.docx$/.test(name)).sort().map(name => ({
    name, text: new AdmZip(path.join(root, name)).readAsText('word/document.xml').replaceAll('</w:p>', '\n').replace(/<[^>]+>/g, ''),
  }));
  assert.equal(documents.length, 11);
  const results = quickCheck({ documents });
  assert.ok(results.every(x => x.code === 'placeholder'));
  assert.ok(results.some(x => /02-.*招标人名称/.test(x.detail)));
  assert.ok(results.some(x => /05-.*第\*标段/.test(x.detail)));
  let lot = 0;
  const letter = documents[1].text.replace(/标段：￥（大写：\s*）/g, () => `标段：￥${++lot * 106}（大写：${moneyUpper(lot * 106)}）`);
  assert.equal(lot, 3);
  const table = documents[4].text.replace(/见表 4\.2\.(\d)-1/g, (ref, n) => `${100*n}\n${6*n}\n${106*n}\n${ref}`);
  const amounts = text => bids(letter, text).filter(x => x.code.startsWith('amount'));
  assert.deepEqual(amounts(table), []);
  for (let i = 1; i <= 3; i++) {
    const errors = amounts(table.replace(`\n${106*i}\n`, '\n999\n'));
    assert.equal(errors.length, 1);
    assert.ok(errors[0].detail.includes(`第${'一二三'[i-1]}标段`));
  }
});
