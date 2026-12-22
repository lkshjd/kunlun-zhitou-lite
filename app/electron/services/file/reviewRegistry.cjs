const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { getImportedImagesDir } = require('../../utils/paths.cjs');
const { extractImagePathsFromMarkdown, markdownImagePattern, stripMarkdownImages } = require('./imageAssets.cjs');
const { parseDocumentWithConfig } = require('./localConverter.cjs');
const { imageExtensions } = require('./formatDetector.cjs');

// 标书审核专用：解析文档，识别其中嵌入的证书/证照扫描件为文字
// 识别引擎优先级：免费 AI 视觉识图（能读懂版面、印章、有效期）→ 本地 OCR 兜底
// 返回 { fileContent, ocrText, imageCount, ocrErrors, ocrErrorMessage, ocrSource, ocrHint }
// - ocrErrors: 失败图片详情数组，供上层决定是否提示
// - ocrErrorMessage: 已格式化的用户友好提示，可直接拼接返回
// - ocrSource: 'vision' 为 AI 视觉识图，'ocr' 为本地 OCR，'mixed' 为两者混用
// - ocrHint: 未配置视觉服务时的配置引导（配置后自动消失）
async function fingerprintReviewFile(filePath) {
  const hash=crypto.createHash('sha256').update('review-word-v2:'+path.extname(filePath).toLowerCase()+':');
  for await (const part of require('node:fs').createReadStream(filePath)) hash.update(part);
  return hash.digest('hex');
}

async function prepareReviewWord(app,filePath,config,report){
  report({stage:'checking'});
  const maxBytes=15*1024*1024;
  let cache='';
  let snapshot=null;
  try {
    snapshot=await fs.stat(filePath);
    const key=await fingerprintReviewFile(filePath);
    cache=path.join(app.getPath('userData'),'bid-prepared-word-v2',key+'.md');
    if((await fs.stat(cache)).size <= maxBytes) {
      const markdown=await fs.readFile(cache,'utf8');
      const root=path.resolve(getImportedImagesDir(app));
      const images=extractImagePathsFromMarkdown(markdown,app,Infinity);
      const present=await Promise.all([...new Set(images)].map(async item=>{
        if(!item)return false;
        const relative=path.relative(root,path.resolve(item));
        if(!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative)) return false;
        try{return (await fs.stat(item)).isFile();}catch{return false;}
      }));
      const afterCheck=await fs.stat(filePath);
      if(markdown.trim() && present.every(Boolean) && snapshot.size===afterCheck.size && snapshot.mtimeMs===afterCheck.mtimeMs) {
        report({stage:'prepared-cache'});
        return markdown;
      }
    }
  } catch {}
  report({stage:/\.(doc|wps)$/i.test(filePath)?'converting':'reading'});
  const markdown=await parseDocumentWithConfig(app,filePath,config,{assetScope:'bid-review-images',preserveImages:true,review:true});
  if(cache && snapshot && markdown.trim() && Buffer.byteLength(markdown)<=maxBytes){
    const temp=cache+'.'+crypto.randomUUID()+'.tmp';
    try{
      const end=await fs.stat(filePath);
      if(end.size===snapshot.size && end.mtimeMs===snapshot.mtimeMs){
        await fs.mkdir(path.dirname(cache),{recursive:true});
        await fs.writeFile(temp,markdown,{encoding:'utf8',flag:'wx'});
        await fs.rename(temp,cache);
      }
    }catch{await fs.unlink(temp).catch(()=>{});}
  }
  return markdown;
}

async function parseDocumentWithImagesForReview(app, filePath, config, options) {
  let markdownWithImages = '';
  try {
    markdownWithImages = await prepareReviewWord(app,filePath,config,options.report);
  } catch (error) {
    // 解析失败时包装真实原因，避免上层只看到通用错误
    const reason = error?.message || String(error);
    throw new Error(`文档解析失败：${reason}`);
  }

  options.report({ stage: 'extracting' });
  const imagePaths = extractImagePathsFromMarkdown(markdownWithImages, app, Infinity);
  const labels = [...markdownWithImages.matchAll(markdownImagePattern)].map(match => match.groups?.alt || '');
  const fileContent = stripMarkdownImages(markdownWithImages);
  if (!imagePaths.length) return { fileContent, message: '文件解析完成' };
  const { recognizeImageFiles, formatOcrErrors } = require('../ocrService.cjs');
  const result = await recognizeImageFiles(imagePaths, { ...options, maxImages: Infinity });
  const toLocation = entry => {
    const label = labels[entry.index - 1];
    return /^Word /u.test(label || '') ? label : 'Word 正文嵌图 ' + entry.index;
  };
  const errors = result.errors.map(entry => ({ ...entry, location: toLocation(entry) }));
  const warnings = result.warnings.map(entry => ({ ...entry, location: toLocation(entry) }));
  const ocr = result.text.replace(/^【图片 (\d+)】/gm, (marker, index) => marker + '【' + toLocation({ index: Number(index) }) + '】');
  return {
    fileContent: localReviewEvidence(fileContent, ocr, errors, imagePaths.length, warnings),
    message: ['文件解析完成（' + imagePaths.length + ' 张 Word 嵌图）',
      warnings.length ? warnings.length + ' 张需核验' : '', formatOcrErrors(errors, result.total)].filter(Boolean).join('；'),
    review_evidence: result.evidence.map(entry => ({ ...entry, location: toLocation(entry) })),
  };
}

function localReviewEvidence(body, text, errors, total, warnings = []) {
  const position = entry => entry.location || '图片 ' + entry.index;
  const coverage = '【本地 OCR 证据】共提取 ' + total + ' 张，' + warnings.length + ' 张待核验，' + errors.length + ' 张未读出。';
  const guidance = '待核验或未读出的字段应引用位置并核对原图，其余字段只按原文和条款判断。';
  const gaps = [...warnings, ...errors].map(entry => position(entry) + '：' + entry.reason).join('\n');
  return [coverage, guidance, gaps && '【待核验清单】\n' + gaps, body.trim(), text && '## OCR 原文与复核候选\n\n' + text]
    .filter(Boolean).join('\n\n');
}

function contentByPdfPage(text) {
  const markers = [...text.matchAll(/^## PDF 第 (\d+) 页正文[^\S\n]*$/gm)];
  return new Map(markers.map((marker, index) => {
    const begin = marker.index + marker[0].length;
    return [Number(marker[1]), text.slice(begin, markers[index + 1]?.index).trim()];
  }));
}

async function collectLocalReviewPdf(filePath, options, formattedText = '') {
  const { extractReviewPdfPages } = require('../pdfToImages.cjs');
  const { recognizeImageBuffers } = require('../ocrService.cjs');
  const batchSize = 16;
  const batchByteLimit = 32 * 1024 ** 2;
  const batchReuse = new Map();
  const evidenceByPage = new Map();
  const errorsByPage = new Map();
  let queued = [];
  let queuedBytes = 0;
  let running;
  let pdfPages;
  let total = 0;
  let previous = {};
  let base = { done: 0, reused: 0, pending: 0, readWithoutWarnings: 0, readWithWarnings: 0, unread: 0 };

  function progress(state) {
    previous = { ...state };
    for (const key of Object.keys(base)) previous[key] = base[key] + (state[key] || 0);
    if (pdfPages) options.report({ ...previous, total, pdfPages });
  }

  function addResult(byPage, page, item) {
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push(item);
  }

  async function flush() {
    await running;
    if (!queued.length) return;
    const batch = queued;
    queued = [];
    queuedBytes = 0;
    running = recognizeImageBuffers(batch.map(item => item.bytes), { ...options, batchReuse, report: progress }).then(result => {
      for (const item of result.evidence) addResult(evidenceByPage, batch[item.index - 1].page, item);
      for (const item of result.errors) addResult(errorsByPage, batch[item.index - 1].page, item);
      base = Object.fromEntries(Object.keys(base).map(key => [key, previous[key]]));
      // The observations are retained by page; the encoded image buffers can be released here.
    });
    running.catch(() => {});
  }

  try {
    const coverage = await extractReviewPdfPages(filePath, async (bytes, page) => {
      if (queued.length && queuedBytes + bytes.length > batchByteLimit) await flush();
      total += 1;
      queued.push({ bytes, page });
      queuedBytes += bytes.length;
      if (queued.length >= batchSize || queuedBytes >= batchByteLimit) await flush();
    }, options.report, options.onlyPage);
    pdfPages = coverage.pages;
    if (previous.stage === 'ocr') options.report({ ...previous, total, pdfPages });
    await flush();
    await running;
    options.report({ stage: 'assembling' });
    const formatted = contentByPdfPage(formattedText);
    const issues = new Map(coverage.issues.map(item => [item.page, item.reason]));
    const records = new Map(coverage.pageResults.map(item => {
      const evidence = evidenceByPage.get(item.page) || [];
      const errors = (errorsByPage.get(item.page) || []).map(entry => entry.reason);
      return [item.page, { page: item.page, body: formatted.get(item.page) || item.text,
        state: errors.length || evidence.some(entry => entry.warning) ? 'pending' : item.state,
        issue: issues.get(item.page), errors, evidence }];
    }));
    return { pageCount: coverage.pages, records, unlocated: formatted.size ? '' : formattedText };
  } finally {
    await running?.catch(() => {});
  }
}

function buildLocalReviewPdfResult(filePath, extracted) {
  const records = [...extracted.records.values()];
  const evidence = [];
  const errors = [];
  const warnings = [];
  const coverageStatus = [];
  const text = [];
  const ocr = [];
  let index = 0;
  for (const record of records) {
    const location = 'PDF 第 ' + record.page + ' 页';
    coverageStatus.push({ page: record.page, state: record.state });
    if (record.body) text.push('## ' + location + '正文\n\n' + record.body);
    for (const item of record.evidence) {
      const entry = { ...item, index: ++index, location };
      evidence.push(entry);
      if (entry.warning) warnings.push({ ...entry, reason: entry.warning });
      const marker = '【图片 ' + index + '】【' + location + '】';
      ocr.push(marker + (entry.warning ? '【待核验：' + entry.warning + '】' : '') + '\n' + entry.text);
    }
    for (const reason of record.errors) errors.push({ index: ++index, location, reason });
    if (record.issue) warnings.push({ index: 0, location, reason: record.issue });
  }
  if (!text.length && extracted.unlocated) text.push('## PDF 正文（页码待核验）\n\n' + extracted.unlocated);
  const counts = coverageStatus.reduce((totals, item) => {
    totals[item.state] = (totals[item.state] || 0) + 1;
    return totals;
  }, {});
  const status = 'PDF 共 ' + extracted.pageCount + ' 页，仅用文字层 ' + (counts.text || 0) + ' 页，OCR 已识别 ' +
    (counts.ocr || 0) + ' 页，空白 ' + (counts.blank || 0) + ' 页，需复核 ' + (counts.pending || 0) + ' 页。';
  const issueDetails = records.filter(record => record.issue).map(record => 'PDF 第 ' + record.page + ' 页：' + record.issue);
  const success = Boolean(text.length || ocr.length);
  const content = localReviewEvidence(text.join('\n\n'), ocr.join('\n\n'), errors, index, warnings);
  return {
    success, message: [status, ...issueDetails, errors.length ? '有 ' + errors.length + ' 张未读出文字。' : '',
      !success ? '没有可供审核的文字，请核对原件。' : ''].filter(Boolean).join('\n'),
    file_content: success ? content + '\n\n## 文档覆盖\n\n' + status : '',
    file_path: filePath, file_name: path.basename(filePath), parser_provider: 'local', parser_label: '本地解析',
    review_coverage: coverageStatus, review_evidence: evidence,
  };
}

function reviewImportOptions(app, report) {
  return { report, cacheDir: app && path.join(app.getPath('userData'), 'bid-local-ocr-cache-v2') };
}

async function readLocalReviewDocument(filePath, app, config, options) {
  const ext = path.extname(filePath).toLowerCase();
  const source = { file_path: filePath, file_name: path.basename(filePath), parser_provider: 'local', parser_label: '本地解析' };
  options.report({ stage: 'reading' });
  if (imageExtensions.has(ext)) {
    const { recognizeImageFiles, formatOcrErrors } = require('../ocrService.cjs');
    const result = await recognizeImageFiles([filePath], options);
    return {
      ...source, success: !!result.text,
      message: [formatOcrErrors(result.errors, result.total), ...result.warnings.map(item => item.reason)].filter(Boolean).join('\n') || '本地 OCR 完成',
      file_content: result.text ? localReviewEvidence('', result.text, result.errors, result.total, result.warnings) : '',
      review_evidence: (result.evidence || []).map(entry => ({ ...entry, location: source.file_name })),
    };
  }
  if (ext === '.pdf') {
    // Load the canvas globals before either PDF.js path.
    require('../pdfToImages.cjs');
    let body = '';
    try {
      body = (await parseDocumentWithConfig(app, filePath, config, { review: true })).trim();
    } catch { /* PDF.js per-page text is still available in the coverage result. */ }
    const extracted = await collectLocalReviewPdf(filePath, options, body);
    return { ...buildLocalReviewPdfResult(filePath, extracted), extracted };
  }
  if (ext === '.docx' || ext === '.doc' || ext === '.wps') {
    const result = await parseDocumentWithImagesForReview(app, filePath, config, options);
    options.report({ stage: 'assembling' });
    return { ...source, success: !!result.fileContent.trim(), message: result.message,
      file_content: result.fileContent, review_evidence: result.review_evidence };
  }
  const body = (await parseDocumentWithConfig(app, filePath, config)).trim();
  return { ...source, success: !!body, message: body ? '文件解析完成' : '未提取到有效文本，请核对原件。', file_content: body };
}

module.exports = { buildLocalReviewPdfResult, collectLocalReviewPdf, readLocalReviewDocument, reviewImportOptions };
