const fs = require('node:fs');
const path = require('node:path');
const { shell, app: defaultApp } = require('electron');
const { registerGuarded } = require('./ipcGuard.cjs');

// 敏感字段判定：api_key / apiKey / token / secret / password / credential ...
const SENSITIVE_KEY_RE = /(api[_-]?key|^key$|token|secret|pass[_-]?word|passwd|credential)/i;

/**
 * 递归复制并清空敏感字段的值（保留键，避免渲染层读到 undefined 而崩）。
 * 非管理员读取配置时使用。
 */
function redactSecrets(value, depth = 0) {
  if (depth > 10 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));

  const out = {};
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      // 保留类型，字符串统一置空字符串
      out[key] = typeof value[key] === 'string' ? '' : value[key];
    } else {
      out[key] = redactSecrets(value[key], depth + 1);
    }
  }
  return out;
}

/**
 * 非管理员保存配置时，把「空掉的敏感字段」还原成磁盘上的原值。
 *
 * 背景：非管理员读到的是脱敏配置（api_key=''），若把整份表单原样存回去，
 * 会把管理员已配好的 Key 抹掉。这里做一次保护性回填。
 * 只有管理员才有「清空某个 Key」的能力。
 */
function preserveSecrets(incoming, existing, depth = 0) {
  if (depth > 10 || incoming === null || typeof incoming !== 'object') return incoming;
  if (Array.isArray(incoming)) return incoming;

  const out = { ...incoming };
  for (const key of Object.keys(out)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      const next = out[key];
      const prev = existing ? existing[key] : undefined;
      const isEmpty = next === '' || next === undefined || next === null;
      if (isEmpty && typeof prev === 'string' && prev) {
        out[key] = prev; // 回填原值
      }
    } else if (
      existing &&
      out[key] !== null &&
      typeof out[key] === 'object' &&
      !Array.isArray(out[key]) &&
      existing[key] !== null &&
      typeof existing[key] === 'object' &&
      !Array.isArray(existing[key])
    ) {
      out[key] = preserveSecrets(out[key], existing[key], depth + 1);
    }
  }
  return out;
}

function registerConfigIpc(provider) {
  const getApp = () => provider.app || defaultApp;

  // config:load —— 免登录版不再按角色脱敏，返回完整配置（含 API Key 明文）。
  registerGuarded('config:load', () => provider.configStore.load());

  // config:save —— 免登录版不再做保护性回填，按界面输入原样保存。
  registerGuarded('config:save', (_event, config) => provider.configStore.save(config));

  registerGuarded('config:list-models', (_event, config) => require('../services/ai/listModels.cjs').listModels(config ?? provider.configStore.load()));

  registerGuarded('config:open-config-folder', async () => {
    const configFolder = path.dirname(provider.configStore.getConfigFilePath());
    fs.mkdirSync(configFolder, { recursive: true });
    const errorMessage = await shell.openPath(configFolder);

    if (errorMessage) {
      throw new Error(`打开配置文件夹失败：${errorMessage}`);
    }

    return { success: true, path: configFolder };
  });
}

module.exports = {
  registerConfigIpc,
  // 暴露给测试
  _internal: { redactSecrets, preserveSecrets, SENSITIVE_KEY_RE },
};
