import { useEffect, useRef, useState } from 'react';
import type { IndexedDoc, IndexHealth, IndexPage, IndexTree, TreeQuery } from '../../types/electron-api';
import './library.css';

const size = 30;
const empty: IndexTree = { groups: [], items: [], total: 0 };
function localDay(days = 0) {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days)).toISOString().slice(0, 10);
}
function expiry(date: string | null) {
  if (!date) return null;
  const end = date.length === 7 ? new Date(Date.UTC(+date.slice(0,4), +date.slice(5), 0)).toISOString().slice(0,10) : date;
  const status = end < localDay() ? '已过期' : end <= localDay(30) ? '即将到期' : '有效期至';
  return <span className={status === '有效期至' ? '' : 'lib-warning'}>{status} {date}</span>;
}
export default function Library() {
  const api = window.yibiao!.docIndex;
  const [health, setHealth] = useState<IndexHealth>();
  const [query, setQuery] = useState<TreeQuery>({ view: 'credit' });
  const [input, setInput] = useState('');
  const [term, setTerm] = useState('');
  const [tree, setTree] = useState(empty);
  const [current, setCurrent] = useState<IndexedDoc>();
  const [page, setPage] = useState(1);
  const [image, setImage] = useState<IndexPage>();
  const [loading, setLoading] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  const previewId = useRef(0);
  const start = query.offset ?? 0;
  function browse(next:TreeQuery, keyword = '') {
    setQuery(next); setInput(keyword); setTerm(keyword);
  }
  function select(doc?:IndexedDoc) {
    const id = ++previewId.current;
    setImage(undefined); setCurrent(doc); setPage(1); setPreviewing(false); setError('');
    if (doc) api.info(doc.doc_id).then(info => { if (id === previewId.current) setCurrent(info); })
      .catch(reason => { if (id === previewId.current) setError(String(reason)); });
  }
  useEffect(() => {
    let live = true;
    select(); setLoading(true); setTree(empty);
    api.health().then(state => { if (live) setHealth(state); }).catch(e => { if (live) setError(String(e)); });
    const action = term ? api.search({ keyword:term, limit:100 }).then(items => ({items, total: items.length, groups:[]}))
      : api.virtualTree({...query, limit:size});
    action.then(result => { if (live) setTree(result); })
      .catch(reason => { if (live) setError(String(reason)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; ++previewId.current; };
  }, [api, query, term]);
  async function preview(montage:boolean) {
    if (!current) return;
    const id = ++previewId.current;
    setPreviewing(true); setImage(undefined); setError('');
    try {
      const result = montage ? await api.sheet(current.doc_id,page,Math.min(current.page_count ?? page,page+11))
        : await api.render(current.doc_id,page);
      if (previewId.current === id) setImage(result);
    } catch (e) { if (previewId.current === id) setError(String(e)); }
    finally { if (previewId.current === id) setPreviewing(false); }
  }
  return <div className="lib-page">
    <header><h2>资信与方案库</h2><form onSubmit={e=>{ e.preventDefault(); browse({view:'credit'},input.trim()); }}>
      <input aria-label="全库检索" value={input} onChange={e=>setInput(e.target.value)} placeholder="人名、项目或证书编号" />
      <button className="lib-primary">全库检索</button></form><button onClick={()=>browse({...query},term)}>刷新</button></header>
    {health && !health.sourceMounted && <div className="lib-warning" role="status">{health.available ? '原件盘未挂载，仍可检索目录。连接原盘后刷新即可预览。' : health.message}</div>}
    {error && <div role="alert" className="lib-warning">{error}</div>}
    <div className="lib-grid"><aside>
      <button aria-pressed={!term && !query.expiryBefore && query.view==='credit'} onClick={()=>browse({view:'credit'})}>资信原件</button>
      <button aria-pressed={!term && query.view==='solution'} onClick={()=>browse({view:'solution'})}>历史方案</button>
      <button aria-pressed={!!query.expiryBefore} onClick={()=>browse({view:'credit',expiryBefore:localDay(30)})}>过期与 30 天预警</button>
      <hr />{query.type && <button onClick={()=>browse({view:query.view,expiryBefore:query.expiryBefore})}>‹ 全部分类</button>}
      {query.subject && <button onClick={()=>browse({...query,subject:undefined,offset:0})}>‹ 全部主体</button>}
      {tree.groups.map(g=><button key={g.name} onClick={()=>browse({...query,offset:0,...(query.type ? {subject:g.name} : {type:g.name})})}>{g.name} <small>{g.count}</small></button>)}
    </aside><section aria-label="候选材料" aria-busy={loading}>
      <strong>{loading ? '正在读取目录…' : `${term ? '检索结果（最多 100 条）' : [query.type,query.subject].filter(Boolean).join(' / ') || '全部材料'} · ${tree.total}`}</strong>
      {tree.items.map(doc=><button className="lib-item" aria-pressed={doc.doc_id===current?.doc_id} key={doc.doc_id} onClick={()=>select(doc)}>
        <strong>{doc.subject || doc.sample_path.split(/[\\/]/).pop()}</strong><small>{doc.doc_type} · {doc.page_count ?? '未知'} 页　{expiry(doc.expiry_date)}</small><small>{doc.brief}</small></button>)}
      {!loading && !tree.total && <p>未找到材料，试试证书全称或项目名。</p>}
      {!term && tree.total>size && <footer><button disabled={!start} onClick={()=>browse({...query,offset:start-size})}>上一页</button>{1+start/size} / {Math.ceil(tree.total/size)}<button disabled={start+size>=tree.total} onClick={()=>browse({...query,offset:start+size})}>下一页</button></footer>}
    </section><article>{current ? <>
      <strong>{current.subject} · #{current.doc_id}</strong><p>{current.sample_path}</p><p>{current.brief}</p>{expiry(current.expiry_date)}
      <footer><label>第 <input aria-label="原件页码" type="number" min={1} max={current.page_count ?? undefined} value={page} onChange={e=>setPage(+e.target.value)}/> 页</label>
        <button disabled={previewing || !health?.sourceMounted} onClick={()=>preview(true)}>缩略图</button>
        <button disabled={previewing || !health?.sourceMounted} onClick={()=>preview(false)}>高清原页</button></footer>
      {previewing && <p>正在渲染原件…</p>}{image && <><p>第 {image.first_page} 至 {image.last_page} 页 · 点击缩放</p><img alt="原件预览" src={image.data} onClick={e=>e.currentTarget.classList.toggle('lib-zoom')} /></>}
    </> : <p>选择材料，查看原件路径、缩略图和高清页。</p>}</article></div>
  </div>;
}
