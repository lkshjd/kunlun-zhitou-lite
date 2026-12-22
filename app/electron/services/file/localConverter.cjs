const fs = require('node:fs/promises');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { formatDocumentParseError, isLibreOfficeMissingError, normalizeDocumentParseError } = require('../documentParseErrors.cjs');
const { simplePdfTextExtract } = require('../pdfFallback.cjs');
const { parserLabels, resolveFileParser } = require('./formatDetector.cjs');
const { createAssetContext, createImageResolver, deleteImportedImageAssets, rewriteMarkdownImages, stripMarkdownImages } = require('./imageAssets.cjs');
const { parseWithMineruAccurate, parseWithMineruAgent } = require('./mineruClient.cjs');

let _extractImagesFromPdf = null;

function getExtractImagesFromPdf() {
  if (!_extractImagesFromPdf) {
    const { installDomPolyfills } = require('../../domPolyfills.cjs');
    installDomPolyfills();
    ({ extractImagesFromPdf: _extractImagesFromPdf } = require('../pdfToImages.cjs'));
  }
  return _extractImagesFromPdf;
}

async function extractTextFromDocxXml(filePath) {
  const buffer = await fs.readFile(filePath);
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) {
    throw new Error('word/document.xml not found in docx');
  }
  const xml = entry.getData().toString('utf8');
  // 从XML中提取所有 <w:t> 标签的文本内容
  const textParts = [];
  const regex = /<w:t[^>]*>([^<]*)<\/w:t>/g;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    if (match[1]) {
      textParts.push(match[1]);
    }
  }
  // 按段落分割：查找 <w:p> 标签
  const paragraphs = [];
  const paraRegex = /<w:p[>\s][\s\S]*?<\/w:p>/g;
  let paraMatch;
  while ((paraMatch = paraRegex.exec(xml)) !== null) {
    const textMatch = paraMatch[0].match(/<w:t[^>]*>([^<]*)<\/w:t>/g);
    if (textMatch) {
      const texts = textMatch.map((t) => {
        const m = t.match(/<w:t[^>]*>([^<]*)<\/w:t>/);
        return m ? m[1] : '';
      });
      const line = texts.join('');
      if (line.trim()) {
        paragraphs.push(line);
      }
    }
  }
  if (paragraphs.length > 0) {
    return paragraphs.join('\n\n');
  }
  return textParts.join(' ');
}

async function parseLocalDocument(filePath, options = {}) {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.txt') {
    // 使用 chardet + iconv-lite 自动检测编码，避免 GBK 文件用 utf-8 解码产生乱码
    const raw = await fs.readFile(filePath);
    try {
      const chardet = require('chardet');
      const iconv = require('iconv-lite');
      const detected = chardet.detect(raw) || 'UTF-8';
      const normalized = detected.toLowerCase();
      const encoding = (normalized === 'utf-8' || normalized === 'utf8') ? 'utf8' : normalized;
      return iconv.decode(raw, encoding);
    } catch {
      // chardet/iconv-lite 不可用时回退到 utf-8
      return raw.toString('utf-8');
    }
  }

  // PDF文件：先尝试主解析器，失败后用纯标准库后备方案
  // 多层 catch 收集真实失败原因，便于上层给出有意义的错误提示
  if (ext === '.pdf') {
    let mainErrorMessage = '';
    let fallbackErrorMessage = '';
    try {
      const { convertPathToMarkdown } = await import('../doc2markdown/convert.mjs');
      const result = await convertPathToMarkdown(filePath, {
        includeImages: options.preserveImages,
        review: options.review,
        imageResolver: options.imageResolver,
      });
      // 如果主解析器返回了有效内容，直接使用
      if (result && (result.trim().length > 50 || (options.review && result.includes('## PDF 第 ')))) {
        // 检测是否含大量替换字符（U+FFFD），这是编码错误的标志
        const fffdCount = (result.match(/\uFFFD/g) || []).length;
        if (fffdCount > result.length * 0.05) {
          // 超过 5% 是替换字符，说明编码有问题，回退到后备方案
          mainErrorMessage = `主解析器返回的文本编码异常（含 ${fffdCount} 个替换字符）`;
          throw new Error(mainErrorMessage);
        }
        return result;
      }
      mainErrorMessage = '主解析器未提取到足够文本';
      throw new Error(mainErrorMessage);
    } catch (mainError) {
      mainErrorMessage = mainErrorMessage || mainError?.message || String(mainError);
      console.log('[fileService] PDF主解析失败，尝试后备方案:', mainErrorMessage);
      // 后备方案：用纯标准库提取PDF文本
      try {
        const buffer = await fs.readFile(filePath);
        const fallbackText = simplePdfTextExtract(buffer);
        if (fallbackText && fallbackText.trim().length > 10) {
          console.log('[fileService] PDF后备提取成功，文本长度:', fallbackText.length);
          return fallbackText;
        }
        fallbackErrorMessage = '后备方案也未提取到有效文本';
      } catch (fallbackError) {
        fallbackErrorMessage = fallbackError?.message || String(fallbackError);
      }
      // 两个方案都失败：合并真实原因抛出，避免用户只看到通用错误
      const combined = fallbackErrorMessage
        ? `PDF 解析失败（主解析：${mainErrorMessage}；后备：${fallbackErrorMessage}）`
        : `PDF 解析失败：${mainErrorMessage}`;
      throw new Error(combined);
    }
  }

  const { convertPathToMarkdown } = await import('../doc2markdown/convert.mjs');
  try {
    const result = await convertPathToMarkdown(filePath, {
      includeImages: options.preserveImages,
        review: options.review,
      imageResolver: options.imageResolver,
    });
    return result;
  } catch (err) {
    const msg = err?.message || String(err);
    // Word 文档编码异常：尝试直接从 docx ZIP 提取 document.xml 文本
    if (msg.includes('encoding_corrupted') || msg.includes('编码异常')) {
      console.log('[fileService] 文档编码异常，尝试 XML 直接提取...');
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.docx') {
        try {
          const xmlText = await extractTextFromDocxXml(filePath);
          if (xmlText && xmlText.trim().length > 20) {
            console.log('[fileService] docx XML 提取成功，长度:', xmlText.length);
            return xmlText;
          }
        } catch (xmlErr) {
          console.log('[fileService] docx XML 提取失败:', xmlErr?.message);
        }
      }
    }
    throw err;
  }
}

function formatImportError(error, filePath) {
  const normalized = normalizeDocumentParseError(error, filePath);
  if (isLibreOfficeMissingError(normalized)) {
    return normalized.message;
  }

  const rawMessage = formatDocumentParseError(normalized, filePath);
  if (/Can't find end of central directory|is this a zip file/i.test(rawMessage)) {
    return '文件解析失败：该文件不是有效的 DOCX 文档，请用 Word/WPS 另存为标准 DOCX 后重试';
  }
  return `文件解析失败：${rawMessage || '未知错误'}`;
}

async function parseDocumentWithConfig(app, filePath, config, options = {}) {
  const parser = resolveFileParser(config, filePath);
  if (!parser.supported) {
    throw new Error(`当前${parserLabels[parser.requestedProvider] || '解析方式'}不支持该文件格式`);
  }
  const provider = parser.provider;
  const preserveImages = options.preserveImages === true;
  const assets = preserveImages ? createAssetContext(app, options.assetScope || 'documents') : null;
  const parseOptions = { preserveImages, assets, imageResolver: createImageResolver(assets), review: options.review };
  let markdown = '';
  try {
    if (provider === 'mineru-agent-api') {
      markdown = await parseWithMineruAgent(filePath, parseOptions);
    } else if (provider === 'mineru-accurate-api') {
      markdown = await parseWithMineruAccurate(filePath, config.file_parser?.mineru_token || '', parseOptions);
    } else {
      markdown = await parseLocalDocument(filePath, parseOptions);
      markdown = preserveImages ? await rewriteMarkdownImages(markdown, assets, { localBaseDir: path.dirname(filePath) }) : stripMarkdownImages(markdown);
    }
  } catch (error) {
    await deleteImportedImageAssets(assets).catch(() => undefined);
    throw normalizeDocumentParseError(error, filePath);
  }
  return preserveImages ? markdown : stripMarkdownImages(markdown);
}

module.exports = { formatImportError, parseDocumentWithConfig };
