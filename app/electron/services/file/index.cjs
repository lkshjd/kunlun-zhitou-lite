const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { dialog } = require('electron');
const { buildLocalReviewPdfResult, collectLocalReviewPdf, readLocalReviewDocument, reviewImportOptions } = require('./reviewRegistry.cjs');
const { formatImportError, parseDocumentWithConfig } = require('./localConverter.cjs');
const { duplicateCheckSupportedExtensions, getSelectableExtensions, parserLabels, resolveFileParser } = require('./formatDetector.cjs');

async function createLocalFileSelection(filePath) {
  const stats = await fs.stat(filePath);
  const extension = path.extname(filePath).toLowerCase();
  return {
    id: crypto.createHash('sha1').update(filePath).digest('hex'),
    file_name: path.basename(filePath),
    file_path: filePath,
    extension,
    size: stats.size,
    modified_at: stats.mtime.toISOString(),
  };
}

function createFileService({ app, configStore } = {}) {
  const reviews = new Map();
  let importQueue = Promise.resolve();
  let queuedImports = 0;

  async function fileStamp(file) {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error('请选择文件。');
    return [stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  }

  async function importLocal(filePath, config, options, keepSession) {
    const extension = path.extname(filePath).toLowerCase();
    const isPdf = extension === '.pdf';
    const stamp = keepSession && (isPdf || options.agentRole) ? await fileStamp(filePath) : '';
    if (options.agentRole) {
      if (!isPdf && extension !== '.docx') throw new Error('请选择 PDF 或 DOCX 原件。');
      options.report({ stage: 'reading' });
      const { withReviewPdf } = require('../pdfToImages.cjs');
      const count = isPdf ? await withReviewPdf(filePath, pdf => pdf.numPages) : undefined;
      if (stamp !== await fileStamp(filePath)) throw new Error('原件已更新，请重新导入。');
      const id = remember({ filePath, stamp, role: options.agentRole, pageCount: count });
      return { file_path: filePath, file_name: path.basename(filePath), success: true, review_id: id, review_agent: true,
        review_coverage: [], message: '已选择原件。开始审核后读取材料。' };
    }
    const { extracted, ...result } = await readLocalReviewDocument(filePath, app, config, options);
    if (!stamp || !result.success || !extracted || stamp !== await fileStamp(filePath)) return result;
    const id = remember({ filePath, stamp, extracted, text: result.file_content });
    return { ...result, review_id: id, review_agent: false };
  }

  function remember(document) {
    const id = crypto.randomUUID();
    reviews.set(id, document);
    if (!document.role) {
      const local = [...reviews].filter(([, entry]) => !entry.role);
      if (local.length > 8) reviews.delete(local[0][0]);
    }
    return id;
  }

  return {
    async getReviewAgentDocument(id, role) {
      const doc = typeof id === 'string' && reviews.get(id);
      if (!doc || doc.role !== role) throw new Error('审核原件已失效，请重新选择对应文件。');
      if (await fileStamp(doc.filePath) !== doc.stamp) throw new Error('审核原件已更新，请重新选择文件。');
      return doc;
    },
    async retryReviewPdfPage(id, page, report = () => {}) {
      const selected = typeof id === 'string' && reviews.get(id);
      if (!selected || !Number.isSafeInteger(page) || selected.extracted?.records.get(page)?.state !== 'pending') {
        return { success: false, message: '此页不在可重试列表，请重新导入原件。' };
      }
      if (selected.retrying) return { success: false, message: '正在重试，请稍候。' };
      selected.retrying = true;
      try {
        if (await fileStamp(selected.filePath) !== selected.stamp) {
          reviews.delete(id);
          return { success: false, message: '原件已更新，请重新导入。' };
        }
        const previous = selected.extracted.records.get(page);
        const retry = await collectLocalReviewPdf(selected.filePath, { report, onlyPage: page });
        if (await fileStamp(selected.filePath) !== selected.stamp) {
          reviews.delete(id);
          return { success: false, message: '原件已更新，请重新导入。' };
        }
        const refreshed = retry.records.get(page);
        if (!refreshed.evidence.length && previous.evidence.length) {
          return { success: false, message: '第 ' + page + ' 页复识未读出文字，已保留上次证据，请核验原件。' };
        }
        selected.extracted.records.set(page, { ...refreshed, body: previous.body || refreshed.body });
        return { ...buildLocalReviewPdfResult(selected.filePath, selected.extracted), review_id: id };
      } catch (error) {
        return { success: false, message: formatImportError(error, selected.filePath) };
      } finally {
        selected.retrying = false;
      }
    },

    async importDocument(onProgress, role, useAgent, multiple, droppedPaths) {
      const report = state=>{try{onProgress?.(state);}catch{}};
      const options = reviewImportOptions(app, report);
      if (useAgent === true && ['bid', 'tender'].includes(role)) options.agentRole = role;
      const label = role === 'tender' ? '招标/答疑文件' : role === 'bid' ? '投标文件' : '标书文件';
      const config = { ...(configStore ? configStore.load() : {}), file_parser:{provider:'local'} };
      const provider = config.file_parser?.provider || 'local';
      const supportedExtensions = options.agentRole ? new Set(['.pdf', '.docx']) : getSelectableExtensions(provider);
      if (droppedPaths !== undefined) {
        if (!options.agentRole || !Array.isArray(droppedPaths) || !droppedPaths.length ||
            droppedPaths.some(file => typeof file !== 'string' || !path.isAbsolute(file))) {
          return { success: false, message: '请拖入本地 PDF 或 DOCX 文件。' };
        }
        if (role === 'bid' && droppedPaths.length !== 1) {
          return { success: false, message: '投标文件每次只能添加一份，多份材料请拖到招标/答疑区。' };
        }
      } else {
        report({ stage: 'selecting' });
      }
      const result = droppedPaths ? { filePaths: droppedPaths } : await dialog.showOpenDialog({
        title: `选择${label}`,
        properties: options.agentRole === 'tender' && multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: options.agentRole ? [{ name: 'PDF / DOCX 原件', extensions: ['pdf', 'docx'] }] : [
          { name: label, extensions: [...supportedExtensions].map((item) => item.slice(1)) },
          { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, message: '已取消选择' };
      }

      if (options.agentRole === 'tender' && multiple) {
        const paths = [...new Set(result.filePaths)];
        if (paths.some(file => !supportedExtensions.has(path.extname(file).toLowerCase()))) {
          return { success: false, message: '请选择 PDF 或 DOCX 原件。' };
        }
        const documents = await Promise.all(paths.map(file => importLocal(file, config, options, true)));
        return { success: true, documents };
      }

      const filePath = result.filePaths[0];
      const name = path.basename(filePath);
      const ext = path.extname(filePath).toLowerCase();

      if (!supportedExtensions.has(ext)) {
        return { success: false, message: options.agentRole ? '请选择 PDF 或 DOCX 原件。' : '本地解析不支持该文件格式' };
      }
      if (queuedImports++) report({ stage: 'queued', name });
      const job = importQueue.then(async () => {
        report({ stage: 'accepted', name });
        try {
          return await importLocal(filePath, config, options, true);
        } catch (error) {
          return { success: false, message: formatImportError(error, filePath), file_name: name, file_path: filePath };
        } finally {
          queuedImports -= 1;
        }
      });
      importQueue = job.catch(() => {});
      return job;
    },

    async importRejectionCheckDocument(role = 'tender') {
      const documentRole = role === 'bid' ? 'bid' : 'tender';
      const documentLabel = documentRole === 'bid' ? '投标文件' : '招标文件';
      const config = configStore ? configStore.load() : { file_parser: { provider: 'local' } };
      const provider = config.file_parser?.provider || 'local';
      const supportedExtensions = getSelectableExtensions(provider);
      const result = await dialog.showOpenDialog({
        title: `选择${documentLabel}`,
        properties: ['openFile'],
        filters: [
          { name: parserLabels[provider] || documentLabel, extensions: [...supportedExtensions].map((item) => item.slice(1)) },
          { name: '所有文件', extensions: ['*'] },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, message: '已取消选择' };
      }

      const filePath = result.filePaths[0];
      const ext = path.extname(filePath).toLowerCase();
      const parser = resolveFileParser(config, filePath);

      if (!supportedExtensions.has(ext)) {
        return { success: false, message: `当前${parserLabels[provider] || '解析方式'}不支持该文件格式` };
      }

      let fileContent = '';
      try {
        if (parser.provider === 'local') {
          return await importLocal(filePath, config, reviewImportOptions(app, () => {}), false);
        }
        fileContent = (await parseDocumentWithConfig(app, filePath, config, { assetScope: `rejection-check-${documentRole}`, preserveImages: false })).trim();
      } catch (error) {
        return {
          success: false,
          message: formatImportError(error, filePath),
          file_name: path.basename(filePath),
          parser_provider: parser.provider,
          parser_label: parserLabels[parser.provider] || '本地解析',
        };
      }

      if (!fileContent) {
        return { success: false, message: '未提取到有效 Markdown 内容，请检查文件内容' };
      }

      return {
        success: true,
        message: parser.fallbackToLocal ? '文件解析完成，当前格式已自动使用本地解析' : '文件解析完成',
        file_content: fileContent,
        file_name: path.basename(filePath),
        parser_provider: parser.provider,
        parser_label: parserLabels[parser.provider] || '本地解析',
      };
    },

    async selectDuplicateCheckFiles(options = {}) {
      const multiple = options?.multiple !== false;
      const result = await dialog.showOpenDialog({
        title: multiple ? '选择投标文件' : '选择招标文件',
        properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [
          { name: '标书文档', extensions: [...duplicateCheckSupportedExtensions].map((item) => item.slice(1)) },
          { name: '所有文件', extensions: ['*'] },
        ],
      });

      if (result.canceled || result.filePaths.length === 0) {
        return { success: false, message: '已取消选择', files: [] };
      }

      const supportedPaths = result.filePaths.filter((filePath) => duplicateCheckSupportedExtensions.has(path.extname(filePath).toLowerCase()));
      if (!supportedPaths.length) {
        return { success: false, message: '未选择支持的文件类型', files: [] };
      }

      const files = await Promise.all(supportedPaths.map(createLocalFileSelection));
      return {
        success: true,
        message: `已选择 ${files.length} 个文件`,
        files,
      };
    },
  };
}

module.exports = {
  createFileService,
  parseDocumentWithConfig,
  resolveFileParser,
};
