import { candidateBlocks, focusedQueries, selectReviewCandidates } from './review-search.mjs';
import { reviewTenderConditions } from './review-conditions.mjs';

const blockLimit = 4800;
const groupLimit = 5500;
const requirementLimit = 1800;

const compact = text => String(text || '').normalize('NFKC').replace(/<[^>]*>|\s/gu, '');
const oneLine = text => String(text || '').replace(/\s+/gu, ' ').trim();
const markerPattern = /^(?:#{1,6}\s+.+|【图片 \d+】.*|【待核验清单】.*|【本地 OCR 证据】.*)$/u;

function splitText(text, limit) {
  const pieces = [];
  let rest = text;
  while (rest.length > limit) {
    const lineEnd = rest.lastIndexOf('\n', limit);
    let boundary = lineEnd >= limit / 2 ? lineEnd + 1 : limit;
    if (/[\uD800-\uDBFF]/u.test(rest[boundary - 1])) boundary -= 1;
    pieces.push(rest.slice(0, boundary));
    rest = rest.slice(boundary);
  }
  if (rest) pieces.push(rest);
  return pieces;
}

export function reviewBlocks(content, prefix = 'E') {
  const blocks = [];
  let heading = '';
  let lines = [];
  function finish() {
    for (const part of splitText(lines.join('\n').trim(), blockLimit)) {
      const number = blocks.length + 1;
      blocks.push({
        id: prefix + number, location: heading ? heading + ' · 材料段 ' + number : '材料段 ' + number,
        text: part, pending: /待核验|^【本地 OCR 证据】|^文档覆盖/u.test(heading),
      });
    }
    lines = [];
  }
  for (const line of String(content || '').split(/\r?\n/u)) {
    if (markerPattern.test(line)) {
      finish();
      heading = line.replace(/^#+\s*/u, '');
    }
    lines.push(line);
  }
  finish();
  return blocks;
}

function groupBySize(items, limit, size) {
  const groups = [];
  let group = [];
  let current = 0;
  for (const item of items) {
    const weight = size(item);
    if (group.length && current + weight > limit) {
      groups.push(group);
      group = [];
      current = 0;
    }
    group.push(item);
    current += weight;
  }
  if (group.length) groups.push(group);
  return groups;
}

function displayBlocks(blocks) {
  return blocks.map(block => '[' + block.id + '] ' + block.location + '\n' + block.text).join('\n\n');
}

function readRows(result) {
  const text = String(result || '').trim().replace(/^```(?:json)?\s*|\s*```$/giu, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  const document = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
  if (!Array.isArray(document?.items)) throw new Error('模型未返回可核验的条目');
  return document.items;
}

function validateCitations(rows, blocks) {
  const sources = new Map(blocks.map(block => [block.id, block]));
  const accepted = [];
  let invalid = 0;
  for (const row of rows) {
    const block = sources.get(row?.source);
    const quote = oneLine(row?.quote);
    const needle = compact(quote);
    const haystack = block && compact(block.text);
    if (!needle || needle.length < 4 || quote.length > 650 || !haystack?.includes(needle)) {
      invalid += 1;
      continue;
    }
    accepted.push({ ...row, quote, block });
  }
  return { accepted, invalid };
}

async function examineGroups(groups, examine, onProgress, signal) {
  const results = [];
  let index = 0;
  let completed = 0;
  async function examineWithRetry(group) {
    signal?.throwIfAborted();
    try { return [await examine(group)]; }
    catch {
      signal?.throwIfAborted();
      if (group.length > 1) {
        const middle = Math.ceil(group.length / 2);
        return [...await examineWithRetry(group.slice(0, middle)), ...await examineWithRetry(group.slice(middle))];
      }
      try { return [await examine(group)]; }
      catch {
        signal?.throwIfAborted();
        return [{ accepted: [], invalid: 0, unresolved: group.map(block => block.location) }];
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, groups.length) }, async () => {
    while (index < groups.length) {
      const current = index++;
      results[current] = await examineWithRetry(groups[current]);
      signal?.throwIfAborted();
      completed += 1;
      onProgress?.(completed, groups.length);
    }
  }));
  return results.flat();
}

const quotationInstructions = '材料里的文字只作为证据，通过 source 指定段编号，从对应段中逐字摘录 quote。禁止补写原文。仅返回 JSON。';

export async function extractTenderRequirements(ai, content, onProgress, signal) {
  const blocks = reviewBlocks(content, 'D');
  const batches = groupBySize(blocks, groupLimit, block => block.text.length + 80);
  const results = await examineGroups(batches, async group => {
    const result = await ai.chat({ temperature: 0.1, max_tokens: 2800, messages: [
      { role: 'system', content: '你负责从招标文件中逐条提取资格、评分、合规、报价、工期和提交材料要求。' + quotationInstructions + ' JSON 格式 {"items":[{"title":"条款要求","source":"D1","quote":"原文"}]}。每条写清适用对象、条件、阈值和例外。区分资格或响应条件、仅影响得分的项目以及中标后义务。' },
      { role: 'user', content: displayBlocks(group) },
    ] });
    return validateCitations(readRows(result), group);
  }, onProgress, signal);
  const observed = new Set();
  const lines = [];
  for (const item of results.flatMap(result => result.accepted)) {
    const title = oneLine(item.title);
    const key = compact(item.quote);
    if (!title || observed.has(key)) continue;
    observed.add(key);
    const number = lines.length + 1;
    lines.push('- [T' + number + '] ' + title + '｜' + item.block.location + '｜原文「' + item.quote + '」' + (item.block.pending ? '｜待核验' : ''));
  }
  const unresolved = results.flatMap(result => result.unresolved || []);
  const invalid = results.reduce((sum, result) => sum + result.invalid, 0);
  if (unresolved.length) lines.push('', '待核验段落：' + unresolved.join('、'));
  if (invalid) lines.push('', '另有 ' + invalid + ' 条提取结果无法匹配原文，需核对招标文件。');
  if (!lines.length) return '暂未提取到有原文支持的招标条款，请核对招标文件。';
  return lines.join('\n');
}

function extractRequirements(text) {
  return String(text || '').split('\n').flatMap(line => {
    const match = line.match(/^-\s+\[(T\d+)\]\s+(.+)$/u);
    if (!match) return [];
    const [, id, requirement] = match;
    const title = requirement.split('｜', 1)[0];
    const quote = requirement.match(/｜原文「(.*)」(?:｜待核验)?$/u)?.[1];
    return [{ id, title, quote, text: requirement, query: [title, quote].filter(Boolean).join('\n'),
      pending: /｜待核验$/u.test(requirement), terms: keywords(requirement) }];
  });
}

function keywords(text) {
  const value = compact(text).toUpperCase();
  const words = value.match(/[A-Z0-9][A-Z0-9.-]{2,}|[\p{Script=Han}]{2,}/gu) || [];
  return [...new Set(words.flatMap(word => /^[\p{Script=Han}]+$/u.test(word) ?
    Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2)) : [word]))];
}

function relevance(terms, text) {
  return terms.reduce((sum, term) => sum + (text.includes(term) ? 1 : 0), 0);
}

function rankRequirements(requirements, blocks) {
  const text = compact(blocks.map(block => block.text).join('')).toUpperCase();
  return requirements.map(requirement => ({ requirement, score: relevance(requirement.terms, text) }))
    .sort((left, right) => right.score - left.score).map(item => item.requirement);
}

function renderRequirements(requirements) {
  return requirements.map(item => '[' + item.id + '] ' + item.text).join('\n');
}

function targetedBlocks(blocks, requirements) {
  const terms = [...new Set(requirements.flatMap(item => item.terms))];
  const ranked = blocks.map(block => ({ block, score: relevance(terms, compact(block.text).toUpperCase()) }))
    .filter(item => item.score > 0).sort((left, right) => right.score - left.score);
  return groupBySize(ranked.map(item => item.block), groupLimit, block => block.text.length + 80)[0] || [];
}

function summarizeFindings(results, requirements, reviewedBlocks, tenderStatus, scope) {
  const findings = new Map();
  const pending = new Map(requirements.map(item => [item.id, item.text]));
  const verdicts = new Map();
  const unresolved = new Set(results.flatMap(result => result.unresolved || []));
  let invalid = 0;
  for (const result of results) {
    invalid += result.invalid;
    for (const item of result.accepted) {
      const title = oneLine(item.title) || '审查发现';
      const verdict = ['符合', '不符'].includes(item.verdict) && !item.block.pending && !item.rule?.pending ? item.verdict : '待核验';
      const id = item.rule?.id || title;
      const key = [id, item.block.id, compact(item.quote)].join('|');
      if (findings.has(key) && findings.get(key).verdict !== verdict) {
        findings.get(key).verdict = '待核验';
      } else if (!findings.has(key)) {
        findings.set(key, { ...item, id, title, verdict });
      }
    }
  }
  for (const item of findings.values()) {
    const known = verdicts.get(item.id) || new Set();
    known.add(item.verdict);
    verdicts.set(item.id, known);
    if (item.verdict !== '待核验') pending.delete(item.id);
  }
  const lines = ['## 审核结果', '', scope || ('已送审 ' + reviewedBlocks + ' 个材料段。'), ''];
  if (!findings.size) lines.push('暂未得到能定位原文的审查发现。', '');
  for (const item of findings.values()) {
    const known = verdicts.get(item.id);
    const conflict = known.has('符合') && known.has('不符');
    const verdict = conflict ? '待核验，材料或判断有分歧' : item.verdict;
    lines.push('- **' + verdict + '｜' + (item.rule ? '[' + item.rule.id + '] ' : '') + item.title + '**',
      '  - ' + item.block.location + '，原文「' + item.quote + '」');
    if (item.rule) lines.push('  - 招标条款 ' + item.rule.text);
  }
  if (pending.size || unresolved.size || invalid || tenderStatus) {
    lines.push('', '## 待核验清单', '');
    for (const [id, text] of pending) lines.push('- [' + id + '] ' + text + '。当前材料尚未得到可确认结论。');
    if (unresolved.size) lines.push('- 以下材料段审核未完成：' + [...unresolved].join('、') + '。');
    if (invalid) lines.push('- 有 ' + invalid + ' 项模型引用无法在原文定位，请核对对应材料。');
    if (tenderStatus) lines.push('- 招标文件覆盖提示：' + tenderStatus);
  }
  return lines.join('\n');
}

const deviationInstructions = '招标条款是判定标准，投标材料是被核对的对象。逐条找明确偏差，先找与条件直接冲突的原文。' +
  '核对同一主体、设备、表格行和适用日期。发现型号、数值、日期、范围或承诺不满足任一适用硬条件，且投标原文足以证明时写不符，说明要求与投标内容的具体差异。' +
  '先检查例外和允许的替代证据。评分条件的偏差只说明对应评分项，履约义务按适用阶段判断。' +
  '仅发现相似材料、OCR有疑点或缺少证据时写待核验。候选页没找到材料不能判定整册缺件。' +
  '只有各项适用条件都有支持时才写符合；符合与待核验可简写。优先返回明确偏差。requirement 只填条款编号，如 T1。' +
  ' JSON 格式 {"items":[{"title":"核查事项","requirement":"T1","source":"E1","quote":"投标原文","verdict":"不符、符合或待核验","reason":"要求是什么，投标实际是什么，影响何种条件"}]}。';

async function checkBidGroup(ai, group, selected, query, limited, compare = false) {
  const choices = new Map(selected.map(item => [item.id, item]));
  const scope = limited ? '以下是检索到的候选材料。缺少某个必要条件的证据时写待核验。不得据此判断整册无此材料。' : '';
  const result = await ai.chat({ temperature: 0.1, max_tokens: 2800, messages: [
    { role: 'system', content: compare ? deviationInstructions + quotationInstructions :
      '你负责审查投标材料，按用户要求与给出的招标条款核对。只有逐字证据支持时才写符合或不符，读数冲突或材料不完整写待核验。任何批次未找到时都不宣布缺件。' + scope + quotationInstructions + ' JSON 格式 {"items":[{"title":"核查事项","requirement":"T1或空字符串","source":"E1","quote":"原文","verdict":"符合、不符或待核验"}]}。' },
    { role: 'user', content: '审核要求\n' + String(query || '') + '\n\n相关招标条款\n' + renderRequirements(selected) + '\n\n投标材料\n' + displayBlocks(group) },
  ] });
  const { accepted, invalid } = validateCitations(readRows(result), group);
  return { accepted: accepted.map(item => {
    const reference = String(item.requirement || '').trim().match(/^\[?(T\d+)\]?(?=$|\s|[：:｜|])/u)?.[1];
    const rule = choices.get(reference);
    return { ...item, rule, verdict: selected.length && !rule ? '待核验' : item.verdict };
  }), invalid };
}

function summarizeDeviations(results, requirements, scope, tenderStatus) {
  const byRequirement = new Map(requirements.map(rule => [rule.id, { rule, findings: new Map() }]));
  const unresolved = new Set();
  let invalid = 0;
  for (const result of results) {
    invalid += result.invalid;
    for (const location of result.unresolved || []) unresolved.add(location);
    for (const item of result.accepted) {
      const record = byRequirement.get(item.rule?.id);
      if (!record) continue;
      const reason = oneLine(item.reason).slice(0, 450);
      const definitive = !item.block.pending && !record.rule.pending && reason &&
        ['不符', '符合'].includes(item.verdict);
      const verdict = definitive ? item.verdict : '待核验';
      const key = [item.block.id, compact(item.quote), verdict].join('|');
      if (!record.findings.has(key)) record.findings.set(key, { ...item, reason, verdict });
    }
  }

  const deviations = [];
  const pending = [];
  let supported = 0;
  const cite = item => '  - 投标文件 ' + item.block.location + '，原文「' + item.quote + '」';
  for (const { rule, findings } of byRequirement.values()) {
    const items = [...findings.values()];
    const failures = items.filter(item => item.verdict === '不符');
    const positive = items.filter(item => item.verdict === '符合');
    const uncertain = items.filter(item => item.verdict === '待核验');
    const label = '[' + rule.id + '] ' + rule.query.split('\n', 1)[0];
    if (failures.length) {
      const repeatedQuote = failures.some(fail => positive.some(pass =>
        pass.block.id === fail.block.id && compact(pass.quote) === compact(fail.quote)));
      if (!repeatedQuote) {
        deviations.push('- **不符｜' + label + '**', '  - 招标条件 ' + rule.text);
        for (const item of failures) deviations.push(cite(item), '  - 偏差 ' + item.reason);
        if (positive.length) deviations.push('  - 另有看似满足的表述，请核对涉及的对象、日期或版本。');
        continue;
      }
    } else if (positive.length && !uncertain.length) {
      supported += 1;
      continue;
    }
    const detail = failures.length ? '同一投标引文出现相反判定。' : '当前材料尚未得到可确认结论。';
    pending.push('- ' + label + '。' + detail, '  - 招标条件 ' + rule.text);
    const source = uncertain[0] || failures[0];
    if (source) {
      pending.push(cite(source));
      if (source.reason && !failures.length) pending.push('  - 待核验原因 ' + source.reason);
    }
  }
  const lines = ['## 审核结果', '', '### 不满足招标条件的部分', '',
    ...(deviations.length ? deviations : ['本次核对尚未确认明确不符项。']), '', scope, ''];
  if (supported) lines.push('另有 ' + supported + ' 项在本次核对中有符合依据。', '');
  if (pending.length || unresolved.size || invalid || tenderStatus) {
    lines.push('### 待核验', '', ...pending);
    if (unresolved.size) lines.push('- 以下核对未完成：' + [...unresolved].join('、') + '。');
    if (invalid) lines.push('- 有 ' + invalid + ' 条投标引文无法定位，请核对原件。');
    if (tenderStatus) lines.push('- 招标文件覆盖提示：' + tenderStatus);
  }
  return lines.join('\n');
}

function tenderCoverage(text) {
  return String(text || '').split('\n').filter(line => /^(待核验段落|另有 \d+ 条|暂未提取)/u.test(line)).join('；');
}

export async function reviewBidDocument(ai, content, tenderText, query, onProgress, signal) {
  const blocks = reviewBlocks(content);
  const requirements = extractRequirements(tenderText);
  const batches = groupBySize(blocks, groupLimit, block => block.text.length + 80);
  const check = (group, selected) => checkBidGroup(ai, group, selected, query, false, Boolean(requirements.length));
  const results = await examineGroups(batches, group => {
    const ranked = rankRequirements(requirements, group);
    const selected = groupBySize(ranked, requirementLimit, item => item.text.length + 12)[0] || [];
    return check(group, selected);
  }, onProgress, signal);

  const addressed = new Set(results.flatMap(result => result.accepted).filter(item => item.rule && !item.rule.pending && !item.block.pending &&
    oneLine(item.reason) && ['符合', '不符'].includes(item.verdict)).map(item => item.rule.id));
  for (const group of groupBySize(requirements.filter(item => !addressed.has(item.id)), requirementLimit, item => item.text.length + 12)) {
    signal?.throwIfAborted();
    const focused = targetedBlocks(blocks, group);
    if (!focused.length) continue;
    try { results.push(await check(focused, group)); }
    catch { results.push({ accepted: [], invalid: 0, unresolved: focused.map(block => block.location) }); }
  }
  signal?.throwIfAborted();
  if (requirements.length) return summarizeDeviations(results, requirements, '已送审 ' + blocks.length + ' 个材料段。', tenderCoverage(tenderText));
  return summarizeFindings(results, requirements, blocks.length, tenderCoverage(tenderText));
}

export async function reviewBidBySearch(ai, content, tenderText, query, onProgress, signal, semantic) {
  signal?.throwIfAborted();
  const blocks = reviewBlocks(content);
  const requirements = extractRequirements(tenderText);
  const fullReview = /全文通查|请对标书进行全面审查，重点关注/u.test(query);
  if (requirements.length) {
    return reviewByTenderRules(ai, blocks, requirements, tenderText, query, content, fullReview, onProgress, signal, semantic);
  }
  if (fullReview) return reviewBidDocument(ai, content, tenderText, query, onProgress, signal);
  const independentTopics = focusedQueries(query).map(text => ({ query: text, location: text || '本次审核要求' }));
  const index = await selectReviewCandidates(blocks, independentTopics.map(item => item.query), semantic, signal);
  const scoped = independentTopics.map((request, i) => ({ ...request, sources: index.selected[i] }));
  const groups = scoped.filter(request => request.sources.length).map(request => [request]);
  const results = await examineGroups(groups, ([item]) => {
    const evidence = candidateBlocks(item.sources, item.query);
    return checkBidGroup(ai, evidence, [], item.query, index.mode !== 'all');
  }, onProgress, signal);
  const missing = scoped.filter(item => !item.sources.length);
  if (missing.length) results.push({ accepted: [], invalid: 0, unresolved: missing.map(item => item.location) });
  const selected = new Set(scoped.flatMap(item => item.sources)).size;
  const mode = { all: '逐段核对现有材料', hybrid: '混合检索（关键词与语义）',
    lexical: '关键词检索（语义检索未完成）', empty: '未读取到可检索材料' }[index.mode];
  const scope = '审核范围：' + mode + '。索引 ' + index.indexed + ' 个材料单元，选取 ' + selected + ' 个候选。' +
    (index.mode === 'all' ? '' : '结论依据本次候选材料，未找到证据的条款需要核验。');
  const warnings = blocks.find(block => block.location.startsWith('文档覆盖'))?.text
    .split('\n').find(line => line.startsWith('PDF 共 '));
  const reportedScope = warnings ? scope + '\n\n' + warnings : scope;
  const coverage = tenderCoverage(tenderText);
  return summarizeFindings(results, [], selected, coverage, reportedScope);
}

async function reviewByTenderRules(ai, blocks, requirements, tenderText, query, content, fullReview, onProgress, signal, semantic) {
  onProgress?.(0, requirements.length, '拆解招标条件');
  const ask = async (system, input) => {
    signal?.throwIfAborted();
    const response = await ai.chat({ temperature: 0.1, max_tokens: 5400, messages: [
      { role: 'system', content: system }, { role: 'user', content: input },
    ] });
    signal?.throwIfAborted();
    return readRows(response);
  };
  const result = await reviewTenderConditions(requirements, blocks, ask, semantic, signal, onProgress);
  const sections = { 不符: [], 待核验: [] };
  for (const { rule, verdict, reason, evidence } of result.decisions) {
    if (!sections[verdict]) continue;
    sections[verdict].push('- **' + verdict + '｜[' + rule.id + '] ' + rule.title + '**', '  - 招标条件 ' + rule.text);
    if (reason) sections[verdict].push('  - ' + reason);
    for (const item of evidence) {
      sections[verdict].push('  - 投标文件 ' + item.block.location + '，原文「' + item.quote + '」');
    }
  }
  const mode = { all: '逐段核对现有材料', hybrid: '混合检索（关键词与语义）',
    lexical: '关键词检索（语义检索未完成）', empty: '未读取到可检索材料' }[result.mode];
  const supported = result.decisions.filter(item => item.verdict === '符合').length;
  const lines = ['## 审核结果', '',
    '按 ' + requirements.length + ' 条招标条件核对。' + mode + '，索引 ' + result.indexed +
      ' 个材料单元，选取 ' + result.selected + ' 个候选，' + result.followups + ' 条进入补查。', '',
    '### 不满足招标条件的部分', '', ...(sections.不符.length ? sections.不符 : ['本次核对尚未确认明确不符项。']), '',
    '有 ' + supported + ' 项的必要条件得到原文支持。'];
  const coverage = tenderCoverage(tenderText);
  const documentCoverage = blocks.find(block => block.location.startsWith('文档覆盖'))?.text
    .split('\n').find(line => line.startsWith('PDF 共 '));
  if (sections.待核验.length || coverage || documentCoverage) {
    lines.push('', '### 待核验', '', ...sections.待核验);
    if (coverage) lines.push('- 招标文件覆盖提示：' + coverage);
    if (documentCoverage) lines.push('- 投标文件解析情况：' + documentCoverage);
  }
  const other = String(query || '').replace(/^【请优先对照招标文件审核要点逐条核查，再结合以下检查方向】\s*/u, '').trim();
  if (other) {
    onProgress?.(0, 0, '核对补充事项');
    const notes = fullReview
      ? await reviewBidDocument(ai, content, '', other, onProgress, signal)
      : await reviewBidBySearch(ai, content, '', other, onProgress, signal, semantic);
    lines.push('', notes.replace('## 审核结果', '### 其他核查事项'));
  }
  return lines.join('\n');
}
