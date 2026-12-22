const fs = require('node:fs/promises');
const path = require('node:path');
const { runtimeOptions, withCodexRuntime, waitForWarmup, createReviewClient } = require('./runtimeManager.cjs');
const { hasModelKey } = require('./apiKeyPool.cjs');
const reviewIdleMessage = '审核连续 5 分钟未收到执行事件，已暂停并保留已有结论。可点击「继续审核」续接原线程。';

const sdkIdleTimeout = 300_000;

function createCodexSteerer() {
  const queue = [];
  let notify;
  let accepting = true;
  let closed = false;
  return {
    steer(message) {
      if (typeof message !== 'string' || !message.trim() || message.length > 2000) {
        throw new Error('补充指令须为 1–2000 字的非空文本。');
      }
      if (!accepting) return false;
      queue.push(message.trim());
      notify?.();
      return true;
    },
    listen(callback) {
      if (closed) return () => {};
      accepting = true;
      notify = callback;
      return () => { if (notify === callback) notify = undefined; };
    },
    get pending() { return queue.length > 0; },
    take() { return queue.splice(0).join('\n\n'); },
    pause() { accepting = false; },
    close() { closed = true; accepting = false; queue.length = 0; notify = undefined; },
  };
}

async function streamReviewTurn(thread, prompt, signal, onEvent, idleMs = sdkIdleTimeout, idleMessage = reviewIdleMessage) {
  const controller = new AbortController();
  const turnSignal = AbortSignal.any([signal, controller.signal]);
  const idleError = new Error(idleMessage);
  idleError.code = 'REVIEW_SDK_IDLE';
  let timer;
  const resetIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(idleError), idleMs);
  };
  turnSignal.throwIfAborted();
  resetIdle();
  try {
    const { events } = await thread.runStreamed(prompt, { signal: turnSignal });
    for await (const event of events) {
      turnSignal.throwIfAborted();
      resetIdle();
      await onEvent(event);
    }
    turnSignal.throwIfAborted();
  } catch (error) {
    turnSignal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function resolveResources(resources) {
  return resources || process.env.KUNLUN_DEV_RESOURCES || (__dirname.includes('app.asar') && process.resourcesPath)
    || path.resolve(__dirname, '../../../resources');
}

async function runCodexTurn({ workspace, runtimeDir, config, prompt, threadId, threadOptions, resources,
  signal = new AbortController().signal, idleTimeoutMs = sdkIdleTimeout, idleMessage, onThreadStarted,
  onEvent = () => {}, configureRuntime, steerer, steerContext }, dependencies = {}) {
  signal.throwIfAborted();
  if (!config?.base_url || !hasModelKey(config) || !config.model_name) throw new Error('请在设置中配置主模型。');
  const options = (dependencies.runtimeOptions || runtimeOptions)(resolveResources(resources), runtimeDir, config);
  try { await fs.access(options.codexPathOverride); }
  catch { throw new Error('缺少随应用发布的智能引擎运行时。'); }
  await fs.mkdir(options.env.CODEX_HOME, { recursive: true });
  await configureRuntime?.(options);
  await waitForWarmup(runtimeDir, signal, onEvent, options.codexPathOverride);
  const result = await withCodexRuntime(options, config, signal, async clientOptions => {
    const client = await (dependencies.createReviewClient || createReviewClient)(clientOptions);
    signal.throwIfAborted();
    const settings = { model: config.model_name, sandboxMode: 'workspace-write', skipGitRepoCheck: true,
      approvalPolicy: 'never', networkAccessEnabled: false, webSearchMode: 'disabled', ...threadOptions,
      workingDirectory: workspace };
    let nextPrompt = prompt;
    const interrupted = new Error('当前模型轮次已转向');
    for (;;) {
      signal.throwIfAborted();
      const thread = threadId ? client.resumeThread(threadId, settings) : client.startThread(settings);
      const child = new AbortController();
      const turnSignal = steerer ? AbortSignal.any([signal, child.signal]) : signal;
      let text = '';
      let completed = false;
      let resumable = Boolean(threadId);
      const redirect = () => { if (resumable && !completed) child.abort(interrupted); };
      const unlisten = steerer?.listen(redirect);
      try {
        await (dependencies.streamReviewTurn || streamReviewTurn)(thread, nextPrompt, turnSignal, async event => {
          turnSignal.throwIfAborted();
          if (event.type === 'thread.started' && event.thread_id) {
            threadId = event.thread_id;
            await onThreadStarted?.(threadId);
            resumable = true;
          }
          if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = event.item.text;
          if (event.type === 'turn.completed') completed = true;
          await onEvent(event);
          if (event.type === 'turn.failed' || (event.type === 'error' && !/^Reconnecting\b/iu.test(String(event.message ?? '')))) {
            throw new Error(event.error?.message || event.message || '智能引擎执行失败。');
          }
          if (steerer?.pending) redirect();
          turnSignal.throwIfAborted();
        }, idleTimeoutMs, idleMessage);
      } catch (error) {
        signal.throwIfAborted();
        if (error !== interrupted) throw error;
      } finally {
        unlisten?.();
      }
      signal.throwIfAborted();
      if (!steerer?.pending || !threadId) {
        steerer?.pause();
        return { text, threadId, completed };
      }
      const message = steerer.take();
      await onEvent({ type: 'codex.steered', message });
      nextPrompt = [
        '继续当前任务。按顺序处理以下用户补充指令，保留已完成成果并遵守原交付约定。',
        message, steerContext,
      ].filter(Boolean).join('\n\n');
    }
  }, dependencies.startCodexProtocolProxy);
  signal.throwIfAborted();
  return result;
}

module.exports = { createCodexSteerer, runCodexTurn, resolveResources, streamReviewTurn };

