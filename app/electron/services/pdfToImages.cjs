/**
 * 从扫描版PDF中提取嵌入的图片
 * 使用 pdfjs-dist 的 operator list 提取每页的图片
 * 不需要 canvas 库
 */
const fs = require('node:fs/promises');
const canvas = require('@napi-rs/canvas');
for (const name of ['DOMMatrix', 'Path2D', 'ImageData']) {
  if (canvas[name]) globalThis[name] = canvas[name];
}
const { getDocument, OPS } = require('pdfjs-dist/legacy/build/pdf.mjs');

/**
 * 从PDF文件中提取所有页面中的图片，返回base64 data URL数组
 * @param {string} filePath PDF文件路径
 * @param {number} maxPages 最多提取页数（默认10页）
 * @returns {Promise<string[]>} base64 data URL 数组
 */
async function extractImagesFromPdf(filePath, maxPages = 10) {
  const buffer = await fs.readFile(filePath);
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    isEvalSupported: false,
  });

  const doc = await loadingTask.promise;
  const images = [];
  const pageCount = Math.min(doc.numPages, maxPages);

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const page = await doc.getPage(pageNum);
    try {
      const ops = await page.getOperatorList();
      const imageUrls = await extractPageImages(page, ops);
      if (imageUrls.length > 0) {
        images.push(...imageUrls);
      }
    } catch (err) {
      console.log(`[pdfToImages] Page ${pageNum} image extraction failed:`, err.message);
    } finally {
      await page.cleanup();
    }
  }

  await doc.destroy();
  return images;
}

/**
 * 从页面操作列表中提取图片
 */
async function extractPageImages(page, ops) {
  const images = [];
  const { fnArray, argsArray } = ops;

  // 收集所有图片引用名称
  const imageNames = new Set();
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    // OPS.paintImageXObject = 85, OPS.paintJpegXObject = 84
    if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
      const imgName = argsArray[i][0];
      if (typeof imgName === 'string') {
        imageNames.add(imgName);
      }
    }
    // OPS.paintInlineImage = 83
    if (fn === OPS.paintInlineImage) {
      try {
        const inlineImg = argsArray[i];
        const dataUrl = convertInlineImageToDataUrl(inlineImg);
        if (dataUrl) images.push(dataUrl);
      } catch (e) {
        console.log('[pdfToImages] inline image failed:', e.message);
      }
    }
  }

  // 从 page.objs 中获取命名的图片
  for (const imgName of imageNames) {
    try {
      const imgData = await getObjectFromPage(page, imgName);
      if (imgData) {
        const dataUrl = convertImageObjToDataUrl(imgData);
        if (dataUrl) images.push(dataUrl);
      }
    } catch (e) {
      console.log(`[pdfToImages] image "${imgName}" failed:`, e.message);
    }
  }

  return images;
}

/**
 * 从 page.objs 获取图片对象（异步）
 */
function getObjectFromPage(page, name) {
  return new Promise((resolve) => {
    try {
      const result = page.objs.get(name, (obj) => {
        resolve(obj);
      });
      // 有些版本的 pdfjs-dist 返回 undefined，需要用回调
      if (result !== undefined) {
        resolve(result);
      }
    } catch {
      resolve(null);
    }
    // 超时保护
    setTimeout(() => resolve(null), 5000);
  });
}

/**
 * 将 pdfjs 图片对象转换为 base64 data URL
 */
function convertImageObjToDataUrl(imgData) {
  if (!imgData) return null;

  // pdfjs 图片对象通常有: width, height, data (Uint8Array), kind
  // kind: 1= grayscale, 2=RGB, 3=CMYK, 4=pattern
  const width = imgData.width || imgData.w;
  const height = imgData.height || imgData.h;
  let data = imgData.data || imgData.bitmap;
  let kind = imgData.kind;

  if (!width || !height || !data) return null;

  // 转为 Uint8Array
  if (data instanceof ArrayBuffer) {
    data = new Uint8Array(data);
  } else if (!Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
    return null;
  }

  const buf = Buffer.from(data);

  // 根据kind判断格式
  // RGB (kind=2): 3 bytes per pixel
  // RGBA (kind=2 with alpha): 4 bytes per pixel
  // Grayscale (kind=1): 1 byte per pixel
  const bytesPerPixel = buf.length / (width * height);
  let mime = 'image/png';
  let pngBuf;

  try {
    if (bytesPerPixel >= 3) {
      // RGB or RGBA -> encode as PNG
      pngBuf = encodeRgbToPng(buf, width, height, Math.floor(bytesPerPixel));
    } else {
      // Grayscale -> encode as PNG
      pngBuf = encodeGrayscaleToPng(buf, width, height);
    }
    return `data:${mime};base64,${pngBuf.toString('base64')}`;
  } catch (e) {
    console.log('[pdfToImages] PNG encode failed:', e.message);
    return null;
  }
}

/**
 * 将 inline image 转换为 data URL
 */
function convertInlineImageToDataUrl(inlineArgs) {
  if (!inlineArgs || !inlineArgs[0]) return null;
  const img = inlineArgs[0];
  return convertImageObjToDataUrl(img);
}

/**
 * 简易 PNG 编码器 (RGB/RGBA)
 * 不依赖任何外部库，直接构造 PNG 二进制
 */
function encodeRgbToPng(rawBuf, width, height, channels) {
  // PNG 结构: signature + IHDR + IDAT + IEND
  const { deflateSync } = require('node:zlib');

  const isAlpha = channels === 4;
  const colorType = isAlpha ? 6 : 2; // 2=RGB, 6=RGBA
  const bytesPerPixel = isAlpha ? 4 : 3;

  // 添加 filter byte (0 = None) per row
  const rowSize = width * bytesPerPixel;
  const filteredSize = (rowSize + 1) * height;
  const filtered = Buffer.alloc(filteredSize);

  let srcIdx = 0;
  let dstIdx = 0;
  for (let y = 0; y < height; y++) {
    filtered[dstIdx++] = 0; // filter: None
    if (isAlpha) {
      // RGBA: 直接复制
      rawBuf.copy(filtered, dstIdx, srcIdx, srcIdx + rowSize);
      srcIdx += rowSize;
    } else {
      // 源可能是RGBA(4通道)，需要去掉alpha
      for (let x = 0; x < width; x++) {
        filtered[dstIdx++] = rawBuf[srcIdx++];     // R
        filtered[dstIdx++] = rawBuf[srcIdx++];     // G
        filtered[dstIdx++] = rawBuf[srcIdx++];     // B
        if (channels === 4) srcIdx++; // skip A only when present
      }
    }
  }

  const compressed = deflateSync(filtered);
  return buildPng(width, height, colorType, compressed);
}

/**
 * 简易 PNG 编码器 (Grayscale)
 */
function encodeGrayscaleToPng(rawBuf, width, height) {
  const { deflateSync } = require('node:zlib');
  const rowSize = width;
  const filtered = Buffer.alloc((rowSize + 1) * height);
  let srcIdx = 0;
  let dstIdx = 0;
  for (let y = 0; y < height; y++) {
    filtered[dstIdx++] = 0; // filter: None
    rawBuf.copy(filtered, dstIdx, srcIdx, srcIdx + rowSize);
    srcIdx += rowSize;
    dstIdx += rowSize;
  }
  const compressed = deflateSync(filtered);
  return buildPng(width, height, 0, compressed); // colorType 0 = grayscale
}

/**
 * 构建 PNG 文件
 */
function buildPng(width, height, colorType, compressedData) {
  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = colorType; // color type
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const ihdrChunk = makeChunk('IHDR', ihdr);
  const idatChunk = makeChunk('IDAT', compressedData);
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function makeChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = crc32(Buffer.concat([typeBuf, data]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc >>> 0, 0);
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

// CRC32 for PNG
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      if (c & 1) c = 0xedb88320 ^ (c >>> 1);
      else c = c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return crc ^ 0xffffffff;
}


function reviewPdfCanvasFactory(){
  return class {
    create(width,height){const surface=canvas.createCanvas(width,height);return {canvas:surface,context:surface.getContext('2d')};}
    reset(target,width,height){target.canvas.width=width;target.canvas.height=height;}
    destroy(target){target.canvas.width=0;target.canvas.height=0;target.canvas=null;target.context=null;}
  };
}
function readReviewPdfImage(page,name){
  const objects=name.startsWith('g_') ? page.commonObjs : page.objs;
  if(objects.has(name))return Promise.resolve(objects.get(name));
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>resolve(null),2500);
    try{
      objects.get(name,obj=>{clearTimeout(timeout);resolve(obj);});
    }catch(err){clearTimeout(timeout);reject(err);}
  });
}
function encodeReviewPdfImage(img){
  const {width,height,data,kind}=img || {};
  if(!width || !height || !data || width*height>20000000)return null;
  const buffer=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  if(kind===1 && buffer.length===Math.ceil(width/8)*height){
    const gray=Buffer.allocUnsafe(width*height),stride=Math.ceil(width/8);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)gray[y*width+x]=buffer[y*stride+(x>>3)] & (128>>(x%8)) ? 255:0;
    return encodeGrayscaleToPng(gray,width,height);
  }
  if(buffer.length===width*height)return encodeGrayscaleToPng(buffer,width,height);
  if(buffer.length===width*height*3 || buffer.length===width*height*4)
    return encodeRgbToPng(buffer,width,height,buffer.length/(width*height));
  return null;
}
function reviewPageText(items) {
  const groups = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const x = item.transform?.[4] || 0;
    const y = item.transform?.[5] || 0;
    const recent = groups[groups.length - 1];
    const line = recent && Math.abs(recent.y - y) <= 3 ? recent : { y, items: [] };
    if (line !== recent) groups.push(line);
    line.items.push({ x, text: item.str.trim() });
  }
  return groups.map(group => group.items.sort((a, b) => a.x - b.x).map(item => item.text).join(' ')).join('\n');
}

function hasComplexVector(operators) {
  const fills = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke];
  return operators.fnArray.some((op, index) => {
    if (op === OPS.shadingFill) return true;
    if (op !== OPS.constructPath) return false;
    const [paint, data] = operators.argsArray[index] || [];
    return fills.includes(paint) && (data?.[0]?.length || data?.length || 0) > 24;
  });
}

async function renderReviewPdfPage(page, CanvasFactory, retry) {
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min((retry ? 380 : 300) / 72, (retry ? 4500 : 3600) / Math.max(original.width, original.height),
    Math.sqrt((retry ? 15000000 : 10000000) / (original.width * original.height)));
  const viewport = page.getViewport({ scale });
  const factory = new CanvasFactory();
  const target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await page.render({ canvasContext: target.context, viewport, background: '#ffffff' }).promise;
    return target.canvas.toBuffer('image/png');
  } finally {
    factory.destroy(target);
  }
}

async function withReviewPdf(filePath, read) {
  const CanvasFactory = reviewPdfCanvasFactory();
  const nativeDir = require('node:path').dirname(require.resolve('pdfjs-dist/package.json'))
    .replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const assetUrl = name => require('node:path').join(nativeDir, name).replaceAll('\\', '/') + '/';
  const task = getDocument({ data: new Uint8Array(await fs.readFile(filePath)), isEvalSupported: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, CanvasFactory,
    cMapUrl: assetUrl('cmaps'), cMapPacked: true, standardFontDataUrl: assetUrl('standard_fonts'), wasmUrl: assetUrl('wasm') });
  try {
    return await read(await task.promise, CanvasFactory);
  } finally {
    await task.destroy();
  }
}

async function indexReviewPdf(filePath, report = () => {}) {
  return withReviewPdf(filePath, async doc => {
    const records = new Map();
    for (let page = 1; page <= doc.numPages; page += 1) {
      if (page === 1 || page === doc.numPages || page % 20 === 0) report({ stage: 'indexing', page, pages: doc.numPages });
      let source;
      let body = '';
      let issue;
      try {
        source = await doc.getPage(page);
        body = reviewPageText((await source.getTextContent()).items);
      } catch {
        issue = '无法读取文字层，需要查看原页';
      } finally {
        source?.cleanup();
      }
      const visible = body.replace(/\s/gu, '');
      const needsImage = visible.length < 80 || (visible.match(/\uFFFD/gu) || []).length > Math.max(0, visible.length / 20);
      records.set(page, { page, body, state: needsImage ? 'pending' : 'text', issue, evidence: [], errors: [] });
    }
    const outline = [];
    async function addOutline(items, level = 0) {
      for (const item of items || []) {
        if (outline.length >= 800) return;
        try {
          const destination = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
          const first = destination?.[0];
          if (first !== undefined) {
            const page = (Number.isInteger(first) ? first : await doc.getPageIndex(first)) + 1;
            outline.push({ title: item.title, page, level });
          }
        } catch { /* External or broken bookmark destinations provide no page anchor. */ }
        await addOutline(item.items, level + 1);
      }
    }
    await addOutline(await doc.getOutline().catch(() => null));
    return { pageCount: doc.numPages, records, outline };
  });
}

async function renderAgentPdfPage(doc, number, edge = 2400) {
  const page = await doc.getPage(number);
  const factory = new (reviewPdfCanvasFactory())();
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(edge / Math.max(original.width, original.height), 4);
  const viewport = page.getViewport({ scale });
  const target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await page.render({ canvasContext: target.context, viewport, background: '#ffffff' }).promise;
    return target.canvas.toBuffer('image/jpeg', 88);
  } finally {
    factory.destroy(target);
    page.cleanup();
  }
}

async function extractReviewPdfPages(filePath, save, report = () => {}, onlyPage) {
  return withReviewPdf(filePath, async (doc, CanvasFactory) => {
  const issues = [];
  const pageResults = [];
    const fallbackOps = new Set([OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat,
      OPS.paintInlineImageXObjectGroup, OPS.paintSolidColorImageMask].filter(Number.isInteger));
    const firstPage = onlyPage || 1;
    const lastPage = onlyPage || doc.numPages;
    if (firstPage > doc.numPages) throw new RangeError('PDF 页码超出范围');
    for (let pageNum = firstPage; pageNum <= lastPage; pageNum += 1) {
      let page;
      const result = { page: pageNum, text: '', images: 0, state: 'blank' };
      pageResults.push(result);
      try {
        report({ stage: 'extracting', page: pageNum, pages: doc.numPages });
        page = await doc.getPage(pageNum);
        const [operators, textResult] = await Promise.allSettled([page.getOperatorList(), page.getTextContent()]);
        if (textResult.status === 'fulfilled') result.text = reviewPageText(textResult.value.items);
        if (operators.status === 'rejected') throw operators.reason;
        const ops = operators.value;
        const names = new Set();
        const embedded = [];
        let render = textResult.status === 'rejected';
        for (let index = 0; index < ops.fnArray.length; index += 1) {
          const op = ops.fnArray[index];
          const argument = ops.argsArray[index]?.[0];
          if (op === OPS.paintImageXObject || op === OPS.paintImageXObjectRepeat) {
            if (typeof argument === 'string') names.add(argument);
            else render = true;
          } else if (op === OPS.paintInlineImageXObject) {
            embedded.push(argument);
          } else if (fallbackOps.has(op)) {
            render = true;
          }
        }

        const compact = result.text.replace(/\s/gu, '');
        const nativeTextPoor = !compact || compact.length < 80 || (compact.match(/\uFFFD/gu) || []).length > Math.max(0, compact.length / 20);
        const anyDrawing = ops.fnArray.includes(OPS.constructPath) || ops.fnArray.includes(OPS.shadingFill);
        const imageCount = names.size + embedded.length;
        render ||= (onlyPage && (anyDrawing || imageCount > 0)) || hasComplexVector(ops) || (nativeTextPoor && anyDrawing) || (imageCount > 1 && nativeTextPoor)
          || (imageCount > 0 && page.rotate !== 0);
        if (!render) {
          for (const name of names) {
            try { embedded.push(await readReviewPdfImage(page, name)); }
            catch { render = true; }
          }
          for (const image of embedded) {
            const bytes = encodeReviewPdfImage(image);
            if (!bytes) {
              render = true;
              continue;
            }
            await save(bytes, pageNum);
            result.images += 1;
          }
        }
        if (render) {
          await save(await renderReviewPdfPage(page, CanvasFactory, Boolean(onlyPage)), pageNum);
          result.images += 1;
        }
        result.state = result.images ? 'ocr' : result.text ? 'text' : 'blank';
      } catch (error) {
        result.state = 'pending';
        console.warn('[review-pdf] page', pageNum, error?.name, error?.message);
        issues.push({ page: pageNum, reason: error?.name === 'PasswordException' ? '文件需要密码' : '本页部分内容未能提取或渲染' });
      } finally {
        page?.cleanup();
      }
    }
    return { pages: doc.numPages, issues, pageResults };
  });
}

module.exports = { extractImagesFromPdf, extractReviewPdfPages, indexReviewPdf, withReviewPdf, renderAgentPdfPage };
