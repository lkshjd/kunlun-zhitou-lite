// 生图尺寸收敛工具
//
// 不同生图服务的尺寸限制差异很大，写死一个尺寸必然会踩到某家的硬性约束。
// 最典型的是智谱 CogView 系列（如 cogview-3-flash），官方硬性要求：
//   「size 的长宽均需满足 512px-2880px 之间，且为 16 整数倍，并保证最大像素数不超过 2^21px」
// 软件原先在测试与正式生图时都写死 2048x2048（= 4,194,304 像素，是 2^21 的两倍），
// 在智谱上必然报错。这里统一做两件事：
//   1) 按目标服务的限制把尺寸收敛到合法值（如 2048x2048 → 1440x1440）；
//   2) 接口返回尺寸类错误时，给上层提供"自动纠正后重试"的判断依据。
//
// 纯函数模块，无外部依赖，可被 aiService / visionService 共用。

// 智谱生图（CogView / GLM 图像生成）的限制，与官方报错文案逐条对应
const ZHIPU_IMAGE_LIMITS = {
  min: 512,
  max: 2880,
  step: 16,
  maxPixels: 2 ** 21, // 2,097,152
  defaultSize: '1024x1024',
};

// 其他服务沿用软件原有默认尺寸，保持行为不变
const DEFAULT_IMAGE_SIZE = '2048x2048';

const IMAGE_SIZE_PATTERN = /^\s*(\d{2,5})\s*[xX*×]\s*(\d{2,5})\s*$/;

// 智谱域名与模型名特征：命中即按智谱限制收敛尺寸
const ZHIPU_HOST_PATTERN = /(?:^|\.)bigmodel\.cn$/i;
const ZHIPU_MODEL_PATTERN = /^(?:cogview|glm[\w.-]*image|glm-4v)/i;

function parseImageSize(size) {
  const matched = IMAGE_SIZE_PATTERN.exec(String(size == null ? '' : size));
  if (!matched) return null;
  const width = Number(matched[1]);
  const height = Number(matched[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}

function formatImageSize(width, height) {
  return `${width}x${height}`;
}

// 把单边收敛到 [min, max] 且为 step 的整数倍；floor 模式用于"必须缩小"的场景
function normalizeSide(value, limits, mode) {
  const clamped = Math.min(limits.max, Math.max(limits.min, value));
  const snapped = mode === 'floor'
    ? Math.floor(clamped / limits.step) * limits.step
    : Math.round(clamped / limits.step) * limits.step;
  return Math.min(limits.max, Math.max(limits.min, snapped));
}

// 把任意尺寸收敛到 limits 允许的范围内；无法解析时用 limits.defaultSize
function normalizeImageSize(size, limits) {
  const bounds = {
    min: limits?.min ?? ZHIPU_IMAGE_LIMITS.min,
    max: limits?.max ?? ZHIPU_IMAGE_LIMITS.max,
    step: limits?.step ?? ZHIPU_IMAGE_LIMITS.step,
    maxPixels: limits?.maxPixels ?? ZHIPU_IMAGE_LIMITS.maxPixels,
    defaultSize: limits?.defaultSize || ZHIPU_IMAGE_LIMITS.defaultSize,
  };
  const parsed = parseImageSize(size) || parseImageSize(bounds.defaultSize);
  let width = normalizeSide(parsed.width, bounds);
  let height = normalizeSide(parsed.height, bounds);

  // 总像素超限：先等比缩小，再逐级下探兜底（保证长宽仍是 step 的整数倍）
  if (width * height > bounds.maxPixels) {
    const scale = Math.sqrt(bounds.maxPixels / (width * height));
    width = normalizeSide(Math.floor(width * scale), bounds, 'floor');
    height = normalizeSide(Math.floor(height * scale), bounds, 'floor');
    let guard = 0;
    while (width * height > bounds.maxPixels && guard < 1000) {
      if (width >= height && width - bounds.step >= bounds.min) {
        width -= bounds.step;
      } else if (height - bounds.step >= bounds.min) {
        height -= bounds.step;
      } else {
        break;
      }
      guard += 1;
    }
  }

  return formatImageSize(width, height);
}

// 判断目标服务是否为智谱生图（域名或模型名任一命中即可）
function isZhipuImageService(baseUrl, modelName) {
  const host = String(baseUrl || '').trim();
  if (host) {
    try {
      const parsed = new URL(host);
      if (ZHIPU_HOST_PATTERN.test(parsed.hostname)) return true;
    } catch {
      // 非法 URL 时退化为子串判断
      if (/bigmodel\.cn/i.test(host)) return true;
    }
  }
  return ZHIPU_MODEL_PATTERN.test(String(modelName || '').trim());
}

// 计算最终要发给接口的 size
// - 智谱：先取调用方给定尺寸，解析失败则用智谱默认尺寸，再统一收敛
// - 其他服务：沿用调用方尺寸（解析失败时回落 fallback），与改造前一致
function resolveImageRequestSize(options = {}) {
  const { size, baseUrl, modelName, fallback = DEFAULT_IMAGE_SIZE } = options;
  if (isZhipuImageService(baseUrl, modelName)) {
    return normalizeImageSize(size || ZHIPU_IMAGE_LIMITS.defaultSize, ZHIPU_IMAGE_LIMITS);
  }
  const parsed = parseImageSize(size);
  return parsed ? formatImageSize(parsed.width, parsed.height) : fallback;
}

// 接口返回的错误是否属于"尺寸不合规"
// 命中后调用方可自动纠正尺寸重试一次，而不是把原始限制文案抛给用户
const IMAGE_SIZE_LIMIT_ERROR_PATTERN = new RegExp([
  '512\\s*px?\\s*[-~至]\\s*2880',
  '2880\\s*px?',
  '16\\s*(?:的)?\\s*整数倍',
  '2\\s*\\^\\s*21',
  '长宽',
  'size.{0,30}(?:invalid|not\\s+support|must|exceed|too\\s+large)',
  '(?:invalid|unsupported).{0,20}size',
].join('|'), 'i');

function isImageSizeLimitError(detail) {
  const message = String(detail || '');
  if (!message) return false;
  return IMAGE_SIZE_LIMIT_ERROR_PATTERN.test(message);
}

module.exports = {
  ZHIPU_IMAGE_LIMITS,
  DEFAULT_IMAGE_SIZE,
  parseImageSize,
  formatImageSize,
  normalizeImageSize,
  isZhipuImageService,
  resolveImageRequestSize,
  isImageSizeLimitError,
};
