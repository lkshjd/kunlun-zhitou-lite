import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Workbench, nativePages, routePage } from './workbench/Workbench';
import { ActivityLogIcon, ArchiveIcon, BackpackIcon, FileTextIcon, GearIcon, IdCardIcon, Pencil2Icon, ReaderIcon, TableIcon } from '@radix-ui/react-icons';
import logo from '../assets/icon_256.png';
import Library from './features/library/Library';
import RegistryPage from './features/registry/RegistryPage';
import Studio from './features/studio/Studio';
import History from './features/studio/History';
import NativeReview, { type ReviewTaskStatus } from './features/native-review/NativeReview';
import { Settings } from './app/Settings';
import TaskConsole, { type ReviewConsoleSnapshot, type TaskProgressEntry } from './app/TaskConsole';
import type { StudioActivity, StudioMode, StudioProject, StudioRunning } from './types/studio';

const sections = [
  ['business', '商务标装配', BackpackIcon], ['technical', '技术标编制', Pencil2Icon],
  ['library', '资信与方案库', FileTextIcon], ['registry', '常驻台账', TableIcon],
  ['review', '标书审核', ReaderIcon], ['history', '历史项目', ArchiveIcon], ['settings', '模型设置', GearIcon],
] as const;
const idleActivity: StudioActivity = { running: [], dirty: [] };
const cleanText = (value: string) => value.replace(/codex/gi, '智能引擎');

function reconcileProgress(
  current: Record<string, TaskProgressEntry>,
  activeIds: readonly string[],
): Record<string, TaskProgressEntry> {
  const activeSet = new Set(activeIds);
  let changed = false;
  const next: Record<string, TaskProgressEntry> = { ...current };
  const now = Date.now();
  for (const id of activeSet) {
    const existing = next[id];
    if (!existing) {
      next[id] = { message: '', startedAt: now, updatedAt: now };
      changed = true;
    } else if (!existing.startedAt) {
      next[id] = { ...existing, startedAt: now };
      changed = true;
    }
  }
  for (const [id, entry] of Object.entries(next)) {
    if (!activeSet.has(id) && entry.startedAt !== undefined) {
      next[id] = { ...entry, startedAt: undefined };
      changed = true;
    }
  }
  return changed ? next : current;
}

export default function App() {
  const [page, navigate] = useState(routePage);
  const [desktopReady, setDesktopReady] = useState(false);
  useEffect(() => {
    const ready = () => setDesktopReady(true);
    window.addEventListener('kunlun:ready', ready);
    return () => window.removeEventListener('kunlun:ready', ready);
  }, []);
  const section = nativePages[page];
  const [mounted, setMounted] = useState({ business: false, technical: false });
  const [business, setBusiness] = useState(idleActivity);
  const [technical, setTechnical] = useState(idleActivity);
  const [backend, setBackend] = useState<StudioRunning>({ business: [], technical: [] });
  const [profileError, setProfileError] = useState(false);
  const [reviewState, setReviewState] = useState<ReviewConsoleSnapshot>({ running: false, bidName: '', detail: '' });
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [businessProgress, setBusinessProgress] = useState<Record<string, TaskProgressEntry>>({});
  const [technicalProgress, setTechnicalProgress] = useState<Record<string, TaskProgressEntry>>({});
  const [focusTarget, setFocusTarget] = useState<{ mode: StudioMode; projectId: string; seq: number } | null>(null);
  const knownProjectIdsRef = useRef<Set<string>>(new Set());
  knownProjectIdsRef.current = new Set(projects.map(project => project.id));

  const showingReview = section === 'review';
  const onBusinessActivity = useCallback((status: StudioActivity) => setBusiness(status), []);
  const onTechnicalActivity = useCallback((status: StudioActivity) => setTechnical(status), []);
  const onReviewStatusChange = useCallback((next: ReviewTaskStatus) => {
    setReviewState(current => ({
      ...next,
      startedAt: next.running ? (current.running ? current.startedAt ?? Date.now() : Date.now()) : undefined,
    }));
  }, []);

  const running = useMemo<StudioRunning>(() => ({
    business: [...new Set([...backend.business, ...business.running])],
    technical: [...new Set([...backend.technical, ...technical.running])],
  }), [backend.business, backend.technical, business.running, technical.running]);
  const dirtyProjects = useMemo(
    () => new Set([...business.dirty, ...technical.dirty]),
    [business.dirty, technical.dirty],
  );
  const totalRunning = running.business.length + running.technical.length + (reviewState.running ? 1 : 0);

  const refreshProjects = useCallback(async () => {
    const listProjects = window.yibiao?.project?.list;
    if (!listProjects) return;
    try {
      const rows = await listProjects();
      setProjects(rows);
    } catch { /* Keep existing project name cache. */ }
  }, []);

  useEffect(() => {
    const studio = window.yibiao?.bidStudio;
    if (!desktopReady || !studio?.runningStatus) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await studio!.runningStatus();
        if (live) setBackend(current => current.business.join(',') === next.business.join(',') &&
          current.technical.join(',') === next.technical.join(',') ? current : next);
      } catch { /* The local workspace still tracks its own tasks. */ }
      if (live) timer = setTimeout(refresh, 1000);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [desktopReady]);

  useEffect(() => {
    const unsubBusiness = window.yibiao?.business?.onProgress?.(state => {
      const text = cleanText(state.message || state.entry?.text || '');
      const now = Date.now();
      setBusinessProgress(current => ({
        ...current,
        [state.projectId]: {
          message: text || current[state.projectId]?.message || '',
          startedAt: current[state.projectId]?.startedAt ?? now,
          updatedAt: now,
        },
      }));
    });
    const unsubTechnical = window.yibiao?.technical?.onProgress?.(state => {
      const text = cleanText(state.message || state.activity?.text || '');
      const now = Date.now();
      setTechnicalProgress(current => ({
        ...current,
        [state.projectId]: {
          message: text || current[state.projectId]?.message || '',
          startedAt: current[state.projectId]?.startedAt ?? now,
          updatedAt: now,
        },
      }));
    });
    return () => {
      unsubBusiness?.();
      unsubTechnical?.();
    };
  }, []);

  const businessRunningKey = running.business.join(',');
  const technicalRunningKey = running.technical.join(',');
  useEffect(() => {
    setBusinessProgress(current => reconcileProgress(current, running.business));
  }, [businessRunningKey, running.business]);

  useEffect(() => {
    setTechnicalProgress(current => reconcileProgress(current, running.technical));
  }, [technicalRunningKey, running.technical]);

  useEffect(() => {
    if (consoleOpen) void refreshProjects();
  }, [consoleOpen, refreshProjects]);

  useEffect(() => {
    const activeIds = [...running.business, ...running.technical, ...business.dirty, ...technical.dirty];
    if (activeIds.some(id => !knownProjectIdsRef.current.has(id))) {
      void refreshProjects();
    }
  }, [business.dirty, refreshProjects, running.business, running.technical, technical.dirty]);

  const inspectProject = useCallback((mode: StudioMode, projectId: string) => {
    setMounted(prev => prev[mode] ? prev : { ...prev, [mode]: true });
    navigate(mode === 'business' ? '商务标' : '技术方案');
    setFocusTarget(prev => ({ mode, projectId, seq: (prev?.seq ?? 0) + 1 }));
    setConsoleOpen(false);
  }, []);

  const cancelProject = useCallback(async (mode: StudioMode, projectId: string) => {
    const api = window.yibiao;
    if (!api) return;
    if (mode === 'business') await api.business.cancel(projectId);
    else await api.technical.cancel(projectId);
  }, []);

  const inspectReview = useCallback(() => {
    navigate('原件审核');
    setConsoleOpen(false);
  }, []);

  async function openProfile() {
    setProfileError(false);
    try { await window.yibiao!.bidderProfile.open({ reason: 'manual' }); }
    catch { setProfileError(true); }
  }

  return <>
    <Workbench page={page} navigate={navigate} projects={projects} refresh={refreshProjects}
      open={inspectProject} consoleOpen={() => setConsoleOpen(true)} profile={openProfile}
      running={running} dirty={{business: business.dirty, technical: technical.dirty}} total={totalRunning}>
    <div className="app-shell">
    <header className="app-header">
      <div className="app-brand"><img width="32" height="32" src={logo} alt="" /><strong>昆仑智投</strong><small>本地工具</small></div>
      <nav aria-label="主导航" className="app-tabs">
        {sections.map(([id, label, Icon]) => {
          const count = id === 'business' || id === 'technical' ? running[id].length :
            id === 'review' && section !== id && reviewState.running ? 1 : 0;
          const dirty = id === 'business' ? business.dirty.length : id === 'technical' ? technical.dirty.length : 0;
          const caption = label + (count > 1 ? ' · ' + count + ' 项运行中' : count ? ' · 运行中' : dirty ? ' · 未保存' : '');
          return <button key={id} type="button" data-section={id} title={caption}
            aria-label={caption} aria-current={section === id ? 'page' : undefined} onClick={() => {
              if (id === 'business' || id === 'technical') setMounted(prev => ({ ...prev, [id]: true }));
              const target = Object.keys(nativePages).find(key => nativePages[key] === id);
              if (target) navigate(target);
            }}>
            <Icon aria-hidden/><span>{caption}</span>
          </button>;
        })}
      </nav>
      <div className="app-header-actions">
        <button className="app-console" type="button" data-running={totalRunning > 0 || undefined}
          aria-expanded={consoleOpen} title={totalRunning > 0 ? `任务控制台 · ${totalRunning} 项运行中` : '任务控制台'}
          aria-label={totalRunning > 0 ? `任务控制台，${totalRunning} 项运行中` : '任务控制台'}
          onClick={() => setConsoleOpen(value => !value)}>
          {totalRunning > 0 ? <span className="app-console-dot" aria-hidden /> : <ActivityLogIcon aria-hidden />}
          <span>{totalRunning > 0 ? `任务控制台 · ${totalRunning}` : '任务控制台'}</span>
        </button>
        {window.yibiao?.bidderProfile && <button className="app-profile" type="button" title="投标人资料 (Ctrl+Shift+B)" aria-label="投标人资料" onClick={openProfile}><IdCardIcon aria-hidden/><span>投标人资料</span></button>}
      </div>
    </header>
    {profileError && <div role="alert">无法打开投标人资料，请重试。<button onClick={()=>setProfileError(false)}>关闭</button></div>}
    <main className="main-area" hidden={!showingReview} style={showingReview ? undefined : { display: 'none' }}>
      <section className="content-shell" data-section="review" aria-label="主内容">
        {desktopReady && <NativeReview onStatusChange={onReviewStatusChange} />}
      </section>
    </main>
    {(['business', 'technical'] as const).map(mode => mounted[mode] && (
      <main key={mode} className="main-area" hidden={section !== mode} style={section === mode ? undefined : { display: 'none' }}>
        <section className="content-shell" data-section={mode} aria-label="主内容">
          <Studio mode={mode} active={section === mode} running={running} dirtyProjects={dirtyProjects}
            focusProject={focusTarget?.mode === mode ? focusTarget : null}
            onActivityChange={mode === 'business' ? onBusinessActivity : onTechnicalActivity} />
        </section>
      </main>
    ))}
    {section && !showingReview && section !== 'business' && section !== 'technical' && <main className="main-area"><section className="content-shell" data-section={section} aria-label="主内容">
      {section === 'library' ? <Library /> : section === 'registry' ? <RegistryPage /> : section === 'settings' ? <Settings /> : <History />}
    </section></main>}
    </div>
    </Workbench>
    <TaskConsole
      open={consoleOpen}
      onClose={() => setConsoleOpen(false)}
      projects={projects}
      running={running}
      dirty={{ business: business.dirty, technical: technical.dirty }}
      progress={{ business: businessProgress, technical: technicalProgress }}
      review={reviewState}
      onInspectProject={inspectProject}
      onCancelProject={cancelProject}
      onInspectReview={inspectReview}
    />
  </>;
}
