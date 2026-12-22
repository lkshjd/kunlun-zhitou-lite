// ipcGuard.cjs — IPC 权限守卫（免登录版）
//
// 认证与功能权限体系已整体移除：registerGuarded 现在等价于 ipcMain.handle，
// 不再校验 session，也不再按 channelToFeature 反查功能权限。
// 保留同名导出，是为了让已有的 ipc/*.cjs 无需改动即可继续工作。

const { ipcMain } = require('electron');

function getSessionIdFromEvent(_event) {
  return null;
}

function resolveSessionId(_event, _auth) {
  return null;
}

/**
 * 注册一个 IPC 通道（免登录版不做任何鉴权）。
 * @param {string} channel
 * @param {(event, ...args) => any} handler
 */
function registerGuarded(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => handler(event, ...args));
}

module.exports = { registerGuarded, getSessionIdFromEvent, resolveSessionId };
