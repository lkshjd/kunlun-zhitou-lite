import assert from 'node:assert/strict';
import test from 'node:test';
import { extractTenderRequirements, reviewBidBySearch, reviewBidDocument, reviewBlocks } from '../src/features/native-review/review-batches.mjs';
import { candidateBlocks, selectReviewCandidates } from '../src/features/native-review/review-search.mjs';

const tenderTail = '投标人必须提交编号 AB123456 的注册证书';
const bidTail = '本公司提供注册证书，证书编号 AB123457';
const leadingText = '以下为用于测试分页处理的材料。'.repeat(4200);

function simulate(needle, prefix, makeItem) {
  const calls = [];
  return {
    calls,
    async chat({ messages }) {
      const input = messages.at(-1).content;
      calls.push(input);
      const last = input.lastIndexOf(needle);
      const source = last < 0 ? '' : [...input.slice(0, last).matchAll(new RegExp('^\\[(' + prefix + '\\d+)\\] ', 'gm'))].at(-1)?.[1];
      return JSON.stringify({ items: source ? [makeItem(source)] : [] });
    },
  };
}

test('提取招标和投标尾部证据，不受旧 3 万和 4 万字符限制', async () => {
  const tenderAI = simulate(tenderTail, 'D', source => ({ title: '提交注册证书', source, quote: tenderTail }));
  const tender = await extractTenderRequirements(tenderAI, leadingText + '\n## PDF 第 140 页正文\n' + tenderTail);
  assert.match(tender, /PDF 第 140 页正文/u);
  assert.match(tender, /T1/u);

  const reviewAI = simulate(bidTail, 'E', source => ({ title: '注册证书核查', source, quote: bidTail, requirement: 'T1', verdict: '不符',
    reason: '招标要求 AB123456，投标所列编号是 AB123457。' }));
  const bid = await reviewBidDocument(reviewAI, leadingText + '\n## PDF 第 129 页正文\n' + bidTail, tender, '对照注册证书');
  assert.match(bid, /不符｜\[T1\] 提交注册证书/u);
  assert.match(bid, /PDF 第 129 页正文/u);
  assert.ok(tenderAI.calls.length > 6 && reviewAI.calls.length > 6);
  assert.ok(reviewAI.calls.every(call => call.length < 8100));
});

test('疑似错读和捏造引文不会产生通过或否决结论', async () => {
  const pending = '【图片 1】【PDF 第 9 页】【待核验：字段有分歧】\n证书编号 AB123456';
  const ai = {
    async chat() {
      return JSON.stringify({ items: [
        { source: 'E1', title: '编号核验', quote: '证书编号 AB123456', verdict: '符合' },
        { source: 'E1', title: '不存在的字段', quote: '公司盖了三枚公章', verdict: '不符' },
      ] });
    },
  };
  const report = await reviewBidDocument(ai, pending, '', '核查编号');
  assert.match(report, /待核验｜编号核验/u);
  assert.match(report, /1 项模型引用无法在原文定位/u);
  assert.doesNotMatch(report, /不符｜|符合｜/u);
});

test('失败的材料段逐个重试并显示位置', async () => {
  const ai = { async chat() { throw Error('offline'); } };
  const result = await reviewBidDocument(ai, '## PDF 第 7 页正文\n证明文字', '', '核查');
  assert.match(result, /以下材料段审核未完成：PDF 第 7 页正文/u);
});

test('材料拆分保留 Unicode 字符与段落定位', () => {
  const body = '## Word 页眉 header1\n' + '文'.repeat(4778) + '𠮷' + '字'.repeat(400);
  const blocks = reviewBlocks(body);
  assert.equal(blocks.map(block => block.text).join(''), body);
  assert.ok(blocks.every(block => /Word 页眉 header1/u.test(block.location)));
  assert.ok(blocks.every(block => !/[\uD800-\uDBFF]$/u.test(block.text)));
});

test('一次混合检索为每条要求保留页码，合并同页文字与 OCR', async () => {
  const body = Array.from({ length: 20 }, (_, i) =>
    '## PDF 第 ' + (i + 1) + ' 页正文\n' +
    (i === 17 ? '登记的校准设备为精密经纬仪，型号 SDJ-202LN。'
      : i === 18 ? '此处展示有效期和证书编号。'
        : '这一页是一般工程组织架构说明和施工现场介绍。')).join('\n\n') +
    '\n## OCR 原文与复核候选\n\n【图片 1】【PDF 第 18 页】\n仪器校准原件编号 SDJ-202LN';
  const tender = '- [T1] 核查 SDJ-202LN 校准凭证｜第 4 页｜原文「提供有效的校准或检定证书」';
  let checked = 0;
  const reply = { async chat({ messages }) {
    if (messages[0].content.includes('制定审查计划')) return JSON.stringify({items:[{id:'T1', checks:[
      {basis:'提供有效的校准或检定证书', test:'校准日期和型号', failure:'明确超期', query:'SDJ-202LN 校准证书'},
    ]}]});
    checked += 1;
    assert.match(messages[1].content, /仪器校准原件编号 SDJ-202LN/u);
    assert.ok([...messages[1].content.matchAll(/PDF 第 (\d+) 页/gu)].every(m => ['18', '19'].includes(m[1])));
    const source = messages[1].content.match(/^\[(E\d+)\] 【图片 1】【PDF 第 18 页】/mu)[1];
    return JSON.stringify({items:[{id:'T1', checks:[{n:1, state:'unknown',
      evidence:[{source, quote:'仪器校准原件编号 SDJ-202LN'}], reason:'校准日期未读到。'}]}]});
  } };
  let searches = 0;
  const result = await reviewBidBySearch(reply, body, tender, '', undefined, undefined,
    async (pages, queries) => {
      searches += 1;
      assert.equal(pages.length, 20);
      assert.match(pages[17], /型号 SDJ-202LN[\s\S]+仪器校准原件编号 SDJ-202LN/u);
      assert.match(queries[0], /SDJ-202LN 校准证书/u);
      return [[18, 17]];
    });
  assert.equal(searches, 2);
  assert.equal(checked, 1);
  assert.match(result, /混合检索（关键词与语义）/u);
  assert.match(result, /待核验[\s\S]+\[T1\] 核查 SDJ-202LN 校准凭证[\s\S]+PDF 第 18 页/u);
});

test('有招标条款时仍检索用户单独指定的核查事项', async () => {
  const body = Array.from({ length: 11 }, (_, index) => '## PDF 第 ' + (index + 1) + ' 页正文\n' +
    (index === 10 ? '承诺书补交日期为五月九日。' : '施工安排和组织说明。')).join('\n');
  const tender = '- [T1] 检查设备｜第 4 页｜原文「提交设备清单」';
  const simulated = simulate('承诺书补交日期为五月九日', 'E', source =>
    ({ source, title: '补交日期', quote: '承诺书补交日期为五月九日', verdict: '符合' }));
  const reply = { chat: request => request.messages[0].content.includes('制定审查计划') ||
    request.messages[0].content.includes('先找可以推翻')
    ? JSON.stringify({items:[]}) : simulated.chat(request) };
  const result = await reviewBidBySearch(reply, body, tender, '查承诺书补交日期', undefined, undefined,
    async (_pages, queries) => {
      return queries.map(query => query === '查承诺书补交日期' ? [10] : []);
    });
  assert.equal(simulated.calls.length, 1);
  assert.match(result, /符合｜补交日期/u);
  assert.match(result, /待核验｜\[T1\] 检查设备/u);
});

test('语义检索失败可用精确词找末页，OCR 待核验仍生效', async () => {
  const body = Array.from({ length: 12 }, (_, i) => '## PDF 第 ' + (i + 1) + ' 页正文\n施工计划说明').join('\n') +
    '\n【图片 1】【PDF 第 12 页】【待核验：字段有分歧】\n证书编号 AB123456';
  const reply = simulate('证书编号 AB123456', 'E', source =>
    ({ source, title: '编号核查', quote: '证书编号 AB123456', verdict: '符合' }));
  const result = await reviewBidBySearch(reply, body, '', '查 AB123456', undefined, undefined,
    async () => { throw Error('encoder unavailable'); });
  assert.match(result, /语义检索未完成/u);
  assert.match(result, /待核验｜编号核查/u);
  assert.doesNotMatch(result, /\*\*符合｜/u);
});

test('候选页单页过长时优先取命中原文段，保持提交上限', async () => {
  const appendix = '施工管理技术组织措施。'.repeat(1600) + '\n\n证据编号 TX987654';
  const blocks = reviewBlocks('## PDF 第 1 页正文\n' + appendix);
  const selected = await selectReviewCandidates(blocks, ['TX987654']);
  const evidence = candidateBlocks(selected.selected[0], 'TX987654');
  assert.ok(evidence.some(block => block.text.includes('证据编号 TX987654')));
  assert.ok(evidence.reduce((sum, block) => sum + block.text.length + 80, 0) <= 12500);
});

const priceRule = '- [T1] 投标报价下浮率｜PDF 第 10 页｜原文「下浮率在2%＜a≤10%区间进行投报，百分数保留二位小数」';
const emptyModel = { chat: async () => '{"items":[]}' };
const priceForms = (first, second) => '## PDF 第 3 页正文\n二、投标函\n下浮率 ' + first +
  ' 计取监理费用。\n## PDF 第 7 页正文\n六、工程监理投标报价书\n在【2%＜a≤10%】内\n投报监理报价下浮率\n' +
  '（百分数保留二位小数）\n' + second + ' （如：a%）';

test('程序按报价原文检查开闭区间、精度和两处报价冲突', async () => {
  const failed = await reviewBidBySearch(emptyModel, priceForms('2.00%', '2.00 %'), priceRule, '');
  assert.match(failed, /不符｜\[T1\][\s\S]+投标实际填写 2.00%/u);
  const allowed = await reviewBidBySearch(emptyModel, priceForms('10.00%', '10.00 %'), priceRule, '');
  assert.match(allowed, /有 1 项的必要条件得到原文支持/u);
  assert.doesNotMatch(allowed, /不符｜\[T1\]/u);
  const inconsistent = await reviewBidBySearch(emptyModel, priceForms('2.01%', '3.13%'), priceRule, '');
  assert.match(inconsistent, /不符｜\[T1\][\s\S]+有效报价表述不一致[\s\S]+PDF 第 3 页[\s\S]+PDF 第 7 页/u);
  const precision = await reviewBidBySearch(emptyModel, priceForms('3.1%', '3.10%'), priceRule, '');
  assert.match(precision, /不符｜\[T1\][\s\S]+保留两位小数/u);
  const blank = await reviewBidBySearch(emptyModel, priceForms('2.01%', '（未填写）'), priceRule, '');
  assert.match(blank, /待核验｜\[T1\]/u);
});

test('一个条件只满足一半不算通过，Agent 用缺口查询补查原件', async () => {
  const tender = '- [T1] 提交发票和合格证｜原文「需同时提交采购发票和产品合格证」';
  const body = Array.from({ length: 19 }, (_, i) => '## PDF 第 ' + (i + 1) + ' 页正文\n' +
    (i === 0 ? '采购发票 设备编号 HX123' : i === 18 ? '原厂验收凭据 HX123' : '通用施工管理说明')).join('\n');
  const quote = (source, text) => [{ source, quote:text }];
  let calls = 0;
  const ai = { async chat({ messages }) {
    if (messages[0].content.includes('制定审查计划')) return JSON.stringify({items:[{id:'T1',checks:[
      {basis:'提交采购发票',test:'发票',failure:'发票对应别的设备',query:'采购发票'},
      {basis:'产品合格证',test:'合格证',failure:'合格证对应别的设备',query:'产品合格证'},
    ]}]});
    calls += 1;
    const proof = messages[1].content.includes('原厂验收凭据 HX123');
    return JSON.stringify({items:[{id:'T1',checks:[
      {n:1,state:'supported',reason:'发票含编号',evidence:quote('E1','采购发票 设备编号 HX123')},
      proof ? {n:2,state:'supported',reason:'同型号的原厂证明',evidence:quote('E19','原厂验收凭据 HX123')} :
        {n:2,state:'unknown',reason:'未找到合格证',query:'HX123 原厂验收凭据'},
    ]}]});
  } };
  const semantic = async (_pages, queries) => queries.map(q => q === 'HX123 原厂验收凭据' ? [18] : [0]);
  const report = await reviewBidBySearch(ai, body, tender, '', undefined, undefined, semantic);
  assert.equal(calls, 2);
  assert.match(report, /1 条进入补查/u);
  assert.match(report, /有 1 项的必要条件得到原文支持/u);
  const notFound = await reviewBidBySearch(ai, body.replace('原厂验收凭据 HX123', '通用施工管理说明'), tender, '',
    undefined, undefined, async (_pages, queries) => queries.map(() => [0]));
  assert.match(notFound, /待核验｜\[T1\][\s\S]+合格证/u);
  assert.doesNotMatch(notFound, /不符｜\[T1\]/u);
});

test('最低人数核对绑定名册与证件，同名重复或错配不计为合格', async () => {
  const tender = '- [T1] 其他监理人员最低要求｜原文「其他监理人员至少2人，每人须提交注册监理工程师证书」';
  const body = '## PDF 第 1 页正文\n其他监理人员正式名单\n其他监理人员 张三、李四，合计2人。\n' +
    '## PDF 第 2 页正文\n张三 注册监理工程师证书。\n' +
    '## PDF 第 3 页正文\n李四 证书类型为建筑施工员证书。\n' +
    '## PDF 第 4 页正文\n王五 注册监理工程师证书。';
  const fixture = (source, quote) => ({source, quote});
  const run = (wrongPerson, duplicate) => reviewBidBySearch({async chat({messages}) {
    if (messages[0].content.includes('制定审查计划')) return JSON.stringify({items:[{id:'T1',checks:[
      {basis:'须提交注册监理工程师证书',test:'核对证书类型',query:'注册监理工程师证书',failure:'名册同一人证书类型明确不符'},
    ]}]});
    const roster = fixture('E1','其他监理人员 张三、李四，合计2人。');
    const first = {name:'张三',entry:roster,facts:[
      {n:1,state:'supported',reason:'证书类型相符', evidence:[fixture('E2','张三 注册监理工程师证书。')]},
    ]};
    const second = {name:'李四',entry:roster,facts:[
      wrongPerson ? {n:1,state:'supported',reason:'注册证书',evidence:[fixture('E4','王五 注册监理工程师证书。')]} :
        {n:1,state:'contradicted',reason:'李四提供的是建筑施工员证书',evidence:[fixture('E3','李四 证书类型为建筑施工员证书。')]},
    ]};
    return JSON.stringify({items:[{id:'T1',staff:{rosterComplete:true,roster:[roster],
      people:duplicate?[first,first,second]:[first,second]}}]});
  }},body,tender,'');
  const mismatch = await run(false, false);
  assert.match(mismatch, /不符｜\[T1\][\s\S]+至多 1 人[\s\S]+李四/u);
  for (const report of [await run(true, false), await run(false, true)]) {
    assert.match(report, /待核验｜\[T1\][\s\S]+已核实 1 名/u);
    assert.doesNotMatch(report, /不符｜\[T1\]/u);
  }
});

test('未命中附件和待复核 OCR 都不能成为明确反证', async () => {
  const tender = '- [T1] 提交有效注册证书｜原文「提交在有效期内的注册证书」';
  const body = '## PDF 第 1 页正文\n目录 注册证书\n【图片 1】【PDF 第 2 页】【待核验：日期有分歧】\n注册证书已过期。';
  const report = await reviewBidBySearch({ async chat({ messages }) {
    const items = messages[0].content.includes('制定审查计划')
      ? [{id:'T1',checks:[{basis:'提交在有效期内的注册证书',test:'证书及有效期',query:'注册证书',failure:'投标截止时明确过期'}]}]
      : [{id:'T1',checks:[{n:1,state:'contradicted',reason:'证书过期',evidence:[{source:'E2',quote:'注册证书已过期。'}]}]}];
    return JSON.stringify({items});
  } }, body, tender, '');
  assert.match(report, /待核验｜\[T1\]/u);
  assert.doesNotMatch(report, /不符｜\[T1\]/u);
});
