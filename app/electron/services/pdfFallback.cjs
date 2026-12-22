/**
 * 简易PDF文本提取 - 不依赖任何外部库
 * 从PDF文件的字节流中提取文本内容
 * 适用于打包后 pdf-parse/pdfjs-dist 无法工作时的后备方案
 */
const iconv = require('iconv-lite');

/**
 * 尝试用多种编码解码 PDF 文本字符串。
 * PDF 文本操作符中的中文可能使用 UTF-8、GBK、GB18030 等编码。
 * @param {string} str - 从 latin1 提取的原始字符串
 * @returns {string} 解码后的文本
 */
function decodePdfText(str) {
  const buf = Buffer.from(str, 'latin1');

  // 1. 尝试 UTF-8 解码（严格模式：不含替换字符）
  const utf8 = buf.toString('utf8');
  if (/[\u4e00-\u9fff]/.test(utf8) && !utf8.includes('\uFFFD')) {
    return utf8;
  }

  // 2. 尝试 GBK 解码（中文 PDF 最常见的编码）
  try {
    const gbk = iconv.decode(buf, 'gbk');
    if (/[\u4e00-\u9fff]/.test(gbk) && !gbk.includes('\uFFFD')) {
      return gbk;
    }
  } catch {
    // iconv-lite 不会抛错，但防御性处理
  }

  // 3. 尝试 GB18030 解码（GBK 超集，覆盖更多字符）
  try {
    const gb18030 = iconv.decode(buf, 'gb18030');
    if (/[\u4e00-\u9fff]/.test(gb18030) && !gb18030.includes('\uFFFD')) {
      return gb18030;
    }
  } catch {
    // 防御性处理
  }

  // 4. 如果 UTF-8 解码含 CJK 但有少量 U+FFFD，仍使用（可能是混合编码）
  if (/[\u4e00-\u9fff]/.test(utf8)) {
    return utf8;
  }

  // 5. 回退到 latin1（至少保留原始字节信息，ASCII 部分可读）
  return str;
}

function simplePdfTextExtract(buffer) {
  const text = buffer.toString('latin1');
  const parts = [];

  // 方法1: 提取括号内的文本 (Tj / TJ 操作符)
  // 匹配 BT...ET 块中的 (text) Tj 或 [(text)] TJ
  const btEtPattern = /BT\s*([\s\S]*?)\s*ET/g;
  let btMatch;
  while ((btMatch = btEtPattern.exec(text)) !== null) {
    const block = btMatch[1];
    // 提取括号内的文本
    const parenPattern = /\(((?:[^()\\]|\\.)*)\)\s*(?:Tj|TJ)/g;
    let pMatch;
    while ((pMatch = parenPattern.exec(block)) !== null) {
      let str = pMatch[1];
      // 反转义PDF特殊字符
      str = str.replace(/\\n/g, '\n')
               .replace(/\\r/g, '\r')
               .replace(/\\t/g, '\t')
               .replace(/\\\(/g, '(')
               .replace(/\\\)/g, ')')
               .replace(/\\\\/g, '\\');
      parts.push(decodePdfText(str));
    }
  }

  // 方法2: 提取所有括号内文本（更宽泛，作为方法1的补充）
  if (parts.length === 0) {
    const allParenPattern = /\(((?:[^()\\]|\\.)*)\)\s*Tj/g;
    let m;
    while ((m = allParenPattern.exec(text)) !== null) {
      let str = m[1];
      str = str.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
      if (str.trim().length > 1) {
        parts.push(decodePdfText(str));
      }
    }
  }

  // 方法3: 提取十六进制字符串中的文本 <XXXX> Tj
  if (parts.length === 0) {
    const hexPattern = /<([0-9A-Fa-f\s]+)>\s*Tj/g;
    let hMatch;
    while ((hMatch = hexPattern.exec(text)) !== null) {
      const hexStr = hMatch[1].replace(/\s/g, '');
      if (hexStr.length >= 2) {
        try {
          const buf = Buffer.from(hexStr, 'hex');
          parts.push(decodePdfText(buf.toString('latin1')));
        } catch {
          // 无效十六进制，跳过
        }
      }
    }
  }

  // 方法4: 提取流对象中的文本（解压后的）
  if (parts.length === 0) {
    // 尝试找 FlateDecode 压缩的流
    const streamPattern = /stream\r?\n([\s\S]*?)endstream/g;
    let sMatch;
    const zlib = require('node:zlib');
    while ((sMatch = streamPattern.exec(text)) !== null) {
      try {
        const compressed = Buffer.from(sMatch[1], 'latin1');
        const decompressed = zlib.inflateSync(compressed).toString('latin1');
        // 从解压后的内容中提取文本
        const textPattern = /\(((?:[^()\\]|\\.)*)\)\s*Tj/g;
        let tMatch;
        while ((tMatch = textPattern.exec(decompressed)) !== null) {
          let str = tMatch[1]
            .replace(/\\n/g, '\n').replace(/\\r/g, '\r')
            .replace(/\\\(/g, '(').replace(/\\\)/g, ')')
            .replace(/\\\\/g, '\\');
          if (str.trim().length > 1) {
            parts.push(decodePdfText(str));
          }
        }
        // 也尝试提取十六进制文本
        const hexPattern = /<([0-9A-Fa-f\s]+)>\s*Tj/g;
        let hMatch2;
        while ((hMatch2 = hexPattern.exec(decompressed)) !== null) {
          const hexStr = hMatch2[1].replace(/\s/g, '');
          if (hexStr.length >= 2) {
            try {
              const buf = Buffer.from(hexStr, 'hex');
              parts.push(decodePdfText(buf.toString('latin1')));
            } catch {
              // 无效十六进制，跳过
            }
          }
        }
      } catch {
        // 不是zlib压缩的流，跳过
      }
    }
  }

  // 清理和拼接
  const result = parts
    .filter(s => s && s.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return result;
}

module.exports = { simplePdfTextExtract };
