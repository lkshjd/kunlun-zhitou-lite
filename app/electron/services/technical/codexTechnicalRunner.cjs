const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { runCodexTurn } = require('../codex/codexRunner.cjs');
const { withKbProxy } = require('../codex/kbProxy.cjs');
const { withDiagramBridge } = require('./diagramRenderer.cjs');
const { createRemoteKbClient } = require('../remoteKbClient.cjs');
const { createDocIndexService } = require('../docIndexService.cjs');
const { readRegular } = require('../business/evidenceMemory.cjs');
const { chapterSchema } = require('./chapterStore.cjs');
const { technicalActivity } = require('./technicalActivity.cjs');
const { normalizeStyle, paperSizes } = require('../export/styleStore.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { resolvePythonRuntime, pythonEnvironment, pythonScriptArgs } = require('../business/pythonBridge.cjs');
const { Type } = require('typebox');
const { Value } = require('typebox/value');

const object = fields => Type.Object(fields, { additionalProperties: false });
const text = Type.String({ minLength: 1, pattern: '\\S' });
const clause = object({ title: text, quote: text, detail: text });
const clauses = Type.Array(clause);
const outline = object({ chapters: Type.Array(object({
  id: Type.Optional(Type.String()), title: text, level: Type.Integer({ minimum: 1, maximum: 6 }),
}), { minItems: 1 }) });
const body = object({ text });

function normalizedSpans(value, track = false) {
  const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'});
  const chunks = [];
  const starts = [], ends = [];
  for (const {segment, index} of graphemes.segment(value)) {
    const part = segment.normalize('NFKC').replace(/\s/gu, '');
    if (!part) continue;
    chunks.push(part);
    if (track) for (let i = 0; i < part.length; i++) { starts.push(index); ends.push(index + segment.length); }
  }
  return {text:chunks.join(''), starts, ends};
}

function grounded(items, tender, allowUnquoted = false) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const verified = [];
  let source;
  for (const item of items) {
    if (allowUnquoted && typeof item?.quote === 'string' && !item.quote.trim() &&
      Value.Check(clause, { ...item, quote: '未引用' })) {
      verified.push({title:item.title, quote:'', detail:item.detail});
      continue;
    }
    if (!Value.Check(clause, item)) continue;
    const { title, detail } = item;
    let { quote } = item;
    if (!tender.includes(quote)) {
      source ??= normalizedSpans(tender, true);
      const query = normalizedSpans(quote).text;
      if (!query) continue;
      let offset = source.text.indexOf(query);
      // A match must cover whole original graphemes (not half of a compatibility ligature).
      while (offset >= 0) {
        const last = offset + query.length - 1;
        if (source.starts[offset] !== source.starts[offset - 1] && source.ends[last] !== source.ends[last + 1]) break;
        offset = source.text.indexOf(query, offset + 1);
      }
      if (offset < 0) continue;
      quote = tender.slice(source.starts[offset], source.ends[offset + query.length - 1]);
    }
    if (seen.has(quote)) continue;
    seen.add(quote);
    verified.push({ title, quote, detail });
  }
  return verified;
}

function chapterMeta({ id, title, level, mode, strength, reference, targetWords, guidance }) {
  return { id, title, level, mode, strength, reference, ...(targetWords === undefined ? {} : {targetWords}),
    ...(guidance === undefined ? {} : {guidance}) };
}

function restoreChapters(proposal, previous) {
  const originals = new Map(previous.map(c => [c.id, c]));
  if (originals.size !== previous.length) throw new Error('原目录章节编号重复');
  let level = 0;
  const chapters = proposal.map(item => {
    if (!previous.length) {
      level = Math.min(item.level, level + 1);
      return {id:randomUUID(), title:item.title.trim(), level, mode:'ai_free', strength:'moderate', reference:''};
    }
    if (item.level > level + 1) throw new Error('目录层级不能跳级');
    level = item.level;
    const old = originals.get(item.id);
    if (item.id && !old) throw new Error('目录引用了未知或重复的章节编号');
    originals.delete(item.id);
    const base = old ? chapterMeta(old) : { id: randomUUID(), mode: 'ai_free', strength: 'moderate', reference: '' };
    return { ...base, title: item.title.trim(), level };
  });
  if (originals.size) throw new Error('修改目录遗漏原章节，未采用该提案');
  return chapters;
}

const isSolutionDocType = type => type === '标书方案' || type === '技术资料';

async function history(ctx, keyword, limit) {
  const { index, signal, onProgress } = ctx;
  signal?.throwIfAborted();
  if (!keyword?.trim()) throw new Error('请输入历史方案检索关键词');
  onProgress?.(`检索历史方案 · ${keyword}`);
  const hits = await index.search({ keyword: keyword.trim(), type: '标书方案' }, { signal });
  signal?.throwIfAborted();
  const seen = new Set();
  const sources = [];
  for (const hit of hits) {
    const id = hit.doc_id;
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) || (hit.doc_type && !isSolutionDocType(hit.doc_type))) continue;
    seen.add(id);
    try {
      const info = await index.info(id, { signal });
      signal?.throwIfAborted();
      if (info.doc_id !== id || (info.doc_type && !isSolutionDocType(info.doc_type))) continue;
      const original = await index.excerpt(id, keyword.trim(), info, { signal });
      signal?.throwIfAborted();
      if (!original?.trim()) continue;
      sources.push({ docId: id, label: info.subject || hit.subject || `历史方案 ${id}`, text: original });
      if (sources.length >= limit) break;
    } catch {
      signal?.throwIfAborted();
      onProgress?.(`历史方案 ${id} 原文不可读，跳过`);
    }
  }
  return sources;
}

// Detect copied runs even when the model has only changed punctuation or spacing.
function copied(bodyText, originals) {
  const normalize = value => value.normalize('NFKC').replace(/[\s\p{P}]/gu, '');
  const output = normalize(bodyText);
  const runs = new Set();
  for (let i = 0; i + 40 <= output.length; i++) runs.add(output.slice(i, i + 40));
  return originals.some(original => {
    const source = normalize(original);
    if (source && output === source) return true;
    for (let i = 0; i + 40 <= source.length; i++) if (runs.has(source.slice(i, i + 40))) return true;
    return false;
  });
}

const instructions = {
  analyze: '抽取技术评分、范围、实质响应、废标与暗标等适用要求。',
  outline: '围绕招文评分点和实际响应要求编排全新目录。',
  reoutline: '修订当前目录，每个原 ID 恰好保留一次；新增章节 ID 为空。',
  generate: '仅写目标章节正文。参照 request.chapters 守住本章边界，不与其它章节大段重复；适合清单或对照展示的内容可直接使用 Markdown 表格和加粗重点。可检索历史方案，禁止沿用旧项目信息或照抄。',
  revise: '仅修改所给正文，保留用户未要求变动的事实与参数。',
  ask: '仅据当前招文回答问题，附逐字连续引文；没有证据时 clauses 留空。',
  chat: '依据用户要求自由共编：用 tech_kit.py 读取并修改当前真实文档，完成后自检。',
};
const schemas = { analyze: object({ clauses }), ask: object({ text, clauses }),
  outline, reoutline: outline, generate: body, revise: body };
const hash = value => createHash('sha256').update(value).digest('hex');
const jobs = new Set();
const exec = promisify(execFile);
const maxChapterBytes = 100 * 1024 ** 2;
const maxThreadTurns = 6;
const maxThreadInput = 120_000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

async function folder(parent, name) {
  const dir = path.join(parent, name);
  await fs.mkdir(dir, { recursive: true });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('技术标工作区目录无效');
  return dir;
}

async function write(file, data, readOnly = false) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  if (readOnly) {
    const previous = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (previous) {
      if (!previous.isFile() || previous.nlink !== 1) throw new Error('技术标输入路径无效');
      if (Buffer.from(data).equals(await fs.readFile(file))) {
        await fs.chmod(file, 0o444);
        return;
      }
    }
  }
  try {
    await fs.writeFile(tmp, data, { flag: 'wx' });
    if (readOnly) {
      const old = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (old) {
        if (!old.isFile() || old.nlink !== 1) throw new Error('技术标输入路径无效');
        await fs.chmod(file, 0o600);
      }
    }
    await fs.rename(tmp, file);
    if (readOnly) await fs.chmod(file, 0o444);
  } finally { await fs.rm(tmp, { force: true }); }
}

async function references(audit, index, signal) {
  const bytes = await readRegular(audit, 1024 * 1024);
  const seen = new Set();
  const found = [];
  for (const line of String(bytes || '').split('\n').filter(Boolean)) {
    signal.throwIfAborted();
    const { doc_id: docId, keyword } = JSON.parse(line);
    const key = JSON.stringify([docId, keyword]);
    if (!Number.isSafeInteger(docId) || docId < 1 || typeof keyword !== 'string' || keyword.length > 128 || seen.has(key)) continue;
    seen.add(key);
    const info = await index.info(docId, { signal });
    if (info.doc_id !== docId || !isSolutionDocType(info.doc_type)) continue;
    const text = await index.excerpt(docId, keyword, info, { signal });
    if (text?.trim()) found.push({ docId, label: info.subject || '历史方案 ' + docId, text });
  }
  return found;
}

function validChapters(chapters) {
  if (!Array.isArray(chapters)) throw new Error('共编目录格式无效');
  const seen = new Set();
  let level = 0;
  return chapters.map(chapter => {
    if (!Value.Check(chapterSchema, chapter) || chapter.level > level + 1 || seen.has(chapter.id) || chapter.id in Object.prototype ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(chapter.id)) throw new Error('共编章节编号、层级或元数据无效');
    seen.add(chapter.id);
    level = chapter.level;
    return chapterMeta(chapter);
  });
}

async function prepareChat(ctx, work, tools) {
  const technical = ctx.technical ?? {};
  const chapters = validChapters(technical.chapters ?? []);
  const stylePreset = normalizeStyle(technical.stylePreset ?? {});
  const book = { chapters, clauses: technical.clauses ?? [], analysis: technical.analysis ?? '',
    preferences: technical.preferences ?? {}, blind: stylePreset.blind,
    strictBlind: stylePreset.strictBlind, blindKeywords: ctx.blindKeywords ?? [],
    stylePreset, paper: paperSizes[stylePreset.page.paper] };
  const chapterDir = await folder(work, 'chapters');
  await folder(work, 'drafts');
  const bookFile = path.join(work, 'book.json');
  const replyFile = path.join(work, 'reply.md');
  const originals = new Map();
  for (const entry of await fs.readdir(chapterDir, { withFileTypes: true })) {
    if (!/^[a-zA-Z0-9_-]{1,80}\.docx$/u.test(entry.name)) continue;
    if (!entry.isFile()) throw new Error('共编章节目录含不安全的文件');
    await fs.rm(path.join(chapterDir, entry.name));
  }
  await fs.rm(replyFile, { force: true });
  for (const chapter of chapters) {
    ctx.signal.throwIfAborted();
    if (!technical.documents?.[chapter.id]) continue;
    const bytes = Buffer.from(await ctx.readChapter(chapter.id));
    if (bytes.length > maxChapterBytes) throw new Error('章节文档过大，无法同步到共编工作区');
    originals.set(chapter.id, hash(bytes));
    await write(path.join(chapterDir, chapter.id + '.docx'), bytes);
  }
  await write(bookFile, JSON.stringify(book));
  for (const [source, name] of [['tech_kit.py', 'tech_kit.py'], ['wordExport.py', 'wordExport.py'],
    ['../business/mergeDocx.py', 'mergeDocx.py'], ['../export/templateStyle.py', 'templateStyle.py'],
    ['../export/paragraphFormat.py', 'paragraphFormat.py'], ['../export/wordCore.py', 'wordCore.py']]) {
    await write(path.join(tools, name), await fs.readFile(path.join(__dirname, source)), true);
  }
  return {book, bookFile, replyFile, chapterDir, originals};
}

async function checkChat(work, sources, signal) {
  const { python, sitePackages } = resolvePythonRuntime();
  // Run trusted app code, not a writable copy left behind by the Agent.
  const script = path.join(__dirname, 'tech_kit.py').replace(/app\.asar([\\/])/u, 'app.asar.unpacked$1');
  const pending = exec(python, pythonScriptArgs(script, '--workspace-root', path.dirname(work), 'check', '--excerpts-stdin'),
    { cwd: path.dirname(script), env: pythonEnvironment(sitePackages), windowsHide: true, signal, timeout: 60000, maxBuffer: 4 * 1024 ** 2 });
  pending.child.stdin.on('error', () => {});
  pending.child.stdin.end(JSON.stringify(sources.map(source => source.text)));
  return JSON.parse((await pending).stdout);
}

async function collectChat(ctx, chat, work, output, index, audit) {
  const { signal, tender } = ctx;
  const {book: initial, bookFile, replyFile, chapterDir, originals} = chat;
  for (const dir of [work, chapterDir]) {
    if (!(await fs.lstat(dir)).isDirectory() || await fs.realpath(dir) !== dir) throw new Error('共编工作区路径已改变');
  }
  let reply = (await readRegular(replyFile, 256 * 1024))?.toString('utf8').trim();
  if (!reply) {
    const json = await readRegular(output, 1024 * 1024);
    const value = json && JSON.parse(json).reply;
    reply = typeof value === 'string' ? value.trim() : '';
  }
  if (!reply) throw new Error('共编没有输出本轮说明，未保存修改');
  const updated = JSON.parse(await readRegular(bookFile));
  if (!Array.isArray(updated.clauses) || typeof updated.analysis !== 'string') throw new Error('共编条款格式无效');
  const original = new Map(initial.chapters.map(chapter => [chapter.id, chapter]));
  const chapters = validChapters(updated.chapters).map(chapter => {
    const prior = original.get(chapter.id);
    return prior ? {...chapter, mode:prior.mode, strength:prior.strength, reference:prior.reference} : chapter;
  });
  const ids = new Set(chapters.map(chapter => chapter.id));
  if (initial.chapters.some(chapter => chapter.mode === 'manual' && !ids.has(chapter.id))) throw new Error('共编不得移除手写锁定章');
  const clauses = grounded(updated.clauses, tender, true);
  const sources = await references(audit, index, signal);
  const edits = [];
  for (const chapter of chapters) {
    signal.throwIfAborted();
    const filename = path.join(chapterDir, chapter.id + '.docx');
    if (chapter.mode === 'manual') {
      // Restore scratch copies too, so check reports on the version that will actually be persisted.
      if (originals.has(chapter.id)) await write(filename, await ctx.readChapter(chapter.id));
      else await fs.rm(filename, {force:true});
      continue;
    }
    const bytes = await readRegular(filename, maxChapterBytes);
    if (bytes && hash(bytes) !== originals.get(chapter.id)) edits.push({id:chapter.id, bytes, ...(sources.length ? {sources} : {})});
    if (!bytes && originals.has(chapter.id)) await write(filename, await ctx.readChapter(chapter.id));
  }
  const analysis = updated.analysis;
  // Ignore Agent-written pointers/preferences and check the exact manifest the host can publish.
  await write(bookFile, JSON.stringify({...initial, chapters, clauses, analysis}));
  const checkIssues = await checkChat(work, sources, signal);
  return {reply, chapters, clauses, analysis, edits, changedChapterIds:edits.map(edit=>edit.id), sources, checkIssues,
    outlineChanged:JSON.stringify(chapters) !== JSON.stringify(initial.chapters),
    clausesChanged:JSON.stringify(clauses) !== JSON.stringify(initial.clauses) || analysis !== initial.analysis};
}

async function withTechnicalIndex({ index, config, signal }, fn) {
  const health = await index?.health?.({ signal });
  signal.throwIfAborted();
  const kb = config?.enterprise_kb;
  const localRoot = kb?.local_root || index?.root || process.env.DOC_INDEX_ROOT || 'D:/doc-index';
  const useRemote = health?.activeMode === 'remote' && Boolean(kb?.base_url);
  const indexStatus = hash(JSON.stringify([useRemote ? 'remote' : 'local', useRemote ? kb.base_url : localRoot,
    health?.available, health?.sourceMounted, health?.indexRevision]));
  if (useRemote) return withKbProxy(kb, ({ proxyUrl }) => fn({ index: createRemoteKbClient({ baseUrl: proxyUrl }), indexStatus,
    environment: { docIndexRoot: localRoot, kbMode: 'remote', kbBaseUrl: proxyUrl } }));
  // A second request to the auto router could choose a different backend after its probe TTL.
  const local = !index || index.root ? createDocIndexService({ root: localRoot }) : null;
  try { return await fn({ index: local ?? index, indexStatus, environment: { docIndexRoot: localRoot, kbMode: 'local' } }); }
  finally { await local?.dispose(); }
}

async function runTechnical(ctx, { runTurn = runCodexTurn, renderDiagram } = {}) {
  const { input, tender = '', projectDir, config, resources,
    signal = new AbortController().signal, onProgress = () => {} } = ctx;
  const { action, chapter, prompt = '' } = input;
  signal.throwIfAborted();
  if (action === 'search') return withTechnicalIndex({ ...ctx, signal }, async ({ index }) =>
    ({ sources: await history({ ...ctx, signal, index }, prompt, 5) }));
  if (!Object.hasOwn(instructions, action)) throw new Error('未知技术标操作');
  if (action === 'generate') {
    if (!chapter) throw new Error('请选择要生成的章节');
    if (chapter.mode === 'manual') throw new Error('手写章节禁止自动生成');
    if (chapter.mode === 'reference') {
      if (!chapter.reference?.trim()) throw new Error('请先选择参考原文');
      if (chapter.strength === 'exact') return { text: chapter.reference };
    }
  }
  if (!tender.trim() && action !== 'revise') throw new Error('请先导入招标文件');
  if (action === 'revise' && !input.text?.trim()) throw new Error('请提供需要修改的正文');
  if (action === 'ask' && !prompt.trim()) throw new Error('请输入条款问题');
  if (action === 'chat' && (typeof prompt !== 'string' || !prompt.trim())) throw new Error('请输入技术标共编要求');
  const project = await fs.realpath(projectDir);
  if (jobs.has(project)) throw new Error('该项目已有技术标任务正在运行');
  jobs.add(project);
  try {
    return await withTechnicalIndex({ ...ctx, signal }, scope => {
      const run = environment => runInWorkspace(project, { ...ctx, tender, config, resources, signal, onProgress },
        { ...scope, environment }, runTurn);
      return action === 'chat' ? withDiagramBridge(({ diagramBridgeUrl }) =>
        run({ ...scope.environment, diagramBridgeUrl }), { render: renderDiagram, signal }) : run(scope.environment);
    });
  } finally { jobs.delete(project); }
}

async function runInWorkspace(project, ctx, { index, indexStatus, environment }, runTurn) {
    const { input, tender, config, resources, signal, onProgress } = ctx;
    const { action, chapter, prompt = '' } = input;
    const root = await folder(project, 'technical_workspace');
    const inputs = await folder(root, 'inputs');
    const tools = await folder(root, 'tools');
    const work = await folder(root, 'work');
    const runtimeDir = await folder(root, 'runtime');
    const stateFile = path.join(work, 'state.json');
    const output = path.join(work, 'output.json');
    const audit = path.join(work, 'excerpt-audit.jsonl');
    const tenderHash = hash(tender);
    const modelHash = hash(JSON.stringify([config?.base_url, config?.api_protocol, config?.model_name]));
    const old = await readRegular(stateFile, 16384).then(bytes => bytes ? JSON.parse(bytes) ?? {} : {}).catch(() => ({}));
    const sameThread = old.tenderHash === tenderHash && old.modelHash === modelHash && old.indexStatus === indexStatus &&
      typeof old.threadId === 'string' && /^[\w-]{1,128}$/u.test(old.threadId);
    const rotated = sameThread && (count(old.turns) >= maxThreadTurns || count(old.lastInputTokens) >= maxThreadInput);
    let threadId = sameThread && !rotated ? old.threadId : undefined;
    let turns = threadId ? count(old.turns) : 0;
    let lastInputTokens = threadId ? count(old.lastInputTokens) : 0;
    const previous = action === 'reoutline' ? (input.chapters || []).map(chapterMeta) : [];
    const chapterSummary = ['generate', 'revise', 'ask', 'reoutline'].includes(action) && Array.isArray(input.chapters)
      ? input.chapters.map(({ id, title, level }) => ({ id, title, level })) : [];
    const request = { action, prompt, chapter: chapter && chapterMeta(chapter), text: input.text,
      chapters: chapterSummary, clauses: grounded(input.clauses, tender),
      blind: Boolean(ctx.technical?.stylePreset?.blind), strictBlind: Boolean(ctx.technical?.stylePreset?.strictBlind) };
    await fs.rm(audit, { force: true });
    await Promise.all([
      write(path.join(inputs, 'tender.txt'), tender, true),
      write(path.join(inputs, 'request.json'), JSON.stringify(request, null, 2), true),
      write(path.join(inputs, 'env.json'), JSON.stringify(environment), true),
      write(path.join(tools, 'doc_tools.py'), await fs.readFile(path.join(__dirname, '../codex/doc_tools.py')), true),
      write(path.join(tools, 'docIndexReader.py'), await fs.readFile(path.join(__dirname, '../docIndexReader.py')), true),
      write(path.join(root, 'AGENTS.md'), await fs.readFile(path.join(__dirname, 'technical-AGENTS.md')), true),
    ]);
    const chat = action === 'chat' ? await prepareChat(ctx, work, tools) : null;
    if (chat) {
      const skills = await folder(root, 'skills');
      const diagram = await folder(skills, 'diagram-design');
      await write(path.join(diagram, 'SKILL.md'), await fs.readFile(path.join(__dirname, 'skills/diagram-design/SKILL.md')), true);
    }
    const chapterTitles = new Map([...chapterSummary, ...(ctx.technical?.chapters ?? []),
      ...(chapter ? [chapter] : [])].map(row => [row.id, row.title]));
    let lastActivity;
    function reportActivity(activity) {
      if (!activity || lastActivity === activity.text) return;
      lastActivity = activity.text;
      onProgress(activity.text, activity);
    }
    async function reportEvent(event) {
      if (chat && (event.type === 'item.started' || event.type === 'item.completed') &&
          event.item?.type === 'command_execution' && /\s--id(?:\s|=)/u.test(event.item.command)) {
        // The assistant can add or rename chapters before their first use in this turn.
        const book = await readRegular(chat.bookFile, 4 * 1024 ** 2)
          .then(bytes => bytes && JSON.parse(bytes)).catch(() => null);
        if (Array.isArray(book?.chapters)) {
          const titles = new Map(book.chapters.filter(row => typeof row?.title === 'string').map(row => [row.id, row.title]));
          reportActivity(technicalActivity(event, id => titles.get(id) ?? chapterTitles.get(id)));
          return;
        }
      }
      reportActivity(technicalActivity(event, id => chapterTitles.get(id)));
    }
    const saveState = () => write(stateFile, JSON.stringify({ threadId, tenderHash, modelHash, indexStatus, turns, lastInputTokens }));
    const saveThread = async id => {
      if (threadId && id !== threadId) { turns = 0; lastInputTokens = 0; }
      threadId = id;
      await saveState();
    };
    async function finish(result) {
      signal.throwIfAborted();
      if (threadId) { turns++; await saveState(); }
      return result;
    }
    const context = chat ? '\n若是新线程，先用 python -B tools/tech_kit.py status、read-bible、summaries 恢复目录、项目设定集与章节摘要；无需通读已写完的正文。' +
      (ctx.technical?.stale || (old.tenderHash && old.tenderHash !== tenderHash) ? '招文已有变动：先按当前招文核对并更新项目设定集，不沿用旧口径。' : '') +
      '\n批量写章按 targetWords 和全书页额采用五段工程槽位法：部位与前提、工序与岗位频次、含 Markdown 管道表的实测实量和质量安全控制、通病防治与预警阈值、异常处置与验收留痕。已确认的数字取自设定集和招文。' +
      '有至少 6 个空章时，按一级章子树分 2～3 组派给内置子代理，遵守运行时并发上限；名额不足分批，工具不可用则按同样分组顺序完成。子代理只读设定集、本组目录和对应评分条款，只写本组 work/drafts/<chapter_id>.md，并自己跑 python -B tools/tech_kit.py check-drafts --ids <本组ID列表>。欠字、缺稿或质量问题在组内整章覆写最多一轮并复查，只交简报和未决风险。' +
      '主 Agent 核对本轮草稿后用 python -B tools/tech_kit.py commit-drafts 批量落盘，再运行 check。存在旧草稿时用 --ids 限定本轮。全书 pageSummary.status 为 under 或出现 shortChapters 时，最多一轮把缺口章派回子代理整章扩写、自跑 check-drafts，再对这些章执行 commit-drafts 和 check。严禁主 Agent 在长上下文中反复用 apply_patch 凑字数。扩写直接整章覆写草稿。' : '';
    const contract = chat ? '保留 work/book.json 与 work/chapters/ 中的真实改动，最终写 work/reply.md 简明汇报；也可写 work/output.json 的 {"reply":"…"}。'
      : '在 work/output.json 写入 JSON，Schema：' + JSON.stringify(schemas[action]);
    const run = async instruction => {
      await fs.rm(output, { force: true });
      const turn = await runTurn({ workspace: root, runtimeDir, config, resources, signal, threadId, steerer: ctx.steerer,
        threadOptions: { networkAccessEnabled: environment.kbMode === 'remote' || Boolean(chat) },
        prompt: '执行本轮 inputs/request.json，严格按 AGENTS.md 操作。历史资料只用 doc_tools.py 查询本轮锁定的索引，不接触其它数据源。' + instruction + context + '\n' + contract,
        steerContext: '仍须完成当前 ' + action + ' 操作。' + contract,
        onThreadStarted: saveThread,
        async onEvent(event) {
          const observed = [event.usage?.input_tokens, event.turn?.usage?.input_tokens]
            .find(value => Number.isSafeInteger(value) && value >= 0);
          if (observed !== undefined && observed !== lastInputTokens) {
            lastInputTokens = observed;
            if (threadId) await saveState();
          }
          if (event.type === 'codex.steered') {
            // Never accept an output written just before the interrupted child stopped.
            await fs.rm(output, { force: true });
            if (chat) await fs.rm(chat.replyFile, { force: true });
          }
          await reportEvent(event);
        },
        idleTimeoutMs: 900_000,
        idleMessage: '技术标连续 15 分钟未收到执行事件，已保留线程，可重试。',
      });
      if (!turn.completed) throw new Error('技术标线程未正常结束，可重试');
      signal.throwIfAborted();
      if (!threadId && turn.threadId) await saveThread(turn.threadId);
      if (chat) {
        reportActivity({ kind: 'status', text: '正在核对本轮改动' });
        return collectChat(ctx, chat, work, output, index, audit);
      }
      const bytes = await readRegular(output, 4 * 1024 ** 2);
      if (!bytes) throw new Error('技术标未输出有效结果');
      const result = JSON.parse(bytes);
      if (!Value.Check(schemas[action], result)) throw new Error('技术标返回格式不符');
      return result;
    };
    const opening = chat ? '正在准备技术标协作' : '正在处理技术标任务';
    reportActivity({ kind: 'status', text: opening });
    if (rotated) reportActivity({ kind: 'status', text: '已切换到新线程，沿用本项目设定集与章节摘要' });
    let result = await run(instructions[action]);
    if (chat) return finish(result);
    if (action === 'analyze' || action === 'ask') {
      const verified = grounded(result.clauses, tender);
      if (action === 'ask') return finish({ text: result.text, clauses: verified });
      if (!verified.length && result.clauses.length) throw new Error('条款引文无法在招文中定位，请重新分析');
      return finish({ clauses: verified, text: verified.map(c => c.title + '：' + c.detail + '\n原文：' + c.quote).join('\n\n') });
    }
    if (result.chapters) return finish({ chapters: restoreChapters(result.chapters, previous) });
    if (action !== 'generate') return finish(result);
    let sources = await references(audit, index, signal);
    const originals = rows => [...(chapter.mode === 'reference' ? [chapter.reference] : []), ...rows.map(s => s.text)];
    if (copied(result.text, originals(sources))) {
      onProgress('发现重复原文，正在重新组织章节表达');
      await write(path.join(inputs, 'draft.txt'), result.text, true);
      result = await run('上一稿与参考原文存在连续重复。读取 inputs/draft.txt，保留招文约束，深度改写，不得照抄。');
      sources = await references(audit, index, signal);
      if (copied(result.text, originals(sources))) throw new Error('章节与参考原文重复，未采用生成结果');
    }
    return finish({ text: result.text, sources });
}

module.exports = { runTechnical, grounded, restoreChapters, copied };

