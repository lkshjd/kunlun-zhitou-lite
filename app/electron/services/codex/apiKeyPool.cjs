const { createHash } = require('node:crypto');
const { EventEmitter, once } = require('node:events');

const aliases = { openai_chat: 'openai-chat', openai_responses: 'openai-responses', anthropic_messages: 'anthropic' };
const protocols = ['openai-responses-compat', 'openai-responses', 'openai-chat', 'anthropic'];
const canonicalProtocol = value => Object.hasOwn(aliases, value) ? aliases[value] : value;
const clean = value => typeof value === 'string' ? value.trim() : '';

function providerBase(baseUrl, protocol) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('模型服务基础地址无效。');
  }
  const base = url.pathname.replace(/\/+$/u, '').replace(/\/(?:chat\/completions|responses|messages|models)$/u, '');
  return url.origin + (protocol === 'anthropic' && !base ? '/v1' : base);
}

function normalizePool(entries) {
  const ids = new Set();
  return (Array.isArray(entries) ? entries : []).flatMap(entry => {
    const id = clean(entry?.id), api_key = clean(entry?.api_key), label = clean(entry?.label);
    const base_url = clean(entry?.base_url), model_name = clean(entry?.model_name);
    const api_protocol = canonicalProtocol(clean(entry?.api_protocol));
    if (!id || ids.has(id) || !api_key || /\s/u.test(api_key) || (api_protocol && !protocols.includes(api_protocol))) return [];
    if (base_url) {
      try { providerBase(base_url, api_protocol); } catch { return []; }
    }
    ids.add(id);
    const limit = entry.max_concurrency;
    return [{ id, api_key, enabled: entry.enabled === true,
      ...(label && { label }), ...(base_url && { base_url }), ...(api_protocol && { api_protocol }),
      ...(model_name && { model_name }), max_concurrency: Number.isInteger(limit)
        ? Math.max(1, Math.min(16, limit)) : 4 }];
  });
}

function effectiveNodes(config) {
  const primary = { api_key: config.api_key, max_concurrency: 4 };
  const nodes = new Map();
  for (const entry of [primary, ...normalizePool(config.api_key_pool).filter(node => node.enabled)]) {
    const apiKey = clean(entry.api_key);
    const protocol = canonicalProtocol(entry.api_protocol || config.api_protocol) || protocols[0];
    if (!apiKey || !protocols.includes(protocol)) continue;
    let baseUrl;
    try { baseUrl = providerBase(entry.base_url || config.base_url, protocol); } catch { continue; }
    const id = createHash('sha256').update(JSON.stringify([baseUrl, apiKey, protocol,
      entry.model_name || clean(config.model_name)])).digest('hex');
    if (!nodes.has(id)) nodes.set(id, { id, baseUrl: entry.base_url || config.base_url, apiKey, protocol,
      modelName: entry.model_name, maxConcurrency: entry.max_concurrency });
  }
  return nodes;
}

function hasModelKey(config) {
  return !!config?.api_key || (config?.api_key_pool_enabled === true && effectiveNodes(config).size > 1);
}

function createApiKeyPool({ now = Date.now } = {}) {
  const changes = new EventEmitter().setMaxListeners(0);
  let fingerprint, nodes = new Map(), enabled = false, order = 0;
  function sync(config) {
    enabled = config.api_key_pool_enabled === true;
    const next = enabled || nodes.size ? effectiveNodes(config) : new Map();
    const key = JSON.stringify([enabled, [...next.values()].map(node => [node.id, node.modelName, node.maxConcurrency])]);
    if (key === fingerprint) return;
    fingerprint = key;
    nodes = new Map([...next].map(([id, node]) => [id, {
      node, state: nodes.get(id)?.state ?? { inFlight: 0, cooldownUntil: 0, consecutiveFails: 0,
        streamDrops: 0, lastUsedAt: 0, order: 0 },
    }]));
    changes.emit('change');
  }
  function acquire({ excludeIds = new Set() } = {}) {
    if (!enabled || nodes.size <= 1) return null;
    const excluded = new Set(excludeIds);
    const eligible = [...nodes.values()].filter(({ node }) => !excluded.has(node.id));
    const time = now();
    const healthy = eligible.filter(({ state }) => state.cooldownUntil <= time);
    const candidates = (healthy.length ? healthy : eligible).filter(({ node, state }) => state.inFlight < node.maxConcurrency);
    candidates.sort(({ state: a }, { state: b }) => (healthy.length ? 0 : a.cooldownUntil - b.cooldownUntil)
      || a.inFlight - b.inFlight || a.lastUsedAt - b.lastUsedAt || a.order - b.order);
    const selected = candidates[0];
    if (!selected) return null;
    const { node, state } = selected;
    state.inFlight++;
    state.lastUsedAt = time;
    state.order = ++order;
    let released = false;
    return { node, release() {
      if (released) return;
      released = true;
      state.inFlight--;
      changes.emit('change');
    } };
  }
  async function waitForNode({ excludeIds, signal }) {
    while (enabled && nodes.size > 1 && [...nodes.keys()].some(id => !excludeIds.has(id))) {
      signal.throwIfAborted();
      const lease = acquire({ excludeIds });
      if (lease) return lease;
      // A release or configuration update can free capacity. A cooling node can also become eligible while we wait.
      const next = Math.min(...[...nodes.values()].filter(({node,state}) => !excludeIds.has(node.id) &&
        state.inFlight < node.maxConcurrency && state.cooldownUntil > now()).map(({state}) => state.cooldownUntil));
      const timer = Number.isFinite(next) ? setTimeout(() => changes.emit('change'), Math.max(1, next - now())) : undefined;
      try { await once(changes, 'change', { signal }); } finally { clearTimeout(timer); }
    }
    return null;
  }
  function reportResult(nodeId, { ok, status, streamDropped }) {
    const state = nodes.get(nodeId)?.state;
    if (!state) return;
    let delay = 0;
    if (ok) Object.assign(state, { consecutiveFails: 0, streamDrops: 0, cooldownUntil: 0 });
    else if (streamDropped) {
      if (++state.streamDrops >= 2) delay = 30_000;
    } else {
      state.streamDrops = 0;
      const backoff = start => Math.min(300_000, start * 2 ** state.consecutiveFails++);
      if (status === 429) delay = backoff(30_000);
      else if ([401, 402, 403].includes(status)) { state.consecutiveFails++; delay = 600_000; }
      else if (!status || (status >= 500 && status < 600)) delay = backoff(15_000);
    }
    if (delay) state.cooldownUntil = Math.max(state.cooldownUntil, now() + delay);
    changes.emit('change');
  }
  return { sync, acquire, waitForNode, reportResult, get totalNodes() { return enabled ? nodes.size : 0; } };
}

const apiKeyPool = createApiKeyPool();
const storedConfigs = new WeakSet();
function syncStoredConfig(config) {
  storedConfigs.add(config);
  apiKeyPool.sync(config);
  return config;
}
function syncRuntimeConfig(config, route) {
  // Jobs can keep their original config across turns. An older job must not undo a settings change.
  if (!storedConfigs.has(config)) apiKeyPool.sync({ ...config, ...route });
}

module.exports = { apiKeyPool, createApiKeyPool, normalizePool, providerBase, canonicalProtocol, protocols,
  hasModelKey, syncStoredConfig, syncRuntimeConfig };
