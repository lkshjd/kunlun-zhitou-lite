import { j as runtime, b as React } from './radix-ui-Bk3iZrpA.js';

const { jsx, jsxs } = runtime;
const sides = { bid: '投标文件', rfp: '招标文件' };
const statuses = { pass: '通过', fail: '不符合', needs_human_review: '待复核', not_found: '未找到证据' };
const jobStatuses = { running: '审核进行中', stopping: '正在停止', failed: '审核中断', stopped: '审核已停止', complete: '审核完成' };
const technicalLine = /[a-z]:[\\/]|\\\\[^\\\s]+\\|(?:\/Users\/|\/home\/)|\b(?:pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd\.exe|Get-ChildItem|Get-Location|Get-Content|Set-Location|Select-Object|DirectoryName|LastWriteTime|pdf_tools\.py)\b|^\s*(?:ls|pwd)(?:\s|$)/iu;
const safeText = (value = '') => typeof value === 'string' ? value.split(/\r?\n/u)
  .filter(line => !technicalLine.test(line)).join('\n').trim() : '';
const basename = value => typeof value === 'string' ? value.split(/[\\/]/u).at(-1) : '';
const validPage = page => Number.isSafeInteger(page) && page > 0;
const risk = row => row.severity === 'mandatory_star' && row.status !== 'pass';
const pending = row => row.status === 'needs_human_review' || row.status === 'not_found';
const findingOrder = row => risk(row) ? 0 : row.status === 'fail' ? 1 : pending(row) ? 2 : 3;
const filters = [['all', '全部', () => true], ['risk', '★ 废标风险', risk],
  ['pending', '待复核', pending], ['pass', '通过', row => row.status === 'pass']];

function action(text, props = {}) {
  const { className = '', ...rest } = props;
  return jsx('button', { type: 'button', className: 'review-action ' + className, ...rest, children: text });
}

function ReviewFile({ doc, file, loading, busy, reviewing, onChoose, onRemove, onPreview }) {
  const title = doc === 'bid' ? '投标' : '招标/答疑';
  const name = basename(file?.name);
  const full = doc === 'bid' ? '投标文件' : '招标/答疑文件';
  return jsxs('div', { className: 'review-file', children: [
    jsx('span', { className: 'review-file-label', children: title + '：' }),
    name && action(name, { className: 'review-file-name', title: name, 'aria-label': '预览' + full,
      disabled: !file.reviewId, onClick: onPreview }),
    action(loading ? '读取中…' : name ? '更换' : '上传 PDF', {
      className: 'review-file-link', disabled: loading || reviewing,
      'aria-label': (name ? '更换' : '上传') + full, onClick: onChoose,
    }),
    name && action('移除', { className: 'review-file-link', disabled: busy, 'aria-label': '移除' + full, onClick: onRemove }),
  ] });
}

function businessActivity(event) {
  const { stage, action: operation, doc, page, last } = event;
  const side = sides[doc];
  if (stage === 'tool' && side) {
    if (operation === 'sheet' && validPage(page) && validPage(last)) return '快扫' + side + ' P' + page + '–P' + last + ' 缩略图';
    if (operation === 'page' && validPage(page)) return '精查' + side + ' P' + page + ' 高清原图';
    if (operation === 'text' || operation === 'search') return '检索' + side + '文字层';
  }
  if (stage === 'document-start' && side) return '准备' + side;
  if (stage === 'document-ready' && side) return side + '已就绪';
  if (stage === 'text-ready') return '全文文字层已就绪';
  if (stage === 'star-scan') return '已扫描招标文件重点页';
  if (stage === 'preparing') return '准备审核原件';
  if (stage === 'run-summary') return '审核完成';
  return null;
}

export function trackReviewEvent(history, event) {
  if (!businessActivity(event)) return history;
  const { stage, action: operation, doc, page, last, phase, key } = event;
  const next = { stage, action: operation, doc, page, last, phase,
    key: key || (stage.startsWith('document-') ? 'document-' + doc : crypto.randomUUID()) };
  const index = history.findIndex(entry => entry.key === next.key);
  if (index >= 0) return history.map((entry, position) => position === index ? next : entry);
  return [...history, next].slice(-120);
}

export function trackFinding(findings, event) {
  if (event.stage === 'findings-reset') return [];
  if (event.stage !== 'finding') return findings;
  const next = event.finding;
  const previous = findings.findIndex(row => row.req_id === next.req_id);
  return previous < 0 ? [...findings, next] : findings.map((row, i) => i === previous ? next : row);
}

function ReviewActivity({ job }) {
  if (!job) return null;
  const events = (job.reviewTrace || []).filter(businessActivity);
  const latest = events.at(-1);
  const current = events.findLast(event => event.phase === 'running') || latest;
  const running = job.reviewStatus === 'running';
  const label = running ? (current?.phase === 'running' ? '正在' + businessActivity(current) + '…' : '正在核验条款…') :
    job.reviewStatus === 'complete' && job.reviewIncomplete ? '本次执行已结束，仍有待补查项' : jobStatuses[job.reviewStatus];
  return jsxs('details', { className: 'review-execution', children: [
    jsxs('summary', { 'aria-label': '展开或收起审核过程', children: [
      jsx('span', { className: 'review-state-dot' + (running ? ' is-live' : ''), 'aria-hidden': true }),
      jsx('span', { className: 'review-current', role: 'status', children: label }),
      jsx('span', { className: 'review-expand-label', 'aria-hidden': true }),
    ] }),
    jsx('ol', { className: 'review-timeline', 'aria-label': '审核过程', children:
      events.slice(-20).reverse().map(event => jsxs('li', { children: [
        jsx('span', { className: 'review-timeline-dot', 'aria-hidden': true }),
        jsx('span', { children: businessActivity(event) }),
        event.phase === 'error' && jsx('small', { children: '需重试' }),
      ] }, event.key)),
    }),
  ] });
}

function FindingCard({ row, selected, files, onSelect, onEvidence, onRecheck, rechecking, busy }) {
  const [allPages, setAllPages] = React.useState(false);
  const evidence = safeText(row.evidence);
  const method = safeText(row.verify_method);
  const afterLabel = evidence.match(/(?:风险|问题|结论)\s*[：:]\s*([^\r\n。！？!?]+)/u)?.[1];
  const firstSentence = (afterLabel || evidence.split(/[\r\n。！？!?]/u)[0]).trim();
  const chars = [...firstSentence];
  const summary = safeText(row.summary).replace(/\s+/gu, ' ') ||
    (chars.length > 30 ? chars.slice(0, 29).join('') + '…' : firstSentence) || '请查看详细依据。';
  const next = row.status === 'pass' ? '' : safeText(row.next_action);
  const tone = risk(row) || row.status === 'fail' ? 'danger' : pending(row) ? 'pending' : 'pass';
  const rfpPages = (row.rfp_pages || []).map(page => ['rfp', page]);
  const bidPages = (row.bid_pages || []).map(page => ['bid', page]);
  const pages = [...rfpPages, ...bidPages];
  const tenderLimit = bidPages.length ? 4 : 5;
  const coreTender = rfpPages.slice(0, tenderLimit);
  const visiblePages = allPages ? pages : [...coreTender, ...bidPages.slice(0, 5 - coreTender.length)];
  const hiddenCount = pages.length - Math.min(5, pages.length);
  return jsxs('article', { className: 'review-finding tone-' + tone + (selected ? ' is-selected' : ''),
    'aria-current': selected ? 'true' : undefined, children: [
      jsxs('header', { children: [
        row.severity === 'mandatory_star' && jsx('span', { className: 'review-star', title: '重点条款', children: '★' }),
        jsx('span', { className: 'review-req', children: safeText(row.req_id) }),
        jsx('strong', { children: safeText(row.title) || '条款核验' }),
        jsx('span', { className: 'review-finding-status', children: statuses[row.status] }),
      ] }),
      jsxs('div', { className: 'review-finding-insight' + (row.status === 'pass' ? ' is-pass' : ''), children: [
        jsx('p', { className: 'review-finding-summary', title: row.status === 'pass' ? summary : undefined, children: summary }),
        next && jsx('p', { className: 'review-finding-next', children: next }),
      ] }),
      row.visual_basis === 'sheet_only' && jsx('small', { className: 'review-visual-note', children: '基于缩略图，可点页码看原图' }),
      evidence && jsxs('details', { className: 'review-finding-details', children: [
        jsx('summary', { children: '查看详细依据' }),
        method && jsxs('p', { className: 'review-evidence-copy', children: [
          jsx('strong', { children: '核验方式　' }), method,
        ] }),
        jsx('p', { className: 'review-evidence-copy', children: evidence }),
      ] }),
      jsx('footer', { className: 'review-finding-pages', children: [
        ...visiblePages.map(([doc, page]) => jsx('button', { type: 'button', className: 'review-action review-page-pill',
            disabled: !files?.[doc]?.reviewId, onClick: () => onSelect(doc, page, files, row),
            children: (doc === 'rfp' ? '招标' : '投标') + ' P' + page }, doc + page)),
        row.evidenceToken && action('证据原图', { className: 'review-page-pill', onClick: () => onEvidence(row, files) }),
        hiddenCount > 0 && action(allPages ? '收起页码' : '+' + hiddenCount + ' 页', {
          className: 'review-page-pill review-more-pages', 'aria-expanded': allPages, onClick: () => setAllPages(value => !value),
        }),
        action(rechecking === row.req_id ? '复核中…' : '单条复核', {
          className: 'review-single-recheck', disabled: busy, onClick: () => onRecheck(row),
        }),
      ] }),
    ] });
}

function FilePreview({ target, files, evidence, load, loadEvidence, onOpen, onEvidence, hidden }) {
  const [attempt, setAttempt] = React.useState(0);
  const [output, setOutput] = React.useState(null);
  const [zoom, setZoom] = React.useState(100);
  const [jump, setJump] = React.useState('');
  const pane = React.useRef(null);
  React.useEffect(() => {
    if (!target) return;
    const evidenceMode = target.doc === 'evidence';
    const request = evidenceMode ? loadEvidence?.(target.token) :
      load?.(target.file.reviewId, target.doc === 'rfp' ? 'tender' : 'bid', target.page);
    let current = true;
    setJump(evidenceMode ? '' : String(target.page));
    pane.current?.scrollTo(0, 0);
    Promise.resolve(request).then(
      result => { if (current) setOutput({ ...result, target, attempt, error: !result }); },
      () => { if (current) setOutput({ target, attempt, error: true }); },
    );
    return () => { current = false; };
  }, [target, load, loadEvidence, attempt]);
  React.useEffect(() => { setZoom(100); }, [target?.doc, target?.file?.reviewId, target?.token]);
  const shown = output?.target === target && output?.attempt === attempt ? output : null;
  const isEvidence = target?.doc === 'evidence';
  const total = shown?.total ?? (target?.file && output?.target.file?.reviewId === target.file.reviewId ? output.total : 0);
  const navigate = page => {
    if (validPage(page) && page <= (total || 1)) onOpen(target.doc, page);
    else setJump(String(target.page));
  };
  return jsxs('aside', { className: 'review-preview' + (hidden ? ' mobile-hidden' : ''), 'aria-label': '原件预览', children: [
    jsx('div', { className: 'review-preview-sources', role: 'group', 'aria-label': '预览来源', children: [
      ...Object.entries(sides).map(([doc, label]) => jsx('button', { type: 'button', className: 'review-tab',
        'aria-pressed': target?.doc === doc, disabled: !files[doc]?.reviewId, onClick: () => onOpen(doc), children: label }, doc)),
      action('证据原图', { className: 'review-tab', 'aria-pressed': isEvidence, disabled: !evidence?.evidenceToken,
        onClick: () => onEvidence(evidence) }),
    ] }),
    target && jsxs('div', { className: 'review-preview-controls', children: [
      !isEvidence && jsxs('div', { className: 'review-pagination', children: [
        action('‹', { 'aria-label': '上一页', disabled: target.page <= 1, onClick: () => navigate(target.page - 1) }),
        jsxs('form', { className: 'review-preview-jump', onSubmit: event => { event.preventDefault(); navigate(Number(jump)); }, children: [
          jsx('span', { children: '第' }),
          jsx('input', { type: 'number', min: 1, max: total || undefined, value: jump, 'aria-label': '跳转页码',
            disabled: !total, onChange: event => setJump(event.target.value) }),
          jsx('span', { children: '/ ' + (total || '—') + ' 页' }),
          action('跳转', { type: 'submit', className: 'review-text-link', disabled: !total }),
        ] }),
        action('›', { 'aria-label': '下一页', disabled: !total || target.page >= total, onClick: () => navigate(target.page + 1) }),
      ] }),
      isEvidence && jsx('span', { className: 'review-image-label', children: '条款 ' + safeText(evidence?.req_id) }),
      jsxs('div', { className: 'review-zoom', children: [
        action('−', { 'aria-label': '缩小', disabled: zoom <= 50, onClick: () => setZoom(value => value - 25) }),
        action(zoom + '%', { 'aria-label': '重置缩放', onClick: () => setZoom(100) }),
        action('+', { 'aria-label': '放大', disabled: zoom >= 250, onClick: () => setZoom(value => value + 25) }),
      ] }),
    ] }),
    jsxs('div', { ref: pane, className: 'review-preview-pane', 'aria-busy': Boolean(target && !shown), children: [
      !target && jsx('p', { className: 'review-empty', children: '上传 PDF 后，这里会自动打开原件。' }),
      target && !shown && jsx('p', { className: 'review-empty', role: 'status',
        children: isEvidence ? '正在读取证据原图…' : '正在读取第 ' + target.page + ' 页…' }),
      shown?.error && jsxs('div', { className: 'review-empty', children: [
        jsx('p', { role: 'alert', children: isEvidence ? '证据原图暂不可用。' : '无法预览这一页，请重试。' }),
        action('重试预览', { onClick: () => setAttempt(value => value + 1) }),
      ] }),
      shown?.kind === 'image' && jsx('img', { src: shown.data,
        alt: isEvidence ? '条款证据原图' : sides[target.doc] + ' 第 ' + target.page + ' 页', style: { width: zoom + '%' } }),
    ] }),
  ] });
}

export function ReviewWorkspace({ bid, tender, bidLoading, tenderLoading, busy, reviewing, selectBid, selectTender,
  removeBid, removeTender, clear, startRevision, revision, messages, renderMessage, messagesEnd, revise,
  request, setRequest, onRequestKey, templates, applyTemplate, send, stop, confirmation, previewDocument }) {
  const composer = React.useRef(null);
  const chat = React.useRef(null);
  const pages = React.useRef({});
  const [target, setTarget] = React.useState(null);
  const [tab, setTab] = React.useState('findings');
  const [mobilePane, setMobilePane] = React.useState('work');
  const [filter, setFilter] = React.useState('all');
  const [selection, setSelection] = React.useState(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportNotice, setExportNotice] = React.useState('');
  const [rechecking, setRechecking] = React.useState('');
  const [recheckNotice, setRecheckNotice] = React.useState('');
  const [patches, setPatches] = React.useState({ job: null, rows: [] });
  const files = { bid, rfp: tender };
  const job = messages.findLast(message => message.reviewStatus);
  const findings = (job?.reviewFindings || []).map(row =>
    patches.job === job.id ? patches.rows.find(patch => patch.req_id === row.req_id) || row : row);
  const visible = findings.filter(filters.find(([id]) => id === filter)[2])
    .sort((left, right) => findingOrder(left) - findingOrder(right));
  const selected = selection?.job === job?.id ? findings.find(row => row.req_id === selection?.id) : null;
  const bidId = bid?.reviewId;
  const rfpId = tender?.reviewId;
  const hasFile = Boolean(bidId || rfpId);
  React.useEffect(() => {
    if (hasFile && matchMedia('(max-width: 770px)').matches) setMobilePane('preview');
    if (!hasFile) setMobilePane('work');
  }, [hasFile]);
  React.useEffect(() => {
    setTarget(current => {
      if (current?.doc === 'evidence' && current.job === job?.id && current.token === selected?.evidenceToken) return current;
      if (current?.file?.reviewId && current.file.reviewId === (current.doc === 'bid' ? bidId : rfpId)) return current;
      const doc = bidId ? 'bid' : rfpId ? 'rfp' : null;
      return doc ? { doc, page: 1, file: { reviewId: doc === 'bid' ? bidId : rfpId } } : null;
    });
  }, [bidId, rfpId, job?.id, selected?.evidenceToken]);
  React.useLayoutEffect(() => { if (chat.current) chat.current.scrollTop = chat.current.scrollHeight; }, [tab, messages.length]);

  const showPreview = (doc, page, choices = files, row) => {
    const file = choices?.[doc];
    if (!file?.reviewId) return;
    const nextPage = page ?? pages.current[file.reviewId] ?? 1;
    pages.current[file.reviewId] = nextPage;
    if (row) setSelection({ job: job.id, id: row.req_id });
    setTarget(current => current?.doc === doc && current.file.reviewId === file.reviewId && current.page === nextPage ?
      current : { doc, page: nextPage, file });
    setMobilePane('preview');
  };
  const showEvidence = row => {
    if (!row.evidenceToken) return;
    setSelection({ job: job.id, id: row.req_id });
    setTarget({ doc: 'evidence', token: row.evidenceToken, job: job.id });
    setMobilePane('preview');
  };
  const runRecheck = async row => {
    const run = globalThis.yibiao?.file?.runReviewAgent;
    if (!run || !job?.reviewFiles?.bid?.reviewId || busy || rechecking) return;
    setRechecking(row.req_id);
    setRecheckNotice('');
    try {
      const { finding } = await run(crypto.randomUUID(), { bidId: job.reviewFiles.bid.reviewId,
        tenderId: job.reviewFiles.rfp?.reviewId, query: '', reqId: row.req_id });
      if (finding?.req_id !== row.req_id) throw new Error('复核结果缺失。');
      setPatches(current => ({ job: job.id,
        rows: trackFinding(current.job === job.id ? current.rows : [], { stage: 'finding', finding }) }));
      setRecheckNotice('已独立复核 ' + row.req_id + '。');
    } catch {
      setRecheckNotice('单条复核未完成，已保留已有结论。');
    } finally {
      setRechecking('');
    }
  };
  const conversation = messages.filter(message => message.type !== 'info' && (message.content || message.role === 'user'));
  const saveReport = async () => {
    setExportNotice('');
    setExporting(true);
    try {
      const result = await globalThis.yibiao?.export?.exportReviewReport({ format: 'pdf',
        bidId: job.reviewFiles.bid.reviewId, tenderId: job.reviewFiles.rfp?.reviewId });
      if (!result?.canceled) setExportNotice(result?.success ? '报告已导出' : '导出失败，请重试。');
    } catch {
      setExportNotice('导出失败，请重试。');
    } finally {
      setExporting(false);
    }
  };
  const importError = messages.findLast(message => message.type === 'error' && message.importKind);
  return jsxs('div', { className: 'bid-review-page review-workspace', children: [
    jsxs('header', { className: 'review-page-heading', children: [
      jsx('h1', { children: '标书审核' }),
      jsxs('div', { className: 'review-files', 'aria-label': '审核材料', children: [
        jsx(ReviewFile, { doc: 'bid', file: bid, loading: bidLoading, busy: busy || !!rechecking, reviewing: reviewing || !!rechecking, onChoose: selectBid,
          onRemove: removeBid, onPreview: () => showPreview('bid', 1) }),
        jsx(ReviewFile, { doc: 'rfp', file: tender, loading: tenderLoading, busy: busy || !!rechecking, reviewing: reviewing || !!rechecking, onChoose: selectTender,
          onRemove: removeTender, onPreview: () => showPreview('rfp', 1) }),
      ] }),
      jsxs('div', { className: 'review-heading-actions', children: [
        /\.docx$/iu.test(bid?.name || '') && !revision && action('自定义修改', { disabled: busy, onClick: startRevision }),
        action('清空', { disabled: busy || !!rechecking || !messages.length, onClick: () => { setFilter('all'); setTab('findings'); setSelection(null); setRecheckNotice(''); clear(); } }),
        action(exporting ? '导出中…' : '导出报告', { className: 'review-action-primary',
          disabled: busy || exporting || !job?.reviewFiles?.bid?.reviewId || !findings.length, onClick: saveReport }),
      ] }),
    ] }),
    revision,
    jsxs('div', { className: 'review-mobile-switch', role: 'group', 'aria-label': '工作区视图', children: [
      action('审核工作区', { 'aria-pressed': mobilePane === 'work', onClick: () => setMobilePane('work') }),
      action('原件预览', { 'aria-pressed': mobilePane === 'preview', onClick: () => setMobilePane('preview') }),
    ] }),
    jsxs('div', { className: 'review-body', children: [
      jsxs('section', { className: 'review-log' + (mobilePane === 'preview' ? ' mobile-hidden' : ''), 'aria-label': '审核工作区', children: [
        jsxs('header', { className: 'review-board-heading', children: [
          jsxs('div', { className: 'review-board-tabs', role: 'group', 'aria-label': '审核视图', children: [
            action('审核清单', { className: 'review-tab', 'aria-pressed': tab === 'findings', onClick: () => setTab('findings') }),
            action('追问对话', { className: 'review-tab', 'aria-pressed': tab === 'chat', onClick: () => setTab('chat') }),
          ] }),
          tab === 'findings' && jsx('div', { className: 'review-filters', role: 'group', 'aria-label': '结论筛选',
            children: filters.map(([id, label, predicate]) => jsx('button', { type: 'button', className: 'review-action review-filter filter-' + id,
              'aria-pressed': filter === id, onClick: () => setFilter(id), children: label + ' (' + findings.filter(predicate).length + ')' }, id)),
          }),
        ] }),
        jsx(ReviewActivity, { job }),
        (importError || job?.reviewError || job?.reviewFindingsWarning || exportNotice || recheckNotice) &&
          jsxs('div', { className: 'review-notice', role: 'status', children: [
            importError && (safeText(importError.content) || '导入失败，请重新选择 PDF。'),
            job?.reviewError && (safeText(job.reviewError) || '审核中断，已有结论已保留。'),
            Boolean(job?.reviewFindingsWarning) && '有结论格式需要修正。',
            exportNotice,
            recheckNotice,
          ] }),
        job?.retryReview && (['failed', 'stopped'].includes(job.reviewStatus) || job.reviewStatus === 'complete' && job.reviewIncomplete) &&
          action('继续审核', { className: 'review-retry-action', disabled: busy || !!rechecking, onClick: job.retryReview }),
        tab === 'findings' ? jsxs('div', { className: 'review-findings', role: 'region', 'aria-label': '核验结论', children: [
          !visible.length && jsx('p', { className: 'review-empty', children: findings.length ? '当前筛选下没有条款。' :
            job ? '核验结论会逐条显示在这里。' : bid ? '开始审核后查看条款结论。' : '上传投标文件以开始审核。' }),
          visible.map(row => jsx(FindingCard, { row, files: job.reviewFiles, selected: selected?.req_id === row.req_id,
            onSelect: showPreview, onEvidence: showEvidence, onRecheck: runRecheck, busy: busy || !!rechecking, rechecking }, job.id + ':' + row.req_id)),
        ] }) : jsxs('div', { ref: chat, className: 'review-log-scroll', role: 'region', 'aria-label': '追问对话', children: [
          !conversation.length && jsx('p', { className: 'review-empty', children: '可在下方输入需要核查的问题。' }),
          conversation.map(message => jsxs('article', { className: 'review-entry review-entry-' + (message.role === 'user' ? 'user' : 'assistant'), children: [
            jsx('strong', { children: message.role === 'user' ? '您' : '审核助手' }),
            renderMessage({ ...message, content: safeText(message.content) || '处理记录请查看审核清单。' }),
            /\.docx$/iu.test(bid?.name || '') && message.type === 'review' && !reviewing &&
              action('按意见修改标书', { disabled: busy, onClick: () => revise(message) }),
          ] }, message.id)),
          jsx('div', { ref: messagesEnd }),
        ] }),
        jsxs('section', { className: 'review-composer', 'aria-label': '填写审核要求', children: [
          templates.length > 0 && jsx('div', { className: 'review-templates', children: templates.map(template =>
            jsx('button', { type: 'button', className: 'review-action review-template', disabled: busy || !bid,
              onClick: () => { applyTemplate(template.prompt); composer.current?.focus(); }, children: template.label }, template.label)) }),
          jsxs('div', { className: 'review-composer-row', children: [
            jsx('textarea', { ref: composer, className: 'review-request', 'aria-label': '审核要求',
              placeholder: job ? '输入要继续核查的条款或证据…' : '输入审阅要求…', value: request, rows: 1,
              onChange: event => setRequest(event.target.value), onKeyDown: onRequestKey, disabled: busy || !!rechecking || !bid }),
            reviewing ? action('停止', { className: 'review-action-stop', onClick: stop }) :
              action(job && request.trim() ? '发送' : '开始审核', { className: 'review-action-primary', onClick: send,
                disabled: busy || !!rechecking || !bid || (!request.trim() && !(bid.agent && tender?.agent)) }),
          ] }),
        ] }),
      ] }),
      jsx(FilePreview, { target, files, evidence: selected, load: previewDocument,
        loadEvidence: globalThis.yibiao?.file?.previewReviewEvidence, onOpen: showPreview, onEvidence: showEvidence, hidden: mobilePane === 'work' }),
    ] }),
    confirmation,
  ] });
}
