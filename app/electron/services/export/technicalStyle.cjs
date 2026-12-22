const { Footer, Header, ImportedXmlComponent, LevelFormat, PageNumber, Paragraph, TextRun } = require('docx');
const { mm, paperSizes } = require('./styleStore.cjs');

const headingReference = 'personal-headings';
function runStyle(style) {
  return { font: style.font, size: style.size * 2, bold: style.bold, color: '000000' };
}
function paragraphStyle(style, body) {
  return { alignment: style.align, spacing: { before: Math.round(style.before * 20), after: Math.round(style.after * 20),
    line: Math.round(body.line * 240) }, indent: { firstLine: Math.round((style.indent || 0) * style.size * 20) } };
}
function headingNumbering(style) {
  if (!['chinese', 'decimal'].includes(style?.numbering)) return undefined;
  const chinese = style.numbering === 'chinese';
  return { reference: headingReference, levels: style.headings.map((row, level) => ({
    level, start: 1, alignment: 'left', suffix: 'space',
    format: chinese && level < 2 ? LevelFormat.CHINESE_COUNTING : LevelFormat.DECIMAL,
    text: chinese ? ['第%1章', '第%2节', '%3、', '（%4）', '%5.', '（%6）'][level]
      : Array.from({ length: level + 1 }, (_, i) => `%${i + 1}`).join('.'),
    style: { run: runStyle(row), paragraph: { indent: { left: 0, hanging: 0 } } },
  })) };
}
function documentStyles(style) {
  const { body, headings } = style;
  const builtins = { document: { run: runStyle(body), paragraph: paragraphStyle(body, body) } };
  headings.forEach((row, i) => {
    builtins[`heading${i + 1}`] = { run: runStyle(row), paragraph: { ...paragraphStyle(row, body), keepNext: true, outlineLevel: i } };
  });
  return { default: builtins };
}
function pageOptions(page) {
  const [width, height] = paperSizes[page.paper];
  const margin = {};
  for (const side of ['top', 'bottom', 'left', 'right', 'header', 'footer']) margin[side] = mm(page[side]);
  return { size: { width: mm(width), height: mm(height), orientation: page.landscape ? 'landscape' : 'portrait' }, margin };
}
function watermark(text) {
  const pict = new ImportedXmlComponent('w:pict');
  const type = new ImportedXmlComponent('v:shapetype', {
    'xmlns:v': 'urn:schemas-microsoft-com:vml', 'xmlns:o': 'urn:schemas-microsoft-com:office:office',
    id: '_x0000_t136', coordsize: '21600,21600', 'o:spt': '136', path: 'm0,0l21600,0m0,21600l21600,21600e',
  });
  type.push(new ImportedXmlComponent('v:path', { textpathok: 't' }));
  type.push(new ImportedXmlComponent('v:textpath', { on: 't', fitshape: 't' }));
  pict.push(type);
  const shape = new ImportedXmlComponent('v:shape', {
    'xmlns:v': 'urn:schemas-microsoft-com:vml', id: 'PowerPlusWaterMarkObject1', type: '#_x0000_t136',
    fillcolor: '#d9d9d9', stroked: 'f', style: 'position:absolute;width:350pt;height:72pt;rotation:315;z-index:-251654144;' +
      'mso-position-horizontal:center;mso-position-horizontal-relative:page;mso-position-vertical:center;mso-position-vertical-relative:page',
  });
  shape.push(new ImportedXmlComponent('v:fill', { opacity: '0.42' }));
  shape.push(new ImportedXmlComponent('v:path', { textpathok: 't' }));
  shape.push(new ImportedXmlComponent('v:textpath', { on: 't', fitshape: 't', string: text, style: 'font-family:宋体;font-size:1pt' }));
  pict.push(shape);
  return new TextRun({ children: [pict] });
}
function runningContent(style) {
  const header = [];
  const footer = [];
  const run = text => new TextRun({ text, font: style.body.font, size: 20 });
  if (!style.blind) {
    if (style.header) header.push(run(style.header));
    if (style.watermark) header.push(watermark(style.watermark));
    if (style.footer) footer.push(run(style.footer));
  }
  if (style.pageNumber !== 'none') {
    const fields = [PageNumber.CURRENT];
    if (style.pageNumber === 'pageTotal') fields.push(' / ', PageNumber.TOTAL_PAGES);
    if (footer.length) footer.push(run('　'));
    footer.push(new TextRun({ children: fields, size: 20 }));
  }
  const line = (children, alignment) => new Paragraph({ children, alignment, indent: { firstLine: 0 }, spacing: { before: 0, after: 0, line: 240 } });
  return {
    headers: header.length ? { default: new Header({ children: [line(header, 'center')] }) } : undefined,
    footers: footer.length ? { default: new Footer({ children: [line(footer, style.pageAlign)] }) } : undefined,
  };
}
module.exports = { runStyle, paragraphStyle, pageOptions, runningContent, documentStyles, headingReference, headingNumbering };
