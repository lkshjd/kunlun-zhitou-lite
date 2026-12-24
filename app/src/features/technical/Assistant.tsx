import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowRightIcon, ChatBubbleIcon, ImageIcon, MagnifyingGlassIcon, QuoteIcon } from '@radix-ui/react-icons';
import type { Chapter, TechnicalPreferences, TechnicalResult, TechnicalStep } from '../../types/technical';
import './assistant.css';

type Quote = { id: string; title: string; text: string };
type ChatRow = { id: string; user: string; quote?: Quote; reply?: string; error?: string;
  links?: { id: string; title: string }[]; undoRevision?: number; steps?: TechnicalStep[] };
type Source = NonNullable<TechnicalResult['sources']>[number];
interface Props {
  projectId: string;
  chapter?: Chapter;
  chapters: Chapter[];
  preferences?: TechnicalPreferences;
  revision: number;
  disabled: boolean;
  canInsert: boolean;
  dirty: boolean;
  visible: boolean;
  liveSteps: TechnicalStep[];
  getLiveSteps: () => TechnicalStep[];
  onPreferences: (preferences: TechnicalPreferences) => void;
  getSelection: () => string;
  send: (prompt: string, quote?: Quote) => Promise<TechnicalResult>;
  selectChapter: (id: string) => void;
  undo: () => Promise<void>;
  reference?: (source: Source, strength: Chapter['strength']) => Promise<void>;
  workbench?: boolean;
  runTool: (action: 'image' | 'search', prompt: string) => Promise<TechnicalResult>;
  insert: (kind: 'image' | 'text', value: string) => Promise<void>;
}

export const workflowPresets = [
  ['解析招文并建目录', '解析当前招文，保存可逐字定位的技术条款和评分要点。建立覆盖各评分项的全书目录；如已有目录，保留已有章节与正文，只补齐缺口。'],
  ['编写全部空章', '按目录、技术评分点和写作偏好编写全部尚无正文的非锁定章节。不要改动已有正文；完成后检查缺章、占位和暗标。'],
] as const;
const presets = [
  ...workflowPresets,
  ['查漏补缺与暗标自查', '检查整本技术标与招文的响应差距，补齐有依据的遗漏并做暗标自查。保留用户已有的图表与手写锁定章；缺乏依据或无法处理的事项请列出。'],
  ['优化本章并配控制表', '聚焦当前章节，按评分点优化现有正文，保留有效图表和用户手改内容。适合时增加控制表，写清控制点、责任岗位、检查频次、验收标准和记录，不改其它章节。'],
] as const;
const lengths = { concise: '精简', standard: '标准', detailed: '详尽' } as const;
const densities = { none: '无', light: '少量', moderate: '适量' } as const;
// Session-only history. Bound retention and keep projects isolated, including when switching away and back.
const histories = new Map<string, ChatRow[]>();

export interface AssistantHandle {
  sendWorkflow(index: 0 | 1): void;
}

export function technicalDisplayText(message: string) {
  if(message.includes('请在设置中配置主模型'))return '智能协作者需要主模型。请在模型设置中填写服务地址、模型和密钥。也可以返回工作台，在技术标编写中关闭模型，使用本地摘编。';
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u,'').replace(/codex/giu, '智能引擎');
}

function StepList({ steps }: { steps: TechnicalStep[] }) {
  return <ol className="ta-step-list" aria-label="执行步骤">{steps.map((step, index) =>
    <li key={index} data-kind={step.kind}>
      <time>{step.time}</time><span className="ta-step-dot" aria-hidden="true" /><span>{step.text}</span>
    </li>)}</ol>;
}

export default forwardRef<AssistantHandle, Props>(function Assistant(props, ref) {
  const { projectId, chapter, chapters, preferences, revision, disabled, canInsert, dirty, liveSteps, visible } = props;
  const [rows, setRows] = useState(() => histories.get(projectId) ?? []);
  const rowsRef = useRef(rows);
  const transcript = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  const composing = useRef(false);
  const [pending, setPending] = useState(false);
  const [input, setInput] = useState('');
  const [quote, setQuote] = useState<Quote>();
  const [notice, setNotice] = useState('');
  const [tool, setTool] = useState<'diagram' | 'search' | 'image'>('search');
  const [toolInput, setToolInput] = useState('');
  const [strength,setStrength]=useState<Chapter['strength']>('moderate');
  const [toolResult, setToolResult] = useState<TechnicalResult>();
  const locked = disabled || pending;
  const last = rows.at(-1);
  const chapterIds = new Set(chapters.map(row => row.id));

  useEffect(() => {
    const log = transcript.current;
    if (log && visible) log.scrollTop = log.scrollHeight;
  }, [rows, pending, liveSteps, visible]);

  function remember(next: ChatRow[]) {
    const limited = next.slice(-60);
    rowsRef.current = limited;
    setRows(limited);
    histories.delete(projectId);
    histories.set(projectId, limited);
    if (histories.size > 16) {
      const oldest = histories.keys().next().value;
      if (oldest) histories.delete(oldest);
    }
  }

  async function action(work: () => Promise<void>) {
    if (disabled || running.current) return;
    running.current = true;
    setPending(true); setNotice('');
    try { await work(); }
    catch (error) { setNotice(error instanceof Error ? technicalDisplayText(error.message) : '操作未完成，请重试。'); }
    finally { running.current = false; setPending(false); }
  }

  useImperativeHandle(ref, () => ({ sendWorkflow }));

  function sendWorkflow(index: 0 | 1) {
    const [label, prompt] = workflowPresets[index];
    ask(prompt, label, false);
  }

  function ask(message: string, label?: string, includeQuote = true) {
    const text = message.trim();
    if (!text) return;
    void action(async () => {
      const activeQuote = includeQuote ? quote : undefined;
      const row: ChatRow = { id: crypto.randomUUID(), user: label ?? text, quote: activeQuote };
      remember([...rowsRef.current, row]);
      if (!label) setInput('');
      if (includeQuote) setQuote(undefined);
      try {
        const result = await props.send(text, activeQuote);
        const next = result.state;
        const before = new Map(chapters.map((item, i) => [item.id, { item, i }]));
        const changed = new Set(result.changedChapterIds ?? []);
        const directory = next?.technical?.chapters ?? [];
        if (result.outlineChanged) for (const [i, item] of directory.entries()) {
          const previous = before.get(item.id);
          if (!previous || previous.i !== i || previous.item.title !== item.title || previous.item.level !== item.level ||
            previous.item.targetWords !== item.targetWords || previous.item.guidance !== item.guidance) changed.add(item.id);
        }
        const didEdit = changed.size > 0 || result.outlineChanged || result.clausesChanged;
        remember(rowsRef.current.map(entry => entry.id === row.id ? { ...entry,
          steps: props.getLiveSteps(),
          reply: result.reply ? technicalDisplayText(result.reply) : '本轮已结束。',
          links: directory.filter(item => changed.has(item.id)).map(({id,title}) => ({id,title})),
          undoRevision: didEdit && result.canUndo && next ? next.revisions.tender + next.revisions.technical : undefined,
        } : entry));
      } catch (error) {
        remember(rowsRef.current.map(entry => entry.id === row.id ? { ...entry,
          steps: props.getLiveSteps(),
          error: error instanceof Error ? technicalDisplayText(error.message) : '本轮未完成，请重试。',
        } : entry));
      }
    });
  }

  function capture() {
    if (locked || !chapter) return;
    try {
      const text = props.getSelection();
      if (!text.trim()) { setNotice('请先在 Word 正文中选中文字。'); return; }
      if (text.length > 6000) { setNotice('选区过长，请选择不超过 6000 字的片段。'); return; }
      setQuote({ id: chapter.id, title: chapter.title, text });
      setNotice('');
    } catch { setNotice('正文尚未打开。'); }
  }

  function toolRun() {
    const text = toolInput.trim();
    if (!text) return;
    if (tool === 'diagram') {
      if (!chapter || chapter.mode === 'manual') return;
      ask('请为当前章节绘制并插入一张工程图。先读 diagram-design 技能，按要求编写自包含 HTML + SVG，使用 tech_kit.py insert-diagram 转成高清 PNG 并写入本章 Word，不调用生图模型。图稿要求：' + text,
        '为本章绘制工程图：' + text);
      return;
    }
    void action(async () => {
      setToolResult(undefined);
      setToolResult(await props.runTool(tool,text));
    });
  }
  function insert(kind: 'image' | 'text', value: string) {
    if (!canInsert) return;
    void action(async () => { await props.insert(kind, value); setNotice('已插入并保存至当前章节。'); });
  }

  return <aside className="technical-assistant" aria-label="技术标智能协作者">
    <header className="ta-heading"><ChatBubbleIcon aria-hidden="true" /><strong>智能协作者</strong>
      <span title={chapter?.title}>{chapter?.title ?? '全书'}</span></header>
    <div className="ta-preferences" role="group" aria-label="全书写作偏好">
      <label>篇幅<select disabled={locked} value={Object.hasOwn(lengths, preferences?.length ?? '') ? preferences?.length : 'standard'}
        onChange={event => props.onPreferences({...preferences,length:event.target.value as keyof typeof lengths})}>
        {Object.entries(lengths).map(([key,value]) => <option key={key} value={key}>{value}</option>)}
      </select></label>
      <label>表格<select disabled={locked} value={Object.hasOwn(densities, preferences?.tableDensity ?? '') ? preferences?.tableDensity : 'moderate'}
        onChange={event => props.onPreferences({...preferences,tableDensity:event.target.value as keyof typeof densities})}>
        {Object.entries(densities).map(([key,value]) => <option key={key} value={key}>{value}</option>)}
      </select></label>
      <label>目标页数<input type="number" min={1} max={props.workbench?4000:5000} step={1} inputMode="numeric"
        placeholder="自动(默认200)" disabled={locked}
        value={preferences?.targetPages ?? ''}
        onChange={event => {
          const raw = event.target.value.trim();
          if (!raw) {
            const { targetPages: _, ...rest } = preferences ?? {};
            props.onPreferences(rest);
            return;
          }
          const parsed = Number.parseInt(raw, 10);
          if (Number.isSafeInteger(parsed) && parsed > 0) {
            props.onPreferences({ ...preferences, targetPages: parsed });
          }
        }} /></label>
    </div>
    <div className="ta-quick" role="group" aria-label="快捷指令">
      {presets.map(([label,prompt],i) => <button key={label} type="button" disabled={locked || (i === 3 && !chapter)}
        onClick={() => i === 0 || i === 1 ? sendWorkflow(i) : ask(prompt,label)}>{label}</button>)}
    </div>
    <div ref={transcript} className="ta-scroll" role="log" aria-label="本项目协作记录" aria-live="polite" tabIndex={0}>
      {!rows.length && <p className="ta-empty">可以直接说要改哪里。助手会先读取已保存的 Word，再更新目录或正文。</p>}
      {rows.map(row => <article key={row.id} className="ta-turn">
        <div className="ta-user"><small>你</small><p>{row.user}</p>{row.quote && <details><summary>引用：{row.quote.title}</summary><blockquote>{row.quote.text}</blockquote></details>}</div>
        <div className="ta-reply"><small>智能协作者</small>
          {!!row.steps?.length && <details className="ta-steps">
            <summary>执行过程 · {row.steps.length} 步</summary>
            <StepList steps={row.steps} />
          </details>}
          {row.reply ? <p>{row.reply}</p> : row.error ? <p role="alert">{row.error}</p>
            : pending && row.id === last?.id && liveSteps.length ? <StepList steps={liveSteps} />
            : <p className="ta-muted">{pending && row.id === last?.id ? '正在准备本轮协作…' : '本轮没有回复。'}</p>}
          {!!row.links?.length && <div className="ta-links" aria-label="本轮修改的章节">{row.links.map(link =>
            <button key={link.id} type="button" disabled={locked || !chapterIds.has(link.id)} onClick={() => props.selectChapter(link.id)}>{link.title}</button>)}</div>}
          {row.id === last?.id && row.undoRevision === revision && <button type="button" className="ta-undo" disabled={locked || dirty}
            title={dirty ? '请先放弃未保存的手改，再撤销 AI 修改' : undefined} onClick={() => void action(props.undo)}>撤销本轮 AI 修改</button>}
        </div>
      </article>)}
    </div>
    {notice && <div className="ta-notice" role="status">{notice}</div>}
    <form className="ta-compose" onSubmit={event => { event.preventDefault(); if (!composing.current) ask(input); }}>
      {quote && <div className="ta-quote"><span title={quote.text}>已引用 · {quote.title} · {quote.text.length} 字</span>
        <button type="button" disabled={locked} onClick={() => setQuote(undefined)}>移除</button></div>}
      <textarea aria-label="输入共编指令" rows={3} maxLength={12000} disabled={locked} placeholder="例如：检查本章的验收指标是否可执行…"
        value={input} onChange={event => setInput(event.target.value)} onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); ask(input);
        }} />
      <div className="ta-actions"><button type="button" disabled={locked || !canInsert} onMouseDown={event => event.preventDefault()}
        onClick={capture}><QuoteIcon />引用正文选区</button>
        <button type="submit" className="ta-primary" disabled={locked || !input.trim()}>发送<ArrowRightIcon /></button></div>
    </form>
    <details className="ta-extras"><summary>资料与配图工具</summary>
      <div className="ta-tool-tabs" role="group" aria-label="资料与配图工具">
        <button type="button" disabled={locked} aria-pressed={tool === 'search'} onClick={() => { setTool('search'); setToolInput(''); setToolResult(undefined); }}><MagnifyingGlassIcon />{props.workbench?'检索历史方案':'企业库搜方案'}</button>
        <button type="button" disabled={locked} aria-pressed={tool === 'diagram'} onClick={() => { setTool('diagram'); setToolInput(''); setToolResult(undefined); }}><ImageIcon />工程配图</button>
        {props.workbench&&<button type="button" disabled={locked} aria-pressed={tool==='image'} onClick={()=>{setTool('image');setToolInput('');setToolResult(undefined)}}><ImageIcon/>AI 配图</button>}
      </div>
      <form onSubmit={event => { event.preventDefault(); toolRun(); }}>
        <input aria-label={tool === 'search' ? '方案关键词' : tool==='image'?'AI 配图要求':'工程配图要求'} placeholder={tool === 'search' ? '输入方案关键词' : tool==='image'?'输入配图内容，将调用配置的图像模型':'例如：绘制材料进场验收流程图'}
          maxLength={tool === 'search' ? 128 : 2000} value={toolInput} disabled={locked}
          onChange={event => setToolInput(event.target.value)} />
        <button type="submit" disabled={locked || !toolInput.trim() || (tool === 'image' && !canInsert) || (tool === 'diagram' && (!chapter || chapter.mode === 'manual'))}>
          {tool === 'search' ? '搜索' : tool==='image'?'生成预览':'绘制并插入'}</button>
      </form>
      {toolResult?.image&&<div className="desk-picture"><img alt="AI 配图预览" src={toolResult.image}/>
        <button type="button" disabled={locked||!canInsert} onClick={()=>insert('image',toolResult.image!)}>插入当前章</button></div>}
      {props.reference&&!!toolResult?.sources?.length&&<label>引用程度 <select aria-label="引用程度" disabled={locked} value={strength}
        onChange={e=>setStrength(e.target.value as Chapter['strength'])}><option value="exact">原样引用</option>
        <option value="moderate">适度改写</option><option value="light">轻度参考</option></select></label>}
      {toolResult?.sources?.length === 0 && <p className="ta-muted">没有匹配的历史方案。</p>}
      {toolResult?.sources?.map((source: Source) => <details className="ta-source" key={source.docId}><summary>{source.label}</summary>
        <p>{source.text}</p><button type="button" disabled={locked || !canInsert || !source.text.trim()} onClick={() => insert('text',source.text)}>插入当前章</button>
        {props.reference&&<button type="button" disabled={locked||!canInsert||chapter?.mode==='manual'||!source.text.trim()}
          onClick={()=>void action(async()=>{await props.reference!(source,strength);setNotice('已设为本章参考，重新编写本章时生效。')})}>设为本章参考</button>}
      </details>)}
    </details>
  </aside>;
});
