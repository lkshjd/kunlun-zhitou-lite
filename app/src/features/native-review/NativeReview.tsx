import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReviewDecision, ReviewEvent, ReviewRun } from '../../types/electron-api';
import { ReviewWorkspace, trackFinding, trackReviewEvent } from './review-workspace.mjs';
import type { ReviewDocument, ReviewMessage } from './review-workspace.mjs';
import { useReviewRules } from './ReviewTools';
import CodexSteerBar from '../../shared/ui/CodexSteerBar';

type Role = 'bid' | 'tender';
type Selection = { bid: ReviewDocument | null; tender: ReviewDocument[] };
export interface ReviewTaskStatus {
  running: boolean;
  bidName: string;
  detail: string;
  stop?: () => void;
}
const empty: Selection = { bid: null, tender: [] };
const displayText = (text: string) => text.includes('请在设置中配置审核模型')
  ? '原件模型审核需要配置审核模型、服务地址和密钥。离线核对请返回工作台的「标书审核」，选择「开始本地审核」。'
  : text.replace(/codex/gi, '智能引擎');

export default function NativeReview({ onRunningChange, onStatusChange }: {
  onRunningChange?: (running: boolean) => void;
  onStatusChange?: (status: ReviewTaskStatus) => void;
}) {
  const api = window.yibiao;
  const rules = useReviewRules();
  const [files, setFiles] = useState<Selection>(empty);
  const [loading, setLoading] = useState<Role | null>(null);
  const [messages, setMessages] = useState<ReviewMessage[]>([]);
  const [request, setRequest] = useState('');
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [detail, setDetail] = useState('');
  const runId = useRef<string | null>(null);
  const stopping = useRef(false);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const stopRef = useRef<() => Promise<void>>(async () => {});
  const triggerStop = useCallback(() => { void stopRef.current(); }, []);
  useEffect(() => {
    onRunningChange?.(running);
  }, [onRunningChange, running]);
  useEffect(() => {
    onStatusChange?.({
      running,
      bidName: files.bid?.name ?? '',
      detail,
      stop: running ? triggerStop : undefined,
    });
  }, [detail, files.bid?.name, onStatusChange, running, triggerStop]);
  useEffect(() => () => {
    if (runId.current) void window.yibiao?.file.stopReviewAgent(runId.current).catch(() => {});
  }, []);

  function removeTender(reviewId: string) {
    setFiles(previous => ({ ...previous, tender: previous.tender.filter(file => file.reviewId !== reviewId) }));
    setMessages([]);
  }

  async function choose(role: Role, droppedFiles?: File[]) {
    if (!api || loading || running) return;
    setLoading(role);
    setMessage('');
    try {
      const file = await api.file.importDocument(event => setMessage(event.label ?? ''), role, true, role === 'tender', droppedFiles);
      const selected = (file.documents ?? [file]).flatMap(item => item.success && item.review_id && item.file_name
        ? [{ name: item.file_name, text: item.file_content, path: item.file_path, reviewId: item.review_id, agent: true }] : []);
      if (selected.length) {
        setFiles(previous => role === 'bid' ? { ...previous, bid: selected[0] } : {
          ...previous, tender: [...previous.tender, ...selected.filter(item =>
            !previous.tender.some(old => old.reviewId === item.reviewId || (old.path && old.path === item.path)))],
        });
        setMessages([]);
        setMessage('');
        setDetail('');
      } else if (file.message !== '已取消选择') {
        setMessage(file.message ?? '文件导入失败。');
      }
    } catch (error) { setMessage(error instanceof Error ? displayText(error.message) : '文件导入失败。'); }
    finally { setLoading(null); }
  }

  function update(id: string, transform: (job: ReviewMessage) => ReviewMessage) {
    setMessages(previous => previous.map(row => row.id === id ? transform(row) : row));
  }

  function progress(id: string, event: ReviewEvent) {
    if (event.label) event = { ...event, label: displayText(event.label) };
    if (event.label) setDetail(event.label);
    else if (event.finding?.title) setDetail(displayText(`已核查：${event.finding.title}`));
    else if (event.stage === 'run-summary') setDetail('正在整理审核结论…');
    update(id, job => ({
      ...job,
      reviewFindings: trackFinding(job.reviewFindings ?? [], event),
      reviewTrace: trackReviewEvent(job.reviewTrace ?? [], event),
      reviewFiles: event.documents && job.reviewFiles ? { ...job.reviewFiles,
        documentIds: Object.fromEntries(event.documents.map(doc => [doc.doc_id, doc.reviewId])) } : job.reviewFiles,
      reviewIncomplete: event.stage === 'run-summary' ? event.incomplete : job.reviewIncomplete,
      reviewFindingsWarning: event.stage === 'findings-warning' ? event.count : job.reviewFindingsWarning,
      reviewScoreProgress: event.stage === 'scoring' ? event.label : job.reviewScoreProgress,
    }));
  }

  async function run(query: string, addQuestion: boolean) {
    if (!api || !files.bid || loading || runId.current || (!query.trim() && !files.tender.length)) return;
    const id = crypto.randomUUID();
    const payload: ReviewRun = { bidId: files.bid.reviewId, tenderIds: files.tender.map(file => file.reviewId), query };
    const oldJob = messages.findLast(row => row.reviewStatus);
    runId.current = id;
    stopping.current = false;
    setRunning(true);
    setMessage('');
    setDetail('正在启动标书审核…');
    setMessages(previous => [...previous,
      ...(addQuestion && query ? [{ id: crypto.randomUUID(), role: 'user' as const, content: query }] : []),
      { id, role: 'assistant', type: 'review', reviewStatus: 'running', reviewFindings: oldJob?.reviewFindings ?? [],
        reviewScore: oldJob?.reviewScore, reviewScoreSession: oldJob?.reviewScoreSession,
        reviewScoreBasis: oldJob?.reviewScoreBasis, reviewScoreNotice: oldJob?.reviewScoreNotice,
        reviewFiles: { bid: files.bid!, rfp: files.tender, documentIds: oldJob?.reviewFiles?.documentIds }, retryReview: () => { void run(query, false); } },
    ]);
    if (addQuestion) setRequest('');
    try {
      const result = await api.file.runReviewAgent(id, payload, event => progress(id, event));
      update(id, job => {
        const details = typeof result === 'string' ? { summary: result } : result;
        return { ...job, reviewStatus: 'complete', content: details.summary, reviewScoreProgress: undefined,
          reviewScore: details.score ?? job.reviewScore, reviewScoreSession: details.scoreSession ?? job.reviewScoreSession,
          reviewScoreBasis: details.score ? JSON.stringify([{}, job.reviewFindings ?? []]) : job.reviewScoreBasis,
          reviewScoreNotice: details.score || details.scoreNotice ? details.scoreNotice : job.reviewScoreNotice };
      });
      setDetail('标书审核已完成');
    } catch (error) {
      const errorText = error instanceof Error ? displayText(error.message) : '审核未完成。';
      setDetail(stopping.current ? '已停止标书审核' : errorText);
      update(id, job => ({ ...job, reviewStatus: stopping.current ? 'stopped' : 'failed',
        reviewScoreProgress: undefined,
        reviewError: stopping.current ? undefined : errorText }));
    } finally { runId.current = null; setRunning(false); stopping.current = false; }
  }

  async function rescore(job: ReviewMessage, decisions: Record<string, ReviewDecision>, basis: string) {
    if (!api || runId.current || !job.reviewScoreSession) return;
    const id = crypto.randomUUID();
    runId.current = id;
    update(job.id, row => ({ ...row, reviewScoreNotice: undefined }));
    try {
      const result = await api.file.runReviewAgent(id, { scoreSession: job.reviewScoreSession, decisions });
      if (typeof result === 'string' || !result.score) {
        throw new Error(typeof result === 'string' ? '本次未能重算模拟评分。' : result.scoreNotice);
      }
      update(job.id, row => ({ ...row, reviewScore: result.score, reviewScoreBasis: basis }));
    } catch (error) {
      update(job.id, row => ({ ...row, reviewScoreNotice: (error instanceof Error && displayText(error.message)) || '本次未能重算模拟评分。' }));
    } finally { runId.current = null; }
  }

  async function stop() {
    if (!api || !runId.current) return;
    const id = runId.current;
    stopping.current = true;
    setDetail('正在停止标书审核…');
    update(id, job => ({ ...job, reviewStatus: 'stopping' }));
    try { await api.file.stopReviewAgent(id); }
    catch (error) {
      stopping.current = false;
      const errorText = error instanceof Error ? displayText(error.message) : '停止请求失败。';
      setDetail(errorText);
      update(id, job => ({ ...job, reviewStatus: 'running',
        reviewError: errorText }));
    }
  }
  stopRef.current = stop;

  const templates = rules.list.map(rule => ({
    id: rule.id, label: rule.name, prompt: rule.items.map(item => item.prompt).join('\n'),
  }));
  const query = [request, rules.prompt].filter(Boolean).join('\n');
  const scoring = messages.findLast(row => row.reviewStatus)?.reviewScoreProgress;
  return <div className="native-review-layout">
    <p className="review-model-notice">原件模型审核会将审核材料发送给所配置的模型服务，可能产生费用。仅需本地规则时，请返回工作台，选择「AI方案审查」中的「开始本地审核」。</p>
    {message && <p className="graft-notice" role="status">{message}</p>}
    {running && !scoring && !stopping.current && <CodexSteerBar send={message => api && runId.current
      ? api.file.steerReviewAgent(runId.current, message) : Promise.resolve(false)}
      quickLabel="停止扩展，立即汇总收尾" quickPrompt="停止扩大核查范围，立即汇总已核实的条款和证据并收尾；未覆盖或证据不足的事项明确列为待复核。" />}
    <ReviewWorkspace bid={files.bid} tender={files.tender} bidLoading={loading === 'bid'} tenderLoading={loading === 'tender'}
      busy={Boolean(loading) || running || !api} reviewing={running} selectBid={() => { void choose('bid'); }}
      selectTender={() => { void choose('tender'); }} dropBid={files => { void choose('bid', files); }}
      dropTender={files => { void choose('tender', files); }}
      removeBid={() => { setFiles(previous => ({ ...previous, bid: null })); setMessages([]); setDetail(''); }}
      removeTender={removeTender} clear={() => { setMessages([]); setRequest(''); }}
      rulePanel={rules.panel(Boolean(loading) || running, !files.bid && !files.tender.length)} hasRules={Boolean(rules.prompt)}
      request={request} setRequest={setRequest} onRequestKey={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void run(query, true); }
      }} templates={templates} applyTemplate={setRequest} send={() => { void run(query, true); }} stop={() => { void stop(); }}
      messages={messages} renderMessage={row => <p>{row.content}</p>} messagesEnd={messagesEnd} rescore={rescore}
      openOriginal={api?.file.openReviewDocument} previewDocument={api?.file.previewReviewDocument} />
  </div>;
}
