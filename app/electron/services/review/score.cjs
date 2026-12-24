const fs = require('node:fs/promises');
const { encodingDamaged } = require('./encoding.cjs');
const { parseFinding } = require('../reviewFindings.cjs');

const disclaimer = '模拟评分仅供递标前复核参考，非正式评标结果。';
const scoreColumns = ['类别', '评分项', '满分', '预计得分', '得分/扣分依据', '提分建议'];
const text = value => typeof value === 'string' && Boolean(value.trim());
const points = value => Number.isFinite(value) && value >= 0;
const within = (value, max) => points(value) && points(max) && value <= max;

function scoreItemValid(item) {
  if (!item || ![item.category, item.name, item.reason].every(text) || typeof item.suggestion !== 'string') return false;
  if (item.status === 'pending') return (item.maxScore === null || points(item.maxScore)) &&
    (item.estimatedScore === null || within(item.estimatedScore, item.maxScore));
  return item.status === 'scored' && within(item.estimatedScore, item.maxScore);
}

function parseReviewScore(textResult, strict = false) {
  let score;
  try { score = JSON.parse(textResult.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu, '$1')); }
  catch { return null; }
  if (encodingDamaged(score)) {
    if (strict) throw new Error('模拟评分存在编码损坏，请重新计算后再导出。');
    return null;
  }
  if (!text(score?.disclaimer) || !text(score.summary) || !Array.isArray(score.disqualifiers) || !score.disqualifiers.every(text) ||
      !(score.maxScore === null || points(score.maxScore)) ||
      !(score.totalScore === null || within(score.totalScore, score.maxScore)) ||
      !Array.isArray(score.items) || !score.items.every(scoreItemValid)) return null;
  return { disclaimer, disqualifiers: score.disqualifiers, totalScore: score.totalScore, maxScore: score.maxScore,
    summary: score.summary, items: score.items.map(({ category, name, maxScore, estimatedScore, status, reason, suggestion }) =>
      ({ category, name, maxScore, estimatedScore, status, reason, suggestion })) };
}

async function readReviewScore(file, strict = false) {
  const content = await fs.readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  return parseReviewScore(content, strict);
}

const scoreTotal = score => (score.totalScore ?? '待核实') + ' / ' + (score.maxScore ?? '待核实');
const scoreCells = item => [item.category, item.name, item.maxScore ?? '待核实',
  item.status === 'pending' ? '待核实' : item.estimatedScore, item.reason, item.suggestion];

function assertReadableFindings(content) {
  const damaged = new Set();
  for (const line of content.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line.replace(/^\uFEFF/u, '')); } catch { continue; }
    if (encodingDamaged(row)) damaged.add(row?.req_id);
    else if (damaged.has(row?.req_id) && parseFinding(line)) damaged.delete(row.req_id);
  }
  if (damaged.size) throw new Error('审核结果存在编码损坏，请重新核验以下条款后再评分或导出：' +
    [...damaged].slice(0, 10).map(id => String(id || '未知').slice(0, 80)).join('、'));
}

async function loadAcceptedFindings(file, decisions) {
  const latest = new Map();
  const content = await fs.readFile(file, 'utf8');
  assertReadableFindings(content);
  for (const line of content.split(/\r?\n/u)) {
    const row = parseFinding(line);
    if (row) latest.set(row.req_id, row);
  }
  return [...latest.values()].flatMap(row => {
    const decision = Object.hasOwn(decisions, row.req_id) ? decisions[row.req_id] : null;
    if (decision?.accepted === false) return [];
    if (decision?.accepted === true) {
      if (text(decision.title)) row.title = decision.title.trim().slice(0, 220);
      if (text(decision.evidence)) {
        row.evidence = decision.evidence.trim().slice(0, 10000);
        delete row.summary;
      }
    }
    return [row];
  });
}

module.exports = { assertReadableFindings, disclaimer, readReviewScore, parseReviewScore, scoreColumns, scoreTotal, scoreCells, loadAcceptedFindings };
