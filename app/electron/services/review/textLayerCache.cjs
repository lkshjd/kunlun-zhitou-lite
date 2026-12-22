const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const hash = buffer => createHash('sha256').update(buffer).digest('hex');

async function prepareTextLayer({ workspace, side, sourceHash, toolHash, exportText }) {
  const output = path.join(workspace, 'work', side + '_text.txt');
  const metadata = output + '.cache.json';
  const matches = text => /^=== PAGE 1 ===\r?\n/u.test(text) && text.endsWith('\n\n');
  try {
    const cached = JSON.parse(await fs.readFile(metadata, 'utf8'));
    if (cached.sourceHash === sourceHash && cached.toolHash === toolHash) {
      const text = await fs.readFile(output, 'utf8');
      if (matches(text) && hash(text) === cached.outputHash) return;
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }

  const temporary = output + '.' + randomUUID() + '.tmp';
  const temporaryMetadata = temporary + '.json';
  try {
    await exportText(path.relative(workspace, temporary));
    const text = await fs.readFile(temporary, 'utf8');
    if (!matches(text)) throw new Error('无效的 PDF 文字层');
    await fs.writeFile(temporaryMetadata, JSON.stringify({ sourceHash, toolHash, outputHash: hash(text) }), { flag: 'wx' });
    await fs.rename(temporary, output);
    await fs.rename(temporaryMetadata, metadata);
  } finally {
    await Promise.all([temporary, temporaryMetadata].map(file => fs.rm(file, { force: true }).catch(() => {})));
  }
}

module.exports = { prepareTextLayer };
