import * as runtime from 'react/jsx-runtime';
import * as React from 'react';
import { FileTextIcon, PlusIcon, ReaderIcon } from '@radix-ui/react-icons';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { DecisionEditor, ScoreSummary } from './ReviewTools';
import { ReviewReportExport } from './review-report-export.mjs';

const { jsx, jsxs } = runtime;
const sides = { bid: '投标文件', rfp: '招标文件' };
const statuses = { pass: '通过', fail: '不符合', needs_human_review: '待复核', not_found: '未找到证据' };
const jobStatuses = { running: '审核进行中', stopping: '正在停止', failed: '审核中断', stopped: '审核已停止', complete: '审核完成' };
const technicalLine = /[a-z]:[\\/]|\\\\[^\\\s]+\\|(?:\/Users\/|\/home\/)|\b(?:pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd\.exe|Get-ChildItem|Get-Location|Get-Content|Set-Location|Select-Object|DirectoryName|LastWriteTime|(?:pdf|doc)_tools\.py)\b|^\s*(?:ls|pwd)(?:\s|$)/iu;
const safeText = (value = '') => typeof value === 'string' ? value.split(/\r?\n/u)
  .filter(line => !technicalLine.test(line)).join('\n').trim() : '';
const basename = value => typeof value === 'string' ? value.split(/[\\/]/u).at(-1) : '';
const isWord = file => /\.docx$/iu.test(file?.name || '');
const roleFor = doc => doc === 'rfp' ? 'tender' : 'bid';
const fileBadge = file => isWord(file) ? 'DOCX' : 'PDF';
const fileList = files => [['bid', files.bid], ...files.rfp.map(file => ['rfp', file])].filter(([, file]) => file);
function referenceFile(files, doc, id) {
  if (doc === 'bid') return files?.bid;
  const list = files?.rfp ?? [];
  const reviewId = files?.documentIds?.[id];
  return reviewId ? list.find(file => file.reviewId === reviewId) : list.length === 1 ? list[0] : undefined;
}
const validPage = page => Number.isSafeInteger(page) && page > 0;
const isUnresolvedStar = row => row.severity === 'mandatory_star' && row.status !== 'pass';
const pending = row => row.status === 'needs_human_review' || row.status === 'not_found';
const findingOrder = row => isUnresolvedStar(row) ? 0 : row.status === 'fail' ? 1 : pending(row) ? 2 : 3;
const filters = [['all', '全部'], ['risk', '★ 废标风险'], ['fail', '其他不符合'],
  ['pending', '待复核'], ['pass', '通过']];

function findingFilter(row) {
  if (row.status === 'fail') return row.severity === 'mandatory_star' ? 'risk' : 'fail';
  return row.status === 'pass' ? 'pass' : 'pending';
}

function action(text, props = {}) {
  const { className = '', ...rest } = props;
  return jsx('button', { type: 'button', className: 'review-action ' + className, ...rest, children: text });
}

const isFileDrag = event => event.dataTransfer.types.includes('Files');

function ReviewFile({ doc, file, files = [], loading, busy, reviewing, onChoose, onRemove, onPreview, onFileDrop }) {
  const [dragging, setDragging] = React.useState(false);
  const canDrop = Boolean(onFileDrop) && !busy && !loading && !reviewing;
  const list = doc === 'bid' ? (file ? [file] : []) : files;
  const Icon = doc === 'bid' ? FileTextIcon : ReaderIcon;
  const full = doc === 'bid' ? '投标文件' : '招标/答疑文件';
  const title = doc === 'bid' ? '投标文件' : '招标与答疑文件';
  const meta = doc === 'bid'
    ? file ? '已就绪 · 可更换' : '必选 · 单份文件'
    : files.length ? '已添加 ' + files.length + ' 份' : '可选 · 支持多份';
  const dropText = loading ? '正在读取文件…'
    : canDrop && dragging ? '松手即可导入'
    : (doc === 'bid' || !list.length ? '拖入' + full + '，或点击选择' : '继续添加或拖入文件');
  return jsxs('div', {
    className: 'review-file review-material is-' + doc + (list.length ? ' has-files' : '') +
      (canDrop && dragging ? ' is-file-drop-target' : ''),
    onDragOver: onFileDrop && (event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
      setDragging(canDrop);
    }),
    onDragLeave: onFileDrop && (event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }),
    onDrop: onFileDrop && (event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      setDragging(false);
      if (canDrop) onFileDrop(Array.from(event.dataTransfer.files));
    }),
    onClick: canDrop && !list.length ? (event => {
      if (event.target.closest?.('button')) return;
      onChoose();
    }) : undefined,
    children: [
      jsxs('div', { className: 'review-material-head', children: [
        jsx('span', { className: 'review-material-icon', 'aria-hidden': true, children: jsx(Icon, { 'aria-hidden': true }) }),
        jsxs('span', { className: 'review-material-copy', children: [
          jsx('strong', { children: title }),
          jsx('small', { children: meta }),
        ] }),
        doc === 'bid' && file && jsx('button', { type: 'button', className: 'review-material-link',
          'aria-label': '更换投标文件', disabled: busy || loading || reviewing, onClick: onChoose,
          children: loading ? '读取中…' : '更换' }),
      ] }),
      list.length > 0 && jsx('div', { className: 'review-material-list', children: list.map(item => jsxs('div', {
        className: 'review-material-file', children: [
          jsx('span', { className: 'review-format', children: fileBadge(item) }),
          action(basename(item.name), { className: 'review-file-name', title: basename(item.name),
            'aria-label': '预览' + full, disabled: !item.reviewId, onClick: () => onPreview(item) }),
          jsx('button', { type: 'button', className: 'review-material-remove', disabled: busy,
            'aria-label': '移除' + full + ' ' + basename(item.name), onClick: () => onRemove(item),
            children: '移除' }),
        ],
      }, item.reviewId || item.name)) }),
      (doc === 'rfp' || !file) && jsx('button', { type: 'button',
        className: 'review-material-drop' + (list.length ? ' is-compact' : ''),
        'aria-label': '上传' + full, disabled: busy || loading || reviewing, onClick: onChoose,
        children: jsxs(runtime.Fragment, { children: [
          jsx(PlusIcon, { 'aria-hidden': true }),
          jsx('span', { children: dropText }),
        ] }),
      }),
      canDrop && dragging && jsx('span', { className: 'review-material-drop-mask', 'aria-hidden': true,
        children: '松手即可导入' }),
    ],
  });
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
  if (stage === 'steered') return event.label || '已追加指令';
  return null;
}

export function trackReviewEvent(history, event) {
  if (!businessActivity(event)) return history;
  const { stage, action: operation, doc, page, last, phase, key } = event;
  const next = { stage, action: operation, doc, page, last, phase, ...(stage === 'steered' ? { label: event.label } : {}),
    key: key || (stage.startsWith('document-') ? 'document-' + doc : crypto.randomUUID()) };
  const index = history.findIndex(entry => entry.key === next.key);
  if (index >= 0) return history.map((entry, position) => position === index ? next : entry);
  const prior = stage === 'steered' ? history.map(row => row.phase === 'running' ? { ...row, phase: 'interrupted' } : row) : history;
  return [...prior, next].slice(-120);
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
  const label = running ? (current?.stage === 'steered' ? businessActivity(current) : current?.phase === 'running'
    ? '正在' + businessActivity(current) + '…' : '正在核验条款…') :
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

function FindingCard({ row, decision, onChange, selected, files, onSelect, onEvidence, onRecheck, rechecking, busy }) {
  const [allPages, setAllPages] = React.useState(false);
  const evidence = safeText(row.evidence);
  const method = safeText(row.verify_method);
  const afterLabel = evidence.match(/(?:风险|问题|结论)\s*[：:]\s*([^\r\n。！？!?]+)/u)?.[1];
  const firstSentence = (afterLabel || evidence.split(/[\r\n。！？!?]/u)[0]).trim();
  const chars = [...firstSentence];
  const summary = safeText(row.summary).replace(/\s+/gu, ' ') ||
    (chars.length > 30 ? chars.slice(0, 29).join('') + '…' : firstSentence) || '请查看详细依据。';
  const next = row.status === 'pass' ? '' : safeText(row.next_action);
  const tone = isUnresolvedStar(row) || row.status === 'fail' ? 'danger' : pending(row) ? 'pending' : 'pass';
  const references = (doc, label) => (row[doc + '_refs'] ?? (row[doc + '_pages'] || []).map(page =>
    ({ doc_id: doc + '-1', label: label + ' P' + page, anchor: 'page:' + page })))
    .map(ref => ({ ...ref, doc, file: referenceFile(files, doc, ref.doc_id) }));
  const rfpPages = references('rfp', '招标');
  const bidPages = references('bid', '投标');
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
      jsx(DecisionEditor, { row: { ...row, title: safeText(row.title), evidence }, decision, onChange, busy }),
      jsx('footer', { className: 'review-finding-pages', children: [
        ...visiblePages.map(({ doc, doc_id, anchor, label, file }) => jsx('button', {
          type: 'button', className: 'review-action review-page-pill', disabled: !file?.reviewId,
          title: file?.name, onClick: () => onSelect(doc, anchor, file, row), children: label,
        }, doc_id + '/' + anchor)),
        row.evidenceToken && action('证据原图', { className: 'review-page-pill', onClick: () => onEvidence(row, files) }),
        hiddenCount > 0 && action(allPages ? '收起引用' : '+' + hiddenCount + ' 条', {
          className: 'review-page-pill review-more-pages', 'aria-expanded': allPages, onClick: () => setAllPages(value => !value),
        }),
        action(rechecking === row.req_id ? '复核中…' : '单条复核', {
          className: 'review-single-recheck', disabled: busy, onClick: () => onRecheck(row),
        }),
      ] }),
    ] });
}

function WordImage({ anchor, target, load, onOpen }) {
  const placeholder = React.useRef(null);
  const [data, setData] = React.useState('');
  React.useEffect(() => {
    let current = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void load(target.file.reviewId, roleFor(target.doc), anchor).then(result => {
        if (current && result.kind === 'image') setData(result.data);
      }).catch(() => {});
    });
    if (placeholder.current) observer.observe(placeholder.current);
    return () => { current = false; observer.disconnect(); };
  }, [anchor, target, load]);
  return jsx('button', { ref: placeholder, type: 'button', className: 'review-word-image',
    onClick: () => onOpen(target.doc, anchor, target.file),
    children: data ? jsx('img', { src: data, alt: anchor.slice(4) }) : anchor.slice(4) });
}
function WordPreview({ shown, target, load, onOpen }) {
  const active = React.useRef(null);
  React.useLayoutEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [shown]);
  const show = number => onOpen(target.doc, 'block:' + number, target.file);
  return jsxs('div', { className: 'review-word-preview', children: [
    jsxs('div', { className: 'review-word-nav', children: [
      shown.toc.length > 0 && jsx('select', { 'aria-label': '跳转章节', value: '', onChange: event => show(Number(event.target.value)),
        children: [jsx('option', { value: '', disabled: true, children: '跳转章节' }, 'placeholder'),
          ...shown.toc.map(item => jsx('option', { value: item.start,
            children: '　'.repeat(Math.max(0, item.level - 1)) + item.title }, item.start))] }),
      action('上一组', { disabled: shown.start <= 1, onClick: () => show(Math.max(1, shown.start - 6)) }),
      jsx('span', { children: shown.total ? shown.start + '–' + shown.end + ' / ' + shown.total + ' 块' : '无可预览正文' }),
      action('下一组', { disabled: shown.end >= shown.total, onClick: () => show(shown.end + 1) }),
    ] }),
    ...shown.blocks.map(({ number, markdown }) => jsx('section', {
      ref: number === shown.block ? active : undefined,
      'data-anchor': 'block:' + number,
      className: 'review-word-block' + (number === shown.block ? ' is-highlighted' : ''),
      children: jsx(Markdown, {
        skipHtml: true, remarkPlugins: [remarkGfm],
        urlTransform: value => /^review-image:img_\d+\.[a-z0-9]+$/u.test(value) ? value : '',
        components: { img: ({ src, alt }) => src ? jsx(WordImage, {
          anchor: src.replace('review-image:', 'img:'), target, load, onOpen,
        }) : alt },
        children: markdown.replaceAll('<br>', ' ⏎ ').replace(/\[IMG: media\/(img_\d+\.[a-z0-9]+)\]/gu,
          (_match, name) => '![' + name + '](review-image:' + name + ')'),
      }),
    }, number)),
  ] });
}

function FilePreview({ target, files, evidence, load, loadEvidence, openOriginal, onOpen, onEvidence, hidden }) {
  const [attempt, setAttempt] = React.useState(0);
  const [output, setOutput] = React.useState(null);
  const [zoom, setZoom] = React.useState(100);
  const [jump, setJump] = React.useState('');
  const [openError, setOpenError] = React.useState('');
  const pane = React.useRef(null);
  React.useEffect(() => {
    if (!target) return;
    const evidenceMode = target.doc === 'evidence';
    const request = evidenceMode ? loadEvidence?.(target.token) :
      load?.(target.file.reviewId, roleFor(target.doc), isWord(target.file) ? target.anchor : target.page);
    let current = true;
    setJump(evidenceMode ? '' : String(target.page ?? ''));
    setOpenError('');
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
  const word = isWord(target?.file);
  const sources = fileList(files);
  const total = shown?.total ?? (target?.file && output?.target.file?.reviewId === target.file.reviewId ? output.total : 0);
  const navigate = page => {
    if (validPage(page) && page <= (total || 1)) onOpen(target.doc, 'page:' + page, target.file);
    else setJump(String(target.page));
  };
  return jsxs('aside', { className: 'review-preview' + (hidden ? ' mobile-hidden' : ''), 'aria-label': '原件预览', children: [
    (sources.length > 0 || isEvidence) && jsx('div', { className: 'review-preview-sources', role: 'group', 'aria-label': '预览来源', children: [
      ...sources.map(([doc, file]) => jsx('button', { type: 'button', className: 'review-tab',
        'aria-pressed': target?.file?.reviewId === file.reviewId, onClick: () => onOpen(doc, undefined, file),
        title: file.name, children: fileBadge(file) + ' · ' + file.name }, file.reviewId)),
      action('证据原图', { className: 'review-tab', 'aria-pressed': isEvidence, disabled: !evidence?.evidenceToken,
        onClick: () => onEvidence(evidence) }),
    ] }),
    target && jsxs('div', { className: 'review-preview-controls', children: [
      !isEvidence && !word && jsxs('div', { className: 'review-pagination', children: [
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
      word && openOriginal && action('用系统默认软件打开原件', { onClick: () => {
        void openOriginal(target.file.reviewId, roleFor(target.doc)).catch(error => setOpenError(String(error.message || error)));
      } }),
      !word && jsxs('div', { className: 'review-zoom', children: [
        action('−', { 'aria-label': '缩小', disabled: zoom <= 50, onClick: () => setZoom(value => value - 25) }),
        action(zoom + '%', { 'aria-label': '重置缩放', onClick: () => setZoom(100) }),
        action('+', { 'aria-label': '放大', disabled: zoom >= 250, onClick: () => setZoom(value => value + 25) }),
      ] }),
    ] }),
    jsxs('div', { ref: pane, className: 'review-preview-pane', 'aria-busy': Boolean(target && !shown), children: [
      openError && jsx('p', { role: 'alert', children: openError }),
      !target && jsxs('div', { className: 'review-empty review-preview-empty', children: [
        jsx('span', { className: 'review-preview-empty-icon', 'aria-hidden': true, children: jsx(ReaderIcon, { 'aria-hidden': true }) }),
        jsx('strong', { children: '原件预览' }),
        jsx('p', { children: '放入材料后，可在这里查看 PDF、DOCX 原件，并跳转到证据所在页。' }),
      ] }),
      target && !shown && jsx('p', { className: 'review-empty', role: 'status',
        children: isEvidence ? '正在读取证据原图…' : word ? '正在读取文档位置…' : '正在读取第 ' + target.page + ' 页…' }),
      shown?.error && jsxs('div', { className: 'review-empty', children: [
        jsx('p', { role: 'alert', children: isEvidence ? '证据原图暂不可用。' : '无法预览这一页，请重试。' }),
        action('重试预览', { onClick: () => setAttempt(value => value + 1) }),
      ] }),
      shown?.kind === 'image' && jsx('img', { src: shown.data,
        'data-anchor': word ? target.anchor : undefined,
        className: word ? 'review-word-selected-image' : undefined,
        alt: isEvidence ? '条款证据原图' : word ? target.anchor.slice(4) : sides[target.doc] + ' 第 ' + target.page + ' 页', style: { width: zoom + '%' } }),
      shown?.kind === 'word' && jsx(WordPreview, { shown, target, load, onOpen }),
    ] }),
  ] });
}

export function ReviewWorkspace({ bid, tender, bidLoading, tenderLoading, busy: workspaceBusy, reviewing, selectBid, selectTender, dropBid, dropTender,
  removeBid, removeTender, clear, startRevision, revision, messages, renderMessage, messagesEnd, revise,
  rulePanel, hasRules, request, setRequest, onRequestKey, templates, applyTemplate, send, stop, confirmation, previewDocument, openOriginal, rescore }) {
  const composer = React.useRef(null);
  const chat = React.useRef(null);
  const pages = React.useRef({});
  const [target, setTarget] = React.useState(null);
  const [tab, setTab] = React.useState('findings');
  const [mobilePane, setMobilePane] = React.useState('work');
  const [filter, setFilter] = React.useState('all');
  const [selection, setSelection] = React.useState(null);
  const [rechecking, setRechecking] = React.useState('');
  const [rescoring, setRescoring] = React.useState(false);
  const [recheckNotice, setRecheckNotice] = React.useState('');
  const [patches, setPatches] = React.useState({ job: null, rows: [] });
  const files = { bid, rfp: tender };
  const job = messages.findLast(message => message.reviewStatus);
  const reviewKey = messages.find(message => message.reviewStatus)?.id;
  const [edits, setEdits] = React.useState({});
  const busy = workspaceBusy || rescoring;
  const decisions = job && edits.job === reviewKey ? edits.values : {};
  const decide = (id, decision) => setEdits({ job: reviewKey, values: { ...decisions, [id]: decision } });
  const findings = (job?.reviewFindings || []).map(row =>
    patches.job === job.id ? patches.rows.find(patch => patch.req_id === row.req_id) || row : row);
  const reviewed = findings.map(row => {
    const edit = decisions[row.req_id];
    return edit?.title ? { ...row, title: edit.title, evidence: edit.evidence, summary: '' } : row;
  });
  const accepted = reviewed.filter(row => decisions[row.req_id]?.accepted !== false);
  const scoreBasis = JSON.stringify([decisions, accepted]);
  const scoreStale = Boolean(job?.reviewScore && job.reviewScoreBasis !== scoreBasis);
  const canRescore = job?.reviewScoreSession && rescore && (scoreStale || !job.reviewScore || job.reviewScoreNotice);
  const scoringNotice = rescoring ? '正在按已采纳结论重算模拟评分…' : job?.reviewScoreProgress || job?.reviewScoreNotice;
  const groups = { all: [...reviewed], risk: [], fail: [], pending: [], pass: [] };
  for (const row of reviewed) groups[findingFilter(row)].push(row);
  const visible = groups[filter].sort((left, right) => findingOrder(left) - findingOrder(right));
  const selected = selection?.job === job?.id ? findings.find(row => row.req_id === selection?.id) : null;
  const bidId = bid?.reviewId;
  const hasFile = Boolean(bidId || tender.length);
  React.useEffect(() => {
    if (!hasFile) setMobilePane('work');
  }, [hasFile]);
  React.useEffect(() => {
    setTarget(current => {
      if (current?.doc === 'evidence' && current.job === job?.id && current.token === selected?.evidenceToken) return current;
      if (current?.file && fileList(files).some(([, file]) => file.reviewId === current.file.reviewId)) return current;
      const [doc, file] = fileList(files)[0] ?? [];
      return file ? { doc, page: 1, anchor: isWord(file) ? 'block:1' : 'page:1', file } : null;
    });
  }, [bid, tender, job?.id, selected?.evidenceToken]);
  React.useLayoutEffect(() => { if (chat.current) chat.current.scrollTop = chat.current.scrollHeight; }, [tab, messages.length]);

  const showPreview = (doc, anchor, file, row) => {
    if (!file?.reviewId) return;
    const position = anchor ?? pages.current[file.reviewId] ?? (isWord(file) ? 'block:1' : 'page:1');
    pages.current[file.reviewId] = position;
    if (row) setSelection({ job: job.id, id: row.req_id });
    setTarget(current => current?.file?.reviewId === file.reviewId && current.anchor === position ? current :
      { doc, anchor: position, page: Number(position.slice(5)), file });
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
        tenderIds: job.reviewFiles.rfp?.map(file => file.reviewId) ?? [], query: '', reqId: row.req_id });
      if (finding?.req_id !== row.req_id) throw new Error('复核结果缺失。');
      const remaining = { ...decisions };
      delete remaining[row.req_id];
      setEdits({ job: reviewKey, values: remaining });
      setPatches(current => ({ job: job.id,
        rows: trackFinding(current.job === job.id ? current.rows : [], { stage: 'finding', finding }) }));
      setRecheckNotice('已独立复核 ' + row.req_id + '。');
    } catch {
      setRecheckNotice('单条复核未完成，已保留已有结论。');
    } finally {
      setRechecking('');
    }
  };
  const runRescore = async () => {
    if (!canRescore || busy || rechecking) return;
    setRescoring(true);
    try { await rescore(job, decisions, scoreBasis); }
    finally { setRescoring(false); }
  };
  const conversation = messages.filter(message => message.type !== 'info' && (message.content || message.role === 'user'));
  const importError = messages.findLast(message => message.type === 'error' && message.importKind);
  const preventFileNavigation = event => { if (isFileDrag(event)) event.preventDefault(); };
  const readyCount = (bid ? 1 : 0) + (tender.length ? 1 : 0);
  const headingStatus = job?.reviewStatus === 'running' || job?.reviewStatus === 'stopping' ? '审核进行中'
    : job?.reviewStatus === 'complete' ? '审核完成'
    : !hasFile ? '准备材料'
    : !bid ? '还需投标文件'
    : tender.length ? '材料已就绪' : '可开始审核';
  const headingTone = job?.reviewStatus === 'running' || job?.reviewStatus === 'stopping' ? ' is-live'
    : job?.reviewStatus === 'complete' || (bid && tender.length) ? ' is-ready'
    : hasFile && !bid ? ' is-warn' : '';
  const findingEmpty = job
    ? { title: '核验结论会逐条显示在这里', detail: '审核开始后，条款结论与证据位置会按风险优先级归纳。' }
    : !bid
      ? tender.length
        ? { title: '还差投标文件', detail: '招标/答疑文件已放入，继续把投标文件拖入左侧材料区即可开始审核。' }
        : { title: '先放入审核材料', detail: '把投标文件拖入左侧白色卡片，招标/答疑文件可选但建议一起提供。' }
      : tender.length || hasRules || request.trim()
        ? { title: '材料已就绪', detail: '确认审核要求后，点击下方「开始审核」即可启动核验。' }
        : { title: '可以开始审核', detail: '可直接点击「开始审核」，也可补充招标/答疑文件或勾选审核规则。' };
  const heading = jsxs('header', { className: 'review-page-heading', children: [
      jsx('h1', { children: '标书审核' }),
      jsx('span', { className: 'review-heading-status' + headingTone, children: headingStatus }),
      hasFile && jsxs('div', { className: 'review-heading-actions', children: [
        startRevision && isWord(bid) && !revision && action('自定义修改', { disabled: busy, onClick: startRevision }),
        action('清空', { disabled: busy || !!rechecking || !messages.length, onClick: () => { setFilter('all'); setTab('findings'); setSelection(null); setRecheckNotice(''); clear(); } }),
        (findings.length > 0 || job?.reviewScore) && jsx(ReviewReportExport, { files: job?.reviewFiles, decisions,
          hasFindings: !busy && !rechecking && (accepted.length > 0 || Boolean(job?.reviewScore)) }),
      ] }),
    ] });
  const materials = jsxs('section', { className: 'review-materials', 'aria-label': '审核材料', children: [
      jsxs('div', { className: 'review-materials-head', children: [
        jsxs('div', { children: [
          jsx('strong', { children: '审核材料' }),
          jsx('small', { children: readyCount === 2 ? '两份材料已准备齐全' : '拖入或点击添加，可随时更换' }),
        ] }),
        jsx('span', { className: 'review-materials-count', children: readyCount + ' / 2' }),
      ] }),
      jsxs('div', { className: 'review-files', 'aria-label': '审核材料', children: [
        jsx(ReviewFile, { doc: 'bid', file: bid, loading: bidLoading, busy: busy || !!rechecking,
          reviewing: reviewing || !!rechecking, onChoose: selectBid, onRemove: removeBid,
          onPreview: file => showPreview('bid', undefined, file), onFileDrop: dropBid }),
        jsx(ReviewFile, { doc: 'rfp', files: tender, loading: tenderLoading, busy: busy || !!rechecking,
          reviewing: reviewing || !!rechecking, onChoose: selectTender,
          onRemove: file => removeTender(file.reviewId), onPreview: file => showPreview('rfp', undefined, file),
          onFileDrop: dropTender }),
      ] }),
    ] });
  return jsxs('div', { className: 'bid-review-page review-workspace',
    onDragOver: preventFileNavigation, onDrop: preventFileNavigation, children: [
    heading,
    revision,
    hasFile && jsxs('div', { className: 'review-mobile-switch', role: 'group', 'aria-label': '工作区视图', children: [
      action('审核工作区', { 'aria-pressed': mobilePane === 'work', onClick: () => setMobilePane('work') }),
      action('原件预览', { 'aria-pressed': mobilePane === 'preview', onClick: () => setMobilePane('preview') }),
    ] }),
    jsxs('div', { className: 'review-body', 'data-view': tab, 'data-pane': mobilePane, children: [
      materials,
      jsxs('section', { className: 'review-log' + (mobilePane === 'preview' ? ' mobile-hidden' : ''), 'aria-label': '审核工作区', children: [
        jsxs('header', { className: 'review-board-heading', children: [
          jsxs('div', { className: 'review-board-tabs', role: 'group', 'aria-label': '审核视图', children: [
            action('风险审核', { className: 'review-tab', 'aria-pressed': tab === 'findings', onClick: () => setTab('findings') }),
            action('模拟评分', { className: 'review-tab', 'aria-pressed': tab === 'score', onClick: () => setTab('score') }),
            action('追问对话', { className: 'review-tab review-chat-toggle', 'aria-pressed': tab === 'chat', onClick: () => setTab('chat') }),
          ] }),
          canRescore && action('按已采纳结论重算模拟分', { className: 'review-score-recalculate', disabled: busy || !!rechecking, onClick: runRescore }),
          tab === 'findings' && findings.length > 0 && jsx('div', { className: 'review-filters', role: 'group', 'aria-label': '结论筛选',
            children: filters.map(([id, label]) => jsx('button', { type: 'button', className: 'review-action review-filter filter-' + id,
              'aria-pressed': filter === id, onClick: () => setFilter(id), children: label + ' (' + groups[id].length + ')' }, id)),
          }),
        ] }),
        rulePanel,
        jsx(ReviewActivity, { job }),
        (scoringNotice || tab === 'score' && reviewing) && jsxs('div', { className: 'review-notice', role: 'status', children: [scoringNotice,
          tab === 'score' && reviewing && action('停止', { onClick: stop })] }),
        (importError || job?.reviewError || job?.reviewFindingsWarning || recheckNotice) &&
          jsxs('div', { className: 'review-notice', role: 'status', children: [
            importError && (safeText(importError.content) || '导入失败，请重新选择 PDF。'),
            job?.reviewError && (safeText(job.reviewError) || '审核中断，已有结论已保留。'),
            Boolean(job?.reviewFindingsWarning) && '有结论格式需要修正。',
            recheckNotice,
          ] }),
        job?.retryReview && (['failed', 'stopped'].includes(job.reviewStatus) || job.reviewStatus === 'complete' && job.reviewIncomplete) &&
          action('继续审核', { className: 'review-retry-action', disabled: busy || !!rechecking, onClick: job.retryReview }),
        tab === 'score' && jsx(ScoreSummary, { score: job?.reviewScore, ready: Boolean(job?.reviewScoreSession), hasTender: Boolean(tender.length),
          pending: rescoring || Boolean(job?.reviewScoreProgress), stale: scoreStale }),
        tab === 'findings' ? jsxs('div', { className: 'review-findings', role: 'region', 'aria-label': '核验结论', children: [
          !visible.length && (findings.length ? jsx('p', { className: 'review-empty', children: '当前筛选下没有条款。' }) :
            jsxs('div', { className: 'review-empty review-empty-guide', children: [
              jsx('span', { className: 'review-empty-icon', 'aria-hidden': true, children: jsx(ReaderIcon, { 'aria-hidden': true }) }),
              jsx('strong', { children: findingEmpty.title }),
              jsx('p', { children: findingEmpty.detail }),
            ] })),
          visible.map(row => jsx(FindingCard, { row, decision: decisions[row.req_id], onChange: value => decide(row.req_id, value), files: job.reviewFiles, selected: selected?.req_id === row.req_id,
            onSelect: showPreview, onEvidence: showEvidence, onRecheck: runRecheck, busy: busy || !!rechecking, rechecking }, job.id + ':' + row.req_id)),
        ] }) : tab === 'chat' && jsxs('div', { ref: chat, className: 'review-log-scroll', role: 'region', 'aria-label': '追问对话', children: [
          !conversation.length && jsx('p', { className: 'review-empty', children: '可在下方输入需要核查的问题。' }),
          conversation.map(message => jsxs('article', { className: 'review-entry review-entry-' + (message.role === 'user' ? 'user' : 'assistant'), children: [
            jsx('strong', { children: message.role === 'user' ? '您' : '审核助手' }),
            renderMessage({ ...message, content: safeText(message.content) || '处理记录请查看风险审核。' }),
            revise && isWord(bid) && message.type === 'review' && !reviewing &&
              action('按意见修改标书', { disabled: busy, onClick: () => revise(message) }),
          ] }, message.id)),
          jsx('div', { ref: messagesEnd }),
        ] }),
        jsxs('section', { className: 'review-composer', 'aria-label': '填写审核要求', children: [
          bid && templates.length > 0 && jsx('div', { className: 'review-templates', children: templates.map(template =>
            jsx('button', { type: 'button', className: 'review-action review-template', disabled: busy || !bid,
              onClick: () => { applyTemplate(template.prompt); composer.current?.focus(); }, children: template.label }, template.id)) }),
          jsxs('div', { className: 'review-composer-row', children: [
            jsx('textarea', { ref: composer, className: 'review-request', 'aria-label': '审核要求',
              placeholder: !bid ? '先上传投标文件，再填写要求…' : job ? '输入要继续核查的条款或证据…' : '输入审阅要求…', value: request, rows: 1,
              onChange: event => setRequest(event.target.value), onKeyDown: onRequestKey, disabled: busy || !!rechecking || !bid }),
            reviewing ? action('停止', { className: 'review-action-stop', onClick: stop }) :
              action(job && request.trim() ? '发送' : '开始审核', { className: 'review-action-primary', onClick: send,
                disabled: busy || !!rechecking || !bid || (!request.trim() && !hasRules && !(bid.agent && tender.some(file => file.agent))) }),
          ] }),
        ] }),
      ] }),
      jsx(FilePreview, { target, files, evidence: selected, load: previewDocument,
        loadEvidence: globalThis.yibiao?.file?.previewReviewEvidence, openOriginal, onOpen: showPreview,
        onEvidence: showEvidence, hidden: mobilePane === 'work' }),
    ] }),
    confirmation,
  ] });
}
