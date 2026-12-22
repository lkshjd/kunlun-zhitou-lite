const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getGeneratedImagesDir } = require('../../utils/paths.cjs');
const { DEFAULT_IMAGE_SIZE, ZHIPU_IMAGE_LIMITS, normalizeImageSize, resolveImageRequestSize,
  isImageSizeLimitError, isZhipuImageService } = require('../imageSize.cjs');
const imagePattern = new RegExp(require('./modelPatterns.json').image, 'iu');

function imageExtensionFromMime(mimeType) {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized.includes('jpeg') || normalized.includes('jpg')) return 'jpg';
  if (normalized.includes('webp')) return 'webp';
  if (normalized.includes('gif')) return 'gif';
  if (normalized.includes('bmp')) return 'bmp';
  return 'png';
}

function getImageModelAvailability(config) {
  const imageConfig = config.image_model || {};
  if (imageConfig.status !== 'available') {
    return { available: false, status: imageConfig.status || 'untested', message: '生图模型未测试可用' };
  }

  if (!imageConfig.api_key) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型 API Key' };
  }

  if (!imageConfig.model_name) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型名称' };
  }

  if (!String(imageConfig.base_url || '').trim()) {
    return { available: false, status: 'unavailable', message: '请先填写生图模型 Base URL' };
  }

  return { available: true, status: 'available', message: '生图模型可用' };
}

function normalizeImagePrompt(request) {
  const prompt = String(request.prompt || '').trim();
  if (!prompt) {
    throw new Error('生图提示词为空');
  }

  const styleHint = request.style === 'realistic_photo'
    ? '画面采用专业实景照片风格，真实、克制、适合投标技术方案插图。'
    : '画面采用工程项目图示风格，结构清晰、专业克制、适合投标技术方案插图。';
  return `${prompt}\n\n${styleHint}\n避免出现品牌标识、水印、夸张营销元素和无关文字。`;
}

function saveGeneratedImage(app, image) {
  const imagesDir = getGeneratedImagesDir(app);
  fs.mkdirSync(imagesDir, { recursive: true });
  const extension = imageExtensionFromMime(image.mime_type);
  const fileName = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}.${extension}`;
  const filePath = path.join(imagesDir, fileName);
  fs.writeFileSync(filePath, image.buffer);
  return {
    asset_url: `yibiao-asset://generated-images/${encodeURIComponent(fileName)}`,
    file_path: filePath,
    mime_type: image.mime_type,
  };
}

function imageEndpoint(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('生图地址无效');
  }
  return url.href.replace(/\/+$/u, '');
}

async function requestImage(profile, prompt, signal, size) {
  if (!profile?.api_key?.trim() || !profile?.model_name?.trim() || !profile?.base_url?.trim()) {
    throw new Error('请填写生图地址、模型名称和 API Key');
  }
  const base = imageEndpoint(profile.base_url);
  const model = profile.model_name.trim();
  const google = profile.provider === 'google-ai-studio';
  if (!google && !['jinlong', 'volcengine', 'custom'].includes(profile.provider)) throw new Error('当前服务商不支持生图');
  if (isZhipuImageService(base, '') && /^glm-/iu.test(model) && !imagePattern.test(model)) throw new Error('请选择支持生图的智谱模型');
  const endpoint = google ? base + '/models/' + encodeURIComponent(model) + ':generateContent' : base + '/images/generations';
  const headers = { 'Content-Type': 'application/json', ...(google ? { 'x-goog-api-key': profile.api_key.trim() }
    : { Authorization: 'Bearer ' + profile.api_key.trim() }) };
  const body = google ? { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }
    : { model, prompt, size: resolveImageRequestSize({ size, baseUrl: base, modelName: model, fallback: DEFAULT_IMAGE_SIZE }), response_format: 'url' };
  const send = async () => {
    const response = await fetch(endpoint, { method: 'POST', headers, signal, redirect: 'error', body: JSON.stringify(body) });
    return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
  };
  let response = await send();
  if (!google && !response.ok) {
    const detail = String(response.data?.error?.message ?? response.data?.message ?? '');
    const adjusted = isImageSizeLimitError(detail) ? normalizeImageSize(body.size, ZHIPU_IMAGE_LIMITS) : body.size;
    const withoutFormat = /response[_ ]format/i.test(detail);
    if (adjusted !== body.size || withoutFormat) {
      body.size = adjusted;
      if (withoutFormat) delete body.response_format;
      response = await send();
    }
  }
  signal.throwIfAborted();
  if (!response.ok) throw new Error('生图服务请求失败（HTTP ' + response.status + '）');
  let data, url, mime;
  if (google) {
    const part = response.data?.candidates?.flatMap(row => row.content?.parts ?? [])
      .map(row => row.inlineData || row.inline_data).find(row => row?.data);
    data = part?.data;
    mime = part?.mimeType || part?.mime_type;
  } else {
    const item = response.data?.data?.[0];
    data = item?.b64_json;
    url = item?.url;
  }
  if (!data && !url) throw new Error('生图模型未返回图片');
  return { data, url, mime: mime || 'image/png' };
}

async function testImageModel(config) {
  const { data, url, mime } = await requestImage(config?.image_model,
    'a simple blue dot on a white background', AbortSignal.timeout(120_000));
  return { success: true, message: '生图测试通过', image_url: url || '', image_data: data || '', mime_type: mime };
}

async function generateImageWithConfig(app, config, request) {
  const availability = getImageModelAvailability(config);
  if (!availability.available) throw new Error(availability.message);
  const timeout = AbortSignal.timeout(120_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const result = await requestImage(config.image_model, normalizeImagePrompt(request), signal, request.size);
  let buffer, mime = result.mime;
  if (result.data) buffer = Buffer.from(result.data, 'base64');
  else {
    const url = new URL(result.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('图片地址无效');
    const response = await fetch(url.href, { signal });
    if (!response.ok) throw new Error('图片下载失败');
    mime = response.headers.get('content-type')?.split(';', 1)[0] || mime;
    buffer = Buffer.from(await response.arrayBuffer());
  }
  signal.throwIfAborted();
  if (!buffer.length || !/^image\/(?:png|jpeg|webp)$/iu.test(mime)) throw new Error('模型未返回有效图片');
  return { success: true, title: request.title || '', ...saveGeneratedImage(app, { buffer, mime_type: mime }) };
}

module.exports = { generateImageWithConfig, testImageModel };
