const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { loadReport, reportHtml } = require('../electron/services/reviewReportExport.cjs');
const { buildReviewDocx } = require('../electron/services/review/reportDocx.cjs');
const AdmZip = require('adm-zip');

const scoreFixture = { disclaimer: '模拟评分仅供递标前复核参考，非正式评标结果。', disqualifiers: ['R-2 保证金缺失'],
  totalScore: 86.5, maxScore: 100, summary: '已核实投标评分项。', items: [{ category: '商务标', name: '履约能力',
    maxScore: 100, estimatedScore: 86.5, status: 'scored', reason: 'R-1 核验记录', suggestion: '补充业绩证明' }] };

test('report uses the latest finding without auxiliary review files', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-report-findings-'));
  try {
    const row = { req_id: 'R-1', title: '保证金', severity: 'general', status: 'pass',
      rfp_pages: [9], bid_pages: [8], evidence: '核实原件' };
    await fs.writeFile(path.join(folder, 'findings.jsonl'), [row,
      { ...row, status: 'fail', summary: '缺正式收据', next_action: '查看平台正式回执', verify_method: '全文检索＋原图复核' },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    const source = { folder, bid: { name: '原件.pdf', pageCount: 9 } };
    const report = await loadReport(source);
    assert.deepEqual(report.counts, [1, 1, 0, 0]);
    assert.equal(report.rows[0].summary, '缺正式收据');
    assert.equal(report.rows[0].method, '全文检索＋原图复核');
    assert.deepEqual(report.rows[0].pages, ['招标 P9', '投标 P8']);
    assert.doesNotMatch(reportHtml(report), /模拟评分汇总/u);
    const file = path.join(folder, 'score.json');
    await fs.writeFile(file, JSON.stringify({ ...scoreFixture, totalScore: 120 }));
    assert.equal((await loadReport(source)).score, undefined);
    const pending = { ...scoreFixture, totalScore: null, summary: '待补材料 <样本>',
      items: [{ ...scoreFixture.items[0], estimatedScore: null, status: 'pending' }] };
    await fs.writeFile(file, JSON.stringify(pending));
    const scored = await loadReport(source);
    assert.deepEqual(scored.score, pending);
    const html = reportHtml(scored);
    assert.ok(html.includes('待核实 / 100'));
    assert.match(html, /废标 .* 否决风险提醒.*R-2 保证金缺失/u);
    assert.ok(html.includes('待补材料 &lt;样本&gt;'));
    assert.ok(html.includes('<td>待核实</td>'));
    const word = await buildReviewDocx({ title: '审核报告', details: [], score: scored.score }, []);
    const xml = new AdmZip(word).readAsText('word/document.xml');
    assert.match(xml, /模拟评分汇总.*待核实 .* 100/u);
    assert.match(xml, /废标 .* 否决风险提醒.*R-2 保证金缺失/u);
    assert.match(xml, /<w:tbl>.*评分项.*待核实.*补充业绩证明/u);
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

test('N07 blocks damaged Chinese before review display and export, allows corrected rows', async () => {
  const { parseFinding } = require('../electron/services/reviewFindings.cjs');
  const { readReviewScore } = require('../electron/services/review/score.cjs');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kunlun-utf8-'));
  try {
    const row = { req_id: 'TECH-06', title: '安全管理', severity: 'scored', status: 'fail',
      rfp_pages: [1], bid_pages: [2], evidence: '应急处置是否完整？请核对。' };
    const valid = JSON.stringify(row);
    const broken = JSON.stringify({ ...row, title: '??????????' });
    assert.equal(parseFinding(broken), null);
    assert.equal(parseFinding(valid).title, row.title);
    const file = path.join(folder, 'findings.jsonl');
    await fs.writeFile(file, valid + '\n' + broken + '\n');
    const source = { folder, bid: { name: '样本.docx', pageCount: 2 } };
    await assert.rejects(loadReport(source), /编码/u);
    await fs.appendFile(file, valid + '\n');
    assert.equal((await loadReport(source)).rows[0].title, row.title);
    const scoreFile = path.join(folder, 'score.json');
    for (const damaged of [{summary:'????10???40????'}, {items:[{...scoreFixture.items[0], name:'????'}]}]) {
      await fs.writeFile(scoreFile, JSON.stringify({...scoreFixture,...damaged}));
      assert.equal(await readReviewScore(scoreFile),null);
      await assert.rejects(loadReport(source), /编码/u);
    }
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
