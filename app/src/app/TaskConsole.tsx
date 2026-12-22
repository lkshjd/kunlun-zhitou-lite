import { useEffect, useMemo, useState } from 'react';
import { ActivityLogIcon, BackpackIcon, Cross2Icon, Pencil2Icon, ReaderIcon, StopIcon } from '@radix-ui/react-icons';
import type { StudioMode, StudioProject, StudioRunning } from '../types/studio';
import './task-console.css';

export interface TaskProgressEntry {
  message: string;
  startedAt?: number;
  updatedAt: number;
}

export interface ReviewConsoleSnapshot {
  running: boolean;
  bidName: string;
  detail: string;
  startedAt?: number;
  stop?: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  projects: StudioProject[];
  running: StudioRunning;
  dirty: { business: readonly string[]; technical: readonly string[] };
  progress: {
    business: Record<string, TaskProgressEntry>;
    technical: Record<string, TaskProgressEntry>;
  };
  review: ReviewConsoleSnapshot;
  onInspectProject: (mode: StudioMode, projectId: string) => void;
  onCancelProject: (mode: StudioMode, projectId: string) => Promise<void>;
  onInspectReview: () => void;
}

const cleanText = (value: string) => value.replace(/codex/gi, '智能引擎');

function formatElapsed(startedAt: number | undefined, now: number): string {
  if (!startedAt) return '00:00';
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(seconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export default function TaskConsole({
  open,
  onClose,
  projects,
  running,
  dirty,
  progress,
  review,
  onInspectProject,
  onCancelProject,
  onInspectReview,
}: Props) {
  const [activeOnly, setActiveOnly] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [canceling, setCanceling] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState('');

  const businessRunning = useMemo(() => new Set(running.business), [running.business]);
  const technicalRunning = useMemo(() => new Set(running.technical), [running.technical]);
  const businessDirty = useMemo(() => new Set(dirty.business), [dirty.business]);
  const technicalDirty = useMemo(() => new Set(dirty.technical), [dirty.technical]);
  const dirtyProjectCount = useMemo(
    () => new Set([...dirty.business, ...dirty.technical]).size,
    [dirty.business, dirty.technical],
  );
  const totalRunning = running.business.length + running.technical.length + (review.running ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    setNotice('');
    setNow(Date.now());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || totalRunning === 0) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, totalRunning]);

  const sortedProjects = useMemo(() => {
    const byId = new Map<string, StudioProject>();
    for (const project of projects) byId.set(project.id, project);
    const knownIds = new Set<string>([
      ...projects.map(project => project.id),
      ...running.business,
      ...running.technical,
      ...dirty.business,
      ...dirty.technical,
      ...Object.keys(progress.business),
      ...Object.keys(progress.technical),
    ]);
    const list = [...knownIds].map(id => byId.get(id) ?? {
      id,
      name: `项目 ${id.slice(0, 8)}`,
      updatedAt: '',
    });
    const score = (id: string) => {
      if (businessRunning.has(id) || technicalRunning.has(id)) return 2;
      if (businessDirty.has(id) || technicalDirty.has(id)) return 1;
      return 0;
    };
    list.sort((a, b) => {
      const diff = score(b.id) - score(a.id);
      if (diff !== 0) return diff;
      const bTime = Math.max(
        Date.parse(b.updatedAt) || 0,
        progress.business[b.id]?.updatedAt ?? 0,
        progress.technical[b.id]?.updatedAt ?? 0,
      );
      const aTime = Math.max(
        Date.parse(a.updatedAt) || 0,
        progress.business[a.id]?.updatedAt ?? 0,
        progress.technical[a.id]?.updatedAt ?? 0,
      );
      return bTime - aTime || a.name.localeCompare(b.name, 'zh-CN');
    });
    return activeOnly ? list.filter(item => score(item.id) > 0) : list;
  }, [
    activeOnly,
    businessDirty,
    businessRunning,
    dirty.business,
    dirty.technical,
    progress.business,
    progress.technical,
    projects,
    running.business,
    running.technical,
    technicalDirty,
    technicalRunning,
  ]);

  if (!open) return null;

  async function handleCancel(mode: StudioMode, projectId: string) {
    const key = `${mode}:${projectId}`;
    if (canceling[key]) return;
    setNotice('');
    setCanceling(prev => ({ ...prev, [key]: true }));
    try {
      await onCancelProject(mode, projectId);
    } catch (error) {
      setNotice(error instanceof Error ? cleanText(error.message) : '停止任务失败，请重试。');
    } finally {
      setCanceling(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  function renderTaskRow(mode: StudioMode, projectId: string) {
    const isRunning = mode === 'business' ? businessRunning.has(projectId) : technicalRunning.has(projectId);
    const isDirty = mode === 'business' ? businessDirty.has(projectId) : technicalDirty.has(projectId);
    const entry = progress[mode][projectId];
    const key = `${mode}:${projectId}`;
    const isStopping = Boolean(canceling[key]);
    const label = mode === 'business' ? '商务标装配' : '技术标编制';
    const Icon = mode === 'business' ? BackpackIcon : Pencil2Icon;
    const detail = entry?.message
      ? cleanText(entry.message)
      : isRunning
        ? '正在处理中…'
        : isDirty
          ? '有未保存的改动'
          : '当前无活动任务';

    return <div className="tc-row" key={mode} data-state={isRunning ? 'running' : isDirty ? 'dirty' : 'idle'}>
      <div className="tc-row-main">
        <div className="tc-row-top">
          <span className="tc-row-label"><Icon aria-hidden />{label}</span>
          {isRunning ? <span className="tc-badge tc-badge-running">
            <span className="tc-dot" aria-hidden />运行中 · {formatElapsed(entry?.startedAt, now)}
          </span> : isDirty ? <span className="tc-badge tc-badge-dirty">未保存</span>
            : <span className="tc-badge tc-badge-idle">空闲</span>}
        </div>
        <p className="tc-row-detail" title={detail}>{detail}</p>
      </div>
      <div className="tc-row-actions">
        <button type="button" className="tc-btn" onClick={() => onInspectProject(mode, projectId)}>查看</button>
        {isRunning && <button type="button" className="tc-btn tc-btn-stop" disabled={isStopping}
          onClick={() => void handleCancel(mode, projectId)}>
          <StopIcon aria-hidden />{isStopping ? '停止中' : '停止'}
        </button>}
      </div>
    </div>;
  }

  const reviewDetail = review.detail
    ? cleanText(review.detail)
    : review.running
      ? '正在执行标书审核…'
      : review.bidName
        ? '已加载标书，当前空闲'
        : '当前无正在进行的审核任务';

  return <div className="tc-backdrop" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <aside className="tc-drawer" role="dialog" aria-modal="true" aria-label="任务控制台">
      <header className="tc-head">
        <div className="tc-title">
          <ActivityLogIcon aria-hidden />
          <h2>任务控制台</h2>
        </div>
        <button type="button" className="tc-close" aria-label="关闭任务控制台" onClick={onClose}>
          <Cross2Icon aria-hidden />
        </button>
      </header>

      <div className="tc-summary">
        <div className="tc-metrics">
          <span className="tc-metric" data-active={totalRunning > 0 || undefined}>
            运行中 <strong>{totalRunning}</strong>
          </span>
          <span className="tc-metric">
            未保存 <strong>{dirtyProjectCount}</strong>
          </span>
        </div>
        <button type="button" className="tc-filter" aria-pressed={activeOnly}
          onClick={() => setActiveOnly(value => !value)}>
          {activeOnly ? '显示全部项目' : '只看活跃项目'}
        </button>
      </div>

      {notice && <div className="tc-notice" role="alert">{notice}</div>}

      <div className="tc-body">
        <section className="tc-section" aria-label="标书审核状态">
          <h3 className="tc-section-title"><ReaderIcon aria-hidden />标书审核</h3>
          <div className="tc-card tc-review-card" data-state={review.running ? 'running' : 'idle'}>
            <div className="tc-row">
              <div className="tc-row-main">
                <div className="tc-row-top">
                  <span className="tc-row-label tc-bid-name" title={review.bidName || '未选择标书'}>
                    {review.bidName || '未选择标书'}
                  </span>
                  {review.running ? <span className="tc-badge tc-badge-running">
                    <span className="tc-dot" aria-hidden />运行中 · {formatElapsed(review.startedAt, now)}
                  </span> : <span className="tc-badge tc-badge-idle">空闲</span>}
                </div>
                <p className="tc-row-detail" title={reviewDetail}>{reviewDetail}</p>
              </div>
              <div className="tc-row-actions">
                <button type="button" className="tc-btn" onClick={onInspectReview}>查看</button>
                {review.running && review.stop && <button type="button" className="tc-btn tc-btn-stop"
                  onClick={() => review.stop?.()}>
                  <StopIcon aria-hidden />停止
                </button>}
              </div>
            </div>
          </div>
        </section>

        <section className="tc-section" aria-label="项目编标任务">
          <h3 className="tc-section-title">项目任务 <small>{sortedProjects.length} 个项目</small></h3>
          {sortedProjects.length === 0 ? <p className="tc-empty">
            {activeOnly ? '当前没有运行中或未保存的项目。' : '暂无项目，前往商务标或技术标工作台即可新建。'}
          </p> : <div className="tc-list">
            {sortedProjects.map(project => <article className="tc-card" key={project.id}
              data-active={businessRunning.has(project.id) || technicalRunning.has(project.id) ? 'running'
                : businessDirty.has(project.id) || technicalDirty.has(project.id) ? 'dirty' : 'idle'}>
              <header className="tc-card-head">
                <strong title={project.name}>{project.name}</strong>
              </header>
              <div className="tc-card-rows">
                {renderTaskRow('business', project.id)}
                {renderTaskRow('technical', project.id)}
              </div>
            </article>)}
          </div>}
        </section>
      </div>
    </aside>
  </div>;
}
