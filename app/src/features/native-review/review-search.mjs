const candidateLimit = 8;
const contextLimit = 30000;
const pageLimit = 12500;
const normalize = value => value.normalize('NFKC').toUpperCase();
const searchable = value => normalize(value).replace(/[\s\p{P}]/gu, '');
const pdfPage = /^(?:PDF 第\s*(\d+)\s*页|【图片 \d+】【PDF 第\s*(\d+)\s*页】)/u;
const summary = /^(?:【本地 OCR 证据】|【待核验清单】|OCR 原文与复核候选|文档覆盖)/u;

// Look up synonyms for each explicitly requested document type in the same pass.
const documentTypes = [
  [/基本情况表/u, ['投标人基本情况表', '投标人名称', '企业资质等级']],
  [/营业执照/u, ['营业执照', '统一社会信用代码', '登记机关', '经营范围', '营业期限']],
  [/资质证书|监理资质/u, ['工程监理资质证书', '工程监理综合资质', '资质证书', '资质等级', '发证机关', '市政公用工程监理']],
  [/设备清单|设备表|拟投入设备|投入的设备/u, ['拟投入的试验检测测量仪器', '仪器设备与设施名称', '设备寿命', '规格', '数量']],
  [/(?:采购|购买|购销)合同/u, ['设备仪器购买合同', '购销合同编号', '购销合同', '供应商', '购货商'], true],
  [/发票/u, ['电子发票', '普通发票', '发票号码', '开票日期', '价税合计']],
  [/合格证/u, ['产品合格证书', '产品合格证', '仪器编号', '检验员']],
  [/(?:校准|检定)(?:或检定)?证书/u, ['校准证书', '检定证书', '校准日期', '校准结果', '出厂编号']],
  [/校准说明|复校/u, ['校准说明', '复校时间间隔', '校准地点', '校准环境条件']],
];

function searchTerms(value) {
  const text = normalize(value);
  const tokens = new Set();
  for (const match of text.matchAll(/[\p{Script=Han}\s]+|[A-Z0-9][A-Z0-9./-]*/gu)) {
    const word = match[0].trim().replace(/\s+/gu, '');
    if (!word) continue;
    if (/^[\p{Script=Han}]+$/u.test(word)) {
      const characters = Array.from(word);
      for (let i = 0; i < characters.length - 1; i += 1) {
        tokens.add(characters.slice(i, i + 2).join(''));
        if (i + 2 < characters.length) tokens.add(characters.slice(i, i + 3).join(''));
      }
    } else if (word.length > 1) {
      const identifier = word.replace(/[./-]+$/u, '');
      if (identifier.length > 1) tokens.add(identifier);
    }
  }
  return tokens;
}

function searchText(block) {
  return block.text.replace(/^#{1,6}\s+PDF 第 \d+ 页正文[^\n]*\n?|^【图片 \d+】[^\n]*\n?/u, '').trim();
}

function indexSources(blocks) {
  const lookup = new Map();
  for (const block of blocks) {
    if (summary.test(block.location)) continue;
    const text = searchText(block);
    if (!text) continue;
    const page = pdfPage.exec(block.location);
    const key = page ? 'page-' + (page[1] || page[2]) : block.id;
    const source = lookup.get(key) || { index: lookup.size, page: page && Number(page[1] || page[2]), blocks: [], texts: [] };
    source.blocks.push(block);
    source.texts.push(text);
    lookup.set(key, source);
  }
  const sources = [...lookup.values()];
  for (const source of sources) {
    source.text = [...new Set(source.texts)].join('\n\n');
    source.fullSize = source.blocks.reduce((sum, block) => sum + block.text.length + 80, 0);
    source.size = Math.min(pageLimit, source.fullSize);
  }
  return sources;
}

function lexicalIndex(sources) {
  const postings = new Map();
  for (const source of sources) {
    for (const term of searchTerms(source.text)) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push(source.index);
    }
  }
  return query => {
    const scores = new Map();
    for (const term of searchTerms(query)) {
      const hits = postings.get(term);
      if (!hits?.length) continue;
      const idWeight = /[0-9]/u.test(term) ? 2.6 : 1;
      const weight = Math.log1p(sources.length / (1 + hits.length)) * idWeight;
      for (const index of hits) scores.set(index, (scores.get(index) || 0) + weight);
    }
    return [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 32).map(([index]) => index);
  };
}

function combine(lexical, semantic, sourceCount) {
  const scores = new Map();
  for (const [ranking, weight] of [[lexical, 0.62], [semantic, 0.38]]) {
    for (const [position, index] of ranking.entries()) {
      if (!Number.isInteger(index) || index < 0 || index >= sourceCount) continue;
      scores.set(index, (scores.get(index) || 0) + weight / (20 + position));
    }
  }
  return [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, candidateLimit).map(([index]) => index);
}

function pageTypeMatches(query, sources, generalRanking) {
  return documentTypes.flatMap(([pattern, terms, canContinue]) => {
    if (!pattern.test(query)) return [];
    const clues = terms.map(searchable);
    const ranked = sources.flatMap(source => {
      const text = source.searchable;
      if (!clues.slice(0, 2).some(clue => text.includes(clue))) return [];
      const score = clues.reduce((total, clue, i) => total + (text.includes(clue) ? (i === 0 ? 3 : 2) : 0), 0);
      return [{ index: source.index, score }];
    }).sort((a, b) => b.score - a.score ||
      (generalRanking.get(a.index) ?? 1000) - (generalRanking.get(b.index) ?? 1000) || a.index - b.index);
    if (!ranked.length) return [];
    const [first] = ranked;
    if (canContinue && /对应型号|型号行|合同续页/u.test(query)) {
      const page = sources[first.index].page;
      const continuation = page && sources.find(source => source.page === page + 1 &&
        /预付款|供方|需方|货到|合同金额/u.test(source.text));
      if (continuation) return [first.index, continuation.index];
    }
    return [first.index];
  });
}

function limitContext(sources) {
  let size = 0;
  return sources.filter(source => {
    if (size + source.size > contextLimit && size > 0) return false;
    size += source.size;
    return true;
  });
}

export function focusedQueries(request) {
  const query = String(request || '').trim();
  const parts = query.split(/(?:^|[\s：:；;。])(?:[1-9][0-9]?[）)]|[一二三四五六七八九十]+、)\s*/u);
  if (parts.length < 3 || parts.length > 17) return [query];
  return parts.slice(1).filter(part => part.trim()).map(part => part.trim());
}

/** @param {import('../../types/electron-api').DesktopBridge['file']} fileBridge */
export function semanticRanker(fileBridge) {
  if (!fileBridge?.rankReviewPages) return undefined;
  return async (pages, queries, signal) => {
    const id = globalThis.crypto.randomUUID();
    const cancel = () => { fileBridge.cancelRankReviewPages(id).catch(() => {}); };
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await fileBridge.rankReviewPages(id, pages, queries);
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
}

export function prepareReviewSearch(blocks) {
  const sources = indexSources(blocks);
  const lexical = lexicalIndex(sources);
  for (const source of sources) source.searchable = searchable(source.text);
  return (queries, semantic, signal) => searchPrepared(sources, lexical, queries, semantic, signal);
}

export function selectReviewCandidates(blocks, queries, semantic, signal) {
  return prepareReviewSearch(blocks)(queries, semantic, signal);
}

async function searchPrepared(sources, lexical, queries, semantic, signal) {
  if (!sources.length) return { mode: 'empty', indexed: 0, selected: queries.map(() => []) };
  if (sources.length <= candidateLimit && sources.every(source => source.fullSize <= pageLimit) &&
      sources.reduce((size, source) => size + source.size, 0) <= contextLimit) {
    return { mode: 'all', indexed: sources.length, selected: queries.map(() => sources) };
  }
  let vectors = [];
  if (semantic) {
    try {
      vectors = await semantic(sources.map(source => source.text), queries.map(query => query.slice(0, 2800)), signal);
    } catch {
      signal?.throwIfAborted();
    }
  }
  signal?.throwIfAborted();
  const selected = queries.map((query, i) => {
    const combined = combine(lexical(query), vectors[i] || [], sources.length);
    const ranks = new Map(combined.map((index, rank) => [index, rank]));
    const typed = pageTypeMatches(query, sources, ranks);
    const selectedIndexes = [...new Set([...typed, ...combined])].slice(0, candidateLimit);
    return limitContext(selectedIndexes.map(index => sources[index]));
  });
  return { mode: vectors.some(ranking => ranking?.length) ? 'hybrid' : 'lexical', indexed: sources.length, selected };
}

export function candidateBlocks(sources, query) {
  const terms = searchTerms(query);
  return sources.flatMap(source => {
    const size = block => block.text.length + 80;
    if (source.fullSize <= pageLimit) return source.blocks;
    const ranked = source.blocks.map(block => {
      const words = searchTerms(searchText(block));
      const score = [...terms].reduce((total, term) => total + (words.has(term) ? 1 : 0), 0);
      return { block, score };
    }).sort((a, b) => b.score - a.score);
    const kept = new Set();
    let total = 0;
    for (const { block } of ranked) {
      if (total + size(block) > pageLimit) continue;
      kept.add(block);
      total += size(block);
    }
    return source.blocks.filter(block => kept.has(block));
  });
}
