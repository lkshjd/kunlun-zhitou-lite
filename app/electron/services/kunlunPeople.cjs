const XLSX = require('xlsx');
const { createHash } = require('node:crypto');

const text = cell => String(cell?.w ?? cell?.v ?? '').trim();
const clean = value => value.normalize('NFKC').replace(/\s/g, '');
const idHeader = /^身份证(?:号码?)?(?:\(.*\))?$/;
const numberHeader = /证(?:书)?(?:编)?号|注册号|管理账号|管理号|注册卡号/;
const expiryHeader = /有效期|到期日|有效至/;
const company = '新疆昆仑工程咨询管理集团有限公司';
const risk = /其[他它](?:公司|单位)|外单位|外公司|非本(?:公司|单位)|离职|退保|退休|注销|失效|作废|缺证|无证|(?<!未)过期/;

function validDate(value) {
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function validId(id) {
  if (!/^[1-9]\d{5}(?:19|20)\d{9}[\dX]$/.test(id)) return false;
  const birth = `${id.slice(6, 10)}-${id.slice(10, 12)}-${id.slice(12, 14)}`;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce((n, weight, i) => n + weight * Number(id[i]), 0);
  return validDate(birth) && Date.parse(birth) <= Date.now() && '10X98765432'[sum % 11] === id[17];
}

function expiry(cell, date1904) {
  if (cell?.t === 'n') {
    const d = XLSX.SSF.parse_date_code(cell.v, { date1904 });
    if (d) return [d.y, d.m, d.d].map(n => String(n).padStart(2, '0')).join('-');
  }
  const value = clean(text(cell));
  if (/^(长期|永久)(有效)?$/.test(value)) return '长期有效';
  const match = value.match(/^(\d{4})[年./-](\d\d?)[月./-](\d\d?)日?$/);
  return match ? match.slice(1).map(n => n.padStart(2, '0')).join('-') : value;
}

function sparseRows(sheet) {
  const rows = new Map();
  for (const key of Object.keys(sheet)) {
    if (!/^[A-Z]+\d+$/.test(key) || !text(sheet[key])) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    if (!rows.has(r)) rows.set(r, new Map());
    rows.get(r).set(c, sheet[key]);
  }
  return [...rows].sort(([a], [b]) => a - b);
}

function layout(sheet, name, r, headers) {
  const columns = new Map([...headers].map(([c, cell]) => [c, clean(text(cell))]));
  const find = pattern => [...columns].find(([, label]) => pattern.test(label))?.[0];
  const id = find(idHeader);
  let person = find(/^(?:人员)?姓名$/);
  // 建造师明细的 B1 不是姓名标签，按相邻列组合识别该版式。
  if (person == null && /建造师/.test(name) && id === 6 && columns.get(0) === '序号'
    && columns.get(2)?.startsWith('社保')) person = 1;
  const title = find(/^(证书名称|证件名称|证书类型)$/);
  const groups = new Map();
  const merges = (sheet['!merges'] || []).filter(m => m.s.r === r - 1 && m.e.r === r - 1 && m.e.c > m.s.c);
  for (const [c, label] of columns) {
    if (idHeader.test(label) || /职称|学历|全日制|证件个数/.test(label)) continue;
    if (!numberHeader.test(label) && !expiryHeader.test(label) && !/专业|发证日期|签发日期/.test(label)) continue;
    const merge = merges.find(m => m.s.c <= c && c <= m.e.c);
    const group = merge ? text(sheet[XLSX.utils.encode_cell(merge.s)]) : '';
    if (!groups.has(group)) groups.set(group, new Map());
    groups.get(group).set(c, label);
  }
  return { columns, id, person, title, groups };
}

function certificates(entry, row, model, sheetName, today, date1904) {
  const { reasons, certs } = entry;
  const title = text(row.get(model.title));
  if (/无证|缺证/.test(sheetName) || /^(无证?|缺证|暂无)$/.test(title)) {
    reasons.add('无证或缺证');
    return;
  }
  for (const [group, columns] of model.groups) {
    if (![...columns.keys()].some(c => row.has(c))) continue;
    const name = (group || title || (model.title == null && /师|员|资格/.test(sheetName) ? sheetName : ''))
      .replace(/^住房和城乡建设部/, '住建部').replace(/[（(]无有效期[）)]$/, '');
    const details = [];
    const numbers = [];
    let until = '';
    for (const [c, label] of columns) {
      const value = text(row.get(c));
      if (risk.test(value)) reasons.add('证书状态异常');
      if (expiryHeader.test(label)) until = expiry(row.get(c), date1904);
      else if (numberHeader.test(label)) {
        if (/\d/.test(value) && !/^0+$/.test(value) && row.get(c)?.t !== 'e') numbers.push(value);
      } else if (value) details.push(`${label}：${value}`);
    }
    if (!name || risk.test(name)) { reasons.add('证书名称或状态不明'); continue; }
    if (!numbers.length) {
      // 专业明细可佐证同一身份证下的汇总证号，不能独立证明持证。
      if ([...columns.values()].some(label => numberHeader.test(label))) reasons.add('缺少证书编号');
      else entry.specialties.set(name, details);
      continue;
    }
    if ([...columns.values()].some(label => expiryHeader.test(label)) && until !== '长期有效') {
      if (!validDate(until)) { reasons.add('证书有效期不明'); continue; }
      if (until < today) { reasons.add('证书已过期'); continue; }
    }
    if (!certs.has(name)) certs.set(name, { numbers: new Set(), details: new Set(), until: new Set() });
    const cert = certs.get(name);
    numbers.forEach(n => cert.numbers.add(n));
    details.forEach(d => cert.details.add(d));
    if (until) cert.until.add(until);
    if (cert.until.size > 1) reasons.add('证书有效期冲突');
  }
}

function peopleRecords(book, filename) {
  const people = new Map();
  const names = new Map();
  const owners = new Map();
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  for (const sheetName of book.SheetNames) {
    const sheet = book.Sheets[sheetName];
    let model;
    for (const [r, row] of sparseRows(sheet)) {
      if ([...row.values()].some(cell => idHeader.test(clean(text(cell))) || /^(人员)?姓名$/.test(clean(text(cell))))) {
        model = layout(sheet, sheetName, r, row);
        continue;
      }
      if (!model) continue;
      const name = clean(text(row.get(model.person)));
      const raw = row.get(model.id);
      const id = clean(String(raw?.v ?? '')).toUpperCase();
      if ((!name && !id) || /^(合计|总计|小计)$/.test(name)) continue;
      const source = `${sheetName}!${r + 1}`;
      const reliable = raw?.t === 's' && validId(id);
      const key = reliable && name ? `${id}:${name}` : source;
      if (!people.has(key)) people.set(key, { name, id: reliable ? id : '', sources: [], reasons: new Set(),
        fields: new Map(), certs: new Map(), specialties: new Map() });
      const entry = people.get(key);
      entry.sources.push(source);
      if (!reliable) entry.reasons.add('身份证号缺失或不可靠');
      if (!name) entry.reasons.add('缺少姓名');
      if (reliable) {
        if (!names.has(id)) names.set(id, new Set());
        names.get(id).add(name);
      }
      for (const [c, label] of model.columns) {
        const value = text(row.get(c));
        if (!value || !/支部|部门|^(社保情况|社保|岗位|职称|技术职称|职称专业|学历|全日制学历|备注|状态|证书状态|注册单位|所属公司|所属单位|单位|公司|在职)$/.test(label)) continue;
        const field = label === '技术职称' ? '职称' : label === '社保' ? '社保情况' : label;
        if (!entry.fields.has(field)) entry.fields.set(field, new Set());
        entry.fields.get(field).add(value);
        const normalized = clean(value);
        if (/支部|部门|社保/.test(field) && /有限(?:责任)?公司|其他企业/.test(normalized.replaceAll(company, ''))) {
          entry.reasons.add('涉及其他公司，人员归属待核');
        }
        if (risk.test(normalized) || /^(注册单位|所属公司|所属单位|单位|公司)$/.test(field) && ![company, '本公司', '本单位'].includes(normalized)
          || field === '在职' && /^(否|无|0)$/.test(value)) entry.reasons.add('人员归属或证书状态待核');
      }
      if (risk.test(sheetName) || risk.test(filename)) entry.reasons.add('来源归属或有效性待核');
      certificates(entry, row, model, sheetName, today, book.Workbook?.WBProps?.date1904);
    }
  }
  for (const entry of people.values()) {
    for (const [title, cert] of entry.certs) {
      for (const number of cert.numbers) {
        const key = JSON.stringify([title, clean(number).toUpperCase()]);
        const owner = owners.get(key);
        if (owner && owner !== entry) {
          owner.reasons.add('证号归属冲突');
          entry.reasons.add('证号归属冲突');
        } else owners.set(key, entry);
      }
    }
  }
  return [...people.values()].map(({ name, id, fields, sources, reasons, certs, specialties }) => {
    if (names.get(id)?.size > 1) reasons.add('同一身份证对应不同姓名');
    if (!certs.size) reasons.add('缺少可核验证书');
    for (const [title, details] of specialties) {
      if (!certs.has(title)) reasons.add('专业明细缺少对应证号');
      else details.forEach(d => certs.get(title).details.add(d));
    }
    const record = { 姓名: name, 身份证号: id, 来源文件: filename, 来源位置: sources.join('；'),
      证书名称: '', 证书编号: '', 证书明细: '', 待核原因: [...reasons].join('；') };
    for (const [field, values] of fields) record[field] = [...values].join('；');
    if (reasons.size) {
      record.导入标识 = createHash('sha256').update(JSON.stringify([filename, sources, id, name])).digest('hex');
      record.待核证书 = [...certs].map(([title, cert]) => [title, ...cert.numbers].join('，')).join('；');
    } else {
      record.证书名称 = [...certs.keys()].join('；');
      record.证书编号 = [...certs.values()].flatMap(cert => [...cert.numbers]).join('；');
      record.证书明细 = [...certs].map(([title, cert]) => {
        if (cert.until.size) record[`${title}有效期至`] = [...cert.until][0];
        return [title, ...cert.numbers, ...cert.details, ...cert.until].join('，');
      }).join('；');
    }
    return record;
  });
}

module.exports = { peopleRecords };
