const fs = require('node:fs/promises');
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

async function readReviewScore(file) {
  try {
    const score = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/u, ''));
    if (!text(score?.disclaimer) || !text(score.summary) || !Array.isArray(score.disqualifiers) || !score.disqualifiers.every(text) ||
        !(score.maxScore === null || points(score.maxScore)) ||
        !(score.totalScore === null || within(score.totalScore, score.maxScore)) ||
        !Array.isArray(score.items) || !score.items.every(scoreItemValid)) return null;
    return { disclaimer, disqualifiers: score.disqualifiers, totalScore: score.totalScore, maxScore: score.maxScore,
      summary: score.summary, items: score.items.map(({ category, name, maxScore, estimatedScore, status, reason, suggestion }) =>
        ({ category, name, maxScore, estimatedScore, status, reason, suggestion })) };
  } catch { return null; }
}

const scoreTotal = score => (score.totalScore ?? '待核实') + ' / ' + (score.maxScore ?? '待核实');
const scoreCells = item => [item.category, item.name, item.maxScore ?? '待核实',
  item.status === 'pending' ? '待核实' : item.estimatedScore, item.reason, item.suggestion];

async function loadAcceptedFindings(file, decisions) {
  const latest = new Map();
  for (const line of (await fs.readFile(file, 'utf8')).split(/\r?\n/u)) {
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

module.exports = { disclaimer, readReviewScore, scoreColumns, scoreTotal, scoreCells, loadAcceptedFindings };
