const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { parseFinding, watchFindings } = require('../reviewFindings.cjs');
const { registerEvidence } = require('./evidencePreview.cjs');
const { runCodexTurn, streamReviewTurn, resolveResources } = require('../codex/codexRunner.cjs');
const { hasModelKey } = require('../codex/apiKeyPool.cjs');
const { jobKey, fingerprint, importLegacyResults, prepareWorkspace } = require('./workspaceStore.cjs');
const { resolveDocuments, resolveDocumentJobId } = require('./documentWorkspace.cjs');
const { assertReadableFindings, disclaimer, parseReviewScore, loadAcceptedFindings } = require('./score.cjs');

const active = new Set();
const sdkIdleTimeout = 300_000;
const scoreTimeout = 120_000;
const maxReviewTurns = 8;

const modelFingerprint = config => JSON.stringify([config.model_name, config.base_url.replace(/\/+$/u, ''), config.api_protocol || '']);

async function readThreadState(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) ?? {}; }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

async function saveThreadState(file, state) {
  const staged = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(staged, JSON.stringify(state) + '\n', { flag: 'wx' });
    await fs.rename(staged, file);
  } finally { await fs.rm(staged, { force: true }).catch(() => {}); }
}
const canResumeThread = (state, modelKey) => typeof state.id === 'string' && Boolean(state.id) &&
  state.modelKey === modelKey && Number.isSafeInteger(state.turns) && state.turns >= 1 && state.turns < maxReviewTurns;

async function generateScore({ workspace, runtimeDir, resources, config, threadId, signal, progress, decisions }, dependencies) {
  const review = path.join(workspace, 'review');
  const candidate = '.score-' + randomUUID() + '.json';
  const candidatePath = path.join(review, candidate);
  progress({ stage: 'scoring', label: decisions ? '正在按已采纳结论重算模拟评分…' : '风险审核已完成，正在生成模拟评分…' });
  const turnSignal = AbortSignal.any([signal, AbortSignal.timeout(scoreTimeout)]);
  try {
    if (decisions) {
      const accepted = await loadAcceptedFindings(path.join(review, 'findings.jsonl'), decisions);
      await fs.writeFile(path.join(review, 'accepted_findings.json'), JSON.stringify(accepted, null, 2) + '\n');
    }
    const prompt = [
      '本轮只生成模拟评分。沿用当前审核线程中已核验的招标评分细则、证据和本轮风险审核结果。',
      decisions ? '只用 review/accepted_findings.json 中已采纳的最新结论。即使数组为空，也不得采用历史线程、旧评分或原始结论中被剔除的结论。编辑过的标题和依据以该文件为准。' :
        '读取 review/findings.jsonl，同一 req_id 只用最新结论。',
      '原件已经审核。只使用线程和现有结论中已经取得的评分规则与证据。禁止打开原件、重新索引、读取全文文字层或调用文档工具。直接完成这一轮，不委派子任务。缺少信息时注明待核实。',
      '禁止写文件。直接在最终答复中返回一个有效 JSON 对象，由应用校验后保存。不要附加解释。字段如下。',
      JSON.stringify({ disclaimer, disqualifiers: [], totalScore: null, maxScore: null, summary: '整体得分与主要扣分点概述',
        items: [{ category: '商务标', name: '评分项名称', maxScore: null, estimatedScore: null, status: 'pending', reason: '说明依据，注明条款编号（req_id）或原件页码；待核实项说明缺失信息', suggestion: '针对性提分建议' }] }),
      '按招标原件评分细则列出分项，依据充分的项目用 scored。缺少评分标准、报价基准或证据用 pending，estimatedScore 填 null；未知满分填 null。有待核实项或总分无法核实则 totalScore 填 null。不要编造分值。无废标或否决风险则 disqualifiers 为空数组。',
    ].join('\n');
    const turn = await runCodexTurn({ workspace, runtimeDir, resources, config, threadId, signal: turnSignal, prompt }, dependencies);
    turnSignal.throwIfAborted();
    const score = turn.completed && parseReviewScore(turn.text, true);
    if (!score) throw new Error('模拟评分无有效结果。');
    await fs.writeFile(candidatePath, JSON.stringify(score, null, 2) + '\n');
    turnSignal.throwIfAborted();
    await fs.rename(candidatePath, path.join(review, 'score.json'));
    return { score };
  } catch (error) {
    const scoreNotice = error.message?.includes('编码损坏') ? '评分材料或结果存在编码损坏，未发布新评分，审核结论已保留。' : turnSignal.aborted ? '模拟评分已停止或超时，审核结论已保留。' : '本次未能生成模拟评分，审核结论已保留。';
    progress({ stage: 'score-warning', label: scoreNotice });
    return { scoreNotice };
  } finally {
    await fs.unlink(candidatePath).catch(() => {});
  }
}

async function recalculateScore({ directory, resources, config, modelKey, scoreSession, decisions, signal, progress }, dependencies) {
  if (typeof scoreSession !== 'string' || !/^[a-f0-9]{64}$/u.test(scoreSession) ||
      !decisions || typeof decisions !== 'object' || Array.isArray(decisions)) throw new Error('模拟评分重算请求无效。');
  if (active.has(scoreSession)) throw new Error('这份标书正在审核或评分。');
  active.add(scoreSession);
  try {
    const threadFile = path.join(directory, 'runs', scoreSession + '.thread');
    const state = await readThreadState(threadFile);
    if (!state.scoreReady || !canResumeThread(state, modelKey)) throw new Error('原评分线程已无法续接，请使用当前模型重新执行全量风险审核。');
    await saveThreadState(threadFile, { ...state, turns: state.turns + 1 });
    return await generateScore({ workspace: path.join(directory, 'jobs', scoreSession), runtimeDir: directory,
      resources, config, threadId: state.id, signal, progress, decisions }, dependencies);
  } finally { active.delete(scoreSession); }
}

function activity(event) {
  const item = event.item;
  if (item?.type !== 'command_execution') return null;
  const match = item.command?.match(/\bpdf_tools\.py['"]?\s+(sheets?|page|text|search)\s+['"]?(?:\.[\\/])?raw[\\/](bid|rfp)\.pdf['"]?(?:\s+(\d+)(?:\s+(\d+))?)?/iu);
  if (!match) return null;
  const [, command, doc, start, end] = match.map(value => value?.toLowerCase());
  const action = command === 'sheets' ? 'sheet' : command;
  if ((action === 'page' && !start) || (action === 'sheet' && (!start || !end))) return null;
  return { stage: 'tool', key: item.id, action, doc, page: start ? Number(start) : undefined,
    last: end ? Number(end) : undefined, phase: event.type === 'item.completed' ?
      (item.status === 'failed' || item.exit_code ? 'error' : 'done') : 'running' };
}

async function runReviewAgentJob({ fileService, app, config, tenderId, tenderIds, bidId, query, reqId, scoreSession, decisions,
  signal, steerer, progress = () => {} }, dependencies = {}) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  signal.throwIfAborted();
  const directory = path.join(app.getPath('userData'), 'review-codex-v1');
  const resources = resolveResources(process.resourcesPath);
  if (!config?.base_url || !hasModelKey(config) || !config.model_name) throw new Error('请在设置中配置审核模型。');
  const modelKey = modelFingerprint(config);
  if (scoreSession !== undefined) return recalculateScore({ directory, resources, config, modelKey, scoreSession, decisions, signal, progress }, dependencies);
  if (typeof query !== 'string' || query.length > 15000) throw new Error('审核要求过长或无法读取。');
  if (reqId !== undefined && (typeof reqId !== 'string' || !reqId || reqId.length > 80)) throw new Error('条款编号无效。');
  const [bid, tender] = await Promise.all([fileService.getReviewAgentDocument(bidId, 'bid'),
    tenderId ? fileService.getReviewAgentDocument(tenderId, 'tender') : null]);
  const selectedTenders = Array.isArray(tenderIds) ? [...new Set(tenderIds)] : tenderId ? [tenderId] : [];
  if (!selectedTenders.length && !query.trim() && !reqId) throw new Error('请输入要审核的内容。');
  const unified = Array.isArray(tenderIds) || [bid, tender].some(doc => doc && /\.docx$/iu.test(doc.filePath));
  const documents = unified ? await resolveDocuments(fileService, bidId, selectedTenders, fingerprint, signal) : null;
  progress({ stage: 'preparing', label: '准备原件快照' });
  const hashes = documents ? [documents[0].hash, documents[1]?.hash ?? null] :
    await Promise.all([fingerprint(bid.filePath, signal), tender && fingerprint(tender.filePath, signal)]);
  const [bidHash, rfpHash] = hashes;
  const id = documents ? await resolveDocumentJobId(documents, directory, jobKey) : jobKey(hashes);
  if (active.has(id)) throw new Error('这份标书正在审核。');
  active.add(id);
  const workspace = path.join(directory, 'jobs', id);
  const review = path.join(workspace, 'review');
  const meta = path.join(directory, 'runs');
  const threadFile = path.join(meta, id + '.thread');
  let feed;
  let trace;
  try {
    await Promise.all([fs.mkdir(review, { recursive: true }), fs.mkdir(path.join(workspace, 'raw'), { recursive: true }),
      fs.mkdir(meta, { recursive: true })]);
    const textDuration = await prepareWorkspace({ workspace, bid, tender, bidHash, rfpHash, documents,
      resources, directory, signal, progress, elapsed });
    if (documents) progress({ stage: 'document-map', documents: documents.map(({ doc_id, reviewId }) => ({ doc_id, reviewId })) });
    const mayReuse = !documents || documents.length <= 2 && documents.every(doc => doc.type === 'pdf');
    const legacy = mayReuse && await importLegacyResults(directory, review, hashes, query, config.model_name, config.base_url.replace(/\/+$/u, ''));
    signal.throwIfAborted();
    const tracePath = path.join(meta, id + '-' + randomUUID() + '.jsonl');
    trace = await fs.open(tracePath, 'ax');
    const record = event => trace.appendFile(JSON.stringify({ elapsed_ms: elapsed(), ...event }) + '\n');
    await record({ type: 'review.started', workspace });
    await record({ type: 'review.text_ready', duration_ms: textDuration });
    progress({ stage: 'text-ready', duration_ms: textDuration, elapsed_ms: elapsed() });
    let recheckedFinding;
    feed = watchFindings(review, event => {
      if (event.stage === 'finding') {
        const { image_path: relative, ...finding } = event.finding;
        if (relative) finding.evidenceToken = registerEvidence(workspace, relative);
        if (finding.req_id === reqId) recheckedFinding = finding;
        event = { ...event, finding };
      }
      progress({ elapsed_ms: elapsed(), ...event });
    });
    const state = await readThreadState(threadFile);
    const priorQuery = state.query ?? legacy?.query ?? query;
    const followup = !reqId && Boolean(query.trim()) && query !== priorQuery;
    const previous = await feed.snapshot();
    const target = reqId && previous.findings.find(row => row.req_id === reqId);
    if (reqId && !target) throw new Error('未找到这条已登记结论，请刷新后再复核。');
    const resume = !target && canResumeThread(state, modelKey) &&
      (followup || (state.completed !== true && previous.findings.length > 0));
    const originalQuery = followup || resume ? priorQuery : query;
    const session = { id: resume ? state.id : undefined, query: originalQuery, modelKey, turns: resume ? state.turns : 0,
      completed: followup && state.completed === true, scoreReady: Boolean(resume && state.scoreReady) };
    const prompt = target ? [
      '单条独立复核。只核验条款 ' + target.req_id + '。先在 review/findings.jsonl 定位该编号的最新结论，再独立核查其引用的原件。',
      '按 AGENTS.md 核查已定位的疑点。本轮不分派子代理。只在最终答复返回一个符合结论字段格式的 JSON 对象，编号固定为 ' + target.req_id +
        '。本次由应用校验后追加复核结果，你无需写入结果文件。',
    ].join('\n') : [
      '按当前工作区 AGENTS.md 自主完成标书审阅。当前工作区：' + workspace,
      '第一步读取已生成的 work/triage_map.json，取得各文件页数、目录与章节锚点、低文字页区间及静态风险命中。基于地图圈定范围，禁止从零写脚本通读全本。',
      ...(documents ? [
        '同时读 work/manifest.json 定位原件格式与路径。用 rg 在 work/bid/ 与 work/rfp/ 检索。PDF 按清单原件路径用 pdf_tools.py 拼图；Word 按 doc_id 用 doc_tools.py 查图。',
        '引用请写 rfp_refs 与 bid_refs，按材料的文件 ID 和真实锚点定位。没有招标依据时 rfp_refs 留空。',
      ] : [
        tender ? '招标/答疑原件：raw/rfp.pdf。' : '本次未提供招标文件，以用户审核要求为准，rfp_pages 留空。',
        '投标原件：raw/bid.pdf。第一遍从 work/' + (tender ? 'rfp_text.txt 和 work/' : '') + 'bid_text.txt 检索并交叉比对，第二遍用 pdf_tools.py 按需验图。',
      ]),
      query ? '用户审核要求：' + query : '按招标原件的要求审核。',
      followup ? '这是补充问题。复用现有结果与证据，聚焦本次问题，只补充相关结论。' :
        '这是全量风险审核。投标 PDF 超过 150 页时，先提取招文红线和评分要点，再按 AGENTS.md 同时派出 3～4 个原生子代理。子代理写分工候选文件，主代理归并并独立复核高危项。既有结论可用作证据线索，同一问题沿用原编号。',
      '扫描和低文字页先按区间用 12～16 页的 sheet 快扫，尾批可不足 12 页。只对疑点或高危废标项切高清单页。',
      !followup && selectedTenders.length && '在本轮正常核验中用现成文字层定位招标评分细则，在审核结论或线程总结中保留核实到的规则、各项满分、适用证据及其出处，供后续直接模拟评分。',
      '结论必须以 UTF-8 保存。Windows 下优先使用 apply_patch 或 .NET 的 UTF8Encoding(false) 写入。禁止将含中文的代码或数据通过 PowerShell 管道传给 python、node 等外部命令。每次写入后按 UTF-8 回读并核对原文，如出现连续问号或替换字符，修正对应行后才结束。',
      '主 Agent 校验证据。每发现一个有价值的问题，或核实一项核心硬指标，立即向 review/findings.jsonl 追加一行有效 JSON 并换行。完成用户要求后简述发现和实际限制。',
    ].filter(Boolean).join('\n');
    let turn;
    try {
      turn = await runCodexTurn({ workspace, runtimeDir: directory, resources, config, prompt,
        signal, steerer, threadId: session.id,
        configureRuntime: !target && !followup ? options => {
          options.config.agents = { max_concurrent_threads_per_session: 4 };
        } : undefined,
        steerContext: target ? '仅对原条款 ' + target.req_id + ' 复核，仍以单条 JSON 对象作为最终答复。'
          : '保留已登记的审核结论，续用原编号与原证据规则，不确定项写明待复核。',
        onThreadStarted: target ? undefined : threadId => {
          session.id = threadId;
          session.turns++;
          return saveThreadState(threadFile, session);
        },
        onEvent: async event => {
          if (event.type === 'codex.steered') {
            await record({ type: event.type });
            progress({ stage: 'steered', label: '已追加指令：' + event.message.replace(/\s+/gu, ' ').slice(0, 150) });
            return;
          }
          await record(event);
          if (event.type === 'error' && /^Reconnecting\b/iu.test(String(event.message ?? ''))) {
            progress({ stage: 'reconnecting', label: event.message });
          }
          const step = activity(event);
          if (step) progress({ ...step, key: path.basename(tracePath) + ':' + step.key });
        },
      }, dependencies);
    } catch (error) {
      if (error.code === 'REVIEW_SDK_IDLE') await record({ type: 'review.sdk_idle', timeout_ms: sdkIdleTimeout });
      throw error;
    }
    const { text: summary, completed } = turn;
    signal.throwIfAborted();
    if (!completed) throw new Error('审核线程未正常结束，已保留已有结论。可点击「继续审核」。');
    if (target) {
      const row = parseFinding(summary.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/u, '$1'));
      if (row?.req_id !== reqId) throw new Error('复核结果格式无效，已保留原结论。');
      await fs.appendFile(path.join(review, 'findings.jsonl'), '\n' + JSON.stringify({ ...row, severity: target.severity }) + '\n');
      await feed.snapshot();
      return { finding: recheckedFinding, summary: '本条已独立复核。' };
    }
    const written = await fs.readFile(path.join(review, 'findings.jsonl'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    assertReadableFindings(written);
    if (followup) return summary || '补充审核已结束，原有结论已保留。';
    const current = await feed.snapshot();
    const outcome = { incomplete: !current.findings.length || Boolean(current.invalid),
      findings: current.findings.length, invalid: current.invalid };
    session.completed = !outcome.incomplete;
    if (session.id) await saveThreadState(threadFile, session);
    await record({ type: 'review.finished', ...outcome });
    progress({ stage: 'run-summary', elapsed_ms: elapsed(), ...outcome });
    const message = summary || '本次已记录 ' + current.findings.length + ' 条核验结论。';
    if (!selectedTenders.length || !turn.threadId || signal.aborted) return message;
    try {
      const source = await fs.stat(path.join(review, 'findings.jsonl')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!source?.isFile() || signal.aborted) return message;
      if (!canResumeThread(session, modelKey)) return { summary: message, scoreNotice: '审核已完成，原线程达到续接上限，本轮未生成模拟评分。' };
      session.scoreReady = true;
      session.turns++;
      await saveThreadState(threadFile, session);
      const scoring = await generateScore({ workspace, runtimeDir: directory, resources, config, threadId: turn.threadId,
        signal, progress }, dependencies);
      return { summary: message, scoreSession: id, ...scoring };
    } catch {
      return { summary: message, scoreNotice: '未能启动模拟评分，审核结论已保留。' };
    }
  } catch (error) {
    if (trace) await trace.appendFile(JSON.stringify({ type: 'review.error', elapsed_ms: elapsed(), error: error.message }) + '\n').catch(() => {});
    throw error;
  } finally {
    await feed?.close().catch(() => {});
    await trace?.close().catch(() => {});
    active.delete(id);
  }
}

module.exports = { runReviewAgentJob, activity, streamReviewTurn };
