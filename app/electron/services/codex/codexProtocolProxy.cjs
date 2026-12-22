const http = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { StringDecoder } = require('node:string_decoder');
const { jsonSchema, streamText } = require('ai');
const { createAnthropic } = require('@ai-sdk/anthropic');
const { createOpenAICompatible } = require('@ai-sdk/openai-compatible');

const { canonicalProtocol, providerBase, protocols } = require('./apiKeyPool.cjs');
const IMAGE_FALLBACK_BYTES = 500 * 1024;
const IMAGE_CACHE_LIMIT = 64;

function nativeCompression(buffer) {
  const { nativeImage } = require('electron');
  if (!nativeImage) return null;
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const scale = 1600 / Math.max(width, height);
  const sized = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : image;
  return sized.toJPEG(82);
}

function prepareRequestImages(input, compressImage, cache) {
  function prepare(part) {
    if (part?.type !== 'input_image' || typeof part.image_url !== 'string') return;
    const prefix = /^data:image\/[\w.+-]+;base64,/iu.exec(part.image_url);
    if (!prefix) return;
    const data = part.image_url.slice(prefix[0].length);
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const bytes = Math.floor((data.length - padding) * 3 / 4);
    if (bytes <= IMAGE_FALLBACK_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return;
    const key = createHash('sha256').update(data).digest('hex');
    let url = cache.get(key);
    if (url !== undefined) cache.delete(key);
    else {
      url = null;
      try {
        const original = Buffer.from(data, 'base64');
        if (original.length > IMAGE_FALLBACK_BYTES) {
          const jpeg = compressImage(original);
          if (Buffer.isBuffer(jpeg) && jpeg.length > 0 && jpeg.length < original.length) {
            url = 'data:image/jpeg;base64,' + jpeg.toString('base64');
          }
        }
      } catch { /* Unsupported or unreadable image: forward the original. */ }
    }
    cache.set(key, url);
    if (cache.size > IMAGE_CACHE_LIMIT) cache.delete(cache.keys().next().value);
    if (url) part.image_url = url;
  }

  if (!Array.isArray(input)) return;
  for (const item of input) {
    prepare(item);
    for (const parts of [item?.content, item?.output]) {
      if (Array.isArray(parts)) parts.forEach(prepare);
    }
  }
}

function modelLimits(modelName) {
  const name = String(modelName ?? '').toLowerCase();
  if (name.includes('deepseek')) {
    return { model_context_window: 1_000_000, model_auto_compact_token_limit: 800_000, maxOutputTokens: 384_000 };
  }
  const gpt = /(?:^|[^a-z0-9])gpt[- ]?(\d+)(?:\.(\d+))?/u.exec(name);
  const major = Number(gpt?.[1] ?? 0);
  const minor = Number(gpt?.[2] ?? 0);
  if (gpt && (major >= 6 || (major === 5 && minor >= 5))) {
    return { model_context_window: 1_050_000, model_auto_compact_token_limit: 840_000, maxOutputTokens: 128_000 };
  }
  return { model_context_window: 1_000_000, model_auto_compact_token_limit: 800_000, maxOutputTokens: 128_000 };
}

function sdkModel({ baseUrl, apiKey, protocol, model, name = 'kunlun', fetch: request = fetch }) {
  const baseURL = providerBase(baseUrl, protocol);
  const safeFetch = (url, init) => request(url, { ...init, redirect: 'error' });
  return protocol === 'anthropic'
    ? createAnthropic({ baseURL, apiKey, fetch: safeFetch })(model)
    : createOpenAICompatible({ name, baseURL, apiKey, fetch: safeFetch })(model);
}

async function fetchResponses(baseUrl, apiKey, protocol, body, signal) {
  const endpoint = providerBase(baseUrl, protocol) + '/responses';
  const payload = { ...body };
  if (protocol === 'openai-responses-compat') delete payload.include;
  const request = () => fetch(endpoint, { method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload) });
  const response = await request();
  if (protocol !== 'openai-responses' || response.status !== 400 || !Object.hasOwn(payload, 'include')) return response;
  const detail = await response.text();
  if (!/include is not supported/iu.test(detail)) {
    return new Response(detail, { status: response.status, headers: response.headers });
  }
  delete payload.include;
  return request();
}

function contentParts(content) {
  return (typeof content === 'string' ? [{ type: 'input_text', text: content }] : content ?? []).flatMap(part => {
    if (part.type === 'input_image') return [{ type: 'image', image: new URL(part.image_url) }];
    if (['input_text', 'output_text', 'text'].includes(part.type)) return [{ type: 'text', text: part.text }];
    if (part.type === 'refusal') return [{ type: 'text', text: part.refusal }];
    return [];
  });
}

function resultImage(image) {
  const data = /^data:(image\/[\w.+-]+);base64,(.+)$/u.exec(image.href);
  return data ? { type: 'image-data', mediaType: data[1], data: data[2] }
    : { type: 'image-url', url: image.href };
}

const defaultNamespace = namespace => !namespace || namespace === 'functions';
const toolKey = (name, namespace) => JSON.stringify([defaultNamespace(namespace) ? '' : namespace, name]);
const safeToolName = /^[A-Za-z0-9_-]{1,64}$/u;

function collectTools(body) {
  const definitions = new Map();
  const input = Array.isArray(body.input) ? body.input : [];
  function visit(tools, namespace) {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      if (tool?.type === 'namespace') visit(tool.tools, typeof tool.name === 'string' ? tool.name : namespace);
      else if (typeof tool?.name === 'string' && tool.name && (tool.type === 'function' || tool.type === 'custom')) {
        const scope = typeof tool.namespace === 'string' ? tool.namespace : namespace;
        definitions.set(toolKey(tool.name, scope), { ...tool, namespace: defaultNamespace(scope) ? undefined : scope });
      }
    }
  }
  visit(body.tools);
  for (const item of input) if (item?.type === 'additional_tools') visit(item.tools);

  // Reserve valid global names first. Allocate aliases for historical calls too,
  // so a tool removed from the current definitions still has a legal upstream name.
  const identities = new Map(definitions);
  for (const item of input) {
    if (!['function_call', 'custom_tool_call'].includes(item?.type) || typeof item.name !== 'string') continue;
    const key = toolKey(item.name, item.namespace);
    if (!identities.has(key)) identities.set(key, { name: item.name, namespace: item.namespace });
  }
  const aliases = new Map();
  const used = new Set();
  for (const [key, { name, namespace }] of identities) {
    if (defaultNamespace(namespace) && safeToolName.test(name)) {
      aliases.set(key, name);
      used.add(name);
    }
  }
  for (const [key, { name, namespace }] of [...identities].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (aliases.has(key)) continue;
    const raw = defaultNamespace(namespace) ? name : namespace + '__' + name;
    let alias = raw;
    if (!safeToolName.test(raw) || used.has(raw)) {
      const prefix = raw.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 46);
      let attempt = 0;
      do {
        const suffix = createHash('sha256').update(key + ':' + attempt++).digest('hex').slice(0, 16);
        alias = prefix + '_' + suffix;
      } while (used.has(alias));
    }
    aliases.set(key, alias);
    used.add(alias);
  }
  const aliasFor = (name, namespace) => aliases.get(toolKey(name, namespace)) ?? name;
  const byAlias = new Map([...definitions].map(([key, definition]) => [aliases.get(key), definition]));
  return { byAlias, aliasFor };
}

function modelMessages(input, instructions, protocol, aliasFor = name => name) {
  const messages = [];
  const calls = new Map();
  const images = [];
  const append = (role, parts) => {
    if (!parts.length) return;
    const preceding = messages.at(-1);
    if (preceding?.role === role && role !== 'system') preceding.content.push(...parts);
    else messages.push({ role, content: role === 'system' ? parts.map(x => x.text).join('\n') : parts });
  };
  if (instructions) append('system', contentParts(instructions));
  const items = typeof input === 'string' ? [{ role: 'user', content: input }] : input ?? [];
  for (const item of items) {
    if (item.type === 'reasoning' || item.type === 'additional_tools') continue;
    const result = item.type === 'function_call_output' || item.type === 'custom_tool_call_output';
    if (!result && images.length) append('user', images.splice(0));
    if (result) {
      const toolName = calls.get(item.call_id);
      if (!toolName) throw new Error('工具结果未找到对应的调用。');
      const parts = contentParts(item.output);
      const pictures = parts.filter(part => part.type === 'image');
      const text = parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
      let output = { type: 'text', value: text || (pictures.length ? '截图见附件。' : '') };
      if (pictures.length && protocol === 'anthropic') {
        output = { type: 'content', value: parts.map(part => part.type === 'text'
          ? part : resultImage(part.image)) };
      } else if (pictures.length) images.push(...pictures);
      append('tool', [{ type: 'tool-result', toolCallId: item.call_id, toolName, output }]);
    } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      const toolName = aliasFor(item.name, item.namespace);
      calls.set(item.call_id, toolName);
      append('assistant', [{ type: 'tool-call', toolCallId: item.call_id, toolName,
        input: item.type === 'custom_tool_call' ? { input: item.input } : JSON.parse(item.arguments || '{}') }]);
    } else if (item.type === 'message' || (!item.type && item.role)) {
      append(item.role === 'developer' ? 'system' : item.role, contentParts(item.content));
    }
  }
  if (images.length) append('user', images);
  return messages;
}

const customSchema = { type: 'object', properties: { input: { type: 'string' } },
  required: ['input'], additionalProperties: false };

async function translatedStream(res, options, body, abortSignal, deferHeaders = false) {
  const { byAlias, aliasFor } = collectTools(body);
  const defs = [...byAlias];
  const customTools = new Set(defs.filter(([, tool]) => tool.type === 'custom').map(([alias]) => alias));
  const tools = Object.fromEntries(defs.map(([alias, tool]) => [alias, {
    description: tool.description,
    inputSchema: jsonSchema(tool.type === 'custom' ? customSchema : tool.parameters ?? { type: 'object' }),
  }]));
  const messages = modelMessages(body.input, body.instructions, options.protocol, aliasFor);
  const maxOutputTokens = body.max_output_tokens ?? modelLimits(body.model).maxOutputTokens;
  const explicitChoice = body.tool_choice && typeof body.tool_choice === 'object';
  const choice = explicitChoice ? aliasFor(body.tool_choice.name, body.tool_choice.namespace) : body.tool_choice;
  const toolChoice = !explicitChoice && ['auto', 'none', 'required'].includes(choice) ? choice
    : Object.hasOwn(tools, choice) ? { type: 'tool', toolName: choice } : undefined;
  const result = streamText({ model: sdkModel({ ...options, model: body.model }), messages, tools, toolChoice,
    allowSystemInMessages: true, abortSignal, maxRetries: 0, maxOutputTokens,
    onError: () => {} }); // Errors are handled below, without logging upstream payloads or credentials.

  const response = { id: `resp_${randomUUID()}`, object: 'response', model: body.model,
    created_at: Math.floor(Date.now() / 1000), status: 'in_progress', output: [], error: null, usage: null };
  const slots = new Map();
  const reasoningSlots = new Map();
  let sequence = 0;
  const send = async (type, fields) => {
    abortSignal.throwIfAborted();
    if (!res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...fields })}\n\n`)) {
      await once(res, 'drain', { signal: abortSignal });
    }
  };
  const add = async (key, item) => {
    const slot = { item, output_index: response.output.length };
    if (key !== null) slots.set(key, slot);
    response.output.push(item);
    await send('response.output_item.added', { output_index: slot.output_index, item });
    return slot;
  };
  const done = async ({ item, output_index }) => {
    item.status = 'completed';
    await send('response.output_item.done', { output_index, item });
  };
  const textSlot = async id => {
    if (slots.has(id)) return slots.get(id);
    const slot = await add(id, { type: 'message', id: `msg_${randomUUID()}`, role: 'assistant', status: 'in_progress', content: [] });
    const part = { type: 'output_text', text: '', annotations: [] };
    slot.item.content.push(part);
    await send('response.content_part.added', { output_index: slot.output_index, item_id: slot.item.id, content_index: 0, part });
    return slot;
  };
  const toolSlot = (id, alias) => {
    const definition = byAlias.get(alias);
    return slots.get(id) ?? add(id, {
      id: `fc_${randomUUID()}`, call_id: id, name: definition?.name ?? alias, status: 'in_progress',
      ...(definition?.namespace ? { namespace: definition.namespace } : {}),
      ...(customTools.has(alias) ? { type: 'custom_tool_call', input: '' } : { type: 'function_call', arguments: '' }),
    });
  };
  const reasoningAddress = slot => ({ item_id: slot.item.id, output_index: slot.output_index, summary_index: 0 });
  const reasoningSlot = async id => {
    if (reasoningSlots.has(id)) return reasoningSlots.get(id);
    const part = { type: 'summary_text', text: '' };
    const slot = await add(null, { type: 'reasoning', id: 'rs_' + randomUUID(), status: 'in_progress', summary: [part] });
    reasoningSlots.set(id, slot);
    await send('response.reasoning_summary_part.added', { ...reasoningAddress(slot), part });
    return slot;
  };
  const finishReasoning = async slot => {
    if (!slot || slot.item.status !== 'in_progress') return;
    const address = reasoningAddress(slot);
    const part = slot.item.summary[0];
    await send('response.reasoning_summary_text.done', { ...address, text: part.text });
    await send('response.reasoning_summary_part.done', { ...address, part });
    await done(slot);
  };

  async function open() {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    await send('response.created', { response });
  }
  if (!deferHeaders) await open();
  for await (const part of result.fullStream) {
    if (deferHeaders && !res.headersSent) {
      if (part.type === 'start') continue;
      if (part.type === 'error') throw part.error;
      abortSignal.throwIfAborted();
      await open();
    }
    if (part.type === 'reasoning-start') {
      await reasoningSlot(part.id);
    } else if (part.type === 'reasoning-delta') {
      const slot = await reasoningSlot(part.id);
      slot.item.summary[0].text += part.text;
      await send('response.reasoning_summary_text.delta', { ...reasoningAddress(slot), delta: part.text });
    } else if (part.type === 'reasoning-end') {
      await finishReasoning(reasoningSlots.get(part.id));
    } else if (part.type === 'text-delta' || part.type === 'text-end') {
      if (part.type === 'text-end' && !slots.has(part.id)) continue;
      const slot = await textSlot(part.id);
      const output = slot.item.content[0];
      const address = { item_id: slot.item.id, output_index: slot.output_index, content_index: 0 };
      if (part.type === 'text-delta') {
        output.text += part.text;
        await send('response.output_text.delta', { ...address, delta: part.text });
      } else {
        await send('response.output_text.done', { ...address, text: output.text });
        await send('response.content_part.done', { ...address, part: output });
        await done(slot);
      }
    } else if (part.type === 'tool-input-start') {
      await toolSlot(part.id, part.toolName);
    } else if (part.type === 'tool-input-delta') {
      const slot = slots.get(part.id);
      if (slot?.item.type === 'function_call') {
        slot.item.arguments += part.delta;
        await send('response.function_call_arguments.delta', {
          item_id: slot.item.id, output_index: slot.output_index, delta: part.delta });
      }
    } else if (part.type === 'tool-call') {
      if (part.invalid) throw new Error('上游返回了无效的工具参数。');
      const slot = await toolSlot(part.toolCallId, part.toolName);
      const address = { item_id: slot.item.id, output_index: slot.output_index };
      if (slot.item.type === 'custom_tool_call') {
        if (typeof part.input?.input !== 'string') throw new Error('上游未返回自定义工具的文本参数。');
        slot.item.input = part.input.input;
        await send('response.custom_tool_call_input.delta', { ...address, delta: slot.item.input });
        await send('response.custom_tool_call_input.done', { ...address, input: slot.item.input });
      } else {
        if (!slot.item.arguments) {
          slot.item.arguments = JSON.stringify(part.input);
          await send('response.function_call_arguments.delta', { ...address, delta: slot.item.arguments });
        }
        await send('response.function_call_arguments.done', { ...address, arguments: slot.item.arguments });
      }
      await done(slot);
    } else if (part.type === 'finish') {
      for (const slot of reasoningSlots.values()) await finishReasoning(slot);
      const input = part.totalUsage.inputTokens ?? 0;
      const output = part.totalUsage.outputTokens ?? 0;
      response.usage = { input_tokens: input, output_tokens: output, total_tokens: input + output,
        input_tokens_details: { cached_tokens: part.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0 },
        output_tokens_details: { reasoning_tokens: part.totalUsage.outputTokenDetails?.reasoningTokens ?? 0 } };
      response.status = part.finishReason === 'length' || part.finishReason === 'content-filter' ? 'incomplete' : 'completed';
      if (response.status === 'incomplete') response.incomplete_details = {
        reason: part.finishReason === 'length' ? 'max_output_tokens' : 'content_filter' };
      await send(`response.${response.status}`, { response });
      return res.end();
    } else if (part.type === 'error') throw part.error;
  }
  abortSignal.throwIfAborted();
  throw new Error('上游模型流未返回完成事件。');
}

const translated = protocol => protocol === 'openai-chat' || protocol === 'anthropic';
const retryable = status => [401, 402, 403, 429].includes(status) || (status >= 500 && status < 600);
const terminalTypes = new Set(['response.completed', 'response.incomplete', 'response.failed']);

function terminalLine(line) {
  if (line.startsWith('event:')) return terminalTypes.has(line.slice(6).trim());
  if (!line.startsWith('data:')) return false;
  const data = line.slice(5).trim();
  const type = /^\{\s*"type"\s*:\s*"([^"]+)"/u.exec(data)?.[1];
  if (type) return terminalTypes.has(type);
  try { return terminalTypes.has(JSON.parse(data)?.type); } catch { return false; }
}

async function relayResponses(upstream, res, signal, report) {
  const contentType = upstream.headers.get('content-type') ?? 'application/json';
  res.writeHead(upstream.status, { 'Content-Type': contentType });
  if (report && upstream.ok && /^text\/event-stream\b/i.test(contentType)) {
    const decoder = new StringDecoder('utf8');
    let line = '', terminal = false;
    function track(text) {
      const lines = (line + text).split(/\r\n|\n|\r(?!$)/u);
      line = lines.pop().slice(0, 65_536);
      terminal = lines.some(terminalLine);
    }
    try {
      for await (const chunk of upstream.body ?? []) {
        if (!terminal) track(decoder.write(chunk));
        if (!res.write(chunk)) await once(res, 'drain', { signal });
      }
    } finally {
      if (!signal.aborted) report({ ok: terminal, streamDropped: !terminal });
    }
    res.end();
  } else {
    report?.({ ok: upstream.ok, status: upstream.status });
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res, { signal });
    else res.end();
  }
}

async function pooledResponse(pool, first, res, body, signal, respond) {
  const excluded = new Set();
  const attempts = Math.max(1, Math.min(3, pool.totalNodes));
  let lease = first, lastStatus;
  for (let attempt = 0; lease && attempt < attempts; attempt++) {
    const { node, release } = lease;
    const report = result => pool.reportResult(node.id, result);
    const payload = node.modelName ? { ...body, model: node.modelName } : body;
    excluded.add(node.id);
    res.once('close', release);
    try {
      if (translated(node.protocol)) {
        let status, networkFailure = false;
        const request = async (url, init) => {
          try {
            const upstream = await fetch(url, init);
            status = upstream.status;
            return upstream;
          } catch (error) { networkFailure = true; throw error; }
        };
        try {
          await translatedStream(res, { ...node, fetch: request }, payload, signal, true);
          report({ ok: true });
          return;
        } catch (error) {
          signal.throwIfAborted();
          if (res.headersSent) {
            report({ streamDropped: true });
            throw error;
          }
          if (!networkFailure && (!status || status < 400)) throw error;
          lastStatus = status;
          report({ status });
          if (!networkFailure && !retryable(status)) break;
        }
      } else {
        let upstream;
        try { upstream = await fetchResponses(node.baseUrl, node.apiKey, node.protocol, payload, signal); }
        catch {
          signal.throwIfAborted();
          lastStatus = undefined;
          report({});
        }
        if (upstream) {
          if (!retryable(upstream.status) || attempt + 1 === attempts) return await relayResponses(upstream, res, signal, report);
          lastStatus = upstream.status;
          report({ status: lastStatus });
          await upstream.body?.cancel().catch(() => {});
        }
      }
    } finally {
      res.removeListener('close', release);
      release();
    }
    lease = attempt + 1 < attempts ? await pool.waitForNode({ excludeIds: excluded, signal }) : null;
  }
  return respond(lastStatus || 502, '上游模型请求失败，请检查模型设置与服务状态。');
}

async function startCodexProtocolProxy({ baseUrl, apiKey, protocol = 'openai-responses-compat', signal,
  compressImage = nativeCompression, pool }) {
  signal?.throwIfAborted();
  if (!protocols.includes(protocol)) throw new Error('未知模型接口协议。');
  baseUrl = providerBase(baseUrl, protocol);
  const token = randomUUID();
  const lifetime = new AbortController();
  const imageCache = new Map();
  const server = http.createServer(async (req, res) => {
    const respond = (status, message) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message } }));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return respond(401, '代理会话凭证无效。');
    if (req.method !== 'POST' || !['/v1/responses', '/responses'].includes(req.url)) return respond(404, '接口不存在。');
    const request = new AbortController();
    const abortSignal = AbortSignal.any([lifetime.signal, request.signal]);
    res.once('close', () => { if (!res.writableEnded) request.abort(); });
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let body;
      try { body = JSON.parse(Buffer.concat(chunks)); }
      catch { return respond(400, '请求不是有效 JSON。'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(400, '请求必须是一个 JSON 对象。');
      prepareRequestImages(body.input, compressImage, imageCache);
      if (pool?.totalNodes > 1) {
        const lease = await pool.waitForNode({ excludeIds: new Set(), signal: abortSignal });
        if (lease) return await pooledResponse(pool, lease, res, body, abortSignal, respond);
      }
      if (pool && !apiKey) return respond(502, '请在模型设置中配置主密钥或启用至少两个可用节点。');
      if (translated(protocol)) {
        return await translatedStream(res, { baseUrl, apiKey, protocol }, body, abortSignal);
      }
      const upstream = await fetchResponses(baseUrl, apiKey, protocol, body, abortSignal);
      await relayResponses(upstream, res, abortSignal);
    } catch {
      if (res.destroyed || abortSignal.aborted) return res.destroy();
      const message = '上游模型请求失败，请检查接口协议、服务地址、模型与 API 密钥。';
      if (!res.headersSent) return respond(502, message);
      res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', code: 'upstream_error', message })}\n\n`);
    }
  });
  let closing;
  const close = () => {
    if (closing) return closing;
    signal?.removeEventListener('abort', close);
    lifetime.abort();
    imageCache.clear();
    closing = new Promise(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    return closing;
  };
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: token, close };
}

module.exports = { startCodexProtocolProxy, fetchResponses, canonicalProtocol, providerBase, sdkModel, modelMessages, modelLimits };
