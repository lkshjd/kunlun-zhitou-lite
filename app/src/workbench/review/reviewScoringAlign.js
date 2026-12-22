// 昆仑智投 20261222 · 仅供前端 Worker 使用的纯文本规则，移植自 windows/reviewScoringAlign.cjs。
"use strict";

/**
 * scoringAlign.js — 评分细则解析 + 按评分项对齐生成（对标评标委员会口径）
 *
 * 能力：
 *  1) parseScoringRules：从招标文件文本中解析评分细则表
 *     （分项名称 / 分值 / 评分标准 / 证明材料要求）。
 *     v2.4.1 起新增「表格解析路径」，专门解决 PDF 表格被压成
 *     「名称块换行 → 分值单独一行 → 评审标准多行」时识别不全、把页码/句子碎片
 *     当评分项的问题；旧的行内写法解析逻辑保留为兜底。
 *  2) buildResponseMatrix：把评分项转成「标书响应矩阵」（每项 → 应写章节 + 证明材料 + 得分自评）。
 *  3) coverageReport：按已生成章节正文，逐项核对覆盖度（命中关键词/字数是否达标）。
 *  4) alignPrompt：为每个评分项生成可直接投喂 LLM 的写作指令（按评分标准逐条回应）。
 */

/** 常见评分分类关键词 → 归一化分类（注意顺序：先匹配先返回） */
const SCORE_CATEGORIES = [
  // 「售后服务」应归服务类而非技术类，故 service 优先于 technical
  { key: 'service', label: '服务分', match: [/售后/i, /培训/i, /运维/i, /响应/i, /驻场/i, /质保/i] },
  { key: 'technical', label: '技术分', match: [/技术/i, /方案/i, /系统/i, /功能/i, /架构/i, /实施/i, /计划/i, /进度/i, /质量/i, /组织/i, /安全/i, /环保/i] },
  { key: 'business', label: '商务分', match: [/商务/i, /报价/i, /价格/i, /资质/i, /业绩/i, /财务/i, /信用/i, /信誉/i] },
  { key: 'team', label: '团队分', match: [/人员/i, /团队/i, /项目经理/i, /总监/i, /证书/i, /资格/i] },
  { key: 'presentation', label: '演示分', match: [/演示/i, /答辩/i, /讲标/i, /汇报/i] },
];

function categorize(name) {
  for (const c of SCORE_CATEGORIES) if (c.match.some((r) => r.test(name))) return c;
  return { key: 'other', label: '其他', match: [] };
}

/** 分类 key → 部分（business|technical|price|other），用于按「部分」分组展示 */
const CATEGORY_TO_PART = {
  business: 'business',
  technical: 'technical',
  service: 'technical',
  team: 'technical',
  presentation: 'other',
  other: 'other',
};

/** 解析分值：如 "10分" "10" "满分10分" */
function parseScore(text) {
  const m = String(text).match(/([0-9]+(?:\.[0-9]+)?)\s*分/);
  return m ? parseFloat(m[1]) : null;
}

/* ══════════════════ 表格解析路径（v2.4.1 新增） ══════════════════ */

/** 评分表列头（名称列）：命中其一即认为进入评分表格（D4：接受常见变体） */
const TABLE_NAME_HEADER_RE =
  /^(评分点名称|评审因素|评分因素|评审项|评分项|评分要素|评审要素|评分要点|评审要点|评分内容|评审内容|评分细则|评审细则)$/;
/** 分值列列头（D4：接受「得分 / 分数」等变体；缺失时走兜底判列） */
const SCORE_HEADER_RE = /^(分值|得分|分数|满分|标准分|评分|分值（分）|分值\(分\))$/;
/** 表头/单元格中的固定字段词：出现在名称块中一律剔除 */
const TABLE_HEADER_WORDS = [
  '条款号', '条款名称', '评分点名称', '评审因素', '评分因素', '评审项', '评分项',
  '评分要素', '评审要素', '评分要点', '评审要点', '评分内容', '评审内容', '评分细则', '评审细则',
  '分值', '得分', '分数', '满分', '标准分', '评审标准', '评分标准', '条款内容', '编列内容',
];
/** 部分标记词（PDF 合并单元格中单独成行） */
const PART_LABELS = ['商务评分标准', '技术评分标准', '价格评分标准'];
/** 部分编号 → 部分标识 */
const PART_NUM_MAP = { '2.2.4': 'business', '2.2.5': 'technical', '2.2.6': 'price' };
/** 部分标识 → 中文标签 */
const PART_LABEL_CN = { business: '商务部分', technical: '技术部分', price: '价格部分', other: '其他' };

/** 纯数字分值行：`30.0` / `5` / `10 分`（允许尾随“分”与空白） */
function isScoreLine(line) {
  return /^\d+(?:\.\d+)?\s*分?$/.test(line);
}

/** 名称候选行：短行（≤14 字）且不含句末标点（。；;）与“：”，排除部分编号行与“得分”片段 */
function isNameCandidateLine(line) {
  if (!line) return false;
  if (/^\d+\.\d+\.\d+$/.test(line)) return false; // 部分编号 2.2.4 不并入名称
  if (line.length > 14) return false;
  if (/[。；;：]/.test(line)) return false;
  if (/\d\s*分/.test(line)) return false; // 如“得37 分）”属上一项评审标准尾部
  if (/^得/.test(line)) return false;
  return true;
}

/** 点线（文档目录）行：含 4 个及以上连续点号，或“文字+点线+页码”结尾 */
function isDotLeaderLine(line) {
  return /\.{4,}/.test(line) || /[.．…·]{3,}\s*\d+\s*$/.test(line);
}

/** 去掉名称块中的表头词、部分编号、部分标签，得到纯名称 */
function cleanTableCellName(nameLines) {
  let s = nameLines.join('').replace(/\s/g, '');
  s = s.replace(/\d+\.\d+\.\d+/g, ''); // 部分编号
  // 先剔除较长的部分标签（商务评分标准/技术评分标准/价格评分标准），再剔表头词，
  // 避免“评分标准”被先行删除而残留“商务/技术”前缀。
  for (const w of PART_LABELS) s = s.split(w).join('');
  let prev;
  do {
    prev = s;
    for (const w of TABLE_HEADER_WORDS) s = s.split(w).join('');
  } while (s !== prev);
  s = s.replace(/^[\-、.．:：]+/, '').replace(/[\-、.．:：]+$/, '');
  return s.trim();
}

/** 定位评分表起点：名称列头（评分点名称…）且 ±300 字内同时出现「分值」「评审标准」 */
function findTableHeaderStart(text) {
  const re = /^[ \t]*(评分点名称|评审因素|评分因素|评审项|评分项|评分要素|评审要素|评分要点|评审要点|评分内容|评审内容|评分细则|评审细则)[ \t]*$/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    // 仅以“评分点名称”这类明确列头为准，避免命中初步评审表的「评审因素」列
    const around = text.slice(Math.max(0, m.index - 300), m.index + 300);
    if (around.includes('分值') && around.includes('评审标准')) return m.index;
  }
  return -1;
}

/** 定位评分表终点：价格评分标准 / 2.2.6 之前（价格表非评分项），否则取安全窗口 */
function findTableRegionEnd(text, from) {
  const cands = ['价格评分标准', '2.2.6']
    .map((k) => text.indexOf(k, from))
    .filter((i) => i > from);
  if (cands.length) return Math.min(...cands);
  return Math.min(text.length, from + 12000);
}

/**
 * 旧「单元格逐行」表格解析：把评分表区域切成「名称块 + 分值行 + 评审标准块」三元组。
 * 采用缓冲区回溯法拆分「上一项评审标准」与「下一项名称块」。主要服务于
 * PDF 文本被压成「每单元格一行」的场景（如测试夹具）。
 * @returns {{found:boolean, items:Array, parts:object|null}}
 */
function parseCellPerLineTable(text) {
  const headerStart = findTableHeaderStart(text);
  if (headerStart < 0) return { found: false, items: [], parts: null };
  const regionEnd = findTableRegionEnd(text, headerStart);
  const region = text.slice(headerStart, regionEnd);
  const lines = region.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4) return { found: false, items: [], parts: null };

  // 子表起点：名称列头行「评分点名称」（商务表 / 技术表各一处）
  const segStarts = [];
  for (let i = 0; i < lines.length; i++) {
    if (TABLE_NAME_HEADER_RE.test(lines[i])) segStarts.push(i);
  }
  if (!segStarts.length) return { found: false, items: [], parts: null };

  // 锚点：所有合法分值行（0.1~100）
  const anchors = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isScoreLine(lines[i])) continue;
    const v = parseFloat(lines[i]);
    if (v >= 0.1 && v <= 100) anchors.push({ i, score: v });
  }
  if (!anchors.length) return { found: false, items: [], parts: null };

  // 每个锚点的名称块起点：自锚点前一行回溯，收拢连续「名称候选行」
  const nameStarts = [];
  for (let k = 0; k < anchors.length; k++) {
    const lo = k === 0 ? 0 : anchors[k - 1].i + 1;
    let j = anchors[k].i - 1;
    while (j >= lo && isNameCandidateLine(lines[j])) j--;
    nameStarts.push(j + 1);
  }

  // 归属子表（按行号落入哪个 segStart 区间）
  const segOf = (idx) => {
    let s = 0;
    for (let t = 0; t < segStarts.length; t++) if (idx >= segStarts[t]) s = t;
    return s;
  };

  const items = [];
  for (let k = 0; k < anchors.length; k++) {
    const a = anchors[k];
    const nextStart = k + 1 < anchors.length ? nameStarts[k + 1] : lines.length;
    const nameLines = lines.slice(nameStarts[k], a.i);
    const stdLines = lines.slice(a.i + 1, nextStart).filter((l) => l !== '招标文件');
    const name = cleanTableCellName(nameLines);
    if (!/[\u4e00-\u9fff]/.test(name)) continue; // 名称必须含中文
    if (name.length < 2 || name.length > 60) continue;
    if (/^\d/.test(name)) continue; // 不以数字开头（防页码/编号误识别）
    const standard = stdLines.join('').trim() || '（详见招标文件评分细则）';
    if (/插入法|偏差率|K\s*值/i.test(name + standard)) continue; // 价格插入法 K 值块整块跳过
    items.push({
      name,
      score: a.score,
      standard,
      evidence: extractEvidence(standard),
      category: categorize(name).key,
      part: 'other', // 稍后按子表回填
      _seg: segOf(a.i),
    });
  }

  // 按子表推断 part：优先取子表内出现的部分编号（2.2.4/2.2.5/2.2.6），否则按序兜底
  const segText = segStarts.map((s, t) =>
    lines.slice(s, t + 1 < segStarts.length ? segStarts[t + 1] : lines.length).join('')
  );
  const segPart = segText.map((tx, t) => {
    const m = tx.match(/2\.2\.(\d)/);
    if (m) {
      const key = `2.2.${m[1]}`;
      if (PART_NUM_MAP[key]) return PART_NUM_MAP[key];
    }
    return t === 0 ? 'business' : t === 1 ? 'technical' : t === 2 ? 'price' : 'other';
  });
  for (const it of items) {
    it.part = segPart[it._seg] || 'other';
    delete it._seg;
  }

  // 去重（同名同分）
  const seen = new Set();
  const uniq = [];
  for (const it of items) {
    const key = `${it.name}|${it.score}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(it);
  }

  return { found: uniq.length > 0, items: uniq, parts: buildParts(uniq, text) };
}

/* ── 列感知表格行路径（本轮新增，服务真实 PDF） ── */

/**
 * D4 兜底：当表头没有「分值/得分…」列头时，按「该列数据行中 0.1~100 纯数字占比最高」
 * 推断分值列。仅在标准列头缺失时启用，不削弱既有判据。
 * @param {string[]} headerCells 表头各单元格（已 trim）
 * @param {string[]} lines 原始行（含表头行）
 * @param {number} from 数据行起始行号
 * @returns {number} 分值列索引；无法推断时返回 -1
 */
function guessScoreColumn(headerCells, lines, from) {
  const nCols = headerCells.length;
  let best = -1;
  let bestCount = 0;
  for (let ci = 0; ci < nCols; ci++) {
    if (TABLE_NAME_HEADER_RE.test(headerCells[ci])) continue; // 名称列排除
    let cnt = 0;
    for (let i = from; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.includes('\t')) continue;
      const c = (line.split('\t')[ci] || '').trim();
      if (/^\d+(?:\.\d+)?$/.test(c)) {
        const v = parseFloat(c);
        if (v >= 0.1 && v <= 100) cnt++;
      }
    }
    if (cnt > bestCount) { bestCount = cnt; best = ci; }
  }
  return bestCount >= 2 ? best : -1; // 至少 2 行呈纯数字方认定为分值列
}

/**
 * 列感知表格行解析：pdfEngine 已将评分表页重建为「各列以 '\t' 连接」的整行，
 * 本函数直接按单元格取值。表头行（含「评分点名称」单元格）给出「分值 / 名称 /
 * 评审标准」列索引；任一「分值单元格为 0.1~100 纯数字」的行即一个评分项。
 * 名称优先取「评分点名称」单元格，缺失时退回「条款名称」单元格。
 * @param {string[]} lines 按 '\n' 切分后的原始行（保留前导 '\t'）
 * @param {string} text 原始全文（用于解析各部分占比声明）
 * @returns {null | {found:boolean, items:Array, parts:object|null}} 无表格行时返回 null
 */
function parseTabScoringRows(lines, text) {
  // 注意：lines 保留原始前导 '\t'（代表该行左侧空单元格），不可对整行做 trim。
  // 1) 表头行：某 \t 单元格 == 名称列头词
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] || !lines[i].includes('\t')) continue;
    const cells = lines[i].split('\t').map((c) => c.trim());
    if (cells.some((c) => TABLE_NAME_HEADER_RE.test(c))) { headerIdx = i; break; }
  }
  if (headerIdx < 0) return null;
  const headerCells = lines[headerIdx].split('\t').map((c) => c.trim());
  const nameIdx = headerCells.findIndex((c) => TABLE_NAME_HEADER_RE.test(c));
  let scoreIdx = headerCells.findIndex((c) => SCORE_HEADER_RE.test(c));
  const clauseNameIdx = headerCells.findIndex((c) => c === '条款名称');
  const stdIdx = headerCells.findIndex((c) => c === '评审标准' || c === '评分标准');
  // D4 兜底：无「分值/得分…」列头时，按数据列纯数字比例推断分值列
  if (scoreIdx < 0) scoreIdx = guessScoreColumn(headerCells, lines, headerIdx + 1);
  if (scoreIdx < 0 || nameIdx < 0) return null;

  // 2) 区域终点：价格评分标准 / 2.2.6（价格表非评分项）
  let regionEnd = lines.length;
  for (let i = headerIdx + 1; i < lines.length; i++) {
    if (lines[i].includes('价格评分标准') || /(^|[^\d.])2\.2\.6([^\d.]|$)/.test(lines[i])) {
      regionEnd = i;
      break;
    }
  }

  // 3) 子表起点（区域内每处表头行），用于判定 business / technical
  const segStarts = [];
  for (let i = 0; i < regionEnd; i++) {
    if (!lines[i] || !lines[i].includes('\t')) continue;
    const cells = lines[i].split('\t').map((c) => c.trim());
    if (cells.some((c) => TABLE_NAME_HEADER_RE.test(c))) segStarts.push(i);
  }
  if (!segStarts.length) return null;

  // 4) 每个「分值单元格为合法数值」的行 → 一个评分项
  const items = [];
  for (let i = headerIdx + 1; i < regionEnd; i++) {
    const line = lines[i];
    if (!line || !line.includes('\t')) continue;
    const cells = line.split('\t');
    if (cells.length < 2) continue;
    const sc = (cells[scoreIdx] || '').trim();
    if (!/^\d+(?:\.\d+)?$/.test(sc)) continue;
    const score = parseFloat(sc);
    if (!(score >= 0.1 && score <= 100)) continue;
    let name = (cells[nameIdx] || '').trim();
    if (!name && clauseNameIdx >= 0) name = (cells[clauseNameIdx] || '').trim();
    name = cleanTableCellName([name]);
    if (!/[\u4e00-\u9fff]/.test(name)) continue; // 名称必须含中文
    if (name.length < 2 || name.length > 60) continue;
    if (/^\d/.test(name)) continue; // 防页码/编号误识别
    const standard = ((stdIdx >= 0 ? cells[stdIdx] : '') || '').trim() || '（详见招标文件评分细则）';
    if (/插入法|偏差率|K\s*值/i.test(name)) continue; // 价格插入法块整块跳过
    items.push({
      name,
      score,
      standard,
      evidence: extractEvidence(standard),
      category: categorize(name).key,
      part: 'other', // 稍后按子表回填
      _line: i,
    });
  }
  if (!items.length) return null;

  // 5) 按子表归属 business / technical（优先取表内「条款号」单元格的 2.2.x 编号，否则按序兜底）
  const segOf = (idx) => {
    let s = 0;
    for (let t = 0; t < segStarts.length; t++) if (idx >= segStarts[t]) s = t;
    return s;
  };
  const segPart = segStarts.map((s, t) => {
    const end = t + 1 < segStarts.length ? segStarts[t + 1] : regionEnd;
    for (let i = s; i < end; i++) {
      if (!lines[i].includes('\t')) continue;
      const c0 = (lines[i].split('\t')[0] || '').trim();
      const m = c0.match(/^2\.2\.(\d)$/);
      if (m && PART_NUM_MAP[`2.2.${m[1]}`]) return PART_NUM_MAP[`2.2.${m[1]}`];
    }
    return t === 0 ? 'business' : t === 1 ? 'technical' : t === 2 ? 'price' : 'other';
  });
  for (const it of items) {
    it.part = segPart[segOf(it._line)] || 'other';
    delete it._line;
  }

  // 6) 去重（同名同分）
  const seen = new Set();
  const uniq = [];
  for (const it of items) {
    const key = `${it.name}|${it.score}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(it);
  }

  return { found: uniq.length > 0, items: uniq, parts: buildParts(uniq, text) };
}

/**
 * 表格解析总入口：优先「列感知表格行」（真实 PDF），未命中时回退「单元格逐行」（夹具/旧文档）。
 * @param {string} text 招标文件正文
 * @returns {{found:boolean, items:Array, parts:object|null}}
 */
function parseScoringTable(text) {
  // 保留前导 '\t'（空单元格）——不可对整行 trim，否则会破坏表格行的列位。
  const lines = String(text).split(/\r?\n/);
  const tab = parseTabScoringRows(lines, text);
  if (tab && tab.found && tab.items.length >= 3) return tab;
  return parseCellPerLineTable(text);
}

/** 依据「占总分比例为 15%/55%/30%」与各项分值，汇总各部分构成 */
function buildParts(items, text) {
  const share = { business: null, technical: null, price: null };
  const re = /(商务|技术|价格)部分\s*(\d+(?:\.\d+)?)\s*分[,，]?\s*占总分比例为\s*(\d+(?:\.\d+)?)\s*%/g;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const key = m[1] === '商务' ? 'business' : m[1] === '技术' ? 'technical' : 'price';
    share[key] = { score: parseFloat(m[2]), share: parseFloat(m[3]) / 100 };
  }
  const parts = {};
  for (const key of ['business', 'technical', 'price']) {
    const list = items.filter((it) => it.part === key);
    parts[key] = {
      label: PART_LABEL_CN[key],
      count: list.length,
      itemScore: Math.round(list.reduce((s, it) => s + it.score, 0) * 100) / 100,
      declaredScore: share[key]?.score ?? null,
      share: share[key]?.share ?? null,
    };
  }
  return parts;
}

/**
 * 旧的行内写法解析（评分项与分值写在同一行）：保留为兜底。
 * @param {string[]} lines 已 trim 且非空的文本行
 */
function parseScoringRulesInline(lines) {
  const items = [];

  // 模式 A：表格行 / 条目行「评分内容 …… 10分 ……」
  //  例：1. 技术方案完整性（10分）：……
  //      技术方案（15分）……
  //      · 实施方案可行性 得 8 分
  const lineRe =
    /^[(（]?[0-9一二三四五六七八九十]+[)）.、．]?\s*(.{2,40}?)\s*[（(]?\s*([0-9]+(?:\.[0-9]+)?)\s*分\s*[)）]?\s*[:：]?\s*(.*)$/;
  for (const line of lines) {
    const m = line.match(lineRe);
    if (!m) continue;
    const name = m[1].replace(/^[、.．]/, '').trim();
    // 过滤表头/说明行（整词匹配，避免误杀「项目实施计划」等）
    if (/^(评分标准?|评分细则|序号|项目|标号|说明|备注|注)$/.test(name)) continue;
    if (!/[\u4e00-\u9fff]/.test(name)) continue; // 名称必须含中文
    const score = parseFloat(m[2]);
    const standard = m[3].trim();
    items.push({
      name,
      score,
      standard: standard || '（详见招标文件评分细则）',
      evidence: extractEvidence(line),
      category: categorize(name).key,
    });
  }

  // 模式 B：「XX分」出现在句中但行首不匹配时（如 "本项满分 10 分" 归并到上文标题）
  if (items.length === 0) {
    for (const line of lines) {
      const s = parseScore(line);
      if (s != null) {
        const nameMatch = line.match(/^(.{2,40}?)\s*(?:[（(][^）)]*[)）])?\s*[0-9]+(?:\.[0-9]+)?\s*分/);
        if (nameMatch) {
          items.push({
            name: nameMatch[1].trim(),
            score: s,
            standard: line.replace(nameMatch[0], '').trim() || '（详见招标文件评分细则）',
            evidence: extractEvidence(line),
            category: categorize(nameMatch[1]).key,
          });
        }
      }
    }
  }

  for (const it of items) {
    if (!it.part) it.part = CATEGORY_TO_PART[it.category] || 'other';
  }
  return items;
}

/**
 * 从招标文本解析评分细则。
 * 优先走「表格解析路径」（识别 PDF 压缩评分表）；当表格路径未命中时，
 * 回退到旧的行内写法解析，保持对既有文档的兼容。
 * @param {string} text 招标文件正文
 * @returns {{ ok: boolean, total: number, items: Array, byCategory: object, parts?: object, note?: string }}
 */
function parseScoringRules(text) {
  if (!text || text.length < 20) return { ok: false, total: 0, items: [], byCategory: {}, note: '文本过短' };
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const table = parseScoringTable(text);

  // 表格路径优先：只要识别到结构化的评分表（且各项名称/分值合法）即采用，
  // 避免被旧行内路径的页码/句子碎片（数量更多但全错）抢占。
  let items;
  let parts = null;
  let note;
  const tableUsable = table.found && table.items.length >= 3;
  if (tableUsable) {
    items = table.items;
    parts = table.parts;
    note = `按评分表结构解析：${items.length} 项`;
  } else {
    items = parseScoringRulesInline(lines);
    note = '按行内写法解析';
  }

  // 去重（同名同分）
  const seen = new Map();
  for (const it of items) {
    const k = `${it.name}|${it.score}`;
    if (!seen.has(k)) seen.set(k, it);
  }
  const uniq = [...seen.values()];

  // 归类汇总
  const byCategory = {};
  let total = 0;
  for (const it of uniq) {
    total += it.score;
    byCategory[it.category] = byCategory[it.category] || { label: categorize(it.name).label, count: 0, score: 0 };
    byCategory[it.category].count += 1;
    byCategory[it.category].score += it.score;
  }

  const out = { ok: uniq.length > 0, total: Math.round(total * 100) / 100, items: uniq, byCategory, note };
  if (parts) out.parts = parts;
  return out;
}

function extractEvidence(line) {
  const m = String(line).match(/(?:提供|附|提交|出具|携带)([^。；;，,]{2,40})/);
  return m ? m[1].trim() : '';
}

export { parseScoringRules };
