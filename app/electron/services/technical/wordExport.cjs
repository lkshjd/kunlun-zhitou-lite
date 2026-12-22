const path = require('node:path');
const { runPython } = require('../business/pythonBridge.cjs');
const { normalizeStyle, paperSizes } = require('../export/styleStore.cjs');
const { headingNumbering, headingReference } = require('../export/technicalStyle.cjs');
const { Document, Packer, Paragraph, TableOfContents } = require('docx');

function heading({ title, level }) {
  if (typeof title !== 'string' || !title.trim() || /[\x00-\x1f]/u.test(title)) throw new Error('请填写单行章节标题。');
  if (!Number.isInteger(level) || level < 1 || level > 6) throw new Error('章节层级应为 1 至 6。');
  return { title: title.trim(), level };
}

// Only a source of M2 numbering and TOC definitions, never a chapter or volume.
async function reference(style, chapters) {
  const numbering = headingNumbering(style);
  if (!numbering && !style.toc) return undefined;
  const children = [];
  if (style.toc) {
    const cachedEntries = chapters.filter(c => c.level <= style.tocDepth).map(({ title, level }) => ({ title, level }));
    children.push(new TableOfContents('目录', { hyperlink: true, headingStyleRange: `1-${style.tocDepth}`, cachedEntries }));
  }
  if (numbering) children.push(new Paragraph({ numbering: { reference: headingReference, level: 0 } }));
  const doc = new Document({ numbering: numbering ? { config: [numbering] } : undefined, sections: [{ children }] });
  return (await Packer.toBuffer(doc)).toString('base64');
}

async function render(payload, preset) {
  if (preset != null) {
    const style = normalizeStyle(preset);
    payload.style = style;
    payload.paper = paperSizes[style.page.paper];
    if (payload.chapters) {
      if (style.strictBlind) style.toc = false;
      payload.reference = await reference(style, payload.chapters);
    }
  }
  const result = await runPython(path.join(__dirname, 'wordExport.py'), payload);
  if (!result?.buffer) throw new Error('未生成章节 Word 文件。');
  return Buffer.from(result.buffer, 'base64');
}

async function createChapter({ title, level, text, stylePreset }) {
  if (typeof text !== 'string') throw new Error('章节正文应为文本。');
  return render({ chapter: { ...heading({ title, level }), text } }, stylePreset ?? {});
}

async function styleChapter(buffer, stylePreset) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('缺少待排版的章节 Word 原件。');
  if (stylePreset == null) return buffer;
  return render({ restyle: buffer.toString('base64') }, stylePreset);
}

async function exportChapters(chapters, stylePreset) {
  if (!Array.isArray(chapters) || !chapters.length) throw new Error('请至少选择一个章节。');
  return render({ chapters: chapters.map(item => {
    if (!Buffer.isBuffer(item.buffer) || !item.buffer.length) throw new Error('缺少章节 Word 原件。');
    return { ...heading(item), buffer: item.buffer.toString('base64') };
  }) }, stylePreset);
}

module.exports = { createChapter, styleChapter, exportChapters };
