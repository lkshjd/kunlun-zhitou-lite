import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArchiveIcon, CheckCircledIcon, ChevronDownIcon, FilePlusIcon, FileTextIcon, ImageIcon,
  LayersIcon, MagnifyingGlassIcon, MixerHorizontalIcon, OpenInNewWindowIcon, PlayIcon, PlusIcon, UpdateIcon } from '@radix-ui/react-icons';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { BidException, BusinessActivityEntry, BusinessCheckpointInfo, BusinessInput, BusinessResult, BusinessRetryFrom, SourcePage, StudioProject, StudioTender } from '../../types/studio';
import StylePicker from '../export/StylePicker';
import CodexSteerBar from '../../shared/ui/CodexSteerBar';
import FieldTemplatePicker from './FieldTemplatePicker';
import { baseFields } from './fieldTemplates';
import './business.css';

type Props = { project: StudioProject; tender: StudioTender; initial?: BusinessResult; preferredCompany?:string; seed?:{companyId:string;fields:Record<string,string>};
  submit?:(input:BusinessInput)=>Promise<BusinessResult>; hidden?:boolean; onStatusChange?:(status:'idle'|'running'|'dirty')=>void };
type Person = BusinessResult['people'][number];
const columns = ['标段名称', '含税金额', '税率', '不含税价', '增值税税额'];
const retryOptions: Record<BusinessRetryFrom, string> = {
  smart: '智能继续（默认）',
  assemble: '仅重新装配 Word',
  evidence: '从查找原件重试（清除已缓存的证据）',
  selection: '从台账选行重试',
  slots: '全部从头重跑',
};
const displayText = (text: string) => text.replace(/codex/gi, '智能引擎');
const message = (error: unknown) => displayText(error instanceof Error ? error.message : String(error));

function SortablePerson({ person, disabled }: { person: Person; disabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: person.id, disabled });
  return <li ref={setNodeRef} style={{ transition, zIndex: isDragging ? 1 : undefined,
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined }}>
    <button type="button" {...attributes} {...listeners} disabled={disabled} aria-label={`调整${person.name}的顺序`}>
      <span aria-hidden="true">⠿</span> {person.name}
    </button>
  </li>;
}

function SourceList({ sources, open }: { sources: SourcePage[]; open: (item: SourcePage) => void }) {
  const [query, setQuery] = useState('');
  const key = query.trim().toLowerCase();
  const matches = key ? sources.filter(item =>
    [item.label, item.slotId, item.source_supplement, item.source_doc_id, `第${item.source_page}页`]
      .some(value => String(value ?? '').toLowerCase().includes(key))) : sources;
  return <aside className="biz-sources">
    <h3><ImageIcon aria-hidden />原件抽查 <small>{sources.length} 处</small></h3>
    {sources.length > 0 && <label className="biz-search">
      <MagnifyingGlassIcon aria-hidden />
      <input type="search" aria-label="搜索原件" placeholder="搜索材料、补件文件名或编号" value={query}
        onChange={event => setQuery(event.target.value)} />
    </label>}
    {!sources.length ? <p>本次没有引用原件页。</p> : !matches.length ?
      <p role="status">没有匹配的原件，请尝试其他关键词。</p> :
      <div className="biz-source-list" key={key}>
        {matches.map((item, i) => <button key={i} onClick={() => open(item)}>
          <span>{item.label || item.slotId}
            {item.source_supplement && <small>补件 · {item.source_supplement}</small>}
          </span>
          <b>第 {item.source_page} 页</b>
        </button>)}
      </div>}
  </aside>;
}

function Original({ source, close }: { source: SourcePage; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    if (source.source_doc_id === undefined) return;
    let active = true;
    window.yibiao!.docIndex.render(source.source_doc_id, source.source_page)
      .then(page => { if (active) setImage(page.data); })
      .catch(reason => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [source]);
  return <dialog className="biz-original" ref={dialog} onClose={close} aria-label="原件高清抽查">
    <div className="biz-line">
      <strong>{source.label} · 第 {source.source_page} 页</strong>
      {image && <button onClick={() => setZoom(!zoom)}>{zoom ? '适应宽度' : '原始尺寸'}</button>}
      <button onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <div className="biz-image">
      {source.source_supplement ? <p>请在本项目临时补件目录中核对「{source.source_supplement}」第 {source.source_page} 页。</p> :
        error ? <p role="alert">原件读取失败：{error}</p> : image ?
        <img src={image} alt={`${source.label}原件第 ${source.source_page} 页`} style={{ width: zoom ? 'auto' : '100%' }} /> :
        <p role="status">正在读取高清原件…</p>}
    </div>
  </dialog>;
}

const exceptionPriorities = [
  { id: 'critical', title: '关键缺件与风险', countLabel: '关键' },
  { id: 'review', title: '评分提醒与已插图复核', countLabel: '复核' },
  { id: 'placeholder', title: '未填字段与模板占位', countLabel: '占位' },
] as const;
type ExceptionPriority = typeof exceptionPriorities[number]['id'];

function exceptionBadge(issue: BidException): [ExceptionPriority, string, string] {
  if (issue.status === 'inserted-review' || issue.code === 'evidence-note') return ['review', 'info', '已装入待复核'];
  switch (issue.code) {
    case 'score-risk': return ['review', 'warning', '评分风险'];
    case 'layout': return ['review', 'warning', '版面复核'];
    case 'review': return ['review', 'info', '人工复核'];
    case 'field': return ['placeholder', 'muted', '未填字段'];
    case 'missing': return ['placeholder', 'muted', '缺失待补'];
    case 'placeholder': return ['placeholder', 'muted', '模板占位'];
    case 'empty-table': return ['placeholder', 'muted', '空表'];
    case 'critical': return ['critical', 'danger', '关键缺件'];
    case 'template': return ['critical', 'danger', '模板冲突'];
    case 'blind': return ['critical', 'danger', '暗标风险'];
    case 'date': case 'late-date': return ['critical', 'danger', '日期风险'];
    case 'amount': case 'amount-case': case 'amount-mismatch': return ['critical', 'danger', '金额风险'];
    default: return ['critical', 'danger', '需处理'];
  }
}

function ExceptionList({ exceptions, busy, addField }: {
  exceptions: BidException[]; busy: boolean; addField: (name: string) => void;
}) {
  const buckets: Record<ExceptionPriority, BidException[]> = { critical: [], review: [], placeholder: [] };
  for (const issue of exceptions) {
    buckets[exceptionBadge(issue)[0]].push(issue);
  }
  const priorities = exceptionPriorities.filter(({ id }) => buckets[id].length);

  function renderBadge(issue: BidException) {
    const [, tone, label] = exceptionBadge(issue);
    return <span className="biz-issue-badge" data-tone={tone}>{label}</span>;
  }

  function renderIssue(issue: BidException, key: string | number, showLabel: boolean) {
    return <div className="biz-issue" key={key}>
      {showLabel && <><strong>{issue.label}</strong>{' '}{renderBadge(issue)}</>}
      <p>{issue.detail}</p>
      {(/field/i.test(issue.code) || /#A\d+$/.test(issue.slotId ?? '')) &&
        <button disabled={busy} onClick={() => addField(issue.label)}>补填字段</button>}
    </div>;
  }

  function renderGroups(issues: BidException[]) {
    const groups = new Map<string, BidException[]>();
    for (const issue of issues) {
      const key = JSON.stringify([issue.label, issue.code, issue.status]);
      const group = groups.get(key);
      if (group) group.push(issue);
      else groups.set(key, [issue]);
    }
    return Array.from(groups, ([key, issues]) => issues.length === 1
      ? renderIssue(issues[0], key, true)
      : <details className="biz-issue-group" key={key}>
        <summary><strong>{issues[0].label}</strong> <span className="biz-issue-count">· {issues.length} 项</span>{' '}{renderBadge(issues[0])}</summary>
        <div>{issues.map((issue, index) => renderIssue(issue, index, false))}</div>
      </details>);
  }

  return <>
    <h3>{priorities.length ? ['待拍板', ...priorities.map(({ id, countLabel }) => `${countLabel} ${buckets[id].length} 项`)].join(' · ') : '未发现异常'}</h3>
    {priorities.map(({ id, title }) => {
      const heading = `${title} · ${buckets[id].length} 项`;
      const rows = renderGroups(buckets[id]);
      return id === 'placeholder'
        ? <details className="biz-issue-priority" data-priority={id} key={id}>
          <summary className="biz-issue-heading">{heading}</summary>
          {rows}
        </details>
        : <section className="biz-issue-priority" data-priority={id} key={id}>
          <h4 className="biz-issue-heading">{heading}</h4>
          {rows}
        </section>;
    })}
  </>;
}

type ActivityRun = { started: number; ended?: number; total: number; entries: BusinessActivityEntry[] };
const activityClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const activityKinds = { thought: '播报', action: '动作', status: '状态' } as const;

function AgentActivity({ run }: { run: ActivityRun }) {
  const running = run.ended === undefined;
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(run.started);
  const feed = useRef<HTMLDivElement>(null);
  const open = running || expanded;
  const seconds = Math.max(0, Math.floor(((run.ended ?? now) - run.started) / 1000));
  const elapsed = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (running && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [running, run.total]);

  return <section className="biz-activity" aria-label="装配进度">
    {running ? <div className="biz-activity-head">
      <span className="biz-activity-dot" aria-hidden="true" />
      <strong>装配进度</strong><span className="biz-activity-elapsed" aria-label={`已用时 ${elapsed}`}>{elapsed}</span>
    </div> : <button type="button" className="biz-activity-head biz-activity-toggle" aria-expanded={open}
      onClick={() => setExpanded(value => !value)}>
      <span className="biz-activity-chevron" aria-hidden="true">›</span>
      <strong>装配进度</strong>
      <span className="biz-activity-elapsed">本轮共 {run.total} 步 · 用时 {elapsed}</span>
    </button>}
    {open && <div ref={feed} className="biz-activity-feed" tabIndex={0} role="region" aria-label="本轮装配动态">
      {run.total > run.entries.length && <small className="biz-activity-note">仅保留最近 50 条动态</small>}
      {run.entries.length ? <ol>{run.entries.map(({ time, kind, text }, index) =>
        <li data-kind={kind} key={run.total - run.entries.length + index}>
          <time dateTime={new Date(time).toISOString()}>{activityClock.format(time)}</time>
          <span className="biz-activity-kind">{activityKinds[kind]}</span><span>{text}</span>
        </li>)}</ol> : <p>{running ? '正在准备本轮装配…' : '本轮未收到动态。'}</p>}
    </div>}
  </section>;
}

export default function BusinessPage(props: Props) {
  return <Assembly key={JSON.stringify([props.project.id, props.tender.name, props.tender.text])} {...props} />;
}

function Assembly({ project, tender, initial, preferredCompany, seed, submit, hidden, onStatusChange }: Props) {
  const api = window.yibiao!;
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>();
  const [companyId, setCompanyId] = useState(initial?.companyId ?? seed?.companyId ?? '');
  const [checkpoint, setCheckpoint] = useState<BusinessCheckpointInfo>();
  const [restoringTemplates, setRestoringTemplates] = useState(true);
  const [retryFrom, setRetryFrom] = useState<BusinessRetryFrom>('smart');
  const [stylePreset, setStylePreset] = useState<BusinessInput['stylePreset']>();
  const [deadline, setDeadline] = useState(initial?.deadline ?? '');
  const [supplementDir, setSupplementDir] = useState(initial?.supplementDir ?? '');
  const [formatDocx, setFormatDocx] = useState(initial?.formatDocx ?? '');
  const [fields, setFields] = useState({...seed?.fields,...initial?.fields});
  const [extra, setExtra] = useState(() => Object.keys(fields).filter(key => !baseFields.includes(key)));
  const [fieldName, setFieldName] = useState('');
  const [quote, setQuote] = useState<Record<string, string>[]>(initial?.quote ?? []);
  const [result, setResult] = useState(initial);
  const [people, setPeople] = useState(initial?.people ?? []);
  const [source, setSource] = useState<SourcePage>();
  const [phase, setPhase] = useState<'idle' | 'choosing' | 'running' | 'stopping' | 'finishing'>('idle');
  const [progress, setProgress] = useState('');
  const [activity, setActivity] = useState<ActivityRun>();
  const [error, setError] = useState('');
  const activeRun = useRef(0);
  const receivingProgress = useRef(false);
  const options = useRef<HTMLDetailsElement>(null);
  const page = useRef<HTMLElement>(null);
  const busy = phase !== 'idle';
  const defaultCompany = !preferredCompany && companies?.length === 1 ? companies[0].id : '';
  const draft = JSON.stringify([companyId || defaultCompany, deadline, supplementDir, formatDocx, fields, quote,
    people.map(person => person.id), stylePreset]);
  const [submitted, setSubmitted] = useState<string>();
  const dirty = draft !== (submitted ?? JSON.stringify([initial?.companyId || seed?.companyId || defaultCompany, initial?.deadline ?? '',
    initial?.supplementDir ?? '', initial?.formatDocx ?? '', {...seed?.fields,...initial?.fields}, initial?.quote ?? [], initial?.people.map(person => person.id) ?? [], undefined]));
  const templates = checkpoint?.bundle;
  const hasCheckpoint = !!templates && !!checkpoint?.stages.length;
  const canRetryAssembly = !!checkpoint?.stages.includes('codex-plan');
  const ready = !!companyId && !!templates && !!tender.text.trim();
  const hint = restoringTemplates ? '正在恢复分册…' : !companyId ? '请先选择投标公司' :
    !templates ? '请选择 Word 分册' : !tender.text.trim() ? '请导入招文' : '可以开始装配';
  useLayoutEffect(()=>{
    onStatusChange?.(busy ? 'running' : dirty ? 'dirty' : 'idle');
    return ()=>onStatusChange?.('idle');
  },[busy,dirty,onStatusChange]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  useEffect(() => {
    let active = true;
    api.registry.list().then(list => {
      if (!active) return;
      setCompanies(list);
      setCompanyId(current => {
        if (list.some(item => item.id === current)) return current;
        return !preferredCompany && !current && list.length === 1 ? list[0].id : '';
      });
    }).catch(reason => { if (active) setError(`无法读取公司台账：${message(reason)}`); });
    return () => { active = false; };
  }, [api,preferredCompany]);

  useEffect(() => api.business.onProgress(state => {
    if (state.projectId !== project.id || !receivingProgress.current) return;
    setProgress(displayText(state.message));
    const entry = state.entry;
    if (entry) setActivity(current => current && ({
      ...current, total: current.total + 1, entries: [...current.entries.slice(-49), { ...entry, text: displayText(entry.text) }],
    }));
  }), [api, project.id]);

  useEffect(() => {
    let active = true;
    api.business.restoreTemplates(project.id)
      .then(value => { if (active) setCheckpoint(value); })
      .catch(reason => { if (active) setError(`无法恢复上次选择的分册：${message(reason)}`); })
      .finally(() => { if (active) setRestoringTemplates(false); });
    return () => { active = false; };
  }, [api, project.id]);

  async function choose() {
    setError('');
    setPhase('choosing');
    try {
      const bundle = await api.business.chooseTemplates(project.id);
      if (bundle) {
        setCheckpoint({ bundle, stages: [], missingNames: [] });
        setRetryFrom('smart');
        setCheckpoint(await api.business.restoreTemplates(project.id));
      }
    } catch (reason) { setError(message(reason)); }
    finally { setPhase('idle'); }
  }

  async function chooseSupplement() {
    setError('');
    setPhase('choosing');
    try {
      const selected = await api.business.chooseSupplementDir();
      if (!selected.canceled) {
        setSupplementDir(selected.path);
        setRetryFrom('smart');
      }
    } catch (reason) { setError(message(reason)); }
    finally { setPhase('idle'); }
  }

  async function chooseFormatDocx() {
    setError('');
    setPhase('choosing');
    try {
      const selected = await api.business.chooseFormatDocx();
      if (!selected.canceled) {
        setFormatDocx(selected.path);
        setRetryFrom('smart');
      }
    } catch (reason) { setError(message(reason)); }
    finally { setPhase('idle'); }
  }

  async function run() {
    if (!templates || !companyId || busy) return;
    setError('');
    activeRun.current++;
    receivingProgress.current = true;
    setActivity({ started: Date.now(), total: 0, entries: [] });
    setProgress('正在准备分册…');
    page.current?.scrollTo({top: 0});
    setPhase('running');
    try {
      const input: BusinessInput = {
        projectId: project.id, companyId, tender: tender.text, templates: templates.token, deadline, stylePreset,
        supplementDir: supplementDir || undefined,
        formatDocx: formatDocx || undefined,
        retryFrom: hasCheckpoint ? retryFrom : 'smart',
        fields: Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim())),
        order: people.map(person => person.id), quote: quote.filter(row => Object.values(row).some(value => value.trim())),
      };
      const next = await (submit ? submit(input) : api.business.run(input));
      setResult(next);
      setPeople(next.people);
      setSubmitted(JSON.stringify([companyId, deadline, supplementDir, formatDocx, fields, quote, next.people.map(person => person.id), stylePreset]));
    } catch (reason) { setError(message(reason)); }
    finally {
      activeRun.current++;
      receivingProgress.current = false;
      const ended = Date.now();
      setActivity(current => current && ({ ...current, ended }));
      setPhase('finishing');
      setRetryFrom('smart');
      try {
        setCheckpoint(await api.business.restoreTemplates(project.id));
      } catch (reason) {
        setError(current => current || `无法读取装配进度存档：${message(reason)}`);
      }
      setPhase('idle');
    }
  }

  async function stop() {
    const runId = activeRun.current;
    setPhase('stopping');
    setError('');
    try {
      const accepted = await api.business.cancel(project.id);
      if (accepted || runId !== activeRun.current) return;
      setError('未能停止装配，正在等待任务返回。');
    } catch (reason) {
      if (runId !== activeRun.current) return;
      setError(`停止失败：${message(reason)}`);
    }
    setPhase('running');
  }

  function addField(name: string) {
    const key = name.trim();
    if (!key || !options.current) return;
    options.current.open = true;
    if (!baseFields.includes(key) && !extra.includes(key)) setExtra([...extra, key]);
    setFieldName('');
    requestAnimationFrame(() => options.current?.querySelector<HTMLInputElement>(`input[name="${CSS.escape(key)}"]`)?.focus());
  }

  return <section ref={page} hidden={hidden} style={hidden ? { display:'none' } : undefined} className="biz-page" aria-label="商务标装配">
    <div className="biz-line biz-head">
      <div className="biz-title"><h2>商务标装配</h2>
        {!busy && <small className={ready ? 'biz-ready' : ''} aria-live="polite">{ready && <CheckCircledIcon aria-hidden />}{hint}</small>}
      </div>
      {phase === 'running' || phase === 'stopping' ? <>
        <span role="status">{phase === 'stopping' ? '正在停止…' : activity?.total ? '正在装配…' : progress}</span>
        <button disabled={phase === 'stopping'} onClick={stop}>停止</button>
      </> : phase === 'finishing' ? <span role="status">正在读取装配存档…</span> : <>
        {hasCheckpoint && <label className="biz-retry">
          从哪里继续
          <select value={retryFrom} title={retryOptions[retryFrom]} disabled={busy} onChange={event => setRetryFrom(event.target.value as BusinessRetryFrom)}>
            {Object.entries(retryOptions).map(([value, label]) =>
              <option key={value} value={value} disabled={value === 'assemble' && !canRetryAssembly}>{label}</option>)}
          </select>
        </label>}
        <button className="biz-primary" disabled={busy || !ready} onClick={run}>
          {result ? <UpdateIcon aria-hidden /> : <PlayIcon aria-hidden />}
          {result ? '重新装配' : hasCheckpoint ? '继续装配' : '开始装配'}
        </button>
      </>}
    </div>
    {activity && <AgentActivity key={activity.started} run={activity} />}
    {phase === 'running' && (!hasCheckpoint || retryFrom !== 'assemble') && <CodexSteerBar
      send={message => window.yibiao!.business.steer(project.id, message)} quickLabel="立即收口出稿"
      quickPrompt="停止继续探库和翻查，立即基于当前已核验的原件写出 assembly_plan.json 并完成装配交付，未齐材料记入 exceptions。" />}
    {error && <div role="alert">{error}</div>}
    {preferredCompany&&companies&&!companyId&&!companies.some(c=>c.name===preferredCompany)&&
      <div role="status">台账中没有与「{preferredCompany}」同名的公司，请核对投标主体后选择。</div>}
    <fieldset className="biz-setup" disabled={busy} aria-label="装配设置">
      <div className="biz-settings">
        <h3><MixerHorizontalIcon aria-hidden />投标信息</h3>
        <label className="biz-company">投标公司<select value={companyId} title={companies?.find(item => item.id === companyId)?.name} onChange={event => {
          setCompanyId(event.target.value);
          const fresh=event.target.value===seed?.companyId?seed.fields:{};
          setResult(undefined); setPeople([]); setFields(fresh); setExtra(Object.keys(fresh).filter(key=>!baseFields.includes(key))); setQuote([]); setFieldName(''); setError('');
        }}>
          <option value="">{companies ? companies.length ? '请选择公司' : '请先在台账中添加公司' : '正在读取台账…'}</option>
          {companies?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <StylePicker value={stylePreset} onChange={setStylePreset} />
        <div className="biz-supplement">
          <span title="本项目临时补件目录（选填）">临时补件</span>
          <button onClick={chooseSupplement} title={supplementDir || '选择本项目临时补件目录'}>
            <ArchiveIcon aria-hidden /><span>{supplementDir ? supplementDir.split(/[\\/]/).filter(Boolean).pop() : '选择文件夹'}</span>
          </button>
          {supplementDir && <button className="biz-clear" onClick={() => { setSupplementDir(''); setRetryFrom('smart'); }}>清空</button>}
          <small aria-live="polite">{supplementDir ? '优先核验此目录中的图片和 PDF' : '选填，存放征信截图、无在建截图或保证金回单'}</small>
        </div>
        <div className="biz-supplement biz-format-docx">
          <span title="招文格式 Word（选填）">招文格式 Word</span>
          <button onClick={chooseFormatDocx} title={formatDocx || '选择招文格式 Word'}>
            <FileTextIcon aria-hidden /><span>{formatDocx ? formatDocx.split(/[\\/]/).filter(Boolean).pop() : '选择格式 Word'}</span>
          </button>
          {formatDocx && <button className="biz-clear" onClick={() => { setFormatDocx(''); setRetryFrom('smart'); }}>清空</button>}
          <small aria-live="polite">{formatDocx ? '总册将直接基于此格式 Word 原位填写（零版式损耗）' : '选填，如有招标人提供的空白投标文件格式 .docx 可上传，未上传则自动按招文提取'}</small>
        </div>
      </div>
      <div className="biz-volumes">
        <div className="biz-line">
          <h3><LayersIcon aria-hidden />招标分册 {templates && <small>已选 {templates.names.length} 册</small>}</h3>
          {templates && <button onClick={choose} disabled={restoringTemplates}><UpdateIcon aria-hidden />更换分册</button>}
        </div>
        {templates ? <ol aria-label="分册清单" tabIndex={0}>
          {templates.names.map(name => <li key={name}><FileTextIcon aria-hidden /><span title={name}>{name}</span></li>)}
        </ol> : <button className="biz-select-files" disabled={restoringTemplates} onClick={choose}>
          <span className="biz-folio" aria-hidden><FilePlusIcon /></span><strong>{restoringTemplates ? '正在恢复分册…' : '选择 Word 分册'}</strong>
          <small>{checkpoint?.missingNames.length ? `请重新选择不可用的分册：${checkpoint.missingNames.join('、')}` : '招标人提供的 .docx 文件，可多选'}</small>
        </button>}
      </div>
      <FieldTemplatePicker key={companyId} companyId={companyId} fields={fields} onReview={() => {
        if (!options.current) return;
        options.current.open = true;
        options.current.scrollIntoView({block:'nearest'});
        options.current.querySelector('summary')?.focus({preventScroll:true});
      }} onApply={(next, removed) => {
        setFields(next);
        setExtra([...new Set([...extra.filter(key => !removed.includes(key)), ...Object.keys(next).filter(key => !baseFields.includes(key))])]);
        setRetryFrom('smart');
      }} />
      <details ref={options} className="biz-options">
        <summary>本次填报 <small>选填</small><span>{[quote.length ? quote.length + ' 个标段' : '', extra.length ? extra.length + ' 个自定义字段' : ''].filter(Boolean).join('，') || '报价、日期和自定义字段'}</span><ChevronDownIcon aria-hidden /></summary>
        <div className="biz-fields">
          {[...baseFields, ...extra].map(key => <label key={key}>{key}
            <input name={key} type={key === '投标日期' ? 'date' : 'text'} value={Object.hasOwn(fields, key) ? fields[key] : ''}
              onChange={event => setFields({ ...fields, [key]: event.target.value })} />
          </label>)}
          <label>投标截止日期<input type="date" value={deadline} onChange={event => setDeadline(event.target.value)} /></label>
        </div>
        <div className="biz-line">
          <input aria-label="自定义字段名" placeholder="填写模板中的字段名" value={fieldName} onChange={event => setFieldName(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addField(fieldName); } }} />
          <button disabled={!fieldName.trim()} onClick={() => addField(fieldName)}>添加字段</button>
          <button onClick={() => setQuote([...quote, {}])}><PlusIcon aria-hidden />添加标段报价</button>
        </div>
        {quote.map((row, index) => <div className="biz-lot" key={index}>
          {columns.map(key => <label key={key}>{key}<input placeholder={key === '标段名称' ? '如：第一标段' : undefined} value={row[key] ?? ''} onChange={event =>
            setQuote(quote.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))} /></label>)}
          <button aria-label={`删除第 ${index + 1} 行报价`} onClick={() => setQuote(quote.filter((_, i) => index !== i))}>删除</button>
        </div>)}
      </details>
    </fieldset>
    {result && <div className="biz-output">
      <div>
        <div className="biz-line"><h3><FileTextIcon aria-hidden />装配结果 <small>{result.files.length} 个文件</small></h3>
          <button onClick={() => api.business.openFolder(project.id).catch(reason => setError(message(reason)))}><OpenInNewWindowIcon aria-hidden />打开输出目录</button>
        </div>
        {result.files.length > 1 ? <details className="biz-file-list"><summary>查看输出文件</summary>
          {result.files.map(file => <div key={file}>{file.split(/[\\/]/).pop()}</div>)}
        </details> : <p>{result.files[0]?.split(/[\\/]/).pop()}</p>}
        {result.layout && <p>
          成稿含 {result.layout.tables} 张表、{result.layout.images} 处图片引用
          {result.layout.refreshed ? `，Word 已刷新目录，共 ${result.layout.pages} 页` :
            result.layout.toc > 0 ? '，目录页码待复核' : ''}
        </p>}
        <ExceptionList exceptions={result.exceptions} busy={busy} addField={addField} />
        {!!people.length && <details>
          <summary>人员顺序 · {people.length} 人</summary>
          <p>拖动姓名后重新装配，或按空格选中、方向键移动、空格放下。</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id || busy) return;
            setPeople(arrayMove(people, people.findIndex(p => p.id === active.id), people.findIndex(p => p.id === over.id)));
          }}>
            <SortableContext items={people} strategy={verticalListSortingStrategy}>
              <ol>{people.map(person => <SortablePerson key={person.id} person={person} disabled={busy} />)}</ol>
            </SortableContext>
          </DndContext>
        </details>}
      </div>
      <SourceList key={result.folder} sources={result.sources} open={setSource} />
    </div>}
    {source && <Original source={source} close={() => setSource(undefined)} />}
  </section>;
}
