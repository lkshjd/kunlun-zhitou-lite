// 投标人资料采集窗口的全局打开入口。
// 采集窗口本身由 ipc/bidderProfileIpc.cjs 创建；任务层（如解析完成后的自动提示）
// 通过这里拿到同一个 opener，避免把窗口实例到处传递。

let opener = null;

function setBidderProfileOpener(fn) {
  opener = typeof fn === 'function' ? fn : null;
}

function openBidderProfile(projectId, reason) {
  if (!opener) {
    return { success: false, error: '资料窗口尚未就绪' };
  }
  try {
    return opener(projectId || null, reason ? { reason } : {});
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

function isBidderProfileOpenerReady() {
  return Boolean(opener);
}

module.exports = { isBidderProfileOpenerReady, openBidderProfile, setBidderProfileOpener };
