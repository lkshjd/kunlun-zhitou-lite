const { app, BrowserWindow, ipcMain, nativeTheme, shell, protocol, net, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openBidderProfile } = require('./services/bidderProfileOpener.cjs');

// 免登录版：认证 / 账号 / 权限体系已整体移除，启动直接进入主窗口。

// 早期日志：appendFileSync 不依赖 app，所以可以写到 userData
function earlyLog(msg) {
  try {
    const ud = process.env.APPDATA + '/yibiao-client';
    fs.mkdirSync(ud, { recursive: true });
    fs.appendFileSync(path.join(ud, 'startup.log'), `[${new Date().toISOString()}] ${msg}\n`);
  } catch { /* 忽略 */ }
}
earlyLog('--- main.cjs 加载 ---');
earlyLog(`process.env.APPDATA = ${process.env.APPDATA}`);

// ══════════════════════════════════════════════════════════════════════════
// 【还原工程新增 · 非原始代码】
// 打包后 process.resourcesPath = <安装目录>/resources，其下是 review-codex /
// review-harness / ocr-v6 / ocr-models / review-search 五个运行时目录。
// 开发模式下该值是 electron 自身的 dist/resources，业务服务会找不到这些目录。
// 因此 --dev（或显式设置 KUNLUN_DEV_RESOURCES）时把它重定向到工程内 resources/。
// ══════════════════════════════════════════════════════════════════════════
if (!app.isPackaged && (process.argv.includes('--dev') || process.env.KUNLUN_DEV_RESOURCES)) {
  const devResources = process.env.KUNLUN_DEV_RESOURCES || path.join(__dirname, '..', 'resources');
  try {
    Object.defineProperty(process, 'resourcesPath', { value: devResources, configurable: true });
    earlyLog(`[dev] resourcesPath → ${devResources}`);
  } catch (err) {
    earlyLog(`[dev] resourcesPath 重定向失败: ${err.message}`);
  }
}


// V8 引擎优化 - 启动阶段直接生效
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512 --expose-gc');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows', 'true');
app.commandLine.appendSwitch('disable-renderer-backgrounding', 'true');
app.commandLine.appendSwitch('disable-background-timer-throttling', 'true');
app.commandLine.appendSwitch('enable-features', 'SkiaGraphite');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const rendererUrl = process.env.ELECTRON_RENDERER_URL;
const iconPath = path.join(__dirname, '../assets/icon.ico');
const packagedIndexUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).toString();

// DOM polyfill 延迟安装 - 仅在需要解析PDF时才加载
let _polyfilled = false;
function ensureDomPolyfills() {
  if (_polyfilled) return;
  _polyfilled = true;
  const { installDomPolyfills } = require('./domPolyfills.cjs');
  installDomPolyfills();
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'yibiao-asset',
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

function registerAssetProtocol() {
  const { getBusinessBidUploadsDir, getGeneratedImagesDir, getImportedImagesDir } = require('./utils/paths.cjs');
  protocol.handle('yibiao-asset', (request) => {
    try {
      const url = new URL(request.url);
      const assetRoots = {
        'generated-images': getGeneratedImagesDir(app),
        'imported-images': getImportedImagesDir(app),
        'business-bid-uploads': getBusinessBidUploadsDir(app),
      };
      const rootDir = assetRoots[url.hostname];
      if (!rootDir) {
        return new Response('Not found', { status: 404 });
      }

      const relativePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (!relativePath) {
        return new Response('Not found', { status: 404 });
      }

      const baseDir = path.resolve(rootDir);
      const filePath = path.resolve(baseDir, relativePath);
      if (filePath !== baseDir && !filePath.startsWith(`${baseDir}${path.sep}`)) {
        return new Response('Forbidden', { status: 403 });
      }

      if (!fs.existsSync(filePath)) {
        return new Response('Not found', { status: 404 });
      }

      return net.fetch(pathToFileURL(filePath).toString());
    } catch {
      return new Response('Invalid asset url', { status: 400 });
    }
  });
}

function normalizeExternalUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const candidate = /^www\./i.test(raw) ? `https://${raw}` : raw;

  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function isAllowedAppNavigation(value) {
  try {
    const url = new URL(value);
    if (rendererUrl) {
      return url.origin === new URL(rendererUrl).origin;
    }

    const indexUrl = new URL(packagedIndexUrl);
    return url.protocol === 'file:' && url.pathname === indexUrl.pathname;
  } catch {
    return false;
  }
}

async function openExternalUrl(value) {
  const externalUrl = normalizeExternalUrl(value);
  if (!externalUrl) return;
  try {
    await shell.openExternal(externalUrl);
  } catch (error) {
    const preview = externalUrl.length > 300 ? `${externalUrl.slice(0, 300)}...` : externalUrl;
    console.warn('[electron] 打开外部链接失败', { url: preview, message: error.message || String(error) });
  }
}

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 720,
    show: false,
    backgroundColor: '#f8fafd',
    title: '昆仑智投',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  if (rendererUrl) {
    mainWindow.loadURL(rendererUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isAllowedAppNavigation(url)) {
      return;
    }

    event.preventDefault();
    void openExternalUrl(url);
  });

  // 页面加载完成后显示窗口（避免白屏）
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  return mainWindow;
}

function setupApplicationMenu() {
  // 菜单栏本身是隐藏的，这里只为了注册快捷键并保留编辑类默认快捷键
  const template = [
    {
      label: '编辑',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: '投标人资料',
      submenu: [
        {
          label: '填写投标人资料',
          accelerator: 'CommandOrControl+Shift+B',
          click: () => { openBidderProfile(null, '快捷键打开'); },
        },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } catch {
    // 菜单注册失败不阻断启动
  }
}


// =================== 启动流程（免登录版） ===================
// 认证 / 账号 / 权限体系已整体移除：
//   1. 不再弹 setup.html / login.html，启动直接打开主窗口
//   2. 业务 IPC 由 ipcGuard 直通，不再校验会话与功能权限
//   3. 不再有用户管理窗口、账号栏、权限菜单过滤

const NO_LOGIN_NOTE = '当前版本已移除登录与账号功能';

// 兼容仍持有旧 preload 桥接的调用方：一律返回成功或空数据，
// 避免出现 "No handler registered" 打断主流程。
function registerNoLoginIpc() {
  const ok = () => ({ success: true, note: NO_LOGIN_NOTE });
  ipcMain.handle('auth:setup-admin', ok);
  ipcMain.handle('auth:login', ok);
  ipcMain.handle('auth:logout', ok);
  ipcMain.handle('auth:get-current-user', () => null);
  ipcMain.handle('user:list', () => []);
  ipcMain.handle('user:create', ok);
  ipcMain.handle('user:update-permissions', ok);
  ipcMain.handle('user:change-password', ok);
  ipcMain.handle('user:delete', ok);
  ipcMain.handle('user:set-disabled', ok);
  ipcMain.handle('user:feature-matrix', () => ({ features: [], roles: [] }));
  ipcMain.handle('user:open-manager', () => ({ success: false, message: NO_LOGIN_NOTE }));
}

function showMainUI(slog) {
  // 菜单（Ctrl+Shift+B 等快捷键）启动后即可用
  setupApplicationMenu();

  const mainWindow = createMainWindow();
  if (slog) slog(`主窗口已创建 webContents id=${mainWindow.webContents.id}`);

  // 窗口加载完成后异步注册业务 IPC 和更新服务
  mainWindow.webContents.once('did-finish-load', () => {
    setImmediate(() => {
      const { registerIpcHandlers } = require('./ipc/index.cjs');
      const { setupAutoUpdate, checkAndDownloadUpdate, triggerUpdateDownload, quitAndInstall } = require('./services/updateService.cjs');

      registerIpcHandlers({
        app,
        mainWindow,
        checkAndDownloadUpdate: (opts) => { ensureDomPolyfills(); return checkAndDownloadUpdate(opts); },
        triggerUpdateDownload: (opts) => { ensureDomPolyfills(); return triggerUpdateDownload(opts); },
        quitAndInstall,
      });

      setupAutoUpdate({ app, mainWindow });
    });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      showMainUI();
    }
  });

  return mainWindow;
}

app.whenReady().then(async () => {
  earlyLog('app.whenReady 触发');
  nativeTheme.themeSource = 'light';
  registerAssetProtocol();
  earlyLog('registerAssetProtocol 完成');
  // 免登录版：注册认证通道的兼容空实现（不再创建用户管理窗口）
  try {
    registerNoLoginIpc();
    earlyLog('registerNoLoginIpc 完成');
  } catch (e) {
    earlyLog(`registerNoLoginIpc 失败：${e.message}\n${e.stack}`);
    throw e;
  }

  // 启动诊断日志（写到 userData/startup.log），方便排查弹窗失败原因
  const startupLogPath = path.join(app.getPath('userData'), 'startup.log');
  const slog = (msg) => {
    try { fs.appendFileSync(startupLogPath, `[${new Date().toISOString()}] ${msg}\n`); } catch { /* 忽略 */ }
  };
  slog(`--- main.cjs whenReady ---`);
  slog(`userData = ${app.getPath('userData')}`);

  try {
    slog('免登录版：直接打开主窗口');
    showMainUI(slog);
    slog('showMainUI done');
  } catch (e) {
    slog(`启动流程异常：${e.message}\n${e.stack}`);
    throw e;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
