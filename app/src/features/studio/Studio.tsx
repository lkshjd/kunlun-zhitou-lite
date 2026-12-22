import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileTextIcon, Pencil1Icon, PlusIcon, ReaderIcon, TrashIcon, UploadIcon, ClipboardIcon, ArchiveIcon } from '@radix-ui/react-icons';
import type { StudioActivity, StudioMode, StudioProject, StudioRunning, StudioState, StudioTender } from '../../types/studio';
import BusinessPage from '../business/BusinessPage';
import './studio.css';

const TechnicalPage = lazy(() => import('../technical/TechnicalPage'));
type Status = 'idle' | 'running' | 'dirty';
type Props = {
  mode: StudioMode;
  active: boolean;
  running: StudioRunning;
  dirtyProjects: ReadonlySet<string>;
  focusProject?: { projectId: string; seq: number } | null;
  onActivityChange: (activity: StudioActivity) => void;
};

function displayError(reason: unknown) {
  return String(reason).replace(/codex/gi, '智能引擎');
}

export default function Studio({ mode, active, running, dirtyProjects, focusProject, onActivityChange }: Props) {
  const api = window.yibiao;
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [activity, setActivity] = useState<Record<string, Status>>({});
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const createDialog = useRef<HTMLDialogElement>(null);
  const renameDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const selectionVersion = useRef(0);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const lastFocusSeq = useRef(0);
  const project = projects.find(row => row.id === id);
  const mountedIds = new Set([id, ...running[mode], ...Object.keys(activity)]);
  const runningIds = new Set([...running.business, ...running.technical]);

  const select = useCallback((value: string) => {
    selectionVersion.current++;
    setId(value);
    setError('');
    void api?.project.setActive(value).catch(reason => setError(displayError(reason)));
  }, [api]);

  const report = useCallback((projectId: string, status: Status) => {
    setActivity(current => {
      if ((current[projectId] ?? 'idle') === status) return current;
      const next = { ...current };
      if (status === 'idle') delete next[projectId];
      else next[projectId] = status;
      return next;
    });
  }, []);
  useLayoutEffect(() => {
    const entries = Object.entries(activity);
    onActivityChange({ running: entries.filter(([, s]) => s === 'running').map(([key]) => key),
      dirty: entries.filter(([, s]) => s === 'dirty').map(([key]) => key) });
  }, [activity, onActivityChange]);

  useEffect(() => {
    if (!api || !active) return;
    let live = true;
    const request = selectionVersion.current;
    Promise.all([api.project.list(), api.project.getActiveId()]).then(([rows, current]) => {
      if (!live || request !== selectionVersion.current) return;
      setProjects(rows);
      setId(rows.find(row => row.id === current)?.id || rows.at(-1)?.id || '');
      setError('');
    }).catch(reason => { if (live && request === selectionVersion.current) setError(displayError(reason)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api, active]);

  useEffect(() => {
    if (!api || !focusProject?.projectId || focusProject.seq === lastFocusSeq.current) return;
    lastFocusSeq.current = focusProject.seq;
    select(focusProject.projectId);
    if (projectsRef.current.some(row => row.id === focusProject.projectId)) return;
    let live = true;
    api.project.list().then(rows => {
      if (live) setProjects(rows);
    }).catch(reason => { if (live) setError(displayError(reason)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api, focusProject, select]);

  if (!api) return <p>请在桌面应用中打开编标工作台。</p>;
  async function create() {
    if (creating || !name.trim()) return;
    setCreating(true);
    setError('');
    try {
      const next = await api!.project.create({ name: name.trim() });
      createDialog.current?.close();
      setProjects(list => [...list, next]);
      select(next.id);
      setName('');
    } catch (reason) { setError(displayError(reason)); }
    finally { setCreating(false); }
  }
  async function renameCurrent() {
    const nextName = renameText.trim();
    if (renaming || !project || !nextName) return;
    if (nextName === project.name) {
      renameDialog.current?.close();
      return;
    }
    setRenaming(true);
    setError('');
    try {
      await api!.project.update(project.id, { name: nextName });
      renameDialog.current?.close();
      setProjects(list => list.map(row => row.id === project.id ? { ...row, name: nextName } : row));
    } catch (reason) { setError(displayError(reason)); }
    finally { setRenaming(false); }
  }
  async function removeCurrent() {
    if (deleting || !project) return;
    const target = project;
    if (runningIds.has(target.id) || activity[target.id] === 'running') {
      setError('该项目有任务正在运行，请先停止后再删除');
      return;
    }
    setDeleting(true);
    setError('');
    try {
      await api!.project.remove(target.id);
      deleteDialog.current?.close();
      setActivity(current => {
        if (!(target.id in current)) return current;
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      const [rows, currentActive] = await Promise.all([api!.project.list(), api!.project.getActiveId()]);
      setProjects(rows);
      selectionVersion.current++;
      setId(rows.find(row => row.id === currentActive)?.id || rows.at(-1)?.id || '');
    } catch (reason) { setError(displayError(reason)); }
    finally { setDeleting(false); }
  }
  const currentProjectRunning = !!project && (runningIds.has(project.id) || activity[project.id] === 'running');
  const createForm = <form onSubmit={event => { event.preventDefault(); void create(); }}>
    <input autoFocus aria-label="新项目名称" placeholder="项目名称" value={name} maxLength={160} onChange={event => setName(event.target.value)} />
    <button className="studio-primary" disabled={creating || !name.trim()}>新建项目</button>
    {project && <button type="button" disabled={creating} onClick={() => createDialog.current?.close()}>取消</button>}
  </form>;

  return <section className="bid-studio" aria-label="项目工作台">
    {loading ? <p role="status">正在加载项目…</p> : !project ? <div className="studio-intro studio-toolbar">
      <ArchiveIcon/><h2>新建投标项目</h2>{createForm}
    </div> : <fieldset className="studio-toolbar">
      <label><ArchiveIcon/><select title={project.name} aria-label="当前项目" value={id} onChange={event => select(event.target.value)}>
        {projects.map(row => <option key={row.id} value={row.id}>{row.name}
          {runningIds.has(row.id) || activity[row.id] === 'running' ? ' · 运行中' : ''}
          {dirtyProjects.has(row.id) || activity[row.id] === 'dirty' ? ' · 未保存' : ''}</option>)}
      </select></label>
      <button className="studio-new" aria-label="新建项目" title="新建项目" onClick={() => {
        setError(''); setName(''); createDialog.current?.showModal();
      }}><PlusIcon/></button>
      <button className="studio-rename" aria-label="重命名项目" title="重命名当前项目"
        disabled={renaming || deleting}
        onClick={() => { setError(''); setRenameText(project.name); renameDialog.current?.showModal(); }}>
        <Pencil1Icon/>
      </button>
      <button className="studio-delete" aria-label="删除项目"
        title={currentProjectRunning ? '运行中的项目不能删除，请先停止任务' : '删除当前项目'}
        disabled={currentProjectRunning || deleting}
        onClick={() => { setError(''); deleteDialog.current?.showModal(); }}>
        <TrashIcon/>
      </button>
      <dialog ref={createDialog} aria-label="新建投标项目" onCancel={event => { if (creating) event.preventDefault(); }}>
        <h2>新建投标项目</h2>{createForm}{error && <p role="alert">{error}</p>}
      </dialog>
      <dialog ref={renameDialog} aria-label="重命名项目" onCancel={event => { if (renaming) event.preventDefault(); }}>
        <h2>重命名项目</h2>
        <form onSubmit={event => { event.preventDefault(); void renameCurrent(); }}>
          <input autoFocus aria-label="项目新名称" placeholder="项目名称" value={renameText} maxLength={160}
            onChange={event => setRenameText(event.target.value)} />
          <button className="studio-primary" disabled={renaming || !renameText.trim()}>
            {renaming ? '正在保存…' : '保存名称'}
          </button>
          <button type="button" disabled={renaming} onClick={() => renameDialog.current?.close()}>取消</button>
        </form>
        {error && <p role="alert">{error}</p>}
      </dialog>
      <dialog ref={deleteDialog} aria-label="删除投标项目" onCancel={event => { if (deleting) event.preventDefault(); }}>
        <h2>删除投标项目</h2>
        <p className="studio-confirm-text">确定删除项目「{project.name}」吗？该项目的招文、商务标装配结果与技术标正文将被一并删除，无法恢复。</p>
        <div className="studio-dialog-actions">
          <button type="button" className="studio-danger" disabled={deleting || currentProjectRunning} onClick={() => void removeCurrent()}>
            {deleting ? '正在删除…' : '确认删除'}
          </button>
          <button type="button" disabled={deleting} onClick={() => deleteDialog.current?.close()}>取消</button>
        </div>
        {error && <p role="alert">{error}</p>}
      </dialog>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    {projects.filter(row => mountedIds.has(row.id)).map(row => <ProjectWorkspace key={row.id} project={row} mode={mode}
      selected={row.id === id} visible={active && row.id === id} running={runningIds.has(row.id)} report={report} />)}
  </section>;
}

function ProjectWorkspace({ project, mode, selected, visible, running, report }: {
  project: StudioProject;
  mode: StudioMode;
  selected: boolean;
  visible: boolean;
  running: boolean;
  report: (id: string, status: Status) => void;
}) {
  const api = window.yibiao!.bidStudio;
  const { id } = project;
  const [state, setState] = useState<StudioState>();
  const [status, setStatus] = useState<Status>('idle');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<StudioTender>();
  const [readOnly, setReadOnly] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const dragDepth = useRef(0);
  const protectedDraft = useRef(false);
  const currentRunning = running || status === 'running';
  const shownTender = readOnly ? state?.tender : draft;
  const changed = draft && (draft.text !== state?.tender.text || draft.name !== state?.tender.name || !!draft.importToken);
  useLayoutEffect(() => {
    protectedDraft.current = busy || !!changed || status !== 'idle';
    report(id, busy || status === 'running' ? 'running' : changed ? 'dirty' : status);
  }, [busy, changed, id, report, status]);

  useEffect(() => {
    if (!visible || protectedDraft.current) return;
    let live = true;
    api.load(id).then(snapshot => {
      if (live && !protectedDraft.current) setState(current => current && current.revision > snapshot.revision ? current : snapshot);
    }).catch(reason => { if (live) setError(displayError(reason)); });
    return () => { live = false; };
  }, [api, id, visible, running]);

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await work(); } catch (reason) { setError(displayError(reason)); }
    finally { setBusy(false); }
  }
  function triggerImport(droppedFile?: File) {
    if (currentRunning || busy) return;
    void act(async () => {
      const next = await api.importTender(id, droppedFile);
      if (next) { setReadOnly(false); setDraft(next); }
    });
  }
  const actions = state && <>
    <button disabled={currentRunning || busy} onClick={event => { event.stopPropagation(); triggerImport(); }}>
      <UploadIcon/>{busy ? '处理中…' : state.tender.text ? '更换招文' : '导入招文'}
    </button>
    <button onClick={event => {
      event.stopPropagation();
      if (state.tender.text) setReadOnly(true);
      else setDraft(current => current ?? state.tender);
    }}>
      {state.tender.text ? <ReaderIcon/> : <ClipboardIcon/>}{state.tender.text ? '查看原文' : '粘贴正文'}
    </button>
  </>;
  return <div className="bid-studio studio-project" hidden={!selected} style={selected ? undefined : { display: 'none' }}>
    {error && <p role="alert">{error}</p>}
    {!state && !error && <p role="status">正在加载项目资料…</p>}
    {!!state?.tender.text && <fieldset className="studio-toolbar"><div className="studio-source">
      <FileTextIcon/><span title={state.tender.name}>{state.tender.name}</span>{actions}
    </div></fieldset>}
    {state && shownTender && <section className="studio-draft">
      <h3>{shownTender.name || '招标正文'} · {shownTender.text.length.toLocaleString()} 字</h3>
      <textarea readOnly={readOnly || currentRunning || busy} aria-label="招标正文" value={shownTender.text}
        onChange={event => setDraft({ ...shownTender, text: event.target.value })} />
      {!readOnly && state.tender.text && changed && <p>更换招文会清除本项目旧解析和装配关联，保留已导出文件与技术标正文。</p>}
      {!readOnly && draft && <button className="studio-primary" disabled={currentRunning || busy || !draft.text.trim()} onClick={() => void act(async () => {
        setState(await api.save(id, { tender: { ...draft, name: draft.name || '粘贴正文' } }, state.revisions));
        setDraft(undefined);
      })}>使用此招文</button>} <button disabled={busy} onClick={() => readOnly ? setReadOnly(false) : setDraft(undefined)}>关闭</button>
    </section>}
    {state && (state.tender.text ? mode === 'technical' ?
      <Suspense fallback={<p role="status">正在打开 Word 编辑器…</p>}><TechnicalPage project={project}
        state={state} update={setState} hidden={!visible || !!shownTender} onStatusChange={setStatus} /></Suspense> :
      <BusinessPage project={project} tender={state.tender} initial={state.business} hidden={!visible || !!shownTender} onStatusChange={setStatus} /> :
      !shownTender && <div className="studio-intro studio-dropzone" data-dragging={dragging || undefined}
        onClick={() => triggerImport()}
        onDragEnter={event => {
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={event => {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={event => {
          event.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={event => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          if (file) triggerImport(file);
        }}>
        <FileTextIcon/>
        <h2>{dragging ? '松手导入招标文件' : '导入招标文件'}</h2>
        <p>{busy ? '正在解析招标文件，请稍候…' : '拖入招标文件到任意空白处，或点击选择（PDF、Word、WPS 或纯文本）'}</p>
        <div>{actions}</div>
      </div>)}
  </div>;
}
