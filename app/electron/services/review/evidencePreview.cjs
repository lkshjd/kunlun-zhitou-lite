const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const evidenceFiles = new Map();
function registerEvidence(workspace, relative) {
  const token = randomUUID();
  if (evidenceFiles.size >= 2048) evidenceFiles.delete(evidenceFiles.keys().next().value);
  evidenceFiles.set(token, { workspace, relative });
  return token;
}

async function previewReviewEvidence(token) {
  const evidence = evidenceFiles.get(token);
  if (!evidence) throw new Error('证据图已失效。');
  const { workspace, relative } = evidence;
  const root = path.join(await fs.realpath(workspace), 'review', 'evidence');
  const file = await fs.realpath(path.join(workspace, relative));
  if (path.relative(root, file) !== path.basename(file)) throw new Error('证据图不可用。');
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 24 * 1024 * 1024) throw new Error('证据图不可用。');
  const mime = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp' }[path.extname(file).toLowerCase()];
  if (!mime) throw new Error('证据图格式不受支持。');
  return { kind: 'image', data: 'data:image/' + mime + ';base64,' + (await fs.readFile(file)).toString('base64') };
}

async function previewReviewDocument({ app, fileService, reviewId, role, page, signal }) {
  const document = await fileService.getReviewAgentDocument(reviewId, role);
  signal.throwIfAborted();
  const name = path.basename(document.filePath);
  if (/\.pdf$/iu.test(name)) {
    const { withReviewPdf, renderAgentPdfPage } = require('../pdfToImages.cjs');
    return withReviewPdf(document.filePath, async pdf => {
      if (page > pdf.numPages) throw new Error('当前页码超出原件范围。');
      const bytes = await renderAgentPdfPage(pdf, page);
      signal.throwIfAborted();
      return { kind: 'image', name, page, total: pdf.numPages, data: 'data:image/jpeg;base64,' + bytes.toString('base64') };
    });
  }
  if (/\.docx$/iu.test(name) && typeof page === 'string') {
    const { fingerprint } = require('./workspaceStore.cjs');
    const { prepareWordPreview, previewWord } = require('./documentWorkspace.cjs');
    return previewWord(await prepareWordPreview(document, await fingerprint(document.filePath, signal), app), page);
  }
  throw new Error('无法定位所选文档的证据。');
}

module.exports = { registerEvidence, previewReviewEvidence, previewReviewDocument };
