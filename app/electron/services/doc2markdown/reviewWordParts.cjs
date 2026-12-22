const { createHash } = require('node:crypto');
const path = require('node:path').posix;
const AdmZip = require('adm-zip');
const cheerio = require('cheerio');

const imageFormats = new Map([
  ['.bmp', 'image/bmp'], ['.gif', 'image/gif'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp'],
]);

const localName = element => String(element.tagName || '').split(':').pop();

function readPart(zip, name) {
  const data = zip.readAsText(name);
  return data ? cheerio.load(data, { xml: true }) : null;
}

function partLinks(zip, part) {
  const relations = path.join(path.dirname(part), '_rels', path.basename(part) + '.rels');
  const $ = readPart(zip, relations);
  return new Map($ ? $('Relationship').toArray().map(element => {
    const relation = $(element);
    const target = relation.attr('Target') || '';
    return [relation.attr('Id'), {
      type: relation.attr('Type')?.split('/').pop(), external: relation.attr('TargetMode') === 'External',
      path: target.startsWith('/') ? path.normalize(target.slice(1)) : path.normalize(path.join(path.dirname(part), target)),
    }];
  }) : []);
}

async function appendReviewWordParts(inputPath, imageResolver, includedImages) {
  const zip = new AdmZip(inputPath);
  const documentPart = 'word/document.xml';
  const documentLinks = partLinks(zip, documentPart);
  const source = readPart(zip, documentPart);
  if (!source) return '\n\n【待核验：Word 正文部件无法读取】';

  const parts = [{ name: documentPart, label: 'Word 正文' }];
  for (const element of source('*').toArray()) {
    if (!['headerReference', 'footerReference'].includes(localName(element))) continue;
    const link = documentLinks.get(source(element).attr('r:id'));
    if (!link || link.external || !link.path.startsWith('word/')) continue;
    if (parts.some(part => part.name === link.path)) continue;
    parts.push({ name: link.path, label: 'Word ' + (link.type === 'header' ? '页眉' : '页脚') + ' ' + path.basename(link.path, '.xml') });
  }

  const output = [];
  for (const part of parts) {
    const $ = readPart(zip, part.name);
    if (!$) {
      output.push('【待核验：' + part.label + '无法读取】');
      continue;
    }
    const elements = $('*').toArray();
    const lines = part.name === documentPart ? [] : elements.filter(element => localName(element) === 'p').map(element =>
      $(element).find('*').filter((_, child) => localName(child) === 't').toArray().map(child => $(child).text()).join('')
    ).filter(Boolean);
    const relations = partLinks(zip, part.name);
    const seen = new Set();
    let imageNumber = 0;
    for (const element of elements) {
      if (!['blip', 'imagedata'].includes(localName(element))) continue;
      const node = $(element);
      const id = node.attr('r:embed') || node.attr('r:id') || node.attr('r:link');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      imageNumber += 1;
      const label = part.label + ' 图片 ' + imageNumber;
      const relation = relations.get(id);
      const format = relation && imageFormats.get(path.extname(relation.path).toLowerCase());
      const buffer = relation && !relation.external && relation.path.startsWith('word/') && zip.readFile(relation.path);
      if (!buffer || !format || !imageResolver) {
        lines.push('【待核验：' + label + '未能读取或格式不支持】');
        continue;
      }
      const hash = createHash('sha256').update(buffer).digest('hex');
      if (part.name === documentPart && includedImages.has(hash)) continue;
      const src = await imageResolver({ buffer, mime: format, sourceName: path.basename(relation.path) });
      lines.push(src ? '![' + label + '](' + src + ')' : '【待核验：' + label + '无法保存】');
    }
    if (lines.length) output.push('## ' + part.label + '\n\n' + lines.join('\n\n'));
  }
  return output.length ? '\n\n' + output.join('\n\n') : '';
}

module.exports = { appendReviewWordParts };
