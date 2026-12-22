const { execFile } = require('node:child_process');
const { addAbortListener } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { promisify } = require('node:util');
const { startCodexProtocolProxy, canonicalProtocol, modelLimits } = require('./codexProtocolProxy.cjs');
const { apiKeyPool, syncRuntimeConfig } = require('./apiKeyPool.cjs');

const warming = new Map();
const warmingBinaries = new Map();
const exec = promisify(execFile);

function runtimeEnvironment(resources, directory) {
  const python = path.join(resources, 'ocr-v6', 'runtime-win-x64', 'python.exe');
  const packages = path.join(resources, 'review-harness', 'site-packages');
  const codexPathOverride = process.env.KUNLUN_REVIEW_CODEX_BIN || path.join(resources, 'review-codex', 'bin', 'codex.exe');
  const keep = /^(?:path|pathext|systemroot|systemdrive|windir|comspec|temp|tmp|home|userprofile|homedrive|homepath|username|userdomain|appdata|localappdata|programdata|programfiles(?:\(x86\))?|commonprogramfiles(?:\(x86\))?|lang|lc_all)$/iu;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.test(key)));
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'PATH';
  const codexBin = path.dirname(codexPathOverride);
  env[pathKey] = [path.dirname(python), path.join(codexBin, '..', 'codex-path'), codexBin, env[pathKey]]
    .filter(Boolean).join(path.delimiter);
  env.CODEX_HOME = path.join(directory, 'runtime');
  env.KUNLUN_PDF_PACKAGES = packages;
  env.PYTHONUTF8 = '1';
  env.PYTHONDONTWRITEBYTECODE = '1';
  return { env, python, codexPathOverride };
}

function codexProtocol(config) {
  const protocol = canonicalProtocol(config.api_protocol) || 'openai-responses-compat';
  if (protocol === 'gemini_native') throw new Error('当前引擎不支持 Gemini 原生协议，请改用兼容接口。');
  return protocol;
}

function resolveMaxConcurrency(config) {
  const value = Number(config?.max_concurrency);
  if (!Number.isInteger(value)) return 4;
  return Math.min(6, Math.max(1, value));
}

function runtimeOptions(resources, directory, config) {
  const baseUrl = new URL(config.base_url);
  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password || baseUrl.hash || baseUrl.search) {
    throw new Error('模型服务基础地址无效。');
  }
  const base = baseUrl.toString().replace(/\/+$/u, '');
  const { env, codexPathOverride } = runtimeEnvironment(resources, directory);
  const { model_context_window, model_auto_compact_token_limit } = modelLimits(config.model_name);
  const maxConcurrency = resolveMaxConcurrency(config);
  const multiAgent = maxConcurrency > 1
    ? { features: { multi_agent_v2: true }, agents: { max_threads: maxConcurrency - 1, max_depth: 1 } }
    : { features: { multi_agent_v2: false } };
  return { baseUrl: base, codexPathOverride, env,
    config: { model_provider: 'kunlun_review',
      model_reasoning_effort: 'medium',
      model_context_window, model_auto_compact_token_limit,
      ...multiAgent,
      model_providers: { kunlun_review: { name: 'Kunlun Review',
        env_key: 'KUNLUN_REVIEW_MODEL_KEY', wire_api: 'responses', supports_websockets: false } },
      shell_environment_policy: { exclude: ['*API*KEY*', '*TOKEN*', 'KUNLUN_REVIEW_MODEL_KEY'] },
      analytics: { enabled: false },
      ...(process.platform === 'win32' ? { windows: { sandbox: 'unelevated' } } : {}),
    },
  };
}

async function withCodexRuntime(options, config, signal, run, startProxy = startCodexProtocolProxy) {
  signal.throwIfAborted();
  const baseUrl = options.baseUrl ?? config.base_url;
  const protocol = codexProtocol(config);
  syncRuntimeConfig(config, { base_url: baseUrl, api_protocol: protocol });
  const proxy = await startProxy({ baseUrl, apiKey: config.api_key, protocol, signal, pool: apiKeyPool });
  try {
    signal.throwIfAborted();
    const modelProviders = options.config?.model_providers;
    return await run({ ...options, baseUrl: proxy.baseUrl, apiKey: proxy.apiKey,
      env: { ...options.env, KUNLUN_REVIEW_MODEL_KEY: proxy.apiKey },
      config: { ...options.config, model_providers: { ...modelProviders,
        kunlun_review: { ...modelProviders?.kunlun_review, base_url: proxy.baseUrl } } },
    });
  } finally {
    await proxy.close();
  }
}

function warmReviewRuntime(app) {
  if (process.platform !== 'win32') return Promise.resolve();
  const directory = path.join(app.getPath('userData'), 'review-codex-v1');
  if (warming.has(directory)) return warming.get(directory);
  const run = (async () => {
    const started = performance.now();
    const { env, codexPathOverride } = runtimeEnvironment(process.resourcesPath, directory);
    const cwd = path.join(directory, 'warmup');
    const record = async (status, error) => {
      const result = { status, elapsed_ms: Math.round(performance.now() - started), error };
      await fs.writeFile(path.join(directory, 'warmup.json'), JSON.stringify(result) + '\n');
      return result;
    };
    await Promise.all([fs.mkdir(cwd, { recursive: true }), fs.mkdir(env.CODEX_HOME, { recursive: true })]);
    await record('running');
    try {
      const { stdout } = await exec(codexPathOverride, [
        '-c', 'windows.sandbox="unelevated"', '-c', 'sandbox_mode="workspace-write"',
        'sandbox', path.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'cmd.exe'),
        '/d', '/c', 'echo KUNLUN_CODEX_READY',
      ], { env, cwd, windowsHide: true, timeout: 300_000 });
      if (!stdout.includes('KUNLUN_CODEX_READY')) throw new Error('智能引擎沙箱预热未返回确认。');
      return await record('ready');
    } catch (error) {
      return record('failed', (error.stderr || error.message).trim().slice(-350));
    }
  })();
  warming.set(directory, run);
  warmingBinaries.set(runtimeEnvironment(process.resourcesPath, directory).codexPathOverride, run);
  return run;
}

async function waitForWarmup(directory, signal, record, codexPath) {
  if (process.platform === 'win32') {
    const pending = warming.get(directory) || warmingBinaries.get(codexPath);
    if (pending) {
      let abortListener;
      const stopped = new Promise((_, reject) => {
        abortListener = addAbortListener(signal, () => reject(signal.reason));
      });
      try {
        const warm = await Promise.race([stopped, pending.catch(error => ({ status: 'failed', error: error.message }))]);
        await record({ type: 'review.warmup', ...warm });
      } finally {
        abortListener[Symbol.dispose]();
      }
    }
  }
}

async function createReviewClient(options) {
  const { Codex } = await import('../review-codex-sdk.mjs');
  return new Codex(options);
}

module.exports = { exec, runtimeEnvironment, runtimeOptions, withCodexRuntime,
  warmReviewRuntime, waitForWarmup, createReviewClient };
