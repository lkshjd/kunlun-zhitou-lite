const { canonicalProtocol, providerBase } = require('../codex/codexProtocolProxy.cjs');
const trimBaseUrl = value => String(value ?? '').trim().replace(/\/+$/u, '');

async function listModels(config) {
  const failure = (message = '获取模型列表失败，请检查服务地址和 API Key') => ({ success: false, message, models: [] });
  const signal = AbortSignal.timeout(15000);
  try {
    const apiKey = config.api_key?.trim();
    const baseUrl = trimBaseUrl(config.base_url);
    if (!apiKey) return failure('请先填写 API Key');
    if (!baseUrl) return failure('请先填写 Base URL');

    const url = new URL(baseUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return failure('请检查 Base URL');
    }
    const protocol = canonicalProtocol(config.api_protocol);
    const anthropic = protocol === 'anthropic';
    const google = protocol && protocol !== 'openai-responses-compat' ? protocol === 'gemini_native'
      : config.provider === 'google-ai-studio' || url.hostname === 'generativelanguage.googleapis.com';
    const headers = google ? { 'x-goog-api-key': apiKey } : anthropic
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : { Authorization: 'Bearer ' + apiKey };
    url.pathname = anthropic ? new URL(providerBase(baseUrl, protocol)).pathname.replace(/\/+$/u, '') + '/models'
      : `${trimBaseUrl(url.pathname)}/models`;
    const models = new Set();
    const tokens = new Set();
    while (true) {
      const response = await fetch(url.href, {
        method: 'GET', headers, signal, redirect: 'error',
      });
      if (!response.ok) return failure();
      const data = await response.json();
      const items = Array.isArray(data) ? data : data?.data ?? data?.models;
      if (!Array.isArray(items)) return failure();
      for (const item of items) {
        const value = typeof item === 'string' ? item : item?.id ?? item?.name;
        if (typeof value !== 'string') continue;
        const id = google || Array.isArray(data.models) ? value.trim().replace(/^models\//, '').trim() : value.trim();
        if (id) models.add(id);
      }
      const token = data.nextPageToken;
      if (!google || !token) {
        if (!anthropic || data.has_more !== true) break;
        const cursor = data.last_id;
        if (typeof cursor !== 'string' || !cursor || tokens.has(cursor)) return failure();
        tokens.add(cursor);
        url.searchParams.set('after_id', cursor);
        continue;
      }
      if (typeof token !== 'string' || tokens.has(token)) return failure();
      tokens.add(token);
      url.searchParams.set('pageToken', token);
    }
    if (!models.size) return failure('服务未返回可用模型，可手动填写模型名称。');
    return { success: true, message: '模型列表已更新', models: [...models].sort() };
  } catch {
    return signal.aborted ? failure('获取模型列表超时（15 秒），请稍后重试。') : failure();
  }
}

module.exports = { listModels };
