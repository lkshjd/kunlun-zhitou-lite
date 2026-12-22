const path = require('node:path');
const { normalizeStyle } = require('./styleStore.cjs');

// Assembled business volumes retain their source sections, tables, and paragraph styles.
async function applyTemplateStyle(buffer, preset, signal) {
  if (preset == null) return buffer;
  const style = normalizeStyle(preset);
  if (!style.blind && !style.header && !style.footer && !style.watermark && style.pageNumber === 'none') return buffer;
  const { runPython } = require('../business/pythonBridge.cjs');
  const result = await runPython(path.join(__dirname, 'templateStyle.py'), {
    buffer: buffer.toString('base64'),
    style: { blind: style.blind, header: style.blind ? '' : style.header, footer: style.blind ? '' : style.footer,
      watermark: style.blind ? '' : style.watermark, pageNumber: style.pageNumber, pageAlign: style.pageAlign },
  }, signal);
  if (!result?.buffer || typeof result.buffer !== 'string') throw new Error('商务标样式处理失败，未返回 Word 文件。');
  return Buffer.from(result.buffer, 'base64');
}

module.exports = { applyTemplateStyle };
