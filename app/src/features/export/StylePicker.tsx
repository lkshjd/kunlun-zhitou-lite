import { useEffect, useRef, useState } from 'react';
import builtinStyles from '../../../electron/services/export/builtinStyles.json';
import { newStylePreset, type ExportStylePreset, type ParagraphStyle } from '../../types/exportStyle';
import './style-picker.css';

type Props = { value?: ExportStylePreset; onChange: (preset?: ExportStylePreset) => void; technical?: boolean };
const builtins = builtinStyles as ExportStylePreset[];
const alignments = { left: '左对齐', center: '居中', right: '右对齐', both: '两端对齐' };
const edges = { top: '上', bottom: '下', left: '左', right: '右', header: '页眉距顶', footer: '页脚距底' };
const sections = ['页面与正文', '标题与目录', '表格', '页眉与暗标'];
const message = (error: unknown) => error instanceof Error ? error.message : '模板操作失败，请重试。';

function number(label: string, value: number, set: (n: number) => void, min: number, max: number, step = 1) {
  return <label key={label}>{label}<input type="number" required min={min} max={max} step={step}
    value={Number.isFinite(value) ? value : ''} onChange={event => set(event.target.valueAsNumber)} /></label>;
}
function check(label: string, value: boolean, set: (v: boolean) => void) {
  return <label className="sp-check"><input type="checkbox" checked={value} onChange={event => set(event.target.checked)} />{label}</label>;
}
function select<T extends string>(label: string, value: T, options: Record<T, string>, set: (v: T) => void) {
  return <label>{label}<select value={value} onChange={e => set(e.target.value as T)}>
    {(Object.keys(options) as T[]).map(key => <option key={key} value={key}>{options[key]}</option>)}
  </select></label>;
}
function font(row: Pick<ParagraphStyle, 'font' | 'size'>, patch: (change: Partial<typeof row>) => void) {
  return <>
    <label>字体<input required maxLength={80} value={row.font} onChange={e => patch({ font: e.target.value })} /></label>
    {number('字号（磅）', row.size, size => patch({ size }), 5, 96, 0.5)}
  </>;
}
function typography(row: ParagraphStyle, patch: (change: Partial<ParagraphStyle>) => void) {
  return <>
    {font(row, patch)}
    {select('对齐', row.align, alignments, align => patch({ align }))}
    {number('段前（磅）', row.before, before => patch({ before }), 0, 120, 0.5)}
    {number('段后（磅）', row.after, after => patch({ after }), 0, 120, 0.5)}
    {check('加粗', row.bold, bold => patch({ bold }))}
  </>;
}

function StyleEditor({ initial, technical, pending, error, save, cancel }: {
  initial: ExportStylePreset; technical: boolean; pending: boolean; error: string; save: (preset: ExportStylePreset) => void; cancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial);
  const [section, setSection] = useState(0);
  const [level, setLevel] = useState(0);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const { page, body, headings, table, cover } = draft;
  const exact = body.lineRule === 'exact';
  const anonymous = draft.blind || (technical && draft.strictBlind);
  const patch = (change: Partial<ExportStylePreset>) => setDraft({ ...draft, ...change });
  const patchPage = (change: Partial<typeof page>) => patch({ page: { ...page, ...change } });
  const patchBody = (change: Partial<typeof body>) => patch({ body: { ...body, ...change } });
  const patchTable = (change: Partial<typeof table>) => patch({ table: { ...table, ...change } });
  const patchCover = (change: Partial<typeof cover>) => patch({ cover: { ...cover, ...change } });
  const patchHeading = (change: Partial<(typeof headings)[number]>) =>
    patch({ headings: headings.map((row, i) => i === level ? { ...row, ...change } : row) });
  const indices = headings.map((_, i) => <option key={i} value={i + 1}>{i + 1} 级</option>);
  const sample = section === 1 ? headings[level] : section === 2 ? table : body;
  return <dialog className="sp-modal" ref={dialog} aria-label="编辑导出样式" onCancel={event => {
    event.preventDefault(); if (!pending) cancel();
  }}>
    <form onSubmit={event => { event.preventDefault(); save(draft); }}>
      <fieldset disabled={pending}>
        <label>模板名称<input required maxLength={100} value={draft.name} onChange={e => patch({ name: e.target.value })} /></label>
        <div className="sp-tabs">{sections.map((name, i) => <button type="button" key={name} aria-pressed={i === section} onClick={() => setSection(i)}>{name}</button>)}</div>
        {section === 0 && <>
          <h3>页面与边距（毫米）</h3>
          <div className="sp-grid">
            {select('纸张', page.paper, { A4: 'A4', A3: 'A3', Letter: 'Letter' }, paper => patchPage({ paper }))}
            {check('横向排版', page.landscape, landscape => patchPage({ landscape }))}
            {(Object.keys(edges) as Array<keyof typeof edges>).map(key => number(edges[key], page[key], n => patchPage({ [key]: n }), 0, 150, 0.1))}
          </div>
          <h3>正文</h3><div className="sp-grid">{typography(body, patchBody)}
            {number('首行缩进（字）', body.indent, indent => patchBody({ indent }), 0, 12, 0.5)}
            {select('行距方式', body.lineRule, { multiple: '倍数', exact: '固定磅值' }, lineRule => {
              if (lineRule !== body.lineRule) patchBody({ lineRule, line: lineRule === 'exact' ? 28 : 1.5 });
            })}
            {exact ? number('固定行距（磅）', body.line, line => patchBody({ line }), 10, 120, 0.5)
              : number('倍数行距', body.line, line => patchBody({ line }), 0.5, 6, 0.05)}
          </div>
        </>}
        {section === 1 && <>
          <h3>分级标题</h3><div className="sp-grid">
            <label>编辑层级<select value={level + 1} onChange={e => setLevel(Number(e.target.value) - 1)}>{indices}</select></label>
            {typography(headings[level], patchHeading)}
            {number('首行缩进（字）', headings[level].indent ?? 0, indent => patchHeading({ indent }), 0, 12, 0.5)}
            {select('标题编号', draft.numbering, { original: '原目录编号', none: '不编号', decimal: '1 / 1.1 / 1.1.1', chinese: '第一章 / 第一节', blind_dunhao: '一、/ 1、/ 1.1、' }, numbering => patch({ numbering }))}
          </div>
          <h3>自动目录</h3><div className="sp-grid">
            {check('插入 Word 目录域', draft.toc, toc => patch({ toc }))}
            <label>显示至<select disabled={!draft.toc} value={draft.tocDepth} onChange={e => patch({ tocDepth: Number(e.target.value) })}>{indices}</select></label>
          </div><p>在 Word 中更新目录域，以最终排版计算页码。</p>
        </>}
        {section === 2 && <><h3>表格文字与分页</h3><div className="sp-grid">
          {font(table, patchTable)}
          {number('边框（磅）', table.border, border => patchTable({ border }), 0, 6, 0.125)}
          {number('固定行距（磅，0 为保留原行距）', table.linePt, linePt => patchTable({ linePt }), 0, 120, 0.5)}
          {check('表格居中', table.center, center => patchTable({ center }))}
          {check('跨页重复首行表头', table.repeatHeader, repeatHeader => patchTable({ repeatHeader }))}
          {check('不允许行跨页断开', table.keepRows, keepRows => patchTable({ keepRows }))}
        </div></>}
        {section === 3 && <>
          <h3>身份信息</h3>
          {check('暗标：禁用署名页眉、页脚和水印', draft.blind, blind => patch({ blind }))}
          {technical && <>
            {check('严苛暗标清洗（去空行、去正文空格、纯黑白、按设置插入封面）', draft.strictBlind, strictBlind => patch({ strictBlind }))}
            {check('添加封面标题', cover.enabled, enabled => patchCover({ enabled }))}
            <label>封面标题<input disabled={!cover.enabled} required={cover.enabled} maxLength={256}
              value={cover.text} onChange={e => patchCover({ text: e.target.value })} /></label>
          </>}
          <div className="sp-grid">{(['header', 'footer', 'watermark'] as const).map(key => <label key={key}>
            {{ header: '页眉', footer: '页脚', watermark: '文字水印' }[key]}
            <input disabled={anonymous} value={anonymous ? '' : draft[key]} maxLength={key === 'watermark' ? 80 : 256} onChange={e => patch({ [key]: e.target.value })} />
          </label>)}</div>
          <h3>页码</h3><div className="sp-grid">
            {select('格式', draft.pageNumber, { none: '不添加', page: '当前页', pageTotal: '当前页 / 总页数' }, pageNumber => patch({ pageNumber }))}
            {select('位置', draft.pageAlign, { left: '左侧', center: '居中', right: '右侧' }, pageAlign => patch({ pageAlign }))}
          </div>
        </>}
        {section !== 3 && <div className="sp-sample" style={{ fontFamily: sample.font, fontSize: `${sample.size}pt`,
          fontWeight: 'bold' in sample && sample.bold ? 700 : 400, textAlign: 'align' in sample && sample.align !== 'both' ? sample.align : 'justify' }}>
          {section === 1 ? '施工组织与质量控制' : section === 2 ? '序号　人员姓名　岗位职责' : '项目实施前，逐项核验施工条件与进度计划。'}
        </div>}
        {!technical && <p>商务标保留原版式与表格，仅应用页眉、页脚、页码、水印和暗标设置。</p>}
        {error && <p role="alert">{error}</p>}
        <div className="sp-actions"><button type="button" onClick={cancel}>取消</button>
          <button type="submit" className="sp-save">{pending ? '保存中…' : '保存并使用'}</button></div>
      </fieldset>
    </form>
  </dialog>;
}

export default function StylePicker({ value, onChange, technical = false }: Props) {
  const api = window.yibiao?.export;
  const [list, setList] = useState<ExportStylePreset[]>([]);
  const [draft, setDraft] = useState<ExportStylePreset>();
  const [pending, setPending] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const selectedBuiltin = technical && builtins.some(row => row.id === value?.id);
  useEffect(() => {
    let active = true;
    if (!api) { setError('请在桌面端管理模板。'); return; }
    api.listPresets().then(rows => { if (active) setList(rows); })
      .catch(reason => { if (active) setError(message(reason)); })
      .finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [api]);
  async function persist(preset?: ExportStylePreset) {
    if (!api || pending || (!preset && (!value || selectedBuiltin))) return;
    setPending(true); setError('');
    try {
      const rows = preset ? await api.savePreset(preset) : await api.deletePreset(value!.id);
      setList(rows); setConfirm(false); setDraft(undefined);
      onChange(preset ? rows.find(row => row.id === preset.id) : undefined);
    } catch (reason) { setError(message(reason)); }
    finally { setPending(false); }
  }
  function edit(preset: ExportStylePreset) {
    const defaults = newStylePreset();
    setError(''); setConfirm(false);
    setDraft({ ...defaults, ...preset, body: { ...defaults.body, ...preset.body },
      table: { ...defaults.table, ...preset.table }, cover: { ...defaults.cover, ...preset.cover } });
  }
  return <div className="style-picker">
    <div className="sp-actions">
      <label>导出样式<select disabled={pending} value={value?.id ?? ''} onChange={e => {
        setConfirm(false); setError('');
        onChange((technical ? builtins.find(row => row.id === e.target.value) : undefined)
          ?? list.find(row => row.id === e.target.value));
      }}>
        <option value="">保留原样式</option>
        {technical && <optgroup label="内置模板">
          {builtins.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </optgroup>}
        <optgroup label="个人模板">
          {list.map(row => <option key={row.id} value={row.id}>{row.name}{row.blind || (technical && row.strictBlind) ? '（暗标）' : ''}</option>)}
        </optgroup>
      </select></label>
      <button type="button" disabled={pending} onClick={() => edit(newStylePreset())}>{technical ? '新建模板' : '新建样式'}</button>
      {value && !confirm && <>
        {!selectedBuiltin && <button type="button" disabled={pending} onClick={() => edit(list.find(row => row.id === value.id) ?? value)}>{technical ? '编辑模板' : '编辑样式'}</button>}
        <button type="button" disabled={pending} onClick={() => {
          const { builtin: _builtin, ...source } = builtins.find(row => row.id === value.id)
            ?? list.find(row => row.id === value.id) ?? value;
          edit({ ...source, id: crypto.randomUUID(), name: source.name.slice(0, 97) + ' 副本' });
        }}>另存为</button>
        {!selectedBuiltin && <button type="button" disabled={pending} onClick={() => setConfirm(true)}>删除模板</button>}
      </>}
      {confirm && value && !selectedBuiltin && <><button type="button" disabled={pending} onClick={() => persist()}>确认删除「{value.name}」</button>
        <button type="button" disabled={pending} onClick={() => setConfirm(false)}>取消</button></>}
    </div>
    {(value?.blind || (technical && value?.strictBlind)) && <p className="sp-warning">暗标已开启。请另行核验正文、图片、印章和文件名中的身份信息。</p>}
    {error && !draft && <p role="alert">{error}</p>}
    {draft && <StyleEditor initial={draft} technical={technical} pending={pending} error={error} save={persist} cancel={() => { setDraft(undefined); setError(''); }} />}
  </div>;
}
