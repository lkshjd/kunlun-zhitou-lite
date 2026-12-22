const incrementalReason = '企业知识库由服务端维护，客户端不更新索引。';
const imageData = /^data:image\/(?:png|jpeg|webp|gif);base64,/iu;

function indexed(item, changes = {}) {
  return {
    doc_id: item.doc_id, doc_type: item.doc_type ?? item.category ?? null,
    subject: item.subject ?? null, brief: item.brief ?? '', page_count: item.page_count ?? null,
    expiry_date: item.expiry_date ?? null, doc_date: item.doc_date ?? null,
    sample_path: item.relative_path ?? '', file_name: item.file_name, relative_path: item.relative_path,
    ...changes,
  };
}

function positiveId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('材料编号须为正整数');
  return id;
}

function createRemoteKbClient({ baseUrl, apiKey, timeoutMs = 30000 }) {
  baseUrl = String(baseUrl ?? '').trim().replace(/\/+$/u, '');
  const headers = apiKey ? { Authorization: 'Bearer ' + apiKey } : {};
  const flags = { incrementalSupported: false, incrementalReason, activeMode: 'remote', baseUrl };

  async function request(endpoint, { query, body, signal, timeoutMs: deadline = timeoutMs, image } = {}) {
    signal?.throwIfAborted();
    let base;
    try {
      base = new URL(baseUrl);
      if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error();
    } catch { throw new Error('企业知识库地址无效，请检查 HTTP(S) 地址。'); }
    const url = new URL(baseUrl + '/api/v1/' + endpoint);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, value);
    }
    const timer = AbortSignal.timeout(deadline);
    const requestSignal = signal ? AbortSignal.any([timer, signal]) : timer;
    async function fetchKb(target, options) {
      return fetch(target, { ...options, signal: requestSignal, redirect: 'error' });
    }
    try {
      const response = await fetchKb(url, { method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const payload = await response.json().catch(() => null);
      requestSignal.throwIfAborted();
      if (!response.ok || payload?.ok !== true) {
        const detail = typeof payload?.error === 'string' && payload.error.trim();
        const code = typeof payload?.code === 'string' && /^[\w-]{1,64}$/u.test(payload.code) ? payload.code : null;
        const message = detail || (response.status === 401 ? '鉴权失败，请检查 API 密钥' : response.ok ? '接口响应格式无效' : 'HTTP ' + response.status);
        const error = new Error('企业知识库：' + message);
        if (code) error.code = code;
        throw error;
      }
      const { ok, ...result } = payload;
      if (image && !imageData.test(result.data ?? '')) {
        const relative = result.data || result.download_url || result.image_url || result.url;
        if (typeof relative !== 'string') throw new Error('企业知识库：未返回预览图片');
        const download = new URL(relative, baseUrl + '/');
        if (download.origin !== base.origin || download.username || download.password) throw new Error('企业知识库：预览地址不是同源地址');
        const file = await fetchKb(download, { headers });
        const mime = file.headers.get('content-type')?.split(';')[0];
        if (!file.ok || !/^image\/(?:png|jpeg|webp|gif)$/iu.test(mime ?? '')) throw new Error('企业知识库：预览图片下载失败');
        result.data = 'data:' + mime + ';base64,' + Buffer.from(await file.arrayBuffer()).toString('base64');
      }
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (timer.aborted) throw new Error('企业知识库请求超时，请检查网络连接。');
      if (error.message?.startsWith('企业知识库')) {
        // Never echo the configured credential in UI errors, even if returned by the server.
        if (apiKey) error.message = error.message.replaceAll(apiKey, '[已隐藏]');
        throw error;
      }
      throw new Error('无法连接企业知识库，请检查网络或服务地址。');
    }
  }

  const file = (id, action) => 'files/' + positiveId(id) + '/' + action;
  return {
    async health(options = {}) {
      try {
        const r = await request('health', options);
        return { ...flags, available: Boolean(r.available), sourceMounted: Boolean(r.source_mounted),
          indexRevision: r.index_revision || '', stats: r.stats || null };
      } catch (error) {
        options.signal?.throwIfAborted();
        return { ...flags, available: false, sourceMounted: false, message: error.message };
      }
    },
    async browseDir({ prefix = '', limit = 100 } = {}, { signal } = {}) {
      const r = await request('browse', { query: { prefix, limit }, signal });
      return { ...r, files: r.files.map(item => ({ ...item, ...indexed(item),
        kind: item.kind ?? (item.file_kind === 'image' ? 'image' : item.ext?.slice(1) || item.file_kind) })) };
    },
    async search({ keyword, type, after, minPages, maxPages, limit = 20 } = {}, { signal } = {}) {
      if (typeof keyword !== 'string' || !keyword.trim()) throw new Error('请输入检索关键词');
      const categories = type === '标书方案' ? ['标书方案', '技术资料'] : [type || null];
      const groups = await Promise.all(categories.map(category => request('search', { signal,
        body: { keyword: keyword.trim(), category, after: after ?? null, min_pages: minPages ?? null, max_pages: maxPages ?? null, limit } })));
      const seen = new Set();
      return groups.flatMap(r => r.items).filter(item => {
        if (seen.has(item.doc_id)) return false;
        seen.add(item.doc_id);
        return true;
      }).slice(0, limit).map(item => indexed(item, {
        doc_type: type === '标书方案' && (item.doc_type ?? item.category) === '技术资料' ? '标书方案' : item.doc_type ?? item.category ?? null,
        brief: item.snippet || '',
      }));
    },
    async info(id, { signal } = {}) {
      const r = await request(file(id, 'info'), { signal });
      return { ...r, ...indexed(r, { doc_type: r.doc_type === '技术资料' ? '标书方案' : r.doc_type ?? r.category ?? null }),
        copies: r.relative_path ? [{ path: r.relative_path }] : [], evidence: Array.isArray(r.evidence) ? r.evidence : [] };
    },
    async excerpt(id, keyword, _info, { signal } = {}) {
      const r = await request(file(id, 'excerpt'), { query: { keyword: keyword ?? '', max_chars: 12000 }, signal });
      return r.text || '';
    },
    async sheet(id, first, last, { signal } = {}) {
      return request(file(id, 'sheet'), { query: { first, last }, signal, image: true });
    },
    async batchSheet(items, { signal } = {}) {
      return request('files/batch-sheet', { body: { items }, signal, image: true });
    },
    async render(id, page, { signal } = {}) {
      return request(file(id, 'render'), { query: { page, mode: 'print' }, signal, image: true });
    },
    async virtualTree({ view, type, subject, offset = 0, limit = 30, expiryBefore, minPages } = {}, { signal } = {}) {
      const r = await request('virtual-tree', { query: { view, type, subject, offset, limit, expiry_before: expiryBefore, min_pages: minPages }, signal });
      const groups = r.groups;
      const total = type ? groups.find(group => group.name === type)?.count ?? 0 : groups.reduce((n, group) => n + group.count, 0);
      return { groups, total, items: r.items.map(item => indexed(item, { doc_type: item.category ?? item.doc_type ?? null,
        subject: (item.relative_path ?? '').split(/[\\/]/u).at(-1).replace(/\.[^.]+$/u, ''), brief: '' })) };
    },
  };
}

module.exports = { createRemoteKbClient };
