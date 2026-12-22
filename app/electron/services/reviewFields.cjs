const labels = {
  '证书编号': '证书编号', '证书号': '证书编号', '注册编号': '注册编号',
  '统一社会信用代码': '统一社会信用代码', '社会信用代码': '统一社会信用代码',
  '有效期限': '有效期', '有效期至': '有效期', '有效期': '有效期', '截止日期': '到期日期',
  '发证日期': '发证日期', '签发日期': '发证日期', '注册日期': '注册日期',
  '合同金额': '合同金额', '投标报价': '投标报价', '总价': '总价', '金额': '金额',
};
const labelPattern = new RegExp(Object.keys(labels).sort((a, b) => b.length - a.length).join('|'), 'gu');
const creditAlphabet = '0123456789ABCDEFGHJKLMNPQRTUWXY';
const creditWeights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

function validCreditCode(code) {
  const indices = Array.from(code, char => creditAlphabet.indexOf(char));
  if (indices.length !== 18 || indices.some(index => index < 0)) return false;
  const sum = creditWeights.reduce((value, weight, index) => value + weight * indices[index], 0);
  return indices[17] === (31 - sum % 31) % 31;
}

function dateValue(value) {
  const matches = [...value.matchAll(/(19\d\d|20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?/gu)];
  if (!matches.length) return { value: '', valid: false };
  const dates = matches.map(([, year, month, day]) => {
    const normalized = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const date = new Date(normalized);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(normalized) ? normalized : '';
  });
  return { value: dates.join('~'), valid: dates.every(Boolean) && dates.every((date, index) => !index || date >= dates[index - 1]) };
}

function readValue(label, input) {
  const value = input.replace(/^[\s:：¥￥人民币]+/u, '').toUpperCase();
  if (/日期|有效期/u.test(label)) {
    return label === '有效期' && /^长期/u.test(value) ? { value: '长期', valid: true } : dateValue(value);
  }
  if (/金额|报价|总价/u.test(label)) {
    const candidate = value.match(/^[+-]?\d[\d,]*(?:\.\d+)?/u)?.[0]?.replaceAll(',', '') || '';
    return { value: candidate, valid: !!candidate && Number(candidate) >= 0 && Number.isFinite(Number(candidate)) };
  }
  const candidate = value.match(/^[\p{Script=Han}()]*[A-Z0-9][A-Z0-9./()\-]*/u)?.[0] || '';
  return {
    value: candidate,
    valid: label === '统一社会信用代码' ? validCreditCode(candidate) : candidate.length >= 4 && /\d/u.test(candidate),
  };
}

function extractReviewFields(text) {
  const lines = String(text || '').normalize('NFKC').split(/\r?\n/u).map(line => line.replace(/\s/gu, ''));
  const fields = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const matches = [...line.matchAll(labelPattern)];
    for (let occurrence = 0; occurrence < matches.length; occurrence += 1) {
      const match = matches[occurrence];
      const label = labels[match[0]];
      const rest = line.slice(match.index + match[0].length, matches[occurrence + 1]?.index);
      let source = rest;
      if (!rest.replace(/[:：]/gu, '') && occurrence === matches.length - 1) {
        const next = lines[index + 1] || '';
        if (/^[\dA-Za-z¥￥]|^长期/u.test(next)) source = next;
      }
      const result = readValue(label, source);
      fields.push({ label, ...result, line: index + 1, raw: source === rest ? line : `${line} ${source}` });
    }
  }
  return fields;
}

function compareReviewFields(first, second) {
  const labels = [...new Set([...first, ...second].map(field => field.label))];
  const verified = [];
  const pending = [];
  for (const label of labels) {
    const a = first.filter(field => field.label === label);
    const b = second.filter(field => field.label === label);
    const aValues = [...new Set(a.map(field => field.value).filter(Boolean))].sort();
    const bValues = [...new Set(b.map(field => field.value).filter(Boolean))].sort();
    if (a.length && b.length && a.length === b.length && aValues.length === 1 && bValues.length === 1 &&
      aValues[0] === bValues[0] && [...a, ...b].every(field => field.valid)) {
      verified.push({ label, value: aValues[0], first: a, second: b });
    } else {
      pending.push({ label, first: a, second: b });
    }
  }
  return { verified, pending };
}

module.exports = { compareReviewFields, extractReviewFields };
