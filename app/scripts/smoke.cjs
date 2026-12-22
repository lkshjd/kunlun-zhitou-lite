#!/usr/bin/env node
/**
 * 主进程冒烟测试（需要在 Electron 里跑，不开窗口）
 *
 *   npx electron scripts/smoke.cjs
 *   npm run smoke
 *
 * 检查项：
 *   1. Electron / Node 版本
 *   2. 全部 electron/**.cjs 模块可被 require（除入口 main.cjs）
 *   3. IPC 通道能真正注册（数量、通道名）
 *   4. resourcesPath 重定向后，五个运行时目录存在
 *   5. 关键服务单体可实例化
 */
const electronModule = require('electron');
const { app, ipcMain } = electronModule;
const fs = require('node:fs');
const path = require('node:path');

// 环境里若存在 ELECTRON_RUN_AS_NODE=1，electron.exe 会退化成纯 Node，
// require('electron') 拿不到主进程 API。这里先拦截并给出可执行的修复提示。
if (!app || typeof app.whenReady !== 'function') {
  console.error(
    [
      '无法取得 Electron 主进程 API。',
      `  ELECTRON_RUN_AS_NODE = ${process.env.ELECTRON_RUN_AS_NODE || '(未设置)'}`,
      '  若为 1，请先清除该环境变量再运行：',
      '    PowerShell:  $env:ELECTRON_RUN_AS_NODE=$null; npm run smoke',
      '    CMD:         set ELECTRON_RUN_AS_NODE= & npm run smoke',
      '    Git Bash:    unset ELECTRON_RUN_AS_NODE; npm run smoke',
    ].join('\n'),
  );
  process.exit(3);
}

const ROOT = path.join(__dirname, '..');
const ELEC = path.join(ROOT, 'electron');
const RES = path.join(ROOT, 'resources');

const { ipc: baseline } = require('../tests/refactor-contracts.snapshot.json');
const lines = [];
let failures = 0;
const pass = (t, d = '') => lines.push(`  ✓ ${t}${d ? ' — ' + d : ''}`);
const fail = (t, d = '') => { failures++; lines.push(`  ✗ ${t}${d ? ' — ' + d : ''}`); };

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(cjs|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

(async () => {
  const profileDir = process.env.KUNLUN_SMOKE_PROFILE || path.join(ROOT, '.cache', 'smoke-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  app.setPath('appData', profileDir);
  app.setPath('userData', profileDir);

  // ---------- 1. 版本 ----------
  lines.push('[1] 运行时版本');
  lines.push(`  electron ${process.versions.electron} · node ${process.versions.node} · chrome ${process.versions.chrome}`);
  if (process.versions.electron) pass('运行在 Electron 中'); else fail('不在 Electron 中');

  // ---------- 2. 模块可加载 ----------
  lines.push('\n[2] 主进程模块加载');
  const files = walk(ELEC);
  let loaded = 0;
  const bad = [];
  const skipped = [];
  for (const f of files) {
    const base = path.basename(f);
    // main.cjs 是入口（会自己建窗口）；preload.cjs 只能在渲染进程的 preload
    // 上下文里执行（依赖 contextBridge），主进程 require 必然失败。
    if (base === 'main.cjs' || base === 'preload.cjs') {
      skipped.push(base);
      continue;
    }
    try {
      require(f);
      loaded++;
    } catch (err) {
      bad.push([path.relative(ROOT, f), err.message]);
    }
  }
  if (bad.length === 0) pass(`${loaded} 个模块全部加载成功`, `跳过 ${skipped.join(' / ')}`);
  else {
    fail(`${bad.length} 个模块加载失败`);
    for (const [f, m] of bad) lines.push(`      ${f}: ${m}`);
  }

  // ---------- 3. resourcesPath ----------
  lines.push('\n[3] 运行时资源目录');
  const dirs = ['review-codex', 'review-harness', 'ocr-v6', 'ocr-models', 'review-search'];
  for (const d of dirs) {
    const p = path.join(RES, d);
    fs.existsSync(p) ? pass(`${d}`) : fail(`${d} 缺失`, p);
  }
  const codexBin = path.join(RES, 'review-codex', 'bin', 'codex.exe');
  fs.existsSync(codexBin) ? pass('codex.exe 存在') : fail('codex.exe 缺失', codexBin);

  // ---------- 4. IPC 注册 ----------
  lines.push('\n[4] IPC 通道注册');
  try {
    const { registerIpcHandlers } = require(path.join(ELEC, 'ipc', 'index.cjs'));
    const fakeWindow = { webContents: { send() {}, once() {}, isDestroyed: () => false } };
    const stub = async () => ({ ok: true });
    registerIpcHandlers({
      app,
      mainWindow: fakeWindow,
      checkAndDownloadUpdate: stub,
      triggerUpdateDownload: stub,
      quitAndInstall() {},
    });

    await app.whenReady();
    // ipcMain 的 handler 表是私有的，Electron 各版本都叫 _invokeHandlers
    const map = ipcMain._invokeHandlers || ipcMain._handlers;
    const count = map && typeof map.size === 'number' ? map.size : -1;
    if (count > 0) {
      const expected = baseline.handlers.filter(channel => !baseline.bootHandlers.includes(channel));
      const actual = [...map.keys()].filter(channel => /^(?:[a-z][a-z-]*:)/u.test(channel));
      const missing = expected.filter(channel => !actual.includes(channel));
      const unexpected = actual.filter(channel => !expected.includes(channel));
      const listeners = baseline.listeners.filter(channel => ipcMain.listenerCount(channel) === 0);
      if (!missing.length && !unexpected.length && !listeners.length) {
        pass('IPC 与基线一致', `${actual.length} 个 invoke 和 ${baseline.listeners.length} 个单向监听；main.cjs 另注册 ${baseline.bootHandlers.length} 个 invoke`);
      } else {
        fail('IPC 与基线不一致', JSON.stringify({ missing, unexpected, listeners }));
      }
    } else {
      fail('未取到 handler 表', 'Electron 内部字段可能改名，需手工核对');
    }
  } catch (err) {
    fail('registerIpcHandlers 执行失败', err.message);
    lines.push(`      ${err.stack?.split('\n').slice(1, 4).join('\n      ')}`);
  }

  // ---------- 5. 关键服务可实例化 ----------
  lines.push('\n[5] 关键服务实例化');
  const probes = [
    ['configStore', () => require(path.join(ELEC, 'services', 'configStore.cjs')).createConfigStore(app)],
    ['projectStore', () => require(path.join(ELEC, 'services', 'projectStore.cjs')).createProjectStore(app)],
    ['registryStore', () => require(path.join(ELEC, 'services', 'registryStore.cjs')).createRegistryStore(app)],
    ['paths', () => require(path.join(ELEC, 'utils', 'paths.cjs')).getWorkspaceDir(app)],
  ];
  for (const [name, fn] of probes) {
    try {
      const r = fn();
      pass(name, typeof r === 'string' ? r : '');
    } catch (err) {
      fail(name, err.message);
    }
  }

  // ---------- 汇总 ----------
  console.log(lines.join('\n'));
  console.log(`\n${failures === 0 ? '冒烟通过' : `冒烟失败：${failures} 项`}\n`);
  // Let ready handlers finish and run the normal service shutdown hooks on success.
  setImmediate(() => failures ? app.exit(1) : app.quit());
})().catch((err) => {
  console.error(lines.join('\n'));
  console.error('\n未捕获异常：', err);
  app.exit(2);
});
