const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { once } = require('node:events');
const { startCodexProtocolProxy, modelLimits } = require('../electron/services/codex/codexProtocolProxy.cjs');
const { runtimeOptions } = require('../electron/services/codex/runtimeManager.cjs');
const { listModels } = require('../electron/services/ai/listModels.cjs');

async function mock(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}/v1`;
}

async function json(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}

test('Anthropic model listing uses the configured /v1 once and authenticates with x-api-key', async t => {
  const seen = [];
  const baseUrl = await mock(t, (req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'claude' }], has_more: false }));
  });
  const result = await listModels({ base_url: baseUrl + '///', api_key: 'mock-upstream', api_protocol: 'anthropic' });
  assert.equal(result.success, true);
  assert.deepEqual(result.models, ['claude']);
  assert.equal(seen[0].url, '/v1/models');
  assert.equal(seen[0].headers['x-api-key'], 'mock-upstream');
  assert.equal(seen[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(seen[0].headers.authorization, undefined);
});

test('Codex runtime injects case-insensitive context limits for DeepSeek, GPT 5.5+, and fallback models', () => {
  const cases = [
    ['DeepSeek-V4', [1_000_000, 800_000]],
    ['gPt-5.5-preview', [1_050_000, 840_000]],
    ['relay_GPT-5.9', [1_050_000, 840_000]],
    ['gpt-6.1-codex', [1_050_000, 840_000]],
    ['Claude-Sonnet', [1_000_000, 800_000]],
    ['Qwen3', [1_000_000, 800_000]],
    ['GPT-5.4', [1_000_000, 800_000]],
  ];
  for (const [model_name, expected] of cases) {
    const runtime = runtimeOptions('resources', 'workspace', { model_name, base_url: 'https://models.invalid/v1' });
    assert.deepEqual([runtime.config.model_context_window, runtime.config.model_auto_compact_token_limit], expected, model_name);
    assert.equal(runtime.config.model_reasoning_effort, 'medium', model_name);
    assert.deepEqual(runtime.config.features, { multi_agent_v2: true });
  }
  assert.equal(modelLimits('DeepSeek-V4').maxOutputTokens, 384_000);
  assert.equal(modelLimits('GPT-5.5').maxOutputTokens, 128_000);
  assert.equal(modelLimits('Claude-4').maxOutputTokens, 128_000);
});

test('translated Codex streams use each model family output cap when max_output_tokens is absent', async t => {
  for (const { model, protocol, expected } of [
    { model: 'DeepSeek-V4', protocol: 'anthropic', expected: 384_000 },
    { model: 'gPt-5.5-preview', protocol: 'openai-chat', expected: 128_000 },
    { model: 'Claude-Sonnet', protocol: 'anthropic', expected: 128_000 },
  ]) {
    let requestBody;
    const baseUrl = await mock(t, async (req, res) => {
      requestBody = await json(req);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (protocol === 'anthropic') anthropicTurn(res, null, '', '');
      else chatTurn(res, null, '', '');
    });
    const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: 'mock-upstream', protocol });
    t.after(proxy.close);
    const response = await request(proxy, { model, input: [{ type: 'message', role: 'user', content: 'hello' }], stream: true });
    assert.equal(response.status, 200);
    const events = (await response.text()).split('\n').filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6)));
    assert.equal(events.at(-1)?.type, 'response.completed');
    assert.equal(requestBody.max_tokens, expected, model);
    await proxy.close();
  }
});

for (const protocol of ['openai-responses-compat', 'openai-chat', 'anthropic']) {
  test('Codex image fallback preserves small images and caches old large images: ' + protocol, async t => {
    const threshold = 500 * 1024;
    const data = buffer => 'data:image/png;base64,' + buffer.toString('base64');
    const small = data(Buffer.alloc(threshold, 1));
    const large = data(Buffer.alloc(threshold + 1, 2));
    const unchanged = data(Buffer.alloc(threshold + 2, 3));
    const jpeg = Buffer.from([255, 216, 255, 217]);
    const jpg = 'data:image/jpeg;base64,' + jpeg.toString('base64');
    const seen = [];
    const baseUrl = await mock(t, async (req, res) => {
      seen.push(await json(req));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (protocol === 'anthropic') anthropicTurn(res, null, '', 'ok');
      else if (protocol === 'openai-chat') chatTurn(res, null, '', 'ok');
      else res.end('event: response.completed\n\n');
    });
    const inputs = [];
    const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: 'mock-upstream', protocol,
      compressImage: original => {
        inputs.push([original.length, original[0]]);
        return original[0] === 2 ? jpeg : original;
      } });
    t.after(proxy.close);
    const part = image_url => ({ type: 'input_image', image_url });
    const body = { model: 'test', stream: true, input: [
      { type: 'message', role: 'user', content: [part(small), part(large), part(unchanged)] },
      { type: 'function_call', name: 'lookup', call_id: 'call_1', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: [part(large)] },
    ] };
    for (let i = 0; i < 2; i++) {
      const response = await request(proxy, body);
      assert.equal(response.status, 200);
      const stream = await response.text();
      assert.ok(stream.includes('response.completed'), stream);
    }
    assert.deepEqual(inputs, [[threshold + 1, 2], [threshold + 2, 3]]);
    assert.deepEqual(seen[0], seen[1]);
    if (protocol === 'openai-responses-compat') {
      assert.deepEqual(seen[0].input[0].content, [part(small), part(jpg), part(unchanged)]);
      assert.deepEqual(seen[0].input[2].output, [part(jpg)]);
    } else {
      const wire = JSON.stringify(seen[0]);
      const encoded = image => protocol === 'anthropic' ? image.split(',')[1] : image;
      assert.ok(wire.includes(encoded(small)));
      assert.ok(wire.includes(encoded(unchanged)));
      assert.ok(!wire.includes(encoded(large)));
      assert.equal(wire.split(encoded(jpg)).length - 1, 2);
    }
  });
}

function request(proxy, body) {
  return fetch(proxy.baseUrl + '/responses', { method: 'POST',
    headers: { Authorization: `Bearer ${proxy.apiKey}` }, body: JSON.stringify(body) });
}

for (const protocol of ['openai-responses', 'openai-responses-compat']) {
  test(`Codex bridge: ${protocol} strips include only as prescribed and streams unchanged`, async t => {
    const seen = [];
    const stream = 'event: response.created\r\ndata: {"type":"response.created"}\r\n\r\n';
    const baseUrl = await mock(t, async (req, res) => {
      const body = await json(req);
      seen.push({ url: req.url, headers: req.headers, body });
      if (body.include) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'include is not supported in Responses compatibility mode' } }));
      } else {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(stream.slice(0, 15));
        res.end(stream.slice(15));
      }
    });
    const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: 'mock-upstream', protocol });
    t.after(proxy.close);
    const response = await request(proxy, { input: '测试', stream: true, include: ['reasoning.encrypted_content'],
      tools: [{ type: 'function', name: 'lookup', parameters: {} }] });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), stream);
    assert.equal(seen.length, protocol === 'openai-responses' ? 2 : 1);
    assert.equal(seen.at(-1).url, '/v1/responses');
    assert.equal(seen.at(-1).headers.authorization, 'Bearer mock-upstream');
    assert.equal(Object.hasOwn(seen.at(-1).body, 'include'), false);
    assert.equal(seen.at(-1).body.tools[0].name, 'lookup');
    await proxy.close();
    await assert.rejects(() => request(proxy, {}));
  });
}

test('Codex bridge authenticates its client, preserves non-retryable HTTP errors, and closes on abort', async t => {
  const session = new AbortController();
  let calls = 0;
  let upstreamClosed;
  const closed = new Promise(resolve => { upstreamClosed = resolve; });
  const baseUrl = await mock(t, async (req, res) => {
    calls++;
    const body = await json(req);
    if (body.input === 'hang') {
      res.once('close', upstreamClosed);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: response.created\ndata: {}\n\n');
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"该模型不存在"}}');
    }
  });
  const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: 'upstream', protocol: 'openai-responses',
    signal: session.signal });
  t.after(proxy.close);
  const denied = await request({ ...proxy, apiKey: 'incorrect' }, {});
  assert.equal(denied.status, 401);
  assert.equal(calls, 0);
  const bad = await request(proxy, { include: ['custom'] });
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /该模型不存在/u);
  assert.equal(calls, 1);
  const pending = await request(proxy, { input: 'hang', stream: true });
  session.abort();
  await proxy.close();
  await closed;
  await assert.rejects(() => pending.text());
  await assert.rejects(() => request(proxy, {}));
});

const png = 'data:image/png;base64,iVBORw0KGgo=';
const toolDefs = [
  { type: 'function', name: 'lookup', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } },
  { type: 'custom', name: 'apply_patch', description: 'Patch text' },
];

for (const protocol of ['openai-chat', 'anthropic']) {
  test('reasoning is forwarded before the upstream turn finishes: ' + protocol, { timeout: 5000 }, async t => {
    const gate = Promise.withResolvers();
    const baseUrl = await mock(t, async (req, res) => {
      await json(req);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = payload => res.write('data: ' + JSON.stringify(payload) + '\n\n');
      const chat = (delta, finish_reason = null) => emit({ id: 'chat-think', model: 'test',
        object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] });
      if (protocol === 'openai-chat') {
        chat({ role: 'assistant', reasoning_content: '正在核对' });
        await gate.promise;
        chat({ reasoning_content: '资格限制' });
        chat({ content: '已核对' });
        chat({}, 'stop');
        res.end('data: [DONE]\n\n');
      } else {
        emit({ type: 'message_start', message: { id: 'msg_think', type: 'message', role: 'assistant',
          model: 'test', usage: { input_tokens: 8, output_tokens: 0 }, content: [], stop_reason: null, stop_sequence: null } });
        emit({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
        emit({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '正在核对' } });
        await gate.promise;
        emit({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '资格限制' } });
        emit({ type: 'content_block_stop', index: 0 });
        emit({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } });
        emit({ type: 'message_stop' });
        res.end();
      }
    });
    t.after(gate.resolve);
    const proxy = await startCodexProtocolProxy({ baseUrl, apiKey: 'fixture', protocol, signal: t.signal });
    t.after(proxy.close);
    const response = await request(proxy, { model: 'test', input: '核验', stream: true, max_output_tokens: 1024 });
    const events = [];
    let pending = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const event = JSON.parse(line.slice(6));
        events.push(event);
        if (event.type === 'response.reasoning_summary_text.delta') gate.resolve();
      }
    }
    const added = events.find(event => event.type === 'response.output_item.added' && event.item.type === 'reasoning');
    assert.match(added.item.id, /^rs_/);
    assert.equal(added.item.status, 'in_progress');
    const deltas = events.filter(event => event.type === 'response.reasoning_summary_text.delta');
    assert.deepEqual(deltas.map(event => [event.item_id, event.output_index, event.summary_index, event.delta]),
      [[added.item.id, 0, 0, '正在核对'], [added.item.id, 0, 0, '资格限制']]);
    const summary = events.find(event => event.type === 'response.reasoning_summary_text.done');
    assert.equal(summary.text, '正在核对资格限制');
    const done = events.find(event => event.type === 'response.output_item.done' && event.item.id === added.item.id);
    assert.ok(events.indexOf(summary) < events.indexOf(done));
    assert.deepEqual(done.item.summary, [{ type: 'summary_text', text: summary.text }]);
    assert.equal(events.at(-1).type, 'response.completed');
  });
}

function chatTurn(res, tool, id, args) {
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
    id: 'chatcmpl-test', model: 'test', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
  }) + '\n\n');
  send({ role: 'assistant', ...(tool ? {} : { content: '核验完成' }) });
  if (tool) {
    send({ tool_calls: [{ index: 0, id, type: 'function', function: { name: tool, arguments: args.slice(0, 6) } }] });
    send({ tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] });
  }
  send({}, tool ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
}

function anthropicTurn(res, tool, id, args) {
  const emit = (type, data = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  emit('message_start', { message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'test',
    usage: { input_tokens: 12, output_tokens: 0 }, content: [], stop_reason: null, stop_sequence: null } });
  emit('content_block_start', { index: 0, content_block: tool
    ? { type: 'tool_use', id, name: tool, input: {} } : { type: 'text', text: '' } });
  if (tool) {
    for (const partial_json of [args.slice(0, 6), args.slice(6)]) {
      emit('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json } });
    }
  } else {
    emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '核验完成' } });
  }
  emit('content_block_stop', { index: 0 });
  emit('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } });
  emit('message_stop');
  res.end();
}

for (const protocol of ['openai-chat', 'anthropic']) {
  test('GPT-6 additional_tools survive translation and round-trip namespaces: ' + protocol, async t => {
    const anthropic = protocol === 'anthropic';
    const schema = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
    const fn = (name, description) => ({type: 'function', name, description, parameters: schema});
    const group = (name, ...tools) => ({type: 'namespace', name, tools});
    const top = [fn('clock__tick', 'global'), group('clock', {type:'custom', name:'tick', description:'clock tool'})];
    const input = [
      {type: 'message', role: 'user', content: '使用编标工具'},
      {type: 'additional_tools', tools: [group('functions', {type:'custom', name:'exec', description:'terminal'}, fn('wait', 'wait'))]},
      {type: 'additional_tools', tools: [group('nested', group('collaboration', fn('spawn_agent', 'delegation'))), fn('wait', 'wait')]},
    ];
    const expected = [
      ['exec', undefined, 'terminal', {input:'dir'}],
      ['wait', undefined, 'wait', {id:'shell-1'}],
      ['spawn_agent', 'collaboration', 'delegation', {id:'agent-1'}],
      ['tick', 'clock', 'clock tool', {input:'check'}],
    ];
    const seen = [];
    const baseUrl = await mock(t, async (req, res) => {
      const body = await json(req);
      const defs = (body.tools || []).map(item => anthropic ? item : item.function);
      const index = seen.length;
      seen.push({body, defs});
      const target = expected[index];
      const tool = defs.find(item => item.description === target?.[2]);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      (anthropic ? anthropicTurn : chatTurn)(res, tool?.name, 'call_ns_' + index, JSON.stringify(target?.[3] ?? {}));
    });
    const proxy = await startCodexProtocolProxy({baseUrl, apiKey: 'fixture', protocol});
    t.after(proxy.close);
    async function turn(tool_choice) {
      const response = await request(proxy, {model:'gpt-6.1-sol', tools:top, input, stream:true, tool_choice});
      const raw = await response.text();
      assert.equal(response.status, 200, raw);
      const events = raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
      assert.equal(events.at(-1)?.type, 'response.completed', raw);
      return events;
    }
    for (const [i, [name, namespace, , args]] of expected.entries()) {
      const events = await turn(i === 2 ? {type:'function', name, namespace} : undefined);
      const item = events.find(event => event.type === 'response.output_item.done')?.item;
      const added = events.find(event => event.type === 'response.output_item.added')?.item;
      assert.ok(item, JSON.stringify(events));
      assert.deepEqual([item.name, item.namespace, item.call_id], [name, namespace, 'call_ns_' + i]);
      assert.deepEqual([added.name, added.namespace], [name, namespace]);
      const custom = Object.hasOwn(args, 'input');
      assert.equal(item.type, custom ? 'custom_tool_call' : 'function_call');
      if (custom) {
        assert.equal(item.input, args.input);
        assert.equal(events.find(event => event.type === 'response.custom_tool_call_input.done')?.input, args.input);
      } else {
        assert.deepEqual(JSON.parse(item.arguments), args);
        assert.equal(events.find(event => event.type === 'response.function_call_arguments.done')?.arguments, item.arguments);
      }
      input.push(item, {type: item.type + '_output', call_id: item.call_id, output:'ok:' + name});
    }
    await turn();
    const defs = seen[0].defs;
    const terminal = defs.find(tool => tool.name === 'exec');
    assert.deepEqual((anthropic ? terminal.input_schema : terminal.parameters).required, ['input']);
    assert.equal(defs.find(tool => tool.description === 'wait').name, 'wait');
    assert.equal(defs.find(tool => tool.description === 'delegation').name, 'collaboration__spawn_agent');
    assert.equal(defs.find(tool => tool.description === 'global').name, 'clock__tick');
    const tick = defs.find(tool => tool.description === 'clock tool').name;
    assert.match(tick, /^[A-Za-z0-9_-]{1,64}$/u);
    assert.notEqual(tick, 'clock__tick');
    assert.equal(new Set(defs.map(tool => tool.name)).size, 5);
    assert.equal(defs.length, 5);
    assert.deepEqual(seen[2].body.tool_choice, anthropic ? {type:'tool', name:'collaboration__spawn_agent'}
      : {type:'function', function:{name:'collaboration__spawn_agent'}});
    const history = seen.at(-1).body.messages;
    const names = anthropic
      ? history.flatMap(message => message.content).filter(part => part.type === 'tool_use').map(part => part.name)
      : history.flatMap(message => message.tool_calls || []).map(part => part.function.name);
    assert.deepEqual(names, ['exec', 'wait', 'collaboration__spawn_agent', tick]);
    const resultIds = anthropic
      ? history.flatMap(message => message.content).filter(part => part.type === 'tool_result').map(part => part.tool_use_id)
      : history.filter(message => message.role === 'tool').map(message => message.tool_call_id);
    assert.deepEqual(resultIds, expected.map((_, i) => 'call_ns_' + i));
    assert.doesNotMatch(JSON.stringify(history), /additional_tools/u);
  });
}

for (const protocol of ['openai-chat', 'anthropic']) {
  test(`Codex bridge: ${protocol} passes images and resumes two external tool calls`, async t => {
    const isAnthropic = protocol === 'anthropic';
    const seen = [];
    const baseUrl = await mock(t, async (req, res) => {
      seen.push({ url: req.url, headers: req.headers, body: await json(req) });
      const turn = seen.length;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      (isAnthropic ? anthropicTurn : chatTurn)(res, toolDefs[turn - 1]?.name, `call_${turn}`,
        turn === 1 ? '{"key":"证件"}' : '{"input":"*** Begin Patch\\n*** End Patch"}');
    });
    const proxy = await startCodexProtocolProxy({ baseUrl: baseUrl + '/', apiKey: 'mock-upstream', protocol });
    t.after(proxy.close);
    const input = [{ type: 'message', role: 'user', content: [
      { type: 'input_text', text: '核验证据' }, { type: 'input_image', image_url: png },
    ] }];
    async function turn() {
      const response = await request(proxy, { model: 'test', input, tools: toolDefs,
        max_output_tokens: 1024, stream: true, instructions: '按原件核验' });
      assert.equal(response.status, 200);
      const raw = await response.text();
      const events = raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
      assert.equal(events.at(-1)?.type, 'response.completed', raw);
      return events;
    }
    const first = await turn();
    const call = first.find(e => e.type === 'response.output_item.done').item;
    assert.equal(call.type, 'function_call');
    assert.equal(call.call_id, 'call_1');
    assert.deepEqual(JSON.parse(call.arguments), { key: '证件' });
    assert.equal(first.filter(e => e.type === 'response.function_call_arguments.delta').map(e => e.delta).join(''), call.arguments);
    input.push(call, { type: 'reasoning', summary: [] }, { type: 'function_call_output', call_id: call.call_id, output: [
      { type: 'input_text', text: '已找到' }, { type: 'input_image', image_url: png },
    ] });
    const second = await turn();
    const custom = second.find(e => e.type === 'response.output_item.done').item;
    assert.equal(custom.type, 'custom_tool_call');
    assert.equal(custom.call_id, 'call_2');
    assert.equal(custom.input, '*** Begin Patch\n*** End Patch');
    input.push(custom, { type: 'custom_tool_call_output', call_id: custom.call_id, output: '已执行' });
    const third = await turn();
    assert.equal(third.find(e => e.type === 'response.output_text.delta').delta, '核验完成');
    assert.equal(seen.length, 3);
    assert.ok(seen.every(({ body }) => body.max_tokens === 1024));
    if (isAnthropic) {
      assert.equal(seen[0].headers['x-api-key'], 'mock-upstream');
      assert.equal(seen[0].url, '/v1/messages');
      assert.equal(seen[0].body.messages[0].content[1].source.data, png.split(',')[1]);
      const proof = seen[1].body.messages[2].content[0];
      assert.equal(proof.tool_use_id, 'call_1');
      assert.equal(proof.content[0].text, '已找到');
      assert.equal(proof.content[1].source.data, png.split(',')[1]);
      assert.equal(seen[2].body.messages.at(-1).content[0].tool_use_id, 'call_2');
    } else {
      assert.equal(seen[0].headers.authorization, 'Bearer mock-upstream');
      assert.equal(seen[0].url, '/v1/chat/completions');
      assert.equal(seen[0].body.messages.find(m => m.role === 'user').content[1].image_url.url, png);
      assert.ok(seen[1].body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_1' && m.content === '已找到'));
      assert.equal(seen[1].body.messages.at(-1).content[0].image_url.url, png);
      assert.equal(seen[2].body.messages.at(-1).tool_call_id, 'call_2');
    }
  });
}
