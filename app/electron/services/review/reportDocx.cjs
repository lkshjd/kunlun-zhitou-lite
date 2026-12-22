const { Document, Paragraph, TextRun, HeadingLevel, Packer, Table, TableRow, TableCell, WidthType } = require('docx');
const { scoreColumns, scoreCells, scoreTotal } = require('./score.cjs');

function scoreSection(score) {
  const children = [new Paragraph({ text: '模拟评分汇总', heading: HeadingLevel.HEADING_1, keepNext: true }),
    new Paragraph({ children: [new TextRun({ text: '预计总分 / 满分　' + scoreTotal(score), bold: true })], keepNext: true }),
    new Paragraph({ text: score.disclaimer })];
  if (score.disqualifiers.length) {
    const warning = text => new TextRun({ text, color: 'A32619', bold: true });
    children.push(new Paragraph({ children: [warning('废标 / 否决风险提醒')], keepNext: true }),
      ...score.disqualifiers.map(risk => new Paragraph({ children: [warning(risk)] })));
  }
  children.push(new Paragraph({ text: score.summary }));
  if (score.items.length) {
    const columnWidths = [1050, 1700, 700, 950, 2600, 2306];
    const row = (cells, tableHeader = false) => new TableRow({ tableHeader,
      children: cells.map((value, index) => new TableCell({ width: { size: columnWidths[index], type: WidthType.DXA },
        children: [new Paragraph({ spacing: { before: 45, after: 45, line: 255 },
          children: [new TextRun({ text: String(value), size: 18, bold: tableHeader })] })] })) });
    children.push(new Table({ columnWidths, rows: [row(scoreColumns, true), ...score.items.map(item => row(scoreCells(item)))] }));
  }
  return children;
}

async function buildReviewDocx(report, rows) {
  const run = (text, style) => new TextRun({ ...style, text });
  const children = [new Paragraph({ heading: HeadingLevel.TITLE, keepNext: true,
    children: [run(report.title, { bold: true, size: 38, color: '1F2F43' })], spacing: { after: 200 } })];
  for (const detail of report.details) children.push(new Paragraph({ children: [run(detail, { size: 20, color: '4F6073' })],
    spacing: { after: 100, line: 280 } }));
  if (report.score) children.push(...scoreSection(report.score));
  for (const row of rows) {
    children.push(new Paragraph({
      ...(row.level ? { heading: row.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, keepNext: true } : {}),
      children: [run(row.text)],
    }));
  }
  return Packer.toBuffer(new Document({ title: report.title,
    styles: { default: { document: {
      run: { font: { ascii: 'Calibri', eastAsia: '宋体', hAnsi: 'Calibri', cs: 'Calibri' }, size: 22 },
      paragraph: { spacing: { line: 340, after: 130 } },
    } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 },
      margin: { top: 1100, right: 1300, bottom: 1100, left: 1300 } } }, children }],
  }));
}

module.exports = { buildReviewDocx };
