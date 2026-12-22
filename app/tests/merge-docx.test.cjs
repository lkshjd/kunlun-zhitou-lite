const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const cheerio = require('cheerio');
const { Document, Header, Footer, ImageRun, Paragraph, Packer, LevelFormat, PageOrientation } = require('docx');
const { mergeDocx } = require('../electron/services/business/mergeDocx.cjs');

const fixtureDir = path.resolve(__dirname, '../../docs/11-其它材料(1)');
const main = 'word/document.xml';
const read = (zip, name = main) => cheerio.load(zip.readAsText(name), { xml: true });
const values = ($, selector, key) => $(selector).toArray().map(node => node.attribs[key]);
const contents = $ => $('w\\:body w\\:t').toArray().map(node => $(node).text());

function resolve(zip, part, id) {
  const dir = path.posix.dirname(part);
  const rels = read(zip, path.posix.join(dir, '_rels', path.posix.basename(part) + '.rels'));
  const link = rels(`Relationship[Id="${id}"]`);
  assert.equal(link.length, 1, `${part} ${id}`);
  const target = path.posix.resolve('/', dir, link.attr('Target')).slice(1);
  assert.ok(zip.getEntry(target), target);
  return target;
}

test('11 original volumes retain ordered text, nested tables, section geometry and shared chapter numbering',
  { skip: !fs.existsSync(fixtureDir) && 'local business templates not installed' }, async () => {
    const files = fs.readdirSync(fixtureDir).filter(name => /^\d{2}-.*\.docx$/u.test(name)).sort();
    assert.equal(files.length, 11);
    const inputs = files.map(name => fs.readFileSync(path.join(fixtureDir, name)));
    const originals = inputs.map(buffer => read(new AdmZip(buffer)));
    const merged = await mergeDocx(inputs);
    assert.ok(Buffer.isBuffer(merged));
    const zip = new AdmZip(merged);
    const doc = read(zip);
    assert.deepEqual(contents(doc), originals.flatMap(contents));
    assert.equal(doc('w\\:tbl').length, 23);
    assert.equal(doc('w\\:sectPr').length, 42);
    assert.equal(doc('w\\:body > w\\:sectPr').length, 1);
    assert.equal(doc('w\\:body > w\\:sectPr > w\\:type').attr('w:val'), 'continuous');
    for (const [selector, key] of [['w\\:numId', 'w:val'], ['w\\:pgSz', 'w:w'], ['w\\:pgSz', 'w:h'],
      ['w\\:pgMar', 'w:top'], ['w\\:pStyle', 'w:val']]) {
      assert.deepEqual(values(doc, selector, key), originals.flatMap($ => values($, selector, key)));
    }
    const footers = (zip, $) => values($, 'w\\:footerReference', 'r:id').map(id =>
      read(zip, resolve(zip, main, id))('w\\:t').text()).filter(Boolean);
    assert.deepEqual(footers(zip, doc), originals.flatMap(($, index) => footers(new AdmZip(inputs[index]), $)));
    for (const [index, name] of files.entries()) assert.ok(inputs[index].equals(fs.readFileSync(path.join(fixtureDir, name))));
  });

const images = [
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY/zPwPCfgQLARInmUQNGDRg1YDAZAABYbQIemZfduAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY2Rg+P+fgQLARInmUQNGDRg1YDAZAABWbwIeDZ22JwAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY2RoYPjPQAFgokTzqAGjBowaMJgMAABUXgGfen7MtAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARzQklUCAgICHwIZIgAAAAdSURBVDiNY/y/lOE/AwWAiRLNowaMGjBqwGAyAAD1kQLDp4d7jAAAAABJRU5ErkJggg==',
].map(value => Buffer.from(value, 'base64'));

function volume(index) {
  const image = data => new ImageRun({ data, type: 'png', transformation: { width: 16, height: 16 } });
  return Packer.toBuffer(new Document({
    styles: { paragraphStyles: [{ id: 'VolumeTitle', name: 'Volume Title', run: { color: index ? '0000FF' : 'FF0000' } }] },
    numbering: { config: [{ reference: 'items', levels: [{ level: 0, format: index ? LevelFormat.UPPER_ROMAN : LevelFormat.DECIMAL, text: '%1.' }] }] },
    sections: [{
      properties: { page: { size: { orientation: index ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT } } },
      headers: { default: new Header({ children: [new Paragraph('页眉' + index), new Paragraph({ children: [image(images[2 + index])] })] }) },
      footers: { default: new Footer({ children: [new Paragraph('页脚' + index)] }) },
      children: [new Paragraph({ text: '分册' + index, style: 'VolumeTitle', numbering: { reference: 'items', level: 0 } }),
        new Paragraph({ children: [image(images[index])] })],
    }],
  }));
}

test('colliding body and header image relationships, styles and list definitions retain their source', async () => {
  const inputs = await Promise.all([volume(0), volume(1)]);
  const zip = new AdmZip(await mergeDocx(inputs));
  const doc = read(zip);
  const styles = read(zip, 'word/styles.xml');
  const numbering = read(zip, 'word/numbering.xml');
  const sections = doc('w\\:sectPr').toArray();
  assert.equal(sections.length, 2);
  assert.equal(doc(sections[1]).find('w\\:pgSz').attr('w:orient'), 'landscape');
  const ids = values(doc, 'wp\\:docPr', 'id');
  assert.equal(new Set(ids).size, 2);
  for (const [i, section] of sections.entries()) {
    for (const kind of ['header', 'footer']) {
      const rid = doc(section).find(`w\\:${kind}Reference[w\\:type="default"]`).attr('r:id');
      const part = resolve(zip, main, rid);
      const story = read(zip, part);
      assert.equal(story('w\\:t').text(), (kind === 'header' ? '页眉' : '页脚') + i);
      if (kind === 'header') assert.deepEqual(zip.readFile(resolve(zip, part, story('a\\:blip').attr('r:embed'))), images[2 + i]);
    }
    const bodyImage = doc('a\\:blip').eq(i).attr('r:embed');
    assert.deepEqual(zip.readFile(resolve(zip, main, bodyImage)), images[i]);
    const paragraph = doc('w\\:p').filter((_, n) => doc(n).text() === '分册' + i);
    const style = paragraph.find('w\\:pStyle').attr('w:val');
    assert.equal(styles(`w\\:style[w\\:styleId="${style}"] w\\:color`).attr('w:val'), i ? '0000FF' : 'FF0000');
    const num = paragraph.find('w\\:numId').attr('w:val');
    const abstract = numbering(`w\\:num[w\\:numId="${num}"] w\\:abstractNumId`).attr('w:val');
    assert.equal(numbering(`w\\:abstractNum[w\\:abstractNumId="${abstract}"] w\\:numFmt`).attr('w:val'), i ? 'upperRoman' : 'decimal');
  }
});

test('a plain following volume does not inherit earlier headers or footers', async () => {
  const plain = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('无页眉页脚')] }] }));
  const zip = new AdmZip(await mergeDocx([await volume(0), plain]));
  const doc = read(zip);
  for (const kind of ['header', 'footer']) {
    const id = doc('w\\:sectPr').last().find(`w\\:${kind}Reference[w\\:type="default"]`).attr('r:id');
    assert.equal(read(zip, resolve(zip, main, id))('w\\:t').text(), '');
  }
});

test('single document passes through unchanged; absent and damaged volumes fail', async () => {
  const buffer = await volume(0);
  assert.deepEqual(await mergeDocx([buffer]), buffer);
  await assert.rejects(mergeDocx([]), /至少选择/u);
  await assert.rejects(mergeDocx([buffer, Buffer.from('not a docx')]));
});
