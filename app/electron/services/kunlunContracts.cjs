const XLSX = require('xlsx');
const { createHash } = require('node:crypto');

const yearSheet = /^20\d\d(?:-20\d\d)?年?(?:合同)?$/;
const compact = value => value.normalize('NFKC').replace(/\s/g, '').toUpperCase();
const columns = new Map([
  ['工程名称','项目名称'], ['工程项目名称','项目名称'], ['签合同日期','签订日期'],
  ['监理费(万元)','监理费（万元）'], ['工程规模(M2)','工程规模（M2）'],
  ['合同投资额(万元)','工程投资额（万元）'], ['工程投资额/万元','工程投资额（万元）'],
  ['计划开工日期(按照年月日)','计划开工日期'], ['计划结束日期(按照年月日)','计划结束日期'],
  ['盖章同日期','盖章日期'], ['备案合同金额(万元)','备案合同金额（万元）'],
  ...['合同编号','建设单位','项目名称','工程结构','层数','工程地址','总监','服务范围','合同内容',
    '签订日期','盖章日期','开竣工日期','中标时间','专业','分专业','专业类别','行业性质','叫停项目','备注'].map(k=>[k,k]),
]);

function readSheet(sheet, name, filename, date1904) {
  const rows = new Map();
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!') || sheet[key].v == null) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    if (!rows.has(r)) rows.set(r, []);
    rows.get(r)[c] = sheet[key];
  }
  const result = [];
  let header;
  for (const [r, cells] of [...rows].sort(([a],[b])=>a-b)) {
    if (!header || cells.some(cell=>cell.v === '合同编号')) {
      const keys = cells.map(cell=>columns.get(compact(String(cell.v))));
      if (keys.includes('项目名称') && keys.includes('合同编号') && keys.includes('建设单位')) {
        header = keys;
        continue;
      }
      if (!header) continue;
    }
    const fields = {};
    header.forEach((key, i) => {
      const cell = cells[i];
      if (!key || fields[key] || !cell || cell.t === 'e') return;
      let value = String(cell.v).trim();
      if (cell.t === 'n' && /日期|时间/.test(key) && cell.v > 20000 && cell.v < 80000) {
        value = XLSX.SSF.format('yyyy-mm-dd', cell.v, {date1904});
      }
      if (value) fields[key] = value;
    });
    const project = fields.项目名称 || '';
    if (!fields.合同编号 && (!project || /^(合计|小计|未录入合同报|作废合同|\d{4}年.*报表)/.test(project))) continue;
    result.push({...fields, 来源文件:filename, 来源位置:`${name}!${r+1}`});
  }
  if (rows.size && !header) throw new Error(`${name} 未识别合同表头，未写入台账`);
  return result;
}

function contractRecords(book, filename, kind) {
  const names = book.SheetNames.filter(name=>yearSheet.test(name));
  if (names.length < 2 || !names.some(name=>Object.values(book.Sheets[name]).some(c=>c.v === '监理费 （万元）' || compact(String(c.v))==='监理费(万元)'))) return null;
  if (kind !== 'performance') throw new Error('请在业绩分类导入历年合同表');
  const unique = new Map(), counts = new Map();
  for (const name of names.reverse()) {
    for (const row of readSheet(book.Sheets[name],name,filename,book.Workbook?.WBProps?.date1904)) {
      const {来源位置, 来源文件, ...fields} = row;
      const number = compact(row.合同编号 || '');
      const key = JSON.stringify(Object.entries(fields).sort().map(([k,v])=>[k,compact(v)]));
      if (unique.has(key)) {
        unique.get(key).来源位置 += `；${来源位置}`;
        continue;
      }
      unique.set(key,row);
      counts.set(number, (counts.get(number)||0)+1);
    }
  }
  for (const [key,row] of unique) {
    const number = compact(row.合同编号 || '');
    const reasons = [];
    if (!number) reasons.push('缺合同编号');
    else if (counts.get(number)>1) reasons.push('同号不同明细');
    if (!row.项目名称 || !row.建设单位 || row.项目名称.length < 4) reasons.push('项目或建设单位待核');
    if (!/^KL20\d{2}/.test(number) || Number(number.slice(2,6))<2019) reasons.push('签约主体待核');
    if (/作废|取消|终止|解除合同|涉密|保密|(?<!未)叫停/.test(Object.values(row).join(' ')) || (row.叫停项目 && !/^(否|无|0|未叫停|[/—-]+)$/.test(row.叫停项目))) reasons.push('合同状态或保密要求待核');
    if (reasons.length) {
      row.待核原因 = reasons.join('；');
      row.导入标识 = createHash('sha256').update(key).digest('hex');
    }
  }
  return [...unique.values()];
}

module.exports = { contractRecords };
