const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { isUtf8 } = require('node:buffer');
const { getWorkspaceDir } = require('../utils/paths.cjs');

const kinds = ['company', 'people', 'performance', 'finance', 'equipment'];
const companyId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function checkKind(kind) {
  if (!kinds.includes(kind)) throw new Error('未知台账分类');
}

function fingerprint(fields) {
  return JSON.stringify(Object.keys(fields).sort().filter(key => fields[key].trim())
    .map(key => [key, fields[key].trim()]));
}

// Only explicit identifiers establish identity. Equipment and qualifications share
// a table but their identifiers belong to different namespaces.
const identifiers = {
  company: [['统一社会信用代码', '统一社会信用代码证号', '社会信用代码']],
  people: [['身份证号', '身份证号码', '身份证', '居民身份证号码', '公民身份号码']],
  performance: [['合同编号', '合同号']],
  finance: [['年度', '财务年度', '会计年度', '年份']],
  equipment: [['设备编号', '设备编码'], ['资质编号', '资质证书编号', '证书编号'], ['编号']],
};

function businessKey(kind, fields) {
  if (fields.导入标识?.trim()) return `导入标识:${fields.导入标识.trim()}`;
  for (const aliases of identifiers[kind]) {
    const values = aliases.map(key => fields[key]?.trim().normalize('NFKC').toUpperCase())
      .filter(value => value && !/^(?:[-—/]+|无|暂无|未知|不详|待定|N\/A|NULL)$/.test(value));
    if (new Set(values).size > 1) throw new Error(`同一行的${aliases[0]}不一致，请核对后再导入`);
    if (values.length) return `${aliases[0]}:${values[0]}`;
  }
  return null;
}

function mergeRecords(kind, rows, records) {
  const indexed = new Map();
  const unkeyed = new Set();
  const merged = rows.slice();
  const held = new Set(records.filter(f=>f.导入标识 && f.待核原因)
    .map(({导入标识, ...fields})=>businessKey(kind, fields)).filter(Boolean));
  rows.forEach(({ fields }, index) => {
    const key = businessKey(kind, fields);
    if (held.has(key) && !fields.待核原因) {
      merged[index] = { ...rows[index], fields: { ...fields, 待核原因: '新导入的同编号记录待核' } };
    }
    if (!key) unkeyed.add(fingerprint(fields));
    else indexed.set(key, indexed.has(key) ? -1 : index);
  });
  for (const fields of records) {
    const key = businessKey(kind, fields);
    if (!key) {
      const exact = fingerprint(fields);
      if (exact === '[]' || unkeyed.has(exact)) continue;
      unkeyed.add(exact);
    } else if (indexed.has(key)) {
      const index = indexed.get(key);
      if (index === -1) throw new Error('台账中存在重复业务编号，请核对后再导入');
      const row = merged[index];
      if (fields.来源位置 && kind === 'performance' && row.fields.项目名称 && fields.项目名称 !== row.fields.项目名称) {
        throw new Error('已有同号合同的项目名称不同，未写入，请核对原台账');
      }
      if (fields.来源位置 && kind === 'people' && row.fields.姓名 && fields.姓名 !== row.fields.姓名) {
        throw new Error('已有同证件人员的姓名不同，未写入，请核对原台账');
      }
      const populated = Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim()));
      merged[index] = { id: row.id, fields: { ...row.fields, ...populated } };
      continue;
    } else {
      indexed.set(key, merged.length);
    }
    merged.push({ id: randomUUID(), fields });
  }
  return merged;
}

function tableRecords(matrix) {
  const rows = matrix.map(row => row.map(value => String(value ?? '').trim())).filter(row => row.some(Boolean));
  if (rows.length < 2) return [];
  // Skip a merged title above a multi-column header.
  if (rows[0].filter(Boolean).length === 1 && rows[1].filter(Boolean).length > 1) rows.shift();
  const header = rows.shift();
  const used = new Set();
  const width = rows.reduce((n, row) => Math.max(n, row.length), header.length);
  const names = Array.from({ length: width }, (_, i) => {
    const base = header[i] || `列${i + 1}`;
    let key = base;
    for (let suffix = 2; used.has(key); suffix++) key = `${base}_${suffix}`;
    used.add(key);
    return key;
  });
  return rows.filter(row => row.length !== header.length || !row.every((value, i) => value === header[i])).map(row =>
    Object.fromEntries(names.map((key, i) => [key, row[i] || ''])));
}

async function readRecords(filePath, kind) {
  const ext = path.extname(filePath).toLowerCase();
  if (!['.xlsx', '.xls', '.csv', '.docx'].includes(ext)) throw new Error('仅支持 XLSX、XLS、CSV 或 DOCX');
  if (ext === '.docx') {
    const mammoth = require('mammoth');
    const { load } = require('cheerio');
    const { value } = await mammoth.convertToHtml({ path: filePath }, { convertImage: () => [] });
    const $ = load(value);
    const records = $('table').toArray().flatMap(table => {
      const matrix = $(table).find('tr').toArray().map(tr => $(tr).children('td,th').toArray()
        .flatMap(cell => [$(cell).text(), ...Array(Number($(cell).attr('colspan') || 1) - 1).fill('')]));
      return tableRecords(matrix);
    });
    if (records.length) return records;
    const lines = $('body > p').toArray().map(p => $(p).text().trim()).filter(Boolean);
    const pairs = lines.map(line => line.match(/^([^:：]+)[:：]\s*(.+)$/)).filter(Boolean);
    if (pairs.length) {
      // Repeated labels start the next record rather than overwriting an earlier person.
      let fields = new Map();
      for (const [, label, value] of pairs) {
        const key = label.trim();
        if (fields.has(key)) {
          records.push(Object.fromEntries(fields));
          fields = new Map();
        }
        fields.set(key, value.trim());
      }
      records.push(Object.fromEntries(fields));
      return records;
    }
    return tableRecords(lines.filter(line => line.includes('\t')).map(line => line.split('\t')));
  }
  const XLSX = require('xlsx');
  const bytes = fs.readFileSync(filePath);
  const book = ext === '.csv'
    ? XLSX.read(require('iconv-lite').decode(bytes, isUtf8(bytes) ? 'utf8' : 'gb18030'), { type: 'string', raw: true })
    : XLSX.read(bytes, { type: 'buffer' });
  const filename = path.basename(filePath);
  if (book.Sheets['注册证书人员总名册'] && book.Sheets['其他证书人员名册']) {
    if (kind !== 'people') throw new Error('请在人员分类导入证书名册');
    return require('./kunlunPeople.cjs').peopleRecords(book, filename);
  }
  const contracts = require('./kunlunContracts.cjs').contractRecords(book, filename, kind);
  if (contracts) return contracts;
  return book.SheetNames.flatMap(name => tableRecords(XLSX.utils.sheet_to_json(book.Sheets[name], {
    header: 1, raw: false, defval: '', blankrows: false,
  })));
}

function createRegistryStore(app) {
  const dir = path.join(getWorkspaceDir(app), 'company_registries');
  fs.mkdirSync(dir, { recursive: true });

  function companyDirectory(id) {
    if (typeof id !== 'string' || !companyId.test(id)) throw new Error('公司编号无效');
    const folder = path.join(dir, id);
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(folder).isDirectory()) throw new Error('公司台账目录异常');
    return folder;
  }

  const evidenceMemoryPath = id => path.join(companyDirectory(id), 'evidence-memory.md');
  const fieldTemplatePath = id => path.join(companyDirectory(id), 'field-templates.json');

  function load(id) {
    if (typeof id !== 'string' || !companyId.test(id)) throw new Error('公司编号无效');
    const file = path.join(dir, id, 'registry.json');
    if (!fs.existsSync(file)) throw new Error('公司台账不存在');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.id !== id || !Number.isSafeInteger(data.revision) || !kinds.every(kind => Array.isArray(data.tables?.[kind]))) {
      throw new Error('台账文件损坏，请检查备份');
    }
    return data;
  }

  function write(data) {
    const folder = path.join(dir, data.id);
    fs.mkdirSync(folder, { recursive: true });
    const temp = path.join(folder, `${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(data), { flag: 'wx' });
      fs.renameSync(temp, path.join(folder, 'registry.json'));
    } finally {
      fs.rmSync(temp, { force: true });
    }
    return data;
  }

  function list() {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && companyId.test(entry.name)
        && fs.existsSync(path.join(dir, entry.name, 'registry.json')))
      .map(entry => {
        const { id, name } = load(entry.name);
        return { id, name };
      }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  function create(name) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('请填写公司名称');
    name = name.trim();
    if (list().some(item => item.name === name)) throw new Error('该公司已建账，请直接选择');
    return write({ id: randomUUID(), name, revision: 0, tables: Object.fromEntries(kinds.map(kind => [kind, []])) });
  }

  function save(id, kind, rows, revision) {
    checkKind(kind);
    const data = load(id);
    if (revision !== data.revision) throw new Error('台账已更新，请重新加载后再编辑');
    if (!Array.isArray(rows)) throw new Error('台账记录须为数组');
    const ids = new Set();
    data.tables[kind] = rows.map(row => {
      if (typeof row?.id !== 'string' || !row.id.trim() || ids.has(row.id)) throw new Error('记录编号为空或重复');
      ids.add(row.id);
      const fields = row.fields;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) ||
          Object.entries(fields).some(([key, value]) => !key.trim() || typeof value !== 'string') ||
          !Object.values(fields).some(value => value.trim())) throw new Error('请填写有效字段并移除空行');
      return { id: row.id, fields };
    });
    data.revision++;
    return write(data);
  }

  async function importFile(id, kind, filePath) {
    checkKind(kind);
    load(id);
    const records = await readRecords(filePath, kind);
    if (!records.length) throw new Error('未找到可导入的记录，请检查表头和数据行');
    // Reload after asynchronous Word parsing so intervening edits are preserved.
    const data = load(id);
    const rows = data.tables[kind];
    const merged = mergeRecords(kind, rows, records);
    return isDeepStrictEqual(rows, merged) ? data : save(id, kind, merged, data.revision);
  }

  return { list, create, load, save, importFile, evidenceMemoryPath, fieldTemplatePath };
}

module.exports = { createRegistryStore };
