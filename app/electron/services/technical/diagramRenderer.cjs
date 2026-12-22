const http = require('node:http');
const { addAbortListener } = require('node:events');

const maxBody = 512 * 1024;
const maxHeight = 3200;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const widthOK = width => Number.isInteger(width) && width >= 320 && width <= 1600;

function pngSize(png) {
  if (!Buffer.isBuffer(png) || png.length < 24 || !png.subarray(0, 8).equals(pngSignature) ||
      png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('转图未返回有效 PNG');
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (!width || !height || width > 4800 || height > 9600) throw new Error('PNG 尺寸异常');
  return { width, height };
}

const csp = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const measure = String.raw`(async () => {
  await document.fonts.ready;
  await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
  const body = document.body;
  const rect = body.getBoundingClientRect();
  const tail = Number.parseFloat(getComputedStyle(body).marginBottom) || 0;
  const root = document.documentElement;
  const overflowY = root.scrollHeight > innerHeight ? root.scrollHeight : 0;
  return { height: Math.ceil(Math.max(rect.bottom + tail, rect.top + body.scrollHeight, overflowY, 1)),
    width: Math.max(root.scrollWidth, Math.ceil(rect.left + body.scrollWidth)) };
})()`;

let isolatedSession;
const allowedDocuments = new Map();

async function untilAbort(promise, signal) {
  signal.throwIfAborted();
  let listener;
  const aborted = new Promise((_, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); });
  try { return await Promise.race([promise, aborted]); }
  finally { listener[Symbol.dispose](); }
}

async function renderHtmlDiagramToPng(html, { width = 1100, scale = 2, timeoutMs = 15000, signal: caller } = {}) {
  if (typeof html !== 'string' || !html.trim() || Buffer.byteLength(html) > maxBody || !widthOK(width) ||
      !Number.isInteger(scale) || scale < 1 || scale > 3) throw new Error('图稿或渲染尺寸无效');
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
  signal.throwIfAborted();
  const { app, BrowserWindow, session } = require('electron');
  await untilAbort(app.whenReady(), signal);
  if (!isolatedSession) {
    isolatedSession = session.fromPartition('kunlun-diagram-render', { cache: false });
    isolatedSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(
      details.resourceType === 'mainFrame' && allowedDocuments.get(details.webContentsId) === details.url ||
      details.resourceType === 'image' && details.url.startsWith('data:image/')) }));
    isolatedSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolatedSession.setPermissionCheckHandler(() => false);
    isolatedSession.on('will-download', event => event.preventDefault());
  }
  // The policy is parsed before any model-authored markup, including in the measurement fallback.
  const document = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
    '<style>html,body{background:#fff}html{overflow:hidden}</style>' + html;
  const url = 'data:text/html;charset=utf-8;base64,' + Buffer.from(document).toString('base64');
  let win;
  let contentsId;
  const destroy = () => {
    if (contentsId !== undefined) allowedDocuments.delete(contentsId);
    if (win && !win.isDestroyed()) win.destroy();
  };
  async function open(javascript) {
    signal.throwIfAborted();
    win = new BrowserWindow({ show:false, width, height:800, useContentSize:true, backgroundColor:'#ffffff',
      webPreferences:{ session:isolatedSession, sandbox:true, contextIsolation:true, nodeIntegration:false,
        javascript, offscreen:{deviceScaleFactor:scale}, backgroundThrottling:false } });
    const contents = win.webContents;
    contentsId = contents.id;
    allowedDocuments.set(contentsId, url);
    contents.setWindowOpenHandler(() => ({ action:'deny' }));
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
      contents.on(name, event => event.preventDefault());
    }
    await untilAbort(win.loadURL(url), signal);
    return contents;
  }

  try {
    let contents = await open(false);
    const readBounds = active => active.executeJavaScriptInIsolatedWorld(1001, [{code:measure}]);
    // Some builds do not execute isolated-world evaluation with JS disabled. The
    // fallback allows our constant measurement only; CSP still blocks page scripts.
    const measurement = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    let bounds = await untilAbort(readBounds(contents), measurement).catch(() => null);
    if (!bounds) {
      destroy();
      contents = await open(true);
      bounds = await untilAbort(readBounds(contents), signal);
    }
    if (!bounds || !Number.isInteger(bounds.height) || bounds.height < 1 || bounds.height > maxHeight) {
      throw new Error('图稿高度超限或无法测量，请拆分成多张图（每张最多 3200 px）');
    }
    if (bounds.width > width) throw new Error('图稿超出画布宽度，请调整标签、边距或 SVG viewBox');
    const expected = {width:width * scale, height:bounds.height * scale};
    function exact(image) {
      if (!image || image.isEmpty()) return undefined;
      const png = image.toPNG({scaleFactor:scale});
      const size = pngSize(png);
      return size.width === expected.width && size.height === expected.height ? png : undefined;
    }
    // Paint supplies a physical-pixel frame if capturePage returns a 1x representation.
    // Require a fresh frame of the new viewport; never upscale a low-resolution screenshot.
    const painted = Promise.withResolvers();
    const onPaint = (_event, _dirty, image) => {
      try { const png = exact(image); if (png) painted.resolve(png); } catch { /* wait for the next frame */ }
    };
    contents.on('paint', onPaint);
    try {
      win.setContentSize(width, bounds.height);
      contents.invalidate();
      const captured = contents.capturePage({x:0,y:0,width,height:bounds.height}, {stayHidden:true})
        .then(image => exact(image) ?? painted.promise, () => painted.promise);
      return await untilAbort(Promise.race([captured, painted.promise]), signal);
    } finally { contents.removeListener('paint', onPaint); }
  } catch (error) {
    caller?.throwIfAborted();
    if (timeout.aborted) throw new Error('工程图渲染超时，请简化图稿再试');
    throw error;
  } finally { destroy(); }
}

async function withDiagramBridge(fn, { render = renderHtmlDiagramToPng, signal } = {}) {
  signal?.throwIfAborted();
  const closed = new AbortController();
  let busy = false;
  const server = http.createServer(async (req,res) => {
    const send = (status, body) => {
      if (res.destroyed) return;
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    const fail = (status,error) => send(status,{ok:false,error});
    const routeOK = req.method === 'POST' && req.url === '/render-diagram' && !req.headers.origin &&
      req.headers.host === '127.0.0.1:' + server.address()?.port;
    if (!routeOK) { fail(403,'仅允许本地工程图转图请求'); req.resume(); return; }
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') { fail(415,'请求须为 JSON'); req.resume(); return; }
    if (busy) { fail(429,'已有工程图正在渲染，请稍后重试'); req.resume(); return; }
    busy = true;
    const disconnected = new AbortController();
    const disconnect = () => disconnected.abort();
    res.once('close', disconnect);
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        size += chunk.length;
        if (size > maxBody) { fail(413,'HTML 图稿太大'); req.resume(); return; }
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { fail(400,'图稿请求 JSON 无效'); return; }
      const width = body?.width ?? 1100;
      if (!widthOK(width) || typeof body?.html !== 'string' || !body.html.trim()) { fail(400,'图稿或画布宽度无效'); return; }
      const stop = AbortSignal.any([closed.signal, disconnected.signal, ...(signal ? [signal] : [])]);
      const png = await render(body.html,{width,scale:2,signal:stop});
      stop.throwIfAborted();
      send(200,{ok:true,pngBase64:png.toString('base64'),...pngSize(png)});
    } catch (error) { fail(422, String(error.message || '工程图渲染失败').slice(0, 300)); }
    finally { busy = false; res.removeListener('close', disconnect); }
  });
  try {
    await new Promise((resolve,reject) => {
      server.once('error', reject);
      server.listen(0,'127.0.0.1',() => { server.removeListener('error',reject); resolve(); });
    });
    signal?.throwIfAborted();
    return await fn({diagramBridgeUrl:'http://127.0.0.1:' + server.address().port});
  } finally {
    closed.abort();
    if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
}

module.exports = { renderHtmlDiagramToPng, withDiagramBridge };
