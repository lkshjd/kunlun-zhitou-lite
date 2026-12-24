import { useEffect, useState } from 'react';
import type { ReviewDecision, ReviewFinding, ReviewRule, ReviewScore } from '../../types/electron-api';

const newItem = () => ({ id: crypto.randomUUID(), name: '', prompt: '' });
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。';

export function useReviewRules(initial?:string[]) {
  const [rules, setRules] = useState<ReviewRule[]>([]);
  const [checked, setChecked] = useState<string[]>(initial||[]);
  const [draft, setDraft] = useState<ReviewRule | null>(null);
  const [deleting, setDeleting] = useState('');
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const api = window.yibiao?.review;
  useEffect(() => {
    let active = true;
    if (!api) { setPending(false); return; }
    api.listRules().then(list => { if (active) setRules(list); })
      .catch(reason => { if (active) setError(errorText(reason)); })
      .finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, [api]);

  async function change(operation: () => Promise<ReviewRule[]>) {
    setPending(true);
    setError('');
    try {
      const list = await operation();
      setRules(list);
      setDraft(null);
      setDeleting('');
      const valid = new Set(list.flatMap(rule => rule.items.map(item => JSON.stringify([rule.id, item.id]))));
      setChecked(previous => previous.filter(key => valid.has(key)));
    } catch (reason) { setError(errorText(reason)); }
    finally { setPending(false); }
  }

  const selected = rules.flatMap(rule => rule.items.filter(item => checked.includes(JSON.stringify([rule.id, item.id])))
    .map(item => `【${rule.category} / ${rule.name}】${item.name}：${item.prompt}`));
  const prompt = selected.join('\n');
  function panel(busy: boolean, preparing = false) {
    if (!api) return null;
    const picks = (rule: ReviewRule) => rule.items.map(item => JSON.stringify([rule.id, item.id]));
    const toggleGroup = (keys: string[], all: boolean) => setChecked(previous => all
      ? previous.filter(key => !keys.includes(key)) : [...new Set([...previous, ...keys])]);
    return <div className="review-rules">
      <details className="review-library" open={initial ? true : undefined}>
      <summary>审核规则库　已选 {selected.length} 项</summary>
      <fieldset disabled={busy || pending}>
        {error && <p role="alert">{error}</p>}
        {draft ? <form className="review-edit" onSubmit={event => {
          event.preventDefault();
          const rule = { ...draft, name: draft.name.trim(), category: draft.category.trim(),
            items: draft.items.map(item => ({ ...item, name: item.name.trim(), prompt: item.prompt.trim() })) };
          if (!rule.name || !rule.category || !rule.items.length || rule.items.some(item => !item.name || !item.prompt)) {
            setError('请填写规则名称、分类和每个分项的名称与要求。'); return;
          }
          void change(() => api.saveRule(rule));
        }}>
          <input maxLength={220} aria-label="规则名称" placeholder="规则名称" required value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
          <input maxLength={220} aria-label="规则分类" placeholder="分类，如资格审查" required value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })} />
          {draft.items.map((item, i) => {
            const edit = (patch: Partial<typeof item>) => setDraft({ ...draft, items: draft.items.map(row => row === item ? { ...row, ...patch } : row) });
            return <div key={item.id} className="review-edit">
              <input maxLength={220} aria-label={`分项名称 ${i + 1}`} placeholder="分项名称" required value={item.name} onChange={e => edit({ name: e.target.value })} />
              <textarea maxLength={10000} aria-label={`审核要求 ${i + 1}`} placeholder="分项审核要求" required value={item.prompt} onChange={e => edit({ prompt: e.target.value })} />
              <button type="button" disabled={draft.items.length === 1} onClick={() => setDraft({ ...draft, items: draft.items.filter(row => row !== item) })}>移除分项</button>
            </div>;
          })}
          <div className="review-tools">
            <button type="button" onClick={() => setDraft({ ...draft, items: [...draft.items, newItem()] })}>添加分项</button>
            <button type="submit">保存规则</button><button type="button" onClick={() => { setDraft(null); setError(''); }}>取消</button>
          </div>
        </form> : <>
          <button onClick={() => { setDeleting(''); setDraft({ id: crypto.randomUUID(), category: '', name: '', items: [newItem()] }); }}>新建规则</button>
          {rules.map(rule => {
            const keys = picks(rule);
            const all = keys.every(key => checked.includes(key));
            return <section key={rule.id}>
              <div className="review-tools"><strong>{rule.category} / {rule.name}</strong>
                <button onClick={() => toggleGroup(keys, all)}>{all ? '取消全选' : '全选'}</button>
                <button onClick={() => { setDeleting(''); setDraft(rule); }}>编辑规则</button>
                {deleting === rule.id ? <><button onClick={() => void change(() => api.deleteRule(rule.id))}>确认删除</button><button onClick={() => setDeleting('')}>取消</button></> :
                  <button onClick={() => setDeleting(rule.id)}>删除规则</button>}
              </div>
              {rule.items.map((item, i) => <label key={item.id} title={item.prompt}>
                <input type="checkbox" checked={checked.includes(keys[i])} onChange={e => setChecked(e.target.checked ? [...checked, keys[i]] : checked.filter(key => key !== keys[i]))} /> {item.name}
              </label>)}
            </section>;
          })}
        </>}
      </fieldset>
      </details>
      {preparing && rules.length > 0 && <fieldset className="review-scope" disabled={busy || pending}>
        <legend>本次审核范围</legend>
        {rules.map(rule => {
          const keys = picks(rule);
          const count = keys.filter(key => checked.includes(key)).length;
          return <label key={rule.id}>
            <input type="checkbox" checked={count === keys.length} ref={box=>{if(box)box.indeterminate=count>0 && count<keys.length}}
              onChange={()=>toggleGroup(keys, count === keys.length)} />
            {rule.name}<small>{rule.items.length > 1 ? `已选 ${count} / ${keys.length} 项` : rule.category}</small>
          </label>;
        })}
      </fieldset>}
    </div>;
  }
  const selectedKeys=rules.flatMap(rule=>rule.items.map(item=>JSON.stringify([rule.id,item.id]))).filter(key=>checked.includes(key));
  return { list: rules, prompt, panel, selectedKeys, pending, editing:!!draft, error };
}

export function DecisionEditor({ row, decision, onChange, busy }: {
  row: ReviewFinding; decision?: ReviewDecision; onChange: (decision: ReviewDecision) => void; busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const accepted = decision?.accepted ?? true;
  return editing ? <form className="review-edit" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get('title')).trim();
    const evidence = String(data.get('evidence')).trim();
    if (!title || !evidence) return;
    onChange({ accepted, title, evidence }); setEditing(false);
  }}>
    <input aria-label="结论标题" name="title" required pattern=".*\S.*" defaultValue={row.title} />
    <textarea aria-label="结论依据" name="evidence" required defaultValue={row.evidence} />
    <div className="review-tools"><button disabled={busy}>保存修改</button><button type="button" onClick={() => setEditing(false)}>取消</button></div>
  </form> : <div className="review-tools">
    <button disabled={busy} onClick={() => setEditing(true)}>编辑结论</button>
    <button disabled={busy} aria-pressed={accepted} onClick={() => onChange({ ...decision, accepted: true })}>采纳</button>
    <button disabled={busy} aria-pressed={!accepted} onClick={() => onChange({ ...decision, accepted: false })}>剔除</button>
    {!accepted && <span>已剔除，不进入报告</span>}
  </div>;
}

const scoreColumns = ['类别', '评分项', '满分', '预计得分', '得分/扣分依据', '提分建议'];

export function ScoreSummary({ score, ready, hasTender, pending, stale }: {
  score?: ReviewScore; ready: boolean; hasTender: boolean; pending: boolean; stale: boolean;
}) {
  return <section className="review-score" aria-label="模拟评分" aria-busy={pending}>
    {score ? <>
      {stale && <p className="review-notice" role="status">审核结论已更新，当前显示上次评分。重算成功后会同步更新报告。</p>}
      <div className="review-score-total"><span>预计总分 / 满分</span>
        <strong>{score.totalScore ?? '待核实'} / {score.maxScore ?? '待核实'}</strong>
        <small>{score.disclaimer}</small></div>
      {score.disqualifiers.length > 0 && <div className="review-score-risk">
        <strong>废标 / 否决风险提醒</strong>
        <ul>{score.disqualifiers.map((risk, i) => <li key={i}>{risk}</li>)}</ul>
      </div>}
      <p>{score.summary}</p>
      {score.items.length > 0 && <div className="review-score-table"><table aria-label="分项评分">
        <thead><tr>{scoreColumns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{score.items.map((item, i) => <tr key={i}>
          <td>{item.category}</td><td>{item.name}</td><td>{item.maxScore ?? '待核实'}</td>
          <td>{item.status === 'pending' ? '待核实' : item.estimatedScore}</td><td>{item.reason}</td><td>{item.suggestion}</td>
        </tr>)}</tbody>
      </table></div>}
    </> : !pending && <p>{ready ? '暂无模拟评分。' : hasTender
      ? '完成全量风险审核后，将自动基于本轮证据与结论生成模拟评分（不重复解析原件）。'
      : '请提供招标文件。完成全量风险审核后，将自动基于本轮证据与结论生成模拟评分（不重复解析原件）。'}</p>}
  </section>;
}
