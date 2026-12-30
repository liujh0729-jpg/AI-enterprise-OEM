import {
  CONTENT_CHANNEL_PRESETS,
  CONTENT_CHANNEL_PRESET_BASE_URLS,
  CONTENT_CHANNEL_PROVIDERS,
  CONTENT_MEDIA_TYPES,
  type ContentChannelPreset,
  type ContentMediaType,
} from '@enterprise/contracts';
import { text as readText } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { assertOutboundUrlSync } from '../http/outbound-guard';

/** AIPDD 网关：与 RPA / 潜客挖掘共用同一通道，Key 是「API Key 管理」里的 sk- Key。 */
export function aipddBaseUrl() {
  return (
    String(process.env.GEO_LLM_BASE_URL || '').trim() ||
    'https://api.aipdd.work/v1'
  ).replace(/\/+$/, '');
}

/** 渠道预设默认地址（留空由调用方兜底为自定义）。 */
export function presetBaseUrl(preset: string) {
  return isPreset(preset) ? CONTENT_CHANNEL_PRESET_BASE_URLS[preset] : '';
}

export function isPreset(value: string): value is ContentChannelPreset {
  return (CONTENT_CHANNEL_PRESETS as readonly string[]).includes(value);
}

/** Claude 走 Anthropic 原生协议（/messages + x-api-key），其余预设一律 OpenAI 兼容。 */
export function presetProtocol(preset: string) {
  return preset === 'anthropic' ? ('anthropic' as const) : ('openai' as const);
}

/** 火山引擎方舟（ArK）OpenAI 兼容入口：语音、豆包文本/视觉都从这里调。 */
export function volcengineDefaultBaseUrl() {
  return (
    String(process.env.VOLCENGINE_BASE_URL || '').trim() ||
    'https://ark.cn-beijing.volces.com/api/v3'
  ).replace(/\/+$/, '');
}

/** 火山 AI MediaKit：站点根，不是 OpenAI 兼容前缀。 */
export function mediakitDefaultBaseUrl() {
  return (
    String(process.env.MEDIAKIT_BASE_URL || '').trim() ||
    'https://mediakit.cn-beijing.volces.com/api/v1'
  ).replace(/\/+$/, '');
}

export function assertMediaType(value: unknown): ContentMediaType {
  const text = readText(value).trim();
  if (!(CONTENT_MEDIA_TYPES as readonly string[]).includes(text)) {
    throw new BusinessException(ErrorCode.BAD_REQUEST, '模型类型不被支持');
  }
  return text as ContentMediaType;
}

export function assertProvider(value: unknown) {
  const text = readText(value).trim();
  if (!(CONTENT_CHANNEL_PROVIDERS as readonly string[]).includes(text)) {
    throw new BusinessException(ErrorCode.BAD_REQUEST, '渠道类型不被支持');
  }
  return text as (typeof CONTENT_CHANNEL_PROVIDERS)[number];
}

export function assertPreset(value: unknown) {
  const text = readText(value).trim();
  if (!text) return '';
  if (!(CONTENT_CHANNEL_PRESETS as readonly string[]).includes(text)) {
    throw new BusinessException(ErrorCode.BAD_REQUEST, '渠道预设不被支持');
  }
  return text;
}

export function assertBaseUrl(value: unknown, provider: string) {
  const text = readText(value).trim().replace(/\/+$/, '');
  if (!text) {
    throw new BusinessException(ErrorCode.BAD_REQUEST, '请填写渠道地址');
  }
  // 渠道地址会把渠道 Key 一起发出去：只收 https 公网地址（开发环境仅回环可用 http），
  // 并拒绝内嵌账号密码，避免 Key 被送到明文或内网地址。
  assertOutboundUrlSync(text, '渠道地址');
  if (provider === 'aipdd') return aipddBaseUrl();
  return text;
}

/**
 * 上游没给 aipdd.kind 时按模型名兜底：AIPDD 的 /models 只回 id/object/created/owned_by，
 * 不补这一层会让所有模型都落进 other，模型设置的下拉就全空。
 * 认不出的名字按文本模型处理——清单里绝大多数是对话模型。
 */
function kindFromName(name: string): ContentMediaType {
  const id = name.toLowerCase();
  if (id.includes('embedding') || /(^|[-_/])embed($|[-_/])/.test(id))
    return 'embedding';
  if (/(whisper|asr|transcri|paraformer|sensevoice)/.test(id)) return 'asr';
  if (/(^|[-_/])(tts|speech|voice|audio)($|[-_/])|indextts|cosyvoice/.test(id))
    return 'audio';
  if (/(music|suno|udio)/.test(id)) return 'music';
  // 3D 生成模型（Hy3D / Hunyuan3D / Tripo / Meshy 等）在视频、图片之前归类：
  // 模型名常同时带 image / 3d 字样，单独用 "3d" 又太宽泛，只认明确的 3D 模型族。
  if (
    /(hy3d|hunyuan3d|tripo|meshy|trellis|rodin|sf3d|stable-fast-3d|image-to-3d|image2-3d)/.test(
      id,
    )
  )
    return 'threeD';
  if (
    /(seedance|sora|veo|video|kling|hailuo|runway|pika|wan2|hunyuan-video|minimax-h3|happywan)/.test(
      id,
    )
  )
    return 'video';
  if (
    /(image|seedream|seededit|dall-e|flux|sdxl|stable-diffusion|midjourney|kolors|wanx|imagen|gpt-image|nano-banana|ap-nano)/.test(
      id,
    )
  )
    return 'image';
  return 'text';
}

/**
 * 上游 /v1/models 每条的 aipdd 元数据归一：kind 决定它能进哪个槽位，
 * modalities.input 含 image 才算视觉模型；没有元数据时按名字兜底。
 */
export function classifyModel(entry: Record<string, unknown>) {
  const meta = (entry.aipdd || {}) as Record<string, unknown>;
  const modalities = (meta.modalities || {}) as Record<string, unknown>;
  const inputs = Array.isArray(modalities.input) ? modalities.input : [];
  const kind = readText(meta.kind).trim().toLowerCase();
  const name = readText(entry.id).trim();
  // 嵌入模型是「向量嵌入」槽位的候选：它不生成内容，但同样要指定默认模型
  // 3D 模型的上游 kind 可能是 threeD / threed / 3d，统一归一成契约里的 threeD。
  const mapped =
    kind === 'threed' ||
    kind === '3d' ||
    kind === 'text-to-3d' ||
    kind === 'image-to-3d'
      ? 'threeD'
      : kind === 'llm' || kind === 'decision'
        ? 'text'
        : kind;
  const resolved = (CONTENT_MEDIA_TYPES as readonly string[]).includes(mapped)
    ? (mapped as ContentMediaType)
    : kindFromName(name);
  const vision =
    inputs.includes('image') || /(vision|vl|multimodal|omni)/i.test(name);
  const endpoints = Array.isArray(meta.endpoint)
    ? meta.endpoint.map((item) => readText(item))
    : meta.endpoint
      ? [readText(meta.endpoint)]
      : [];
  const capabilities = modelCapabilities(meta);
  return {
    id: name,
    kind: resolved,
    vision,
    endpoints,
    ...(capabilities ? { capabilities } : {}),
  };
}

/**
 * `aipdd.capabilities.media_metadata` 里的可调档位；没有声明就不带这一项。
 * 输入图片数上限兼容网关的两种声明位置：`media_metadata.maxInputImages`
 * 与上游目录的 `capabilities.imageCapabilities.maxInputImages`。
 */
function modelCapabilities(meta: Record<string, unknown>) {
  const capabilities = (meta.capabilities || {}) as Record<string, unknown>;
  const media = (capabilities.media_metadata || {}) as Record<string, unknown>;
  const image = (capabilities.imageCapabilities ||
    meta.imageCapabilities ||
    {}) as Record<string, unknown>;
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.map((item) => readText(item).trim()).filter(Boolean)
      : [];
  const sizes = strings(media.supportedSizes);
  const qualities = strings(media.supportedQualities);
  const aspectRatios = strings(media.supportedAspectRatios);
  const resolutions = strings(media.supportedResolutions);
  const durationOf = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const minDuration = durationOf(media.minDurationSeconds);
  const maxDuration = durationOf(media.maxDurationSeconds);
  const maxInputImages = inputImagesOf(
    media.maxInputImages,
    image.maxInputImages,
    meta.maxInputImages,
  );
  const hasDuration = minDuration !== undefined || maxDuration !== undefined;
  if (
    !sizes.length &&
    !qualities.length &&
    !aspectRatios.length &&
    !resolutions.length &&
    !hasDuration &&
    maxInputImages === undefined
  ) {
    return null;
  }
  return {
    sizes,
    qualities,
    aspectRatios,
    resolutions,
    ...(minDuration !== undefined ? { minDurationSeconds: minDuration } : {}),
    ...(maxDuration !== undefined ? { maxDurationSeconds: maxDuration } : {}),
    ...(maxInputImages !== undefined ? { maxInputImages } : {}),
  };
}

/** 第一个非负整数候选；非数字或负数视为未声明。 */
function inputImagesOf(...candidates: unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (
      typeof candidate === 'number' &&
      Number.isFinite(candidate) &&
      candidate >= 0
    ) {
      return Math.floor(candidate);
    }
  }
  return undefined;
}

export function shortUpstreamMessage(status: number, body: string) {
  const text = String(body || '')
    .replace(/\s+/g, ' ')
    .trim();
  const detail = text.length > 160 ? `${text.slice(0, 160)}…` : text;
  return `上游返回 HTTP ${status}${detail ? `：${detail}` : ''}`;
}
