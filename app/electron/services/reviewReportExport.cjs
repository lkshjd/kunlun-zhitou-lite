const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseFinding } = require('./reviewFindings.cjs');
const { assertReadableFindings, readReviewScore, scoreColumns, scoreTotal, scoreCells } = require('./review/score.cjs');

const title = '标书合规审阅报告';
const labels = { fail: '不符合', not_found: '未找到证据', needs_human_review: '待人工复核', pass: '核验通过' };
const tone = status => status === 'fail' ? 'risk' : status === 'pass' ? 'pass' : 'pending';
const priority = { fail: 0, not_found: 1, needs_human_review: 1, pass: 2 };
const star = row => row.severity === 'mandatory_star';
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/gu, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function businessText(value) {
  if (typeof value !== 'string') return '';
  return value.split(/\r?\n/u).filter(line =>
    !/(?:本轮.{0,6}新增|(?:pwsh|powershell|cmd)\.exe|Get-ChildItem|pdf_tools\.py|runStreamed|已落盘)/iu.test(line))
    .join(' ').replace(/(?:[a-z]:[\\/]|\\\\|\/(?:Users|home|tmp)\/)[^\s，。；、）"'<>]+/giu, '')
    .replace(/(?<![\p{L}\p{N}])\/(?:[\w.-]+\/)+[^\s，。；、）"'<>]+/gu, '')
    .replace(/\b(?:review|raw)[\\/][\w.\\/-]+|\b[\w.-]+\.(?:jsonl?|thread)\b/giu, '')
    .replace(/\b(?:scan_complete|req_id|next_action|image_path|visual_basis|rfp_pages|bid_pages|tool_audit|reviewed_rfp_pages|non_substantive_star_pages|star_pages|mandatory_star|needs_human_review|not_found|sheet_only)\b/giu, '')
    .replace(/\s+/gu, ' ').trim();
}
function brief(value, limit) {
  const chars = [...value];
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : value;
}
function pageLabels(values, label) {
  const pages = [...new Set(values)].sort((left, right) => left - right);
  const result = [];
  for (let i = 0; i < pages.length; i++) {
    const start = pages[i];
    while (pages[i + 1] === pages[i] + 1) i++;
    result.push(label + ' P' + start + (pages[i] === start ? '' : '–P' + pages[i]));
  }
  return result;
}

function actionGroups(risks) {
  return [['fail', '需修正内容'], ['not_found', '需补充材料'], ['needs_human_review', '需澄清事项']].map(([status, label]) => {
    const items = risks.filter(row => row.status === status).map(row =>
      [(star(row) ? '★ ' : '') + row.id + '　' + row.title, row.next || row.summary, row.pages.join('、')].filter(Boolean).join('　'));
    return { heading: label + '（' + items.length + ' 条）', items: items.length ? items : ['无'] };
  });
}

async function loadReport(source, date = new Date(), decisions) {
  const [findingText, score] = await Promise.all([fs.readFile(path.join(source.folder, 'findings.jsonl'), 'utf8'),
    readReviewScore(path.join(source.folder, 'score.json'), true)]);
  assertReadableFindings(findingText);
  const latest = new Map();
  for (const line of findingText.split(/\r?\n/u)) {
    const row = parseFinding(line);
    if (row) latest.set(row.req_id, row);
  }
  const overrides = decisions && typeof decisions === 'object' && !Array.isArray(decisions) ? decisions : {};
  const rows = [];
  for (const row of latest.values()) {
    const decision = Object.hasOwn(overrides, row.req_id) ? overrides[row.req_id] : null;
    if (decision?.accepted === false) continue;
    const edit = decision?.accepted === true ? decision : null;
    const editedEvidence = businessText(edit?.evidence);
    const evidence = editedEvidence || businessText(row.evidence);
    const marked = evidence.match(/(?:风险|问题|结论)\s*[：:]\s*([^。！？!?]+)/u)?.[1];
    const summary = businessText(row.summary) || brief(marked || evidence.split(/[。！？!?]/u)[0], 65) || '请查阅证据页核对。';
    rows.push({
      id: row.req_id,
      severity: row.severity,
      title: brief(businessText(edit?.title), 220) || businessText(row.title) || '条款核验',
      status: row.status,
      summary,
      method: businessText(row.verify_method),
      next: businessText(row.next_action),
      evidence: editedEvidence || brief(evidence, 220),
      pages: [...(row.rfp_refs?.map(ref => ref.label) ?? pageLabels(row.rfp_pages, '招标')),
        ...(row.bid_refs?.map(ref => ref.label) ?? pageLabels(row.bid_pages, '投标'))],
    });
  }
  rows.sort((a, b) => priority[a.status] - priority[b.status] || Number(star(b)) - Number(star(a)));
  const risks = rows.filter(row => row.status !== 'pass')
    .sort((a, b) => Number(star(b)) - Number(star(a)) || priority[a.status] - priority[b.status]);
  return {
    bid: source.bid, tenders: source.tenders ?? (source.tender ? [source.tender] : []), rows, risks, actions: actionGroups(risks), date,
    ...(score ? { score } : {}),
    counts: [rows.length, rows.filter(row => tone(row.status) === 'risk').length,
      rows.filter(row => tone(row.status) === 'pending').length, rows.filter(row => tone(row.status) === 'pass').length],
  };
}

const dateLabel = date => new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(date);
const fileLabel = file => file ? path.win32.basename(file.name) +
  (file.pageCount !== undefined ? '（' + file.pageCount + ' 页）' : '（' + file.blockCount + ' 块）') : '未提供';
const tenderLabel = report => report.tenders.map(fileLabel).join('、') || '未提供';
const badge = row => `<span class="badge ${tone(row.status)}">${labels[row.status]}</span>`;
const references = row => row.pages.length ? row.pages.map(escapeHtml).join('<br>') : '—';
const name = row => escapeHtml(row.title);
function scoreHtml(score) {
  if (!score) return '';
  return '<section><h2>模拟评分汇总</h2><p><strong>预计总分 / 满分　' + escapeHtml(scoreTotal(score)) + '</strong></p>' +
    '<p>' + escapeHtml(score.disclaimer) + '</p>' +
    (score.disqualifiers.length ? '<div class="card risk score-risk"><strong>废标 / 否决风险提醒</strong><ul>' +
      score.disqualifiers.map(risk => '<li>' + escapeHtml(risk) + '</li>').join('') + '</ul></div>' : '') +
    '<p class="score-summary">' + escapeHtml(score.summary) + '</p>' +
    (score.items.length ? '<table class="clauses"><colgroup>' + [12, 19, 8, 11, 27, 23].map(width =>
      '<col style="width:' + width + '%">').join('') + '</colgroup><thead><tr>' +
      scoreColumns.map(label => '<th scope="col">' + label + '</th>').join('') + '</tr></thead><tbody>' +
      score.items.map(item => '<tr>' + scoreCells(item).map(value => '<td>' + escapeHtml(value) + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>' : '') + '</section>';
}

function reportHtml(report) {
  const metadata = [
    ['投标文件', fileLabel(report.bid)], ['招标 / 答疑依据', tenderLabel(report)],
    ['审阅时间（导出时）', dateLabel(report.date)], ['已核验条款总数', report.rows.length + ' 条'],
  ];
  const kpis = [['已审条款总数', 'total'], ['★ 废标 / 不符合', 'risk'], ['待人工复核', 'pending'], ['核验通过', 'pass']];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title><style>
@page { size: A4 portrait; margin: 16mm;
  @bottom-left { content: "标书合规审阅报告"; color: #475569; font: 8pt "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
  @bottom-right { content: "第 " counter(page) " / " counter(pages) " 页"; color: #475569; font: 8pt "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; }
}
* { box-sizing: border-box; }
body { margin: 0; color: #172033; font: 10pt/1.6 "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif; overflow-wrap: anywhere; }
header { border-top: 4px solid #2563eb; padding-top: 10pt; break-inside: avoid; }
h1, h2, h3, p { margin: 0; }
h1 { font-size: 23pt; line-height: 1.3; margin-bottom: 10pt; }
h2 { color: #172033; font-size: 13pt; margin: 14pt 0 6pt; break-after: avoid; }
.actions h3 { color: #1e40af; font-size: 10pt; margin-top: 6pt; break-after: avoid; }
.actions p { break-inside: avoid; padding: 2pt 0; border-bottom: 1px solid #e2e8f0; }
.meta { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 9pt; margin-bottom: 9pt; }
.meta td { width: 50%; border: 1px solid #dbe3ef; padding: 5pt 7pt; vertical-align: top; }
.meta span { display: block; color: #475569; font-size: 8.5pt; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5pt; break-inside: avoid; }
.kpi { border: 1px solid #e2e8f0; border-radius: 5pt; padding: 5pt 7pt; background: #f8fafc; }
.kpi strong { display: block; font-size: 20pt; line-height: 1.25; font-variant-numeric: tabular-nums; }
.kpi span { color: #334155; font-size: 8.5pt; }
.risk { --ink: #b91c1c; --tint: #fef2f2; }
.pending { --ink: #92400e; --tint: #fffbeb; }
.pass { --ink: #166534; --tint: #f0fdf4; }
.kpi strong { color: var(--ink, #1e40af); }
.card { break-inside: avoid; border: 1px solid #e2e8f0; border-left: 3px solid var(--ink); border-radius: 5pt; margin: 0 0 6pt; padding: 6pt 8pt; }
.card h3 { display: flex; gap: 5pt; align-items: baseline; font-size: 10pt; margin-bottom: 2pt; }
.card h3 .badge { margin-left: auto; }
.card .summary { color: var(--ink); font-size: 11pt; font-weight: 700; }
.card .next { background: var(--tint); margin-top: 3pt; padding: 2pt 5pt; border-radius: 3pt; }
.card .proof { margin-top: 3pt; color: #334155; }
.card .pages { color: #1e40af; margin-top: 3pt; font-size: 9pt; }
.badge { display: inline-block; white-space: nowrap; font-size: 8.3pt; font-weight: 700; padding: 0 3pt; border-radius: 3pt; color: var(--ink); background: var(--tint); }
.clauses { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 9pt; }
.clauses thead { display: table-header-group; }
.clauses tr { break-inside: avoid; }
.clauses th, .clauses td { border: 1px solid #dbe3ef; padding: 4pt; text-align: left; vertical-align: top; }
.clauses th { background: #f1f5f9; font-weight: 700; }
.clauses tbody tr:nth-child(even) { background: #f8fafc; }
.score-risk { margin-top: 5pt; color: var(--ink); background: var(--tint); }
.score-risk ul { margin: 2pt 0; padding-left: 15pt; }
.score-summary { margin: 5pt 0; }
</style></head><body><main>
<header><h1>${title}</h1><table class="meta"><tbody>${[0, 2].map(index =>
    '<tr>' + metadata.slice(index, index + 2).map(([label, value]) =>
      `<td><span>${escapeHtml(label)}</span>${escapeHtml(value)}</td>`).join('') + '</tr>').join('')}</tbody></table></header>
<div class="kpis">${kpis.map(([label, style], i) => `<div class="kpi ${style}"><strong>${report.counts[i]}</strong><span>${label}</span></div>`).join('')}</div>
${scoreHtml(report.score)}
<section class="actions"><h2>行动清单</h2>${report.actions.map(group =>
    '<h3>' + group.heading + '</h3>' + group.items.map(item => '<p>' + escapeHtml(item) + '</p>').join('')).join('')}</section>
<section><h2>一、重点风险与待人工复核明细</h2>
${report.risks.length ? report.risks.map(row => `<article class="card ${tone(row.status)}">
<h3><span>${star(row) ? '★ ' : ''}${escapeHtml(row.id)}　${name(row)}</span>${badge(row)}</h3>
<p class="summary">${escapeHtml(row.summary)}</p>
${row.next ? `<p class="next"><strong>人工核查建议　</strong>${escapeHtml(row.next)}</p>` : ''}
${row.pages.length ? `<p class="pages">${row.pages.map(escapeHtml).join('　')}</p>` : ''}
${row.method ? `<p class="proof"><strong>核验方式　</strong>${escapeHtml(row.method)}</p>` : ''}
${row.evidence && row.evidence !== row.summary ? `<p class="proof"><strong>查证依据　</strong>${escapeHtml(row.evidence)}</p>` : ''}
</article>`).join('') : '<p>已核验条款中未发现不符合或待复核项。</p>'}</section>
<section><h2>二、全量条款审阅总表</h2><table class="clauses">
<colgroup><col style="width:13%"><col style="width:8%"><col style="width:22%"><col style="width:15%"><col style="width:26%"><col style="width:16%"></colgroup>
<thead><tr><th>编号</th><th>级别</th><th>审阅条款</th><th>结论</th><th>核心发现</th><th>证据页码</th></tr></thead>
<tbody>${report.rows.map(row => `<tr><td>${escapeHtml(row.id)}</td><td>${star(row) ? '★' : '普通'}</td>
<td>${name(row)}</td><td>${badge(row)}</td><td>${escapeHtml(row.summary)}
${row.status === 'pass' && row.evidence && row.evidence !== row.summary ? '<br><small>依据：' + escapeHtml(row.evidence) + '</small>' : ''}
${row.method ? '<br><small>核验：' + escapeHtml(row.method) + '</small>' : ''}</td><td>${references(row)}</td></tr>`).join('')}</tbody>
</table></section></main></body></html>`;
}

async function printPdf(report) {
  const { BrowserWindow } = require('electron');
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await window.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(reportHtml(report)).toString('base64'));
    return await window.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true, printBackground: true,
      generateTaggedPDF: true, generateDocumentOutline: true });
  } finally {
    window.destroy();
  }
}

async function exportReviewReport(source, parent, format = 'pdf', decisions) {
  const { app, dialog } = require('electron');
  if (!['pdf', 'docx'].includes(format)) return { success: false, message: '请选择 PDF 或 Word 格式。' };
  const report = await loadReport(source, new Date(), decisions);
  if (!report.rows.length && !report.score) return { success: false, message: '当前任务尚无可导出的核验结论。' };
  const basename = path.win32.basename(source.bid.name, path.win32.extname(source.bid.name)).slice(0, 72).replace(/[<>:"/\\|?*]/gu, '_');
  const options = { title: '导出审核报告', defaultPath: path.join(app.getPath('documents'), basename + '_' + title + '.' + format),
    filters: [{ name: format === 'pdf' ? 'PDF 报告' : 'Word 文档', extensions: [format] }] };
  const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return { success: false, canceled: true };
  const filePath = result.filePath.toLowerCase().endsWith('.' + format) ? result.filePath : result.filePath + '.' + format;
  const target = await fs.stat(filePath, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (target) {
    for (const original of source.originalPaths ?? []) {
      const stat = await fs.stat(original, { bigint: true });
      if (target.dev === stat.dev && target.ino === stat.ino) return { success: false, message: '报告不能覆盖审核原件，请另选保存位置。' };
    }
  }
  const text = (text, level) => ({ text, level });
  const buffer = format === 'pdf' ? await printPdf(report) :
    await require('./review/reportDocx.cjs').buildReviewDocx({ title,
      details: [fileLabel(report.bid), tenderLabel(report), dateLabel(report.date)], score: report.score },
    [text('行动清单', 1),
      ...report.actions.flatMap(group => [text(group.heading, 2), ...group.items.map(item => text(item))]),
      ...report.rows.flatMap(row => [text(row.id + '　' + row.title, 1),
        text(labels[row.status] + '　' + row.summary),
        text([row.next, row.pages.join('、'), row.method && '核验方式：' + row.method, row.evidence].filter(Boolean).join('　'))])]);
  const temporary = path.join(path.dirname(filePath), '.kunlun-report-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, buffer, { flag: 'wx' });
    await fs.rename(temporary, filePath);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
  return { success: true, fileName: path.basename(filePath) };
}

module.exports = { exportReviewReport, loadReport, reportHtml, printPdf };
