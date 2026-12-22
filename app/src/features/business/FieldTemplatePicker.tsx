import { useEffect, useState } from 'react';
import { ChevronDownIcon, PlusIcon } from '@radix-ui/react-icons';
import { applyFields, projectRole, readTemplates, reusable, type Fields, type FieldTemplate } from './fieldTemplates';

type Props = {
  companyId: string;
  fields: Fields;
  onReview: () => void;
  onApply: (fields: Fields, removed: string[]) => void;
};

export default function FieldTemplatePicker({companyId, fields, onApply, onReview}: Props) {
  const api = window.yibiao!.business;
  const [library, setLibrary] = useState<FieldTemplate[] | null>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [reload, setReload] = useState(0);
  const [candidates, setCandidates] = useState<(FieldTemplate & {verified:boolean})[]>([]);
  const [selected, select] = useState('');
  const [applied, setApplied] = useState<{template: FieldTemplate; fields: Fields}>();
  const [manage, setManage] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState('');
  const [rows, setRows] = useState<string[][]>([]);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const item = library?.find(entry => entry.name === selected);
  const current = !!item && item === applied?.template;
  const custom = Object.entries(fields).filter(([key, value]) => reusable(key) && value.trim());
  const preview = applyFields(fields, applied?.fields ?? {}, item?.fields ?? {});
  const count = Object.keys(preview.added).length;

  useEffect(() => {
    if (!companyId) return;
    let live = true;
    async function load() {
      setError('');
      setLibrary(undefined);
      let result = await api.loadFieldTemplates(companyId);
      if (!live) return;
      if (result.revision === 0) {
        // 首次升级才迁移。删除最后一份模板后仍有版本号，不会从旧缓存复活。
        try {
          const legacy = readTemplates(localStorage.getItem('business.fieldTemplates.v1.' + companyId));
          if (legacy.length) result = await api.saveFieldTemplates(companyId, legacy, 0);
        } catch {
          if (live) setError('旧模板未能自动迁入，原数据仍在本机。可重新读取或直接装配。');
        }
      }
      if (live) { setRevision(result.revision); setLibrary(result.items); }
    }
    load().catch(() => {if (live) setLibrary(null)});
    return () => {live = false};
  },[api,companyId,reload]);

  async function extract() {
    setPending(true);
    setError('');
    try {
      const result = await api.extractFieldTemplates(companyId);
      if (result) setCandidates(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^.*?Error: /, '') : '读取失败，请检查 Word 文件。');
    } finally {setPending(false)}
  }

  function start(original = '', entries: string[][] = []) {
    setCandidates([]);
    setEditing(original);
    setName(original);
    setRows(entries.length ? entries : [['', '']]);
    setError('');
    setConfirmRemove(false);
  }
  async function write(list: FieldTemplate[]) {
    setPending(true);
    try {
      const saved = await api.saveFieldTemplates(companyId, list, revision);
      setRevision(saved.revision);
      setLibrary(list);
      setError('');
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^.*?Error: /, '') : '模板保存失败，请检查存储空间。');
      return false;
    } finally {setPending(false)}
  }
  async function save() {
    if (!library) return;
    const title = name.trim();
    if (!title) return setError('请填写模板名称。');
    if (library.some(t => t.name === title && title !== editing)) return setError('已有同名模板，请换个名称。');
    const entries = rows.map(row => row.map(s => s.trim())).filter(([k,v]) => k || v);
    if (!entries.length || entries.some(([k,v]) => !k || !v)) return setError('请填写字段名和固定内容，或移除不完整的行。');
    const invalid = entries.find(([k]) => !reusable(k));
    if (invalid) return setError(projectRole(invalid[0])
      ? '请移除「' + invalid[0] + '」。项目人员由编标助手按招标要求选配。'
      : '请移除「' + invalid[0] + '」，在本项目单独填写。');
    if (new Set(entries.map(([k]) => k)).size !== entries.length) return setError('字段名重复，请合并后再保存。');
    const next = {name: title, fields: Object.fromEntries(entries)};
    if (!await write(editing ? library.map(t => t.name === editing ? next : t) : [...library, next])) return;
    setManage(false);
    select(title);
    setEditing(undefined);
  }
  function apply(template?: FieldTemplate) {
    const {fields: merged, added} = applyFields(fields, applied?.fields ?? {}, template?.fields ?? {});
    onApply(merged, Object.keys(applied?.fields ?? {}).filter(key => !Object.hasOwn(merged, key)));
    setApplied(template && {template, fields: added});
    setManage(false);
    setConfirmRemove(false);
  }
  function change(i: number, col: number, value: string) {
    setRows(rows.map((row,j) => i === j ? row.map((s,k) => k === col ? value : s) : row));
  }
  return <details className="biz-options biz-presets">
    <summary>企业填表模板 <small>选填</small><span className={applied ? 'biz-applied' : undefined}>
      {editing !== undefined ? '正在编辑' : applied ? '已套用「' + applied.template.name + '」' : item ? '待套用「' + item.name + '」' : '复用注册地址、统一社会信用代码等企业资料'}
    </span><ChevronDownIcon aria-hidden /></summary>
    {!companyId ? <p>先选择投标公司，再查看该公司的常用模板。</p> :
      library === undefined ? <p role="status">正在读取企业模板…</p> :
      !library ? <p role="alert">企业模板库读取失败，可直接装配。<button onClick={() => setReload(n => n+1)}>重新读取</button></p> :
      <fieldset className="biz-template-body" disabled={pending}>
      {pending && <p role="status">正在处理企业模板…</p>}
      {candidates.length ? <>
        <p>选择企业基本情况表，核对字段后再保存。原 Word 文件不会修改。</p>
        {candidates.map(candidate => <div className="biz-line" key={candidate.name}>
          <div>{candidate.name}，{Object.keys(candidate.fields).length} 项　{candidate.verified ? '公司名称一致' : '未找到公司名称，请核对归属'}</div>
          <button onClick={() => {start('',Object.entries(candidate.fields));setName(candidate.name)}}>查看并编辑</button>
        </div>)}
        <button onClick={() => setCandidates([])}>取消提取</button>
      </> :
      editing !== undefined ? <>
        <label className="biz-template-name">模板名称<input autoFocus value={name} placeholder="如：企业基本情况表" onChange={e => setName(e.target.value)} /></label>
        <p>只保存企业固定资料，项目人员由编标助手选配。可从 Word 或 Excel 复制两列粘贴到左栏，模板按公司保存在本机。</p>
        <div className="biz-template-row biz-template-labels"><strong>字段名</strong><strong>固定内容</strong></div>
        {rows.map(([key,value],i) => <div key={i} className="biz-template-row">
          <input aria-label={'字段名 ' + (i+1)} placeholder="如：注册地址" value={key} onChange={e => change(i,0,e.target.value)}
            onPaste={e => {
              const text = e.clipboardData.getData('text/plain').trimEnd();
              if (!text.includes('\t')) return;
              e.preventDefault();
              const lines = text.split(/\r?\n/).map(line => line.split('\t'));
              if (lines.some(line => line.length !== 2)) return setError('请只复制字段名和固定内容两列。');
              setRows([...rows.slice(0,i), ...lines, ...rows.slice(key || value ? i : i+1)]);
              setError('');
            }} />
          <input aria-label={'固定内容 ' + (i+1)} placeholder="固定内容" value={value} onChange={e => change(i,1,e.target.value)} />
          <button aria-label={'移除第 ' + (i+1) + ' 个字段'} onClick={() => setRows(rows.filter((_,j) => j !== i))}>移除</button>
        </div>)}
        <div className="biz-line biz-template-actions">
          <button onClick={() => setRows([...rows,['','']])}><PlusIcon />添加字段</button>
          <button onClick={() => {setEditing(undefined);setError('')}}>取消</button>
          <button className="biz-ink" onClick={save}>保存模板</button>
        </div>
      </> : <>
        <div className="biz-line biz-preset-bar">
          {library.length ? <select aria-label="常用模板" value={selected} onChange={e => {select(e.target.value);setConfirmRemove(false);setError('')}}>
            <option value="">选择填表模板</option>
            {library.map(t => <option key={t.name} value={t.name}>{t.name}（{Object.keys(t.fields).length} 项）</option>)}
          </select> : <div>暂无填表模板。可先装配，常用内容以后再保存。</div>}
          {item && !current && <button className="biz-ink" disabled={!count} onClick={() => apply(item)}>
            {count ? (applied ? '换用并填入 ' : '套用 ') + count + ' 项' : '无需填入'}
          </button>}
          {applied && <button onClick={onReview}>查看已填内容</button>}
          {applied && <button onClick={() => apply()}>撤销套用</button>}
          <button onClick={() => start()}><PlusIcon />新建填表模板</button>
          {(!item || manage) && <button onClick={extract}>从 Word 提取</button>}
          {(item || !!custom.length) && <button aria-expanded={manage} onClick={() => {setManage(!manage);setConfirmRemove(false)}}>管理<ChevronDownIcon /></button>}
        </div>
        {manage && <div className="biz-line biz-template-actions">
          {!!custom.length && <button onClick={() => start('',custom)}>将本次字段另存为模板</button>}
          {item && <><button onClick={() => start(item.name,Object.entries(item.fields))}>编辑所选模板</button>
            <button onClick={() => setConfirmRemove(true)}>删除所选模板</button></>}
        </div>}
        {confirmRemove && item && <div className="biz-line">
          <p>从本机删除「{item.name}」？本次已填内容会保留。</p>
          <button onClick={() => setConfirmRemove(false)}>取消</button>
          <button onClick={async () => {
            if (await write(library.filter(t => t !== item))) {select('');setConfirmRemove(false)}
          }}>确认删除</button>
        </div>}
        {(item || applied) && <p role="status">{current ? '已填入本次装配。撤销时会保留手动修改的内容。' :
          applied ? '当前使用「' + applied.template.name + '」。换用时会移除旧模板填入的值，保留手动修改。' :
          '预览模板内容。套用时只填空白，保留本次手填值。'}</p>}
        {item && <div className="biz-preview">
          {Object.entries(item.fields).map(([key,value]) => {
            const filled = current && applied?.fields[key] === value && fields[key] === value;
            const status = filled ? '已填入' : current ? '保留本次修改' : Object.hasOwn(preview.added,key) ? '可填入' : '保留本次填写';
            return <div key={key}>
              <strong>{key}</strong><span>{current ? fields[key] || '未填写' : value}</span>
              <small className={filled ? 'biz-applied' : undefined}>{status}</small>
            </div>;
          })}
        </div>}
      </>}
      </fieldset>}
    {error && <p role="alert">{error} <button disabled={pending} onClick={() => {setReload(n=>n+1);setConfirmRemove(false)}}>重新读取</button></p>}
  </details>;
}
