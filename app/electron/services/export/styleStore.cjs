const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const defaults = require('./defaultStyle.json');

const paperSizes = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] };
const mm = value => Math.round(value * 1440 / 25.4);
function string(value, limit, required = true) {
  if (typeof value !== 'string' || value.length > limit || /[\x00-\x1f]/u.test(value) || (required && !value.trim())) {
    throw new Error('模板文字为空、过长或含有控制字符。');
  }
  return value.trim();
}
function range(value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`模板数值应在 ${min} 至 ${max} 之间。`);
  return value;
}
function choice(value, allowed) {
  if (!allowed.includes(value)) throw new Error('不支持的模板选项。');
  return value;
}
const flag = value => choice(value, [true, false]);
function font(row) {
  return { font: string(row.font, 80), size: Math.round(range(row.size, 5, 96) * 2) / 2 };
}
function paragraph(row) {
  return { ...font(row), bold: flag(row.bold), align: choice(row.align, ['left', 'right', 'center', 'both']),
    before: range(row.before, 0, 120), after: range(row.after, 0, 120) };
}
function normalizeStyle(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('样式模板格式无效。');
  const data = { ...defaults, ...input };
  const page = { ...defaults.page, ...data.page };
  const body = { ...defaults.body, ...data.body };
  const table = { ...defaults.table, ...data.table };
  const cover = { ...defaults.cover, ...data.cover };
  const lineRule = choice(body.lineRule, ['multiple', 'exact']);
  const paper = choice(page.paper, Object.keys(paperSizes));
  const landscape = flag(page.landscape);
  const [width, height] = landscape ? [...paperSizes[paper]].reverse() : paperSizes[paper];
  const edges = {};
  for (const edge of ['top', 'bottom', 'left', 'right', 'header', 'footer']) edges[edge] = range(page[edge], 0, 150);
  if (width - edges.left - edges.right < 30 || height - edges.top - edges.bottom < 30) throw new Error('页边距过大，正文区域不足。');
  if (!Array.isArray(data.headings) || data.headings.length > 6) throw new Error('最多支持六级标题。');
  return {
    page: { paper, landscape, ...edges },
    body: { ...paragraph(body), indent: range(body.indent, 0, 12), lineRule,
      line: lineRule === 'exact' ? range(body.line, 10, 120) : range(body.line, 0.5, 6) },
    headings: defaults.headings.map((base, i) => ({ ...paragraph({ ...base, ...data.headings[i] }),
      indent: range(data.headings[i]?.indent ?? 0, 0, 12) })),
    numbering: choice(data.numbering, ['original', 'none', 'decimal', 'chinese', 'blind_dunhao']),
    toc: flag(data.toc), tocDepth: choice(data.tocDepth, [1, 2, 3, 4, 5, 6]),
    table: { ...font(table), repeatHeader: flag(table.repeatHeader), keepRows: flag(table.keepRows),
      border: range(table.border, 0, 6), linePt: range(table.linePt, 0, 120), center: flag(table.center) },
    cover: { ...font(cover), enabled: flag(cover.enabled), text: string(cover.text, 256, cover.enabled),
      linePt: range(cover.linePt, 10, 120) },
    header: string(data.header, 256, false), footer: string(data.footer, 256, false), watermark: string(data.watermark, 80, false),
    pageNumber: choice(data.pageNumber, ['none', 'page', 'pageTotal']), pageAlign: choice(data.pageAlign, ['left', 'center', 'right']),
    blind: flag(data.blind),
    strictBlind: flag(data.strictBlind),
  };
}
function preset(input) {
  return { id: string(input?.id, 128), name: string(input?.name, 100), ...normalizeStyle(input) };
}
function createStylePresetStore(app) {
  const file = path.join(app.getPath('userData'), 'export-style-presets.json');
  function list() {
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8')).map(preset);
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('重复模板编号');
      return rows;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('个人样式模板读取失败，请检查模板文件，原数据未覆盖。', { cause: error });
    }
  }
  function write(rows) {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(rows, null, 2), { flag: 'wx' });
      fs.renameSync(temp, file);
      return rows;
    } finally { fs.rmSync(temp, { force: true }); }
  }
  return { list, save(input) {
    const row = preset(input);
    const rows = list();
    const index = rows.findIndex(old => old.id === row.id);
    if (index === -1) rows.push(row);
    else rows[index] = row;
    return write(rows);
  }, remove(input) {
    const id = string(input, 128);
    return write(list().filter(row => row.id !== id));
  } };
}
module.exports = { normalizeStyle, createStylePresetStore, paperSizes, mm };
