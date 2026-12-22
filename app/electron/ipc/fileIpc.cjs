const { registerGuarded } = require('./ipcGuard.cjs');

function importProgress(event, id) {
  return typeof id === 'string' && id.length <= 80 ? state => {
    if (!event.sender.isDestroyed()) event.sender.send('file:bid-import-progress', id, state);
  } : undefined;
}

function registerFileIpc(provider) {
  const searches = new Map();
  const audits = new Map();
  const previews = new Map();
  registerGuarded('file:run-review-agent', async (event, id, payload) => {
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,80}$/iu.test(id) || !payload || typeof payload !== 'object') {
      throw new Error('审核请求无效。');
    }
    const sender = event.sender;
    const senderId = sender.id;
    if (audits.has(senderId)) throw new Error('已有标书审核正在运行。');
    const controller = new AbortController();
    const stop = () => controller.abort();
    const steerer = require('../services/codex/codexRunner.cjs').createCodexSteerer();
    audits.set(senderId, { id, sender, controller, stop, steerer });
    sender.once('destroyed', stop);
    try {
      const { runReviewAgentJob } = require('../services/reviewAgentService.cjs');
      return await runReviewAgentJob({
        config: provider.configStore.load(), app: provider.app, fileService: provider.fileService,
        steerer,
        tenderIds: payload.tenderIds, tenderId: payload.tenderId, bidId: payload.bidId, query: payload.query, reqId: payload.reqId,
        scoreSession: payload.scoreSession, decisions: payload.decisions, signal: controller.signal,
        progress: state => { if (!sender.isDestroyed()) sender.send('file:review-agent-progress', id, state); },
      });
    } finally {
      steerer.close();
      audits.delete(senderId);
      sender.removeListener('destroyed', stop);
    }
  });
  registerGuarded('file:stop-review-agent', (event, id) => {
    const current = audits.get(event.sender.id);
    if (current?.id === id) current.stop();
  });
  registerGuarded('file:steer-review-agent', ({ sender }, id, message) => {
    const task = audits.get(sender.id);
    if (!task || task.sender !== sender || task.id !== id || task.controller.signal.aborted) return false;
    return task.steerer.steer(message);
  });
  registerGuarded('file:preview-review-evidence', (_event, token) => {
    const { previewReviewEvidence } = require('../services/reviewAgentService.cjs');
    return previewReviewEvidence(token);
  });
  registerGuarded('file:preview-review-document', async (event, reviewId, role, page) => {
    const isWord = typeof page === 'string' && /^(?:block:[1-9]\d*|img:img_\d+\.[a-z0-9]+)$/u.test(page);
    if (typeof reviewId !== 'string' || !['tender', 'bid'].includes(role) || (!isWord && (!Number.isSafeInteger(page) || page < 1))) {
      throw new Error('预览页码或文件无效。');
    }
    if (isWord) {
      const { previewReviewDocument } = require('../services/reviewAgentService.cjs');
      return previewReviewDocument({ app: provider.app, fileService: provider.fileService, reviewId, role, page, signal: new AbortController().signal });
    }
    const sender = event.sender;
    const senderId = sender.id;
    previews.get(senderId)?.abort();
    const controller = new AbortController();
    const stop = () => controller.abort();
    previews.set(senderId, controller);
    sender.once('destroyed', stop);
    try {
      const { previewReviewDocument } = require('../services/reviewAgentService.cjs');
      return await previewReviewDocument({ fileService: provider.fileService, reviewId, role, page, signal: controller.signal });
    } finally {
      if (previews.get(senderId) === controller) previews.delete(senderId);
      sender.removeListener('destroyed', stop);
    }
  });
  registerGuarded('file:open-review-document', async (_event, reviewId, role) => {
    const document = await provider.fileService.getReviewAgentDocument(reviewId, role);
    const error = await require('electron').shell.openPath(document.filePath);
    if (error) throw new Error(error);
  });
  registerGuarded('file:import-document', (event, id, role, useAgent, multiple, droppedPaths) =>
    provider.fileService.importDocument(importProgress(event, id), role, useAgent, multiple, droppedPaths));
  registerGuarded('file:retry-review-pdf-page', (event, reviewId, page, progressId) =>
    provider.fileService.retryReviewPdfPage(reviewId, page, importProgress(event, progressId)));
  registerGuarded('file:rank-review-pages', async (event, id, pages, queries) => {
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,80}$/iu.test(id)) throw new Error('无效的检索请求');
    const sender = event.sender;
    const senderId = sender.id;
    if (searches.has(senderId)) throw new Error('已有标书检索在运行');
    const { rankReviewPages } = require('../services/reviewSearchService.cjs');
    const controller = new AbortController();
    const stop = () => controller.abort();
    const current = { id, stop };
    searches.set(senderId, current);
    sender.once('destroyed', stop);
    try {
      return await rankReviewPages(pages, queries, controller.signal);
    } finally {
      if (searches.get(senderId) === current) searches.delete(senderId);
      sender.removeListener('destroyed', stop);
    }
  });
  registerGuarded('file:cancel-rank-review-pages', (event, id) => {
    const current = searches.get(event.sender.id);
    if (current?.id === id) {
      searches.delete(event.sender.id);
      current.stop();
    }
  });
}

module.exports = {
  registerFileIpc,
};
