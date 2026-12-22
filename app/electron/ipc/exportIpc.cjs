const { BrowserWindow } = require('electron');
const { registerGuarded } = require('./ipcGuard.cjs');

function registerExportIpc(provider) {
  registerGuarded('export:review-report', async (event, payload) => {
    try {
      const { exportReviewReport } = require('../services/reviewReportExport.cjs');
      const { resolveReviewReportSource } = require('../services/reviewAgentService.cjs');
      const source = await resolveReviewReportSource(provider.app, provider.fileService, payload?.bidId, payload?.tenderId, payload?.tenderIds);
      return await exportReviewReport(source, BrowserWindow.fromWebContents(event.sender), payload?.format, payload?.decisions);
    } catch (error) {
      return { success: false, message: error.code === 'ENOENT' ? '当前任务尚无可导出的核验结论。' : '无法导出审核报告，请检查原件和核验结果。' };
    }
  });
}

module.exports = {
  registerExportIpc,
};
