import { useEffect, useMemo, useState } from 'react';
import type { Registry, RegistryKind, RegistryRow } from '../../types/registry';
import './registry.css';

const sections: Record<RegistryKind, { label: string; columns: string[] }> = {
  company: { label: '公司信息', columns: ['公司名称', '统一社会信用代码', '法定代表人', '注册地址'] },
  people: { label: '人员', columns: ['姓名', '身份证号', '岗位', '证书名称', '证书编号', '有效期'] },
  performance: { label: '业绩', columns: ['项目名称', '合同编号', '建设单位', '合同金额', '签订日期'] },
  finance: { label: '财务', columns: ['年度', '营业收入', '净利润', '资产总额'] },
  equipment: { label: '资质与设备', columns: ['名称', '编号', '规格型号', '数量', '有效期'] },
};
const kinds = Object.keys(sections) as RegistryKind[];
const pageSize = 40;
const columnSize = 12;
const emptyRows: RegistryRow[] = [];
const searchText = new WeakMap<RegistryRow, string>();

function matches(row: RegistryRow, term: string) {
  let text = searchText.get(row);
  if (text === undefined) {
    text = Object.values(row.fields).join('\0').toLowerCase();
    searchText.set(row, text);
  }
  return text.includes(term);
}

export default function RegistryPage({onStatusChange}:{onStatusChange?:(state:'running'|'idle'|'dirty')=>void}={}) {
  const api = window.yibiao?.registry;
  const [companies, setCompanies] = useState<Pick<Registry, 'id' | 'name'>[]>([]);
  const [book, setBook] = useState<Registry>();
  const [kind, setKind] = useState<RegistryKind>('company');
  const [draft, setDraft] = useState<RegistryRow[]>();
  const [companyName, setCompanyName] = useState('');
  const [column, setColumn] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [columnPage, setColumnPage] = useState(0);
  const [addedColumns, setAddedColumns] = useState<string[]>([]);
  useEffect(()=>{onStatusChange?.(busy?'running':draft||companyName.trim()||column.trim()?'dirty':'idle')},
    [busy,draft,companyName,column,onStatusChange]);
  const original = book?.tables[kind] ?? emptyRows;
  const rows = draft ?? original;
  const columns = useMemo(() => {
    const names = new Set<string>();
    for (const row of original) for (const key of Object.keys(row.fields)) names.add(key);
    return [...(names.size ? names : sections[kind].columns), ...addedColumns];
  }, [original, kind, addedColumns]);
  const pinned = ['待核原因', '来源位置', '来源文件'].filter(key => columns.includes(key));
  const fields = columns.filter(key => !pinned.includes(key));
  const groupCount = Math.max(1, Math.ceil(fields.length / columnSize));
  const group = Math.min(columnPage, groupCount - 1);
  const shown = fields.slice(group * columnSize, (group + 1) * columnSize);
  shown.splice(1, 0, ...pinned);
  const term = query.trim().toLowerCase();
  const visible = useMemo(() => {
    if (!term && !pendingOnly) return rows;
    return rows.filter(row => row.id === editing || (
      (!pendingOnly || row.fields.待核原因?.trim()) && (!term || matches(row, term))
    ));
  }, [rows, term, pendingOnly, editing]);
  const last = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const current = Math.min(page, last);
  const start = current * pageSize;

  useEffect(() => {
    if (!api) return;
    let active = true;
    async function init() {
      if (!api) return;
      const list = await api.list();
      if (!active) return;
      setCompanies(list);
      if (list.length) {
        const first = await api.load(list[0].id);
        if (active) setBook(first);
      }
    }
    init().catch(e => { if (active) setError(String(e)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [api]);

  if (!api) return <p role="alert">请在桌面应用中打开常驻台账。</p>;

  function reset() {
    setDraft(undefined);
    setAddedColumns([]);
    setColumnPage(0);
    setPendingOnly(false);
    setPage(0);
    setQuery('');
    setColumn('');
    setError('');
    setMessage('');
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    setError('');
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  function addRow() {
    const fields = Object.fromEntries(columns.map(key => [key, key === '公司名称' ? book?.name ?? '' : '']));
    setDraft([...rows, { id: crypto.randomUUID(), fields }]);
    setPendingOnly(false);
    setColumnPage(0);
    setQuery('');
    setPage(Math.floor(rows.length / pageSize));
  }

  return <section className="registry-page" aria-label="常驻台账" aria-busy={busy}>
    <header className="registry-bar">
      <h1>常驻台账</h1>
      {companies.length > 0 && <select aria-label="选择公司" value={book?.id ?? ''} disabled={busy || !!draft}
        onChange={e => {
          const id = e.target.value;
          void run(async () => { setBook(await api.load(id)); reset(); });
        }}>
        {!book && <option value="" disabled>选择公司</option>}
        {companies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
      <form onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          const created = await api.create(companyName.trim());
          setCompanies([...companies, { id: created.id, name: created.name }]);
          setBook(created);
          setKind('company');
          setCompanyName('');
          reset();
        });
      }}>
        <input aria-label="新公司名称" placeholder="输入公司全称" disabled={busy || !!draft} value={companyName} onChange={e => setCompanyName(e.target.value)} />
        <button disabled={busy || !!draft || !companyName.trim()}>新建公司</button>
      </form>
    </header>
    {error && <div role="alert">{error}</div>}
    {!book ? <p role="status">{busy ? '正在读取台账…' : '新建公司后，可导入已有台账或手动录入。'}</p> : <>
      <nav aria-label="台账分类">{kinds.map(key => <button key={key} aria-pressed={kind === key} disabled={busy || !!draft}
        onClick={() => { reset(); setKind(key); }}>{sections[key].label} <span>{book.tables[key].length}</span></button>)}</nav>
      <div className="registry-bar">
        <input type="search" aria-label="搜索当前台账" placeholder={`搜索${sections[kind].label}`} value={query}
          onChange={e => { setQuery(e.target.value); setPage(0); }} />
        {(columns.includes('待核原因') || pendingOnly) && <label className="registry-pending">
          <input type="checkbox" checked={pendingOnly} onChange={e => { setPendingOnly(e.target.checked); setPage(0); }} />仅看待核
        </label>}
        {groupCount > 1 && <select className="registry-columns" aria-label="显示字段组" value={group}
          onChange={e => setColumnPage(Number(e.target.value))}>
          {Array.from({ length: groupCount }, (_, i) => <option key={i} value={i}>
            {i * columnSize + 1}–{Math.min((i + 1) * columnSize, fields.length)} 列：{fields[i * columnSize]} 等
          </option>)}
        </select>}
        <button disabled={busy || !!draft} onClick={() => void run(async () => {
          const result = await api.importFile(book.id, kind);
          if (!result) return;
          const previous = new Map(rows.map(row => [row.id, row.fields]));
          const added = result.tables[kind].filter(row => !previous.has(row.id)).length;
          const updated = result.tables[kind].filter(row => {
            const old = previous.get(row.id);
            return old && Object.entries(row.fields).some(([key, value]) => old[key] !== value);
          }).length;
          setBook(result);
          reset();
          setMessage(added || updated ? `新增 ${added} 条，更新 ${updated} 条` : '台账无变化');
        })}>导入文件</button>
        <button disabled={busy} onClick={addRow}>新增一行</button>
        {rows.length > 0 && <form onSubmit={e => {
          e.preventDefault();
          setDraft(rows.map(row => ({ ...row, fields: { ...row.fields, [column.trim()]: '' } })));
          setAddedColumns([...addedColumns, column.trim()]);
          setColumnPage(Math.floor(fields.length / columnSize));
          setColumn('');
        }}>
          <input aria-label="新字段名称" placeholder="新字段名称" value={column} disabled={busy} onChange={e => setColumn(e.target.value)} />
          <button disabled={busy || !column.trim() || columns.includes(column.trim())}>加列</button>
        </form>}
        {draft && <button disabled={busy} onClick={reset}>撤销本次修改</button>}
        <button className="registry-save" disabled={busy || !draft} onClick={() => void run(async () => {
          const saved = await api.save(book.id, kind, rows, book.revision);
          setBook(saved);
          setDraft(undefined);
          setAddedColumns([]);
          setMessage('修改已保存');
        })}>保存修改</button>
      </div>
      <p role="status">{busy ? '正在处理…' : draft ? '尚未保存，请保存或撤销修改后再离开。' : message || '支持 XLSX、XLS、CSV 和 DOCX 表格。首行为字段名。按业务编号或年度更新，空值不覆盖原值；无唯一标识时仅跳过完全重复的记录。'}</p>
      <div className="registry-grid">
        <table aria-label={`${book.name}的${sections[kind].label}`}>
          <thead><tr><th scope="col">序号</th>{shown.map(key => <th scope="col" key={key}>{key}</th>)}<th scope="col">操作</th></tr></thead>
          <tbody>{visible.slice(start, start + pageSize).map((row, index) => <tr key={row.id}>
            <th scope="row">{start + index + 1}</th>
            {shown.map(key => <td key={key}><input disabled={busy} aria-label={`第${start + index + 1}行${key}`}
              title={row.fields[key]} onBlur={() => setEditing('')}
              value={Object.hasOwn(row.fields, key) ? row.fields[key] : ''} onChange={e => {
                const next = rows.slice();
                next[visible === rows ? start + index : rows.indexOf(row)] = { ...row, fields: { ...row.fields, [key]: e.target.value } };
                if (term || pendingOnly) setEditing(row.id);
                setDraft(next);
              }} /></td>)}
            <td><button disabled={busy} aria-label={`删除第${start + index + 1}行`} onClick={() => setDraft(rows.filter(item => item.id !== row.id))}>删除</button></td>
          </tr>)}</tbody>
        </table>
        {!visible.length && <p>{term || pendingOnly ? '没有符合筛选条件的记录。' : '本类暂无记录，请导入文件或新增一行。'}</p>}
      </div>
      <footer className="registry-bar">
        <span>共 {visible.length} 条　{current + 1} / {last + 1} 页</span>
        <button disabled={!current} onClick={() => setPage(current - 1)}>上一页</button>
        <button disabled={current >= last} onClick={() => setPage(current + 1)}>下一页</button>
        {last > 1 && <form onSubmit={e => {
          e.preventDefault();
          setPage(Number(new FormData(e.currentTarget).get('page')) - 1);
        }}>
          <input key={current} type="number" name="page" aria-label="目标页码" min={1} max={last + 1} required defaultValue={current + 1} />
          <button>跳转</button>
        </form>}
        <button disabled={busy || !!draft} onClick={() => void run(async () => { setBook(await api.load(book.id)); reset(); })}>重新加载</button>
        <span>版本 {book.revision}　台账仅供填报，核验请查原件页。</span>
      </footer>
    </>}
  </section>;
}
