const DIGITS = '零壹贰叁肆伍陆柒捌玖';
const GROUPS = ['', '万', '亿', '兆'];

// 按十进制文本取整到分，避免 1.005 * 100 的浮点舍入误差。
function cents(value) {
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(String(value).normalize('NFKC').trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  const amount = BigInt(whole.replaceAll(',', '') + fraction.padEnd(2, '0').slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n);
  if (amount >= 10n ** 18n) return null;
  return sign === '-' ? -amount : amount;
}

function normalizeBidAmount(value) {
  const source = String(value ?? '').normalize('NFKC').replace(/\s+/g, '');
  const parts = source.split(/[();、]|,(?=大写|小写|人民币|¥|[负零壹贰叁肆伍陆柒捌玖拾佰仟])/).filter(Boolean);
  const upper = /^(?:大写:?)?(?:人民币)?[负零壹贰叁肆伍陆柒捌玖拾佰仟万亿兆元圆角分整正]+$/;
  const numeric = parts.filter(part => !upper.test(part));
  if (numeric.length !== 1) return '';
  const amount = cents(numeric[0].replace(/^(?:小写:?)?(?:人民币:?)?¥?/, '').replace(/元$/, ''));
  if (amount === null) return '';
  const absolute = amount < 0n ? -amount : amount;
  return (amount < 0n ? '-' : '') + (absolute / 100n) + '.' + String(absolute % 100n).padStart(2, '0');
}

function moneyUpper(value) {
  const amount = cents(value);
  if (amount === null) return '';
  const abs = amount < 0n ? -amount : amount;
  const yuan = String(abs / 100n);
  let result = '';
  let zero = false;
  for (let i = 0; i < yuan.length; i++) {
    const place = yuan.length - i - 1;
    const digit = Number(yuan[i]);
    if (digit) {
      if (zero && result) result += '零';
      result += DIGITS[digit] + ['', '拾', '佰', '仟'][place % 4];
    }
    zero = !digit;
    if (place % 4 === 0 && Number(yuan.slice(Math.max(0, i - 3), i + 1))) result += GROUPS[place / 4];
  }
  const jiao = Number(abs / 10n % 10n);
  const fen = Number(abs % 10n);
  result = (result || '零') + '元';
  if (jiao) result += DIGITS[jiao] + '角';
  if (fen) result += (!jiao && yuan !== '0' ? '零' : '') + DIGITS[fen] + '分';
  return (amount < 0n ? '负' : '') + result + (!jiao && !fen ? '整' : '');
}

function dateKey(year, month, day) {
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  if (date.getUTCMonth() !== +month - 1 || date.getUTCDate() !== +day) return null;
  return +year * 10000 + +month * 100 + +day;
}
const DATE = /(?<!\d)(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})(?!\d)日?/g;
const SUBMISSION_DATE_LABEL = /(?:投标(?:文件)?(?:递交|提交|截止)?|(?:递交|提交)投标文件|签署|签字|签章|签订|落款|授权(?:委托)?|(?:投标)?保证金(?:缴纳|交纳|支付|到账|递交))(?:日期|时间|日|于|为)?[:|]*$/;
const SIGNATURE_LINE = /\((?:签字(?:或盖章)?|签章|签名|盖(?:单位|公)?章)\)(?::[\p{L}·]{0,12})?$|(?:签字|签章|签名|盖(?:单位|公)?章):[\p{L}·]{0,12}$/u;
const PERFORMANCE_DATE_LABEL = /开工|竣工|完工|服务期|工期|交货期|交付期|质保期|保修期|有效期/;
const PLACEHOLDER = /\{\{[^{}\n]+\}\}|\$\{[^{}\n]+\}|_{2,}|待填写|待填|待补充|待上传|[xX×]{3,}|第\s*\*\s*标段|年\s*月\s*日|税率\s*:\s*%|[（(【\[]\s*(?:项目名称|招标人(?:名称)?|招标代理机构名称|投标人名称|姓名|其他补充说明|大写\s*:\s*(?:人民币)?)\s*[）)】\]]/g;
const LOT = /第?([一二三四五六七八九十百零〇两]+|\d+)标段|标段([一二三四五六七八九十]+|\d+)/g;
const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?![\d.]|,\d|[%万亿年月日])`;
const TAXED = new RegExp(`(?<!不)含税(?:金额|总价|报价|价)(?:[(]元[)])?:?(?:人民币)?¥?(${NUMBER})`);
const PRICE = new RegExp(`(?:¥|人民币|小写|投标总价|投标报价|报价|总价|合计金额)[:)]*¥?(${NUMBER})`);
const YUAN = new RegExp(`(?<![\\d.,])(${NUMBER})元`);
const DIRECT = new RegExp(`^[:|]*(${NUMBER})(?=元|大写|[(),|;。]|$)`);
const UPPER = /([一二三四五六七八九十百千零壹贰叁肆伍陆柒捌玖拾佰仟万亿兆]+[元圆][零壹贰叁肆伍陆柒捌玖角分整正]*)/;

function lotKey(raw) {
  if (/^\d+$/.test(raw)) return String(Number(raw));
  let total = 0, digit = 0;
  for (const ch of raw.replace('两', '二').replace('〇', '零')) {
    if (ch === '百' || ch === '十') {
      total += (digit || 1) * (ch === '百' ? 100 : 10);
      digit = 0;
    } else digit = '零一二三四五六七八九'.indexOf(ch);
  }
  return String(total + digit);
}

function readPrice(segment, table, explicitLot) {
  const text = segment.split(/投标保证金|履约保证金|税率|见表|注:/)[0];
  const compact = text.replace(/\s/g, '');
  const taxed = compact.match(TAXED)?.[1];
  let lower = taxed ?? compact.match(PRICE)?.[1] ?? compact.match(YUAN)?.[1];
  if (table && explicitLot && !taxed) {
    // 只读连续的金额单元格，不能把项目名称里的装机容量或备注里的表号当成报价。
    const cells = text.trim().replace(/^:/, '').trim().split(/[\s|]+/);
    const amounts = [];
    for (const cell of cells) {
      const value = cell.replace(/^¥|元$/g, '');
      if (cents(value) !== null) amounts.push(value);
      else if (amounts.length >= 3) break;
      else amounts.length = 0;
    }
    if (amounts.length >= 3) lower = amounts[2];
    else if (amounts.length === 1 && !lower) lower = amounts[0];
  }
  if (!taxed && compact.includes('不含税')) lower = undefined;
  if (!lower && explicitLot) lower = compact.match(DIRECT)?.[1];
  const upper = compact.match(UPPER)?.[1];
  return { lower, upper };
}

function isSubmissionDate(text, offset, previousDateEnd) {
  const lineStart = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1;
  const prefix = text.slice(Math.max(lineStart, previousDateEnd), offset).replace(/[ \t]/g, '');
  if (SUBMISSION_DATE_LABEL.test(prefix)) return true;
  if (SIGNATURE_LINE.test(prefix) && !PERFORMANCE_DATE_LABEL.test(prefix)) return true;
  // 落款日期可能另起一行，或只保留通用的「日期」标签。
  if (!/^(?:日期:?)?$/.test(prefix) || lineStart <= previousDateEnd) return false;
  const previousLineStart = lineStart > 1 ? text.lastIndexOf('\n', lineStart - 2) + 1 : 0;
  const previousLine = text.slice(Math.max(previousLineStart, previousDateEnd), lineStart - 1).replace(/\s/g, '');
  return SUBMISSION_DATE_LABEL.test(previousLine)
    || (SIGNATURE_LINE.test(previousLine) && !PERFORMANCE_DATE_LABEL.test(previousLine));
}

function quickCheck({ documents, missing = [], deadline = '', blind = false, keywords = [], fields = {} }) {
  const issues = [];
  const add = (code, label, detail) => issues.push({ code, label, detail });
  const limit = deadline.normalize('NFKC').matchAll(DATE).next().value;
  const cutoff = limit && dateKey(...limit.slice(1));
  const names = Object.entries(fields).filter(([key]) => /^(?:公司名称|公司名|投标人(?:名称)?|单位名称|company(?:Name)?|bidder(?:Name)?)$/i.test(key)).map(([, value]) => value);
  const normalize = value => value.normalize('NFKC').replace(/\s/g, '').toLowerCase();
  const terms = new Set([...keywords, ...names].map(normalize).filter(Boolean));
  const prices = new Map();
  for (const { name, text, emptyTables = 0 } of documents) {
    const normalized = text.normalize('NFKC');
    const blanks = [...new Set((normalized.match(PLACEHOLDER) || []).map(value => value.replace(/\s/g, '')))];
    if (blanks.length) add('placeholder', '未填占位符', `${name}：${blanks.join('、')}`);
    if (emptyTables > 0) add('empty-table', '空表', `${name}：${emptyTables} 张空表`);
    if (cutoff) {
      const reportedDates = new Set();
      let previousDateEnd = 0;
      for (const match of normalized.matchAll(DATE)) {
        const key = dateKey(...match.slice(1));
        const contextStart = previousDateEnd;
        previousDateEnd = match.index + match[0].length;
        if (!key || key <= cutoff || reportedDates.has(key) || !isSubmissionDate(normalized, match.index, contextStart)) continue;
        reportedDates.add(key);
        add('late-date', '日期晚于截止日', `${name}：${match[0]} 晚于 ${deadline}`);
      }
    }
    if (blind) {
      const body = normalize(text);
      const hits = [...terms].filter(term => body.includes(term));
      if (!hits.length && /[\u4e00-\u9fff]{2,}(?:有限责任公司|有限公司)/.test(body)) hits.push('公司名称');
      if (hits.length) add('blind', '暗标身份信息', `${name}：${hits.join('、')}`);
    }
    const title = /投标函|报价(?:汇总)?表/.test(name) ? name : normalized.trimStart().slice(0, 40);
    const table = /报价(?:汇总)?表/.test(title);
    if (!table && !title.includes('投标函')) continue;
    const lots = [...normalized.matchAll(LOT)];
    const parts = lots.length ? lots.map((lot, i) => ({
      key: lotKey(lot[1] || lot[2]), label: lot[0],
      segment: normalized.slice(lot.index + lot[0].length, lots[i + 1]?.index),
    })) : [{ key: 'total', label: '投标总价', segment: normalized }];
    for (const { key, label, segment } of parts) {
      const { lower, upper } = readPrice(segment, table, lots.length > 0);
      const expected = moneyUpper(lower);
      if (!expected) continue;
      if (upper && upper.replace('圆', '元').replace('正', '整').replace(/角整$/, '角') !== expected) {
        add('amount-case', '金额大小写不一致', `${name} ${label}：${lower} 应为 ${expected}，实为 ${upper}`);
      }
      if (!prices.has(key)) prices.set(key, {});
      const pair = prices.get(key);
      pair[table ? 'table' : 'letter'] ??= { name, label, lower };
    }
  }
  for (const { letter, table } of prices.values()) {
    if (letter && table && cents(letter.lower) !== cents(table.lower)) {
      add('amount-mismatch', '投标函与报价表金额不一致', `${letter.label}：${letter.name} ${letter.lower} 元，${table.name} ${table.lower} 元`);
    }
  }
  for (const item of new Set(missing)) if (item.trim()) add('missing', '缺件', item);
  return issues;
}

module.exports = { quickCheck, moneyUpper, normalizeBidAmount };
