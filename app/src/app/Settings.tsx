import { useEffect, useRef, useState } from 'react';
import { ReloadIcon } from '@radix-ui/react-icons';
import patterns from '../../electron/services/ai/modelPatterns.json';
import type { ApiKeyPoolEntry, ApiProtocol, AppConfig, EnterpriseKbConfig, ImageModelConfig, IndexHealth, ModelConnectionConfig } from '../types/electron-api';
import './settings.css';

type Connection = ModelConnectionConfig;
type ImageModel = ImageModelConfig;
const defaultKb: EnterpriseKbConfig = { mode: 'auto', base_url: 'http://127.0.0.1:8300', api_key: '', local_root: 'D:/doc-index' };
const concurrencyLevels = [1, 2, 3, 4, 5, 6] as const;

function normalizeConcurrency(value?: number) {
  return typeof value === 'number' && Number.isInteger(value) ? Math.min(6, Math.max(1, value)) : 4;
}

const providers: Record<string, string> = {
  jinlong: '金龙', volcengine: '火山引擎', xiaomi: '小米', deepseek: 'DeepSeek', longcat: 'LongCat',
  'google-ai-studio': 'Google AI Studio', custom: '自定义地址',
};

function prepare(raw: AppConfig) {
  const text = raw.text_model_provider ?? 'custom';
  const image = raw.image_model ?? { provider: 'custom' };
  const textProfile = raw.text_model_profiles?.[text] ?? {};
  const activeProtocol = Object.hasOwn(raw, 'api_protocol') ? { api_protocol: raw.api_protocol } : {};
  return {
    ...raw,
    api_key_pool_enabled: raw.api_key_pool_enabled === true,
    api_key_pool: raw.api_key_pool ?? [],
    enterprise_kb: { ...defaultKb, ...raw.enterprise_kb },
    max_concurrency: normalizeConcurrency(raw.max_concurrency),
    text_model_provider: text,
    text_model_profiles: { ...raw.text_model_profiles, [text]: { ...textProfile, base_url: raw.base_url,
      api_key: raw.api_key, model_name: raw.model_name, ...activeProtocol } },
    image_model: image,
    image_model_profiles: { ...raw.image_model_profiles, [image.provider]: image },
  };
}

type Draft = ReturnType<typeof prepare>;

function sharesKeyAcrossAddresses(config: Draft) {
  const addresses = new Map<string,string>();
  const profiles = [config, config.image_model, ...(config.api_key_pool_enabled ? config.api_key_pool
    .filter(node => node.enabled).map(node => ({ ...node, base_url: node.base_url?.trim() || config.base_url })) : [])];
  return profiles.some(profile => {
    const key = profile.api_key?.trim();
    if (!key || !validAddress(profile.base_url)) return false;
    const address = new URL(profile.base_url!).href.replace(/\/+$/, '');
    if (addresses.has(key)) return addresses.get(key) !== address;
    addresses.set(key, address);
    return false;
  });
}

function validAddress(value?: string) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

const imagePattern = new RegExp(patterns.image, 'i');
const legacyProtocols: Partial<Record<ApiProtocol, ApiProtocol>> = {
  openai_chat: 'openai-chat', openai_responses: 'openai-responses', anthropic_messages: 'anthropic',
};
const protocolOptions: Array<{ value: ApiProtocol; label: string }> = [
  { value: 'openai-responses-compat', label: 'OpenAI Responses 兼容 / 中转站（推荐）' },
  { value: 'openai-responses', label: 'OpenAI Responses 原生' },
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'anthropic', label: 'Claude / Anthropic Messages' },
];

function poolNodeCount(config: Draft) {
  const nodes = [config, ...config.api_key_pool.filter(node => node.enabled)];
  const identities = nodes.flatMap(node => {
    const apiKey = node.api_key?.trim();
    const address = node.base_url?.trim() || config.base_url;
    const selected = node.api_protocol || config.api_protocol || 'openai-responses-compat';
    const protocol = legacyProtocols[selected] ?? selected;
    if (!apiKey || !address || !validAddress(address) || !protocolOptions.some(option => option.value === protocol)) return [];
    const url = new URL(address);
    const base = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
    return [JSON.stringify([url.origin + (base || (protocol === 'anthropic' ? '/v1' : '')), apiKey, protocol,
      node.model_name?.trim() || config.model_name?.trim() || ''])];
  });
  return new Set(identities).size;
}

function KeyPoolFields({ config, edit }: { config: Draft; edit: (patch: Partial<Draft>) => void }) {
  const [pasted, setPasted] = useState('');
  const entries = config.api_key_pool;
  const enabled = config.api_key_pool_enabled;
  const count = enabled ? poolNodeCount(config) : 0;
  function update(id: string, patch: Partial<ApiKeyPoolEntry>) {
    edit({ api_key_pool: entries.map(node => node.id === id ? { ...node, ...patch } : node) });
  }
  function add() {
    const keys = new Set(pasted.split(/\r?\n/).map(line => line.trim()).filter(line => /^sk-\S+$/.test(line)));
    keys.delete(config.api_key?.trim() ?? '');
    for (const node of entries) {
      if (!node.base_url && !node.api_protocol && !node.model_name) keys.delete(node.api_key);
    }
    edit({ api_key_pool: [...entries, ...[...keys].map(api_key => ({ id: crypto.randomUUID(), api_key, enabled: true, max_concurrency: 4 }))] });
    setPasted('');
  }
  return <details className="model-key-pool">
    <summary>密钥池（可选） <span className="concurrency-summary">{count > 1 ? '密钥池 · ' + count + ' 个可用节点' : '单密钥模式'}</span></summary>
    <label className="model-pool-switch"><input type="checkbox" checked={enabled}
      onChange={event => edit({ api_key_pool_enabled: event.target.checked })} />启用密钥池</label>
    {enabled && <>
      <label>批量添加密钥（每行一条）<textarea className="model-pool-paste" rows={3} value={pasted}
        placeholder="sk-…" autoComplete="off" spellCheck={false} onChange={event => setPasted(event.target.value)} /></label>
      <button type="button" onClick={add} disabled={!pasted.split(/\r?\n/).some(line => /^sk-\S+$/.test(line.trim()))}>加入密钥池</button>
      {entries.map((node, index) => <div className="model-pool-node" key={node.id}>
        <div className="model-pool-node-heading">
          <strong>节点 {index + 1}</strong>
          <span aria-label="脱敏密钥">••••••{node.api_key.length >= 12 ? node.api_key.slice(-4) : ''}</span>
          <label><input type="checkbox" checked={node.enabled} onChange={event => update(node.id, { enabled: event.target.checked })} />启用</label>
          <button type="button" onClick={() => edit({ api_key_pool: entries.filter(entry => entry.id !== node.id) })}>删除</button>
        </div>
        <div className="model-pool-fields">
          <label>备注<input value={node.label ?? ''} onChange={event => update(node.id, { label: event.target.value })} /></label>
          <label>模型地址<input inputMode="url" value={node.base_url ?? ''} placeholder="沿用主模型地址"
            onChange={event => update(node.id, { base_url: event.target.value })} /></label>
          <label>接口协议<select value={node.api_protocol ?? ''}
            onChange={event => update(node.id, { api_protocol: (event.target.value || undefined) as ApiProtocol | undefined })}>
            <option value="">沿用主模型协议</option>
            {protocolOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></label>
          <label>模型名称<input value={node.model_name ?? ''} placeholder="沿用请求模型"
            onChange={event => update(node.id, { model_name: event.target.value })} /></label>
          <label>并发上限<input type="number" min={1} max={16} value={node.max_concurrency ?? ''} placeholder="4"
            onChange={event => update(node.id, { max_concurrency: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>
        </div>
      </div>)}
    </>}
  </details>;
}

function ConnectionFields({ title, value, update, fixed, required, provider, purpose }: {
  title: string; value: Connection; update: (next: Connection) => void; fixed?: boolean; required?: boolean;
  provider?: string; purpose: 'text' | 'image';
}) {
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState('');
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState('');
  const {base_url, api_key, model_name} = value;
  const usesDefault = purpose === 'text' && provider === 'custom';
  const api_protocol = value.api_protocol
    ? legacyProtocols[value.api_protocol] ?? value.api_protocol
    : usesDefault ? 'openai-responses-compat' : undefined;
  const listId = `models-${purpose}`;
  const visible = models.filter(name => name.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    setModels([]); setOpen(false); setFailure(''); setLoading(false); setQuery(''); setActive(-1);
    return () => { sequence.current++; };
  }, [provider, base_url, api_key, api_protocol]);
  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({block:'nearest'});
  }, [active, open, listId]);
  function show() {
    const rect = input.current!.getBoundingClientRect();
    setAbove(window.innerHeight - rect.bottom < 280 && rect.top > window.innerHeight - rect.bottom);
    setOpen(true);
  }
  function choose(name: string) {
    update({...value, model_name:name});
    setOpen(false); setQuery(''); setActive(-1);
  }
  async function fetchModels() {
    const request = ++sequence.current;
    setLoading(true); setFailure(''); setOpen(false); setModels([]);
    try {
      const result = await window.yibiao!.config.listModels({base_url, api_key, provider, api_protocol});
      if (request !== sequence.current) return;
      if (!result.success || !result.models.length) {
        setFailure(result.success ? '服务未返回模型，可手动填写。' : result.message); return;
      }
      const pattern = purpose === 'image' ? imagePattern : null;
      const names = result.models;
      if (pattern) names.sort((a,b)=>Number(pattern.test(b))-Number(pattern.test(a)));
      setModels(names); setQuery(''); setActive(-1);
      input.current?.select(); show();
    } catch {
      if (request === sequence.current) setFailure('无法获取模型，请检查服务连接后重试。');
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }
  return <div className="model-fields">
    <label>模型地址<input aria-label={`${title}地址`} type="url" readOnly={fixed} required={required}
      value={value.base_url ?? ''} placeholder="https://…" spellCheck={false}
      onChange={event => update({ ...value, base_url: event.target.value, api_key: '' })} /></label>
    <label>API 密钥<input aria-label={`${title} API 密钥`} required={required} type="password" autoComplete="new-password"
      value={value.api_key ?? ''} onChange={event => update({ ...value, api_key: event.target.value.trim() })} /></label>
    <label className="model-protocol">接口协议<select aria-label={`${title}接口协议`} value={api_protocol ?? 'legacy'}
      aria-describedby={`${listId}-protocol-help`}
      onChange={event => {
        const { api_protocol: _previous, ...connection } = value;
        const next = event.target.value === 'legacy' ? connection : { ...connection, api_protocol: event.target.value as ApiProtocol };
        update(next);
      }}>
      {!usesDefault && <option value="legacy">旧配置自动识别（未指定）</option>}
      {protocolOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select><small id={`${listId}-protocol-help`}>选择服务地址实际支持的接口协议。</small></label>
    <div className="model-picker">
      <label htmlFor={`${listId}-input`}>模型名称</label>
      <div className="model-lookup">
        <input ref={input} id={`${listId}-input`} role="combobox" aria-autocomplete="list" autoComplete="off"
          aria-label={`${title}名称`} aria-expanded={open} aria-controls={open ? listId : undefined}
          aria-activedescendant={open && active>=0 ? `${listId}-${active}` : undefined}
          required={required} value={model_name ?? ''} spellCheck={false} placeholder="输入或搜索模型"
          onClick={()=>{ if (models.length) show(); }}
          onFocus={()=>{ if (models.length) show(); }}
          onBlur={()=>{ setOpen(false); setActive(-1); setQuery(''); }}
          onChange={event=>{
            const name = event.target.value;
            update({...value, model_name:name}); setQuery(name); setActive(-1);
            if (models.length) show();
          }}
          onKeyDown={event=>{
            if (event.nativeEvent.isComposing || !models.length) return;
            if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false); setActive(-1); }
            if (event.key === 'Enter' && open) {
              event.preventDefault();
              if (visible[active]) choose(visible[active]); else setOpen(false);
            }
            if (['ArrowUp','ArrowDown'].includes(event.key) && visible.length) {
              event.preventDefault(); show();
              setActive(event.key==='ArrowDown' ? (active+1)%visible.length : active<=0 ? visible.length-1 : active-1);
            }
          }} />
        <button type="button" disabled={loading || !validAddress(base_url) || !api_key?.trim()} onClick={fetchModels}>
          <ReloadIcon aria-hidden="true" />{loading ? '获取中…' : '获取模型'}
        </button>
        {open && <div id={listId} role="listbox" aria-label={`${title}候选`} className={`model-options${above ? ' above' : ''}`}
          onMouseDown={event=>event.preventDefault()}>
          {visible.map((name,index)=><div role="option" id={`${listId}-${index}`} key={name}
            aria-selected={name===model_name} data-active={index===active} onClick={()=>choose(name)}>{name}</div>)}
          {!visible.length && <div className="model-empty">没有匹配项，可保留手填名称。</div>}
        </div>}
      </div>
      {failure ? <small role="alert">{failure}</small> : models.length>0 && <small role="status">已获取 {models.length} 个模型</small>}
    </div>
  </div>;
}

export function Settings() {
  const [config, setConfig] = useState<Draft>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'kb'>();
  const [kbDirty, setKbDirty] = useState(false);
  const [kbHealth, setKbHealth] = useState<IndexHealth>();
  useEffect(() => {
    if (!window.yibiao) { setError('请在桌面应用中配置模型。'); return; }
    let active = true;
    window.yibiao.config.load().then(raw => { if (active) setConfig(prepare(raw)); })
      .catch(() => { if (active) setError('无法读取模型设置，请重新打开设置页。'); });
    return () => { active = false; };
  }, []);

  if (!config) return <section className="model-settings"><h1>系统设置</h1>
    <p role={error ? 'alert' : 'status'}>{error || '正在读取设置…'}</p></section>;

  const { image_model: image, enterprise_kb: kb, max_concurrency: maxConcurrency, text_model_provider: textProvider,
    text_model_profiles: textProfiles, image_model_profiles: imageProfiles } = config;
  const keyWarning = sharesKeyAcrossAddresses(config);
  function edit(patch: Partial<Draft>) {
    setStatus(''); setError('');
    setConfig(current => current && { ...current, ...patch });
  }
  function selectText(provider: string, profile: Connection) {
    setStatus(''); setError('');
    setConfig(current => {
      if (!current) return current;
      const { api_protocol: _previousProtocol, ...withoutProtocol } = current;
      return { ...withoutProtocol, ...('api_protocol' in profile ? { api_protocol: profile.api_protocol } : {}),
        text_model_provider: provider, base_url: profile.base_url ?? '', model_name: profile.model_name ?? '',
        api_key: profile.api_key ?? '', text_model_profiles: { ...textProfiles, [provider]: profile } };
    });
  }
  function selectImage(profile: ImageModel) {
    edit({ image_model: profile, image_model_profiles: { ...imageProfiles, [profile.provider]: profile } });
  }

  function editKb(patch: Partial<EnterpriseKbConfig>) {
    edit({ enterprise_kb: { ...kb, ...patch } });
    setKbDirty(true);
    setKbHealth(undefined);
  }

  async function testKb() {
    if (busy || kbDirty) return;
    setBusy('kb'); setKbHealth(undefined);
    try { setKbHealth(await window.yibiao!.docIndex.health()); }
    catch { setKbHealth({ available: false, sourceMounted: false, message: '无法读取连通状态，请检查索引设置。' }); }
    finally { setBusy(undefined); }
  }

  async function testImage() {
    if (busy) return;
    const { provider, base_url, model_name, api_key, api_protocol } = image;
    if (!validAddress(base_url) || !model_name?.trim() || !api_key?.trim()) {
      setError('请填写生图服务地址、模型名称和密钥后再测试。'); return;
    }
    setBusy('test'); setError(''); setStatus('正在请求测试图片…');
    try {
      const response = await window.yibiao!.ai.testImageModel({ image_model: { provider, base_url, model_name, api_key, api_protocol } });
      if (!response || typeof response !== 'object' || !('success' in response) || response.success !== true) throw new Error();
      selectImage({ ...image, status: 'available', tested_at: new Date().toISOString(), last_error: '' });
      setStatus('生图测试通过，请保存设置以启用。');
    } catch {
      const failure = '生图测试失败，请检查地址、模型名称、密钥和服务额度。';
      selectImage({ ...image, status: 'unavailable', tested_at: new Date().toISOString(), last_error: failure });
      setError(failure);
    } finally { setBusy(undefined); }
  }

  async function save(draft: Draft) {
    if (busy) return;
    setStatus(''); setError('');
    const kbUrl = draft.enterprise_kb.base_url.trim();
    if (kbUrl && !validAddress(kbUrl)) {
      setError('企业知识库请填写 HTTP(S) 地址，不要在地址中包含密钥、查询参数或片段。'); return;
    }
    for (const [title, profile] of [['主模型', draft], ['生图', image]] as const) {
      if ((profile.base_url || profile.api_key) && !validAddress(profile.base_url)) {
        setError(`${title}服务请填写 HTTP(S) 地址，不要在地址中包含密钥、查询参数或片段。`); return;
      }
    }
    if (draft.api_key_pool.some(node => node.base_url?.trim() && !validAddress(node.base_url.trim()))) {
      setError('密钥池节点请填写有效的 HTTP(S) 地址。'); return;
    }
    setBusy('save');
    try {
      await window.yibiao!.config.save(draft);
      setConfig(prepare(await window.yibiao!.config.load()));
      setKbDirty(false);
      setStatus('设置已保存。');
    } catch { setError('无法确认设置已保存，请重新打开设置页核对。'); }
    finally { setBusy(undefined); }
  }

  return <section className="model-settings">
    <h1>系统设置</h1>
    <p>保存设置不会上传项目文件。运行任务时，相关内容会发送到下列服务，请仅使用获准接收这些材料的地址。</p>
    <p>同一服务地址可共用密钥。密钥以明文保存在本机配置文件中，修改地址会清空对应密钥。</p>
    <form onSubmit={event => { event.preventDefault(); void save(config); }}>
      <fieldset disabled={!!busy}>
        <div className="model-heading"><h2>多模态主模型</h2>
          <select aria-label="文本服务商" value={textProvider} onChange={event => {
            const provider = event.target.value;
            selectText(provider, textProfiles[provider] ?? {});
          }}>
            {Object.keys({ ...textProfiles, custom: {} }).map(id => <option key={id} value={id}>{providers[id] ?? id}</option>)}
          </select>
        </div>
        <p>商务标、技术标与审核共用此模型。请选择支持工具调用和图片输入的模型；任务可能发送招投标正文、相关台账和原件页图。</p>
        <ConnectionFields title="主模型" purpose="text" provider={textProvider} fixed={textProvider !== 'custom'} value={textProfiles[textProvider]}
          update={next => selectText(textProvider, next)} />
        <KeyPoolFields config={config} edit={edit} />
      </fieldset>
      <fieldset disabled={!!busy}>
        <div className="model-heading">
          <h2>任务并发控制</h2>
          <span className="concurrency-summary">
            {maxConcurrency === 1 ? '单路顺序执行' : `共 ${maxConcurrency} 路（主任务 + ${maxConcurrency - 1} 并行）`}
          </span>
        </div>
        <p>控制技术标起草、标书审核等任务同时向模型接口发起的最大连接数（含主任务）。如遇接口限流或中途断流，可调低档位。</p>
        <div className="concurrency-row">
          <div className="concurrency-group" role="radiogroup" aria-label="最大并发路数">
            {concurrencyLevels.map(level => {
              const selected = maxConcurrency === level;
              return <button key={level} type="button" role="radio" aria-checked={selected}
                className="concurrency-option" data-selected={selected}
                onClick={() => edit({ max_concurrency: level })}>
                <strong>{level} 路</strong>
                {level === 1 && <small>串行</small>}
                {level === 4 && <small>推荐</small>}
              </button>;
            })}
          </div>
          <span className={maxConcurrency >= 5 ? 'model-key-warning concurrency-hint' : 'concurrency-hint'}>
            {maxConcurrency === 1
              ? '仅主任务顺序执行，不启用并行子任务，稳定性最高。'
              : maxConcurrency >= 5
                ? `含主任务共 ${maxConcurrency} 路，高并发容易触发中转站限流或中途断流。`
                : `含主任务共 ${maxConcurrency} 路，兼顾执行速度与接口稳定。`}
          </span>
        </div>
      </fieldset>
      <fieldset disabled={!!busy}>
        <div className="model-heading"><h2>生图模型（选填）</h2>
          <select aria-label="生图服务商" value={image.provider} onChange={event => {
            const provider = event.target.value;
            selectImage(imageProfiles[provider] ?? { provider });
          }}>
            {Object.keys({ ...imageProfiles, custom: {} }).map(id => <option key={id} value={id}>{providers[id] ?? id}</option>)}
          </select>
        </div>
        <p>生成插图时会发送绘图提示词，可能含项目内容。测试仅发送固定的蓝点绘图提示，不附项目文件，可能消耗额度。</p>
        <ConnectionFields title="生图模型" purpose="image" provider={image.provider} fixed={image.provider !== 'custom'}
          value={{ base_url: image.base_url, api_key: image.api_key, model_name: image.model_name }}
          update={next => selectImage({ ...image, ...next, api_protocol: next.api_protocol,
            status: 'untested', tested_at: '', last_error: '' })} />
        <div className="model-test">
          <button type="button" onClick={testImage}>{busy === 'test' ? '正在测试…' : '测试生图模型'}</button>
          <span>{image.status === 'available' ? '已通过测试' : image.status === 'unavailable' ? '测试未通过' : '需测试通过后才能使用'}</span>
        </div>
      </fieldset>
      <fieldset disabled={!!busy}>
        <div className="model-heading"><h2>原件索引</h2></div>
        <p>此处配置编标所用的原件索引。顶部「企业知识库」使用独立的本机资料服务。测试使用已保存的配置。</p>
        <div className="model-fields">
        <label>连接模式<select value={kb.mode} onChange={event => editKb({ mode: event.target.value as EnterpriseKbConfig['mode'] })}>
          <option value="auto">自动：优先企业库，断连兜底本地</option>
          <option value="remote">仅企业库</option>
          <option value="local">仅本地索引</option>
        </select></label>
        <label>企业库地址<input type="url" value={kb.base_url} placeholder={defaultKb.base_url}
          onChange={event => editKb({ base_url: event.target.value, api_key: '' })} /></label>
        <label>企业库 API 密钥（选填）<input type="password" autoComplete="new-password" value={kb.api_key}
          onChange={event => editKb({ api_key: event.target.value })} /></label>
        <label>本地索引目录<input type="text" value={kb.local_root} placeholder={defaultKb.local_root}
          onChange={event => editKb({ local_root: event.target.value })} /></label>
        </div>
        <div className="model-test">
          <button type="button" disabled={kbDirty} onClick={testKb}>{busy === 'kb' ? '正在检查…' : '测试连通'}</button>
          {kbDirty && <span>请先保存设置，再测试连通。</span>}
          {kbHealth && <span role={kbHealth.available ? 'status' : 'alert'}>{[
            kbHealth.activeMode === 'remote' ? '当前：企业知识库' : kbHealth.activeMode === 'local' ? '当前：本地索引' : '',
            kbHealth.available ? (kbHealth.sourceMounted ? '索引及原件可用' : '索引可用，原件盘未挂载') : '索引不可用',
            typeof kbHealth.stats?.files === 'number' ? kbHealth.stats.files.toLocaleString('zh-CN') + ' 个文件' : '',
            kbHealth.indexRevision ? '索引版本：' + kbHealth.indexRevision : '', kbHealth.fallbackReason, kbHealth.message,
          ].filter(Boolean).join(' · ')}</span>}
        </div>
      </fieldset>
      <footer>
        <button type="submit" disabled={!!busy}>{busy === 'save' ? '正在保存…' : '保存设置'}</button>
        {window.yibiao?.config.openConfigFolder && (
          <button type="button" className="model-secondary-btn" disabled={!!busy} onClick={() => {
            setError('');
            void window.yibiao!.config.openConfigFolder().catch(() => setError('无法打开配置目录，请重试。'));
          }}>打开配置目录</button>
        )}
        {error ? <span role="alert">{error}</span> : <span role="status">{status}</span>}
        {keyWarning && <span className="model-key-warning">不同服务地址使用了同一密钥，请确认这些地址均可信。</span>}
      </footer>
    </form>
  </section>;
}
