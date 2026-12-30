import type { PrismaService } from '../prisma/prisma.service';
import { toJsonInput, fromJson } from '../common/json-input';
import type {
  PlazaBillingUnit,
  PlazaComponent,
  PlazaTier,
} from './model-plaza.pricing';
import { categoryOf, type PlazaCategory } from './model-plaza.category';

/**
 * AIPDD 模型的静态初始清单。
 *
 * 计费规格完全取自上游 `GET /v1/models` 的 `aipdd.pricing`：
 * billing_unit 为 token / image / second / call；token 类价格是每百万 tokens，
 * 媒体类是每张 / 每秒 / 每次；tiers 是官方分档价，components 是附加组件
 * （如图像编辑的参考图超出量）。种子落库后即可上架售卖；
 * 管理员可在「平台管理后台 → 模型广场」调折扣或下架，后续再「从 baseURL 刷新」对齐上游。
 *
 * 只列本系统对外网关真正支持的端点；`/v1/responses` 与 `/v1/messages` 是网关适配层，
 * 目录只登记对应的 `/chat/completions` 端点，不单独列出。
 */
export type PlazaSeedModel = {
  modelKey: string;
  displayName: string;
  vendor: string;
  description: string;
  billingUnit: PlazaBillingUnit;
  /** 能力分类；缺省时按 endpoints 推断。 */
  category?: PlazaCategory;
  inputRmbPrice: number;
  outputRmbPrice: number;
  callRmbPrice: number;
  cacheReadRmbPrice?: number;
  cacheWriteRmbPrice?: number;
  minimumRmb?: number;
  tiers?: PlazaTier[];
  components?: PlazaComponent[];
  modalities: { input: string[]; output: string[] };
  endpoints: string[];
  tags: string[];
  sort: number;
  /** 上下文窗口（tokens）；0 / 缺省表示未声明。 */
  contextWindow?: number;
  /** 最大输出（tokens）；0 / 缺省表示未声明。 */
  maxOutputTokens?: number;
};

/** 图像分档：按 quality（1K/2K/4K/auto）与常见像素尺寸命中。 */
const IMAGE_TIERS = (
  auto: number,
  oneK: number,
  twoK: number,
  fourK: number,
): PlazaTier[] => [
  { match: { quality: '4K' }, unitRmb: fourK },
  { match: { quality: '2K' }, unitRmb: twoK },
  { match: { quality: '1K' }, unitRmb: oneK },
  { match: { quality: 'auto' }, unitRmb: auto },
  { match: { size: '4096x4096' }, unitRmb: fourK },
  { match: { size: '2048x2048' }, unitRmb: twoK },
  { match: { size: '1024x1024' }, unitRmb: oneK },
  { match: { size: '1024x1536' }, unitRmb: oneK },
  { match: { size: '1536x1024' }, unitRmb: oneK },
  { match: { size: 'auto' }, unitRmb: auto },
];

/** 视频分辨率分档（480p/768p/1080p/2K/4K）。 */
const VIDEO_TIERS = (
  p480: number,
  p768: number,
  p1080: number,
  p2k: number,
  p4k: number,
): PlazaTier[] => [
  { match: { video_resolution: '480p' }, unitRmb: p480 },
  { match: { video_resolution: '768p' }, unitRmb: p768 },
  { match: { video_resolution: '1080p' }, unitRmb: p1080 },
  { match: { video_resolution: '2k' }, unitRmb: p2k },
  { match: { video_resolution: '4k' }, unitRmb: p4k },
];

/**
 * AIPDD 最新模型清单（2026-12-30 按 AIPDD 官方文档 https://app.aipdd.work/docs/ 与
 * `GET https://api.aipdd.work/v1/models` 返回的 44 个模型同步）。
 *
 * 注意：AIPDD 当前 `/v1/models` 只返回 `{ id, object, created, owned_by }`，不再带 `aipdd.pricing` 等元数据；
 * 官方文档公开了部分媒体模型价格，其余模型仅在其登录后的模型目录公示。
 * 未公开价格的模型按官方文档数字或同系列上一代官方价预置，管理员可在
 * 「平台管理后台 → 模型广场」核对调整（折扣、上下架与已有价格不会被 reseed 覆盖）。
 */

export const AIPDD_SEED_MODELS: PlazaSeedModel[] = [
  {
    modelKey: 'deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash',
    vendor: 'DeepSeek',
    description:
      '轻量高速对话模型，适合大批量文本处理与日常问答；支持超长输出。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 3,
    outputRmbPrice: 9,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.1,
    cacheWriteRmbPrice: 3,
    contextWindow: 1000000,
    maxOutputTokens: 393216,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '高速', '推理'],
    sort: 100,
  },
  {
    modelKey: 'deepseek-v4.1-flash-p',
    displayName: 'DeepSeek V4.1 Flash（特价）',
    vendor: 'DeepSeek',
    description:
      'DeepSeek V4.1 Flash 的特价版本（-p），调用时使用完整模型 ID。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 3,
    outputRmbPrice: 9,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.1,
    cacheWriteRmbPrice: 3,
    contextWindow: 0,
    maxOutputTokens: 393216,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '特价'],
    sort: 99,
  },
  {
    modelKey: 'deepseek-v4.1-flash-u',
    displayName: 'DeepSeek V4.1 Flash（用户供给）',
    vendor: 'DeepSeek',
    description: 'DeepSeek V4.1 Flash 的用户供给版本（-u 结尾）。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 3,
    outputRmbPrice: 9,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.1,
    cacheWriteRmbPrice: 3,
    contextWindow: 0,
    maxOutputTokens: 393216,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '用户供给'],
    sort: 98,
  },
  {
    modelKey: 'deepseek-v4.1-flash-1214',
    displayName: 'DeepSeek V4.1 Flash 1214',
    vendor: 'DeepSeek',
    description: '1M 上下文、384K 最大输出的 DeepSeek V4.1 Flash 版本。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 3,
    outputRmbPrice: 9,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.1,
    cacheWriteRmbPrice: 3,
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '长上下文'],
    sort: 97,
  },
  {
    modelKey: 'deepseek-v4-pro',
    displayName: 'DeepSeek V4 Pro',
    vendor: 'DeepSeek',
    description: '深度推理与长文本理解，适合复杂任务与专业内容生成。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 9,
    outputRmbPrice: 27,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.3,
    cacheWriteRmbPrice: 9,
    contextWindow: 0,
    maxOutputTokens: 393216,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理'],
    sort: 96,
  },
  {
    modelKey: 'deepseek-v4-pro-u',
    displayName: 'DeepSeek V4 Pro（用户供给）',
    vendor: 'DeepSeek',
    description: 'DeepSeek V4 Pro 的用户供给版本（-u 结尾）。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 9,
    outputRmbPrice: 27,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.3,
    cacheWriteRmbPrice: 9,
    contextWindow: 0,
    maxOutputTokens: 393216,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理', '用户供给'],
    sort: 95,
  },
  {
    modelKey: 'glm-5.2-u',
    displayName: 'GLM-5.2（用户供给）',
    vendor: '智谱 AI',
    description: 'GLM-5.2 的用户供给版本（-u 结尾），适合长文本与代码任务。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '通用', '用户供给'],
    sort: 94,
  },
  {
    modelKey: 'glm-5.3',
    displayName: 'GLM-5.3',
    vendor: '智谱 AI',
    description: '通用大模型，中英文理解与指令遵循稳定，支持长程任务。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '通用'],
    sort: 93,
  },
  {
    modelKey: 'glm-5.3-u',
    displayName: 'GLM-5.3（用户供给）',
    vendor: '智谱 AI',
    description: 'GLM-5.3 的用户供给版本（-u 结尾）。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '通用', '用户供给'],
    sort: 92,
  },
  {
    modelKey: 'glm-5.3-flash',
    displayName: 'GLM-5.3 Flash',
    vendor: '智谱 AI',
    description: '支持图像输入的多模态轻量模型，性价比高。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 0.4,
    outputRmbPrice: 1.4,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0.115,
    cacheWriteRmbPrice: 0.4,
    contextWindow: 0,
    maxOutputTokens: 1000000,
    modalities: { input: ['text', 'image'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '视觉', '高速'],
    sort: 91,
  },
  {
    modelKey: 'glm-5.4',
    displayName: 'GLM-5.4',
    vendor: '智谱 AI',
    description: '智谱新一代通用大模型，复杂编码与长程推理能力更强。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理'],
    sort: 90,
  },
  {
    modelKey: 'glm-5.4-u',
    displayName: 'GLM-5.4（用户供给）',
    vendor: '智谱 AI',
    description: 'GLM-5.4 的用户供给版本（-u 结尾）。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理', '用户供给'],
    sort: 89,
  },
  {
    modelKey: 'kimi-k3',
    displayName: 'Kimi K3',
    vendor: '月之暗面',
    description: '月之暗面长文本对话模型，适合资料分析与长文档处理。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 1000000,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '长文本'],
    sort: 88,
  },
  {
    modelKey: 'kimi-k3-u',
    displayName: 'Kimi K3（用户供给）',
    vendor: '月之暗面',
    description: 'Kimi K3 的用户供给版本（-u 结尾）。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 8,
    outputRmbPrice: 28,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 1000000,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '长文本', '用户供给'],
    sort: 87,
  },
  {
    modelKey: 'kimi-k3.1-pro',
    displayName: 'Kimi K3.1 Pro',
    vendor: '月之暗面',
    description: 'Kimi K3.1 Pro，适合复杂推理与长上下文任务。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 12,
    outputRmbPrice: 36,
    callRmbPrice: 0,
    cacheReadRmbPrice: 2,
    cacheWriteRmbPrice: 8,
    contextWindow: 0,
    maxOutputTokens: 1000000,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理'],
    sort: 86,
  },
  {
    modelKey: 'qwen3.8-max-u',
    displayName: 'Qwen3.8 Max（用户供给）',
    vendor: '阿里云通义',
    description: 'Qwen3.8 Max 的用户供给版本（-u 结尾），旗舰多模态文本模型。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 12,
    outputRmbPrice: 36,
    callRmbPrice: 0,
    cacheReadRmbPrice: 12,
    cacheWriteRmbPrice: 15,
    contextWindow: 0,
    maxOutputTokens: 131072,
    modalities: { input: ['text', 'image'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理', '视觉', '用户供给'],
    sort: 85,
  },
  {
    modelKey: 'qwen4-max',
    displayName: 'Qwen4 Max',
    vendor: '阿里云通义',
    description: '通义千问 Qwen4 Max 旗舰模型，适合复杂推理与专业内容生成。',
    billingUnit: 'token',
    category: 'text',
    inputRmbPrice: 12,
    outputRmbPrice: 36,
    callRmbPrice: 0,
    cacheReadRmbPrice: 12,
    cacheWriteRmbPrice: 15,
    contextWindow: 0,
    maxOutputTokens: 128000,
    modalities: { input: ['text'], output: ['text'] },
    endpoints: ['/chat/completions'],
    tags: ['对话', '推理', '旗舰'],
    sort: 84,
  },
  {
    modelKey: 'ap-image-2.0',
    displayName: 'AIPDD Image 2.0',
    vendor: 'AIPDD',
    description: '通用文生图模型，支持 1K/2K/4K 档位与参考图编辑。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.2,
    tiers: IMAGE_TIERS(0.2, 0.3, 0.4, 0.6),
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '文生图'],
    sort: 80,
  },
  {
    modelKey: 'ap-image-flare-2.5',
    displayName: 'AIPDD Image Flare 2.5',
    vendor: 'AIPDD',
    description: '偏写实与光影质感的图像模型，支持 1K/2K/4K 档位。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.2,
    tiers: IMAGE_TIERS(0.2, 0.3, 0.4, 0.6),
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '写实'],
    sort: 79,
  },
  {
    modelKey: 'ap-image-sunburst-2.5',
    displayName: 'AIPDD Image Sunburst 2.5',
    vendor: 'AIPDD',
    description: '偏插画与创意风格的图像模型，支持 1K/2K/4K 档位。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.3,
    tiers: IMAGE_TIERS(0.3, 0.4, 0.5, 0.7),
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '插画'],
    sort: 78,
  },
  {
    modelKey: 'ap-nano-2.1',
    displayName: 'AIPDD Nano 2.1',
    vendor: 'AIPDD',
    description: '高精度图像模型，适合成品级出图。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.5,
    tiers: [
      { match: { size: '1K' }, unitRmb: 0.4 },
      { match: { size: '2K' }, unitRmb: 0.5 },
      { match: { size: '4K' }, unitRmb: 0.6 },
      { match: { size: '1024x1024' }, unitRmb: 0.4 },
      { match: { size: '2048x2048' }, unitRmb: 0.5 },
      { match: { size: '4096x4096' }, unitRmb: 0.6 },
    ],
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '高精度'],
    sort: 77,
  },
  {
    modelKey: 'doubao-seedream-5.0-pro',
    displayName: 'Doubao Seedream 5.0 Pro',
    vendor: '火山引擎',
    description:
      '豆包 Seedream 5.0 Pro：支持薄层/图层拆解，按不超过 260 万像素与超过两档计价；首张参考图免费，第 2 张起按参考图计费。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.21,
    tiers: [
      { match: { quality: '1K' }, unitRmb: 0.21 },
      { match: { quality: '2K' }, unitRmb: 0.42 },
      { match: { size: '1024x1024' }, unitRmb: 0.21 },
      { match: { size: '2048x2048' }, unitRmb: 0.42 },
      { match: { size: '4096x4096' }, unitRmb: 0.42 },
    ],
    components: [
      {
        code: 'reference_image_excess',
        freeUnits: 1,
        unit: 'image',
        unitRmb: 0.014,
        tiers: [],
      },
    ],
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '文生图', '图层'],
    sort: 76,
  },
  {
    modelKey: 'doubao-seedream-5.5',
    displayName: 'Doubao Seedream 5.5',
    vendor: '火山引擎',
    description:
      '豆包 Seedream 5.5：公开价不超过 2,601,123 像素 ¥0.091/张，超过 ¥0.161/张；参考图 ¥0.035/张。',
    billingUnit: 'image',
    category: 'image',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.091,
    tiers: [
      { match: { quality: '1K' }, unitRmb: 0.091 },
      { match: { quality: '2K' }, unitRmb: 0.161 },
      { match: { size: '1024x1024' }, unitRmb: 0.091 },
      { match: { size: '2048x2048' }, unitRmb: 0.161 },
      { match: { size: '4096x4096' }, unitRmb: 0.161 },
    ],
    components: [
      {
        code: 'reference_image_excess',
        freeUnits: 0,
        unit: 'image',
        unitRmb: 0.035,
        tiers: [],
      },
    ],
    modalities: { input: ['text', 'image'], output: ['image'] },
    endpoints: ['/images/generations', '/images/edits'],
    tags: ['图像', '文生图'],
    sort: 75,
  },
  {
    modelKey: 'MiniMax-H3',
    displayName: 'MiniMax H3',
    vendor: 'MiniMax',
    description: '视频生成模型，4–30 秒，按分辨率分档按秒计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.09,
    tiers: VIDEO_TIERS(0.09, 0.12, 0.2, 0.24, 0.3),
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', '生成'],
    sort: 74,
  },
  {
    modelKey: 'muse-video-2.0',
    displayName: 'Muse Video 2.0',
    vendor: 'Muse',
    description:
      'Muse Video 2.0：4–60 秒 720p 视频，按请求时长计费，每秒 ¥0.14，参考素材不另收费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.14,
    tiers: [{ match: { video_resolution: '720p' }, unitRmb: 0.14 }],
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', '生成'],
    sort: 73,
  },
  {
    modelKey: 'kling-4.5-preview',
    displayName: 'Kling 4.5 Preview',
    vendor: '快手',
    description:
      '可灵 4.5 预览版：支持 1080p 正片与 480p 样片、样片转正；样片与正片分别按输出秒数计费，单价见 AIPDD 模型目录。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.3,
    modalities: { input: ['text', 'image', 'video'], output: ['video'] },
    endpoints: ['/videos'],
    tags: ['视频', '生成', '样片'],
    sort: 72,
  },
  {
    modelKey: 'happywan',
    displayName: 'HappyWan',
    vendor: '阿里云',
    description:
      'HappyWan 视频模型：支持文生视频、首尾帧、全能参考、编辑和延长，按回执的参考视频和输出视频秒数分别结算。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.189,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', '生成', '参考'],
    sort: 71,
  },
  {
    modelKey: 'happywan-prime',
    displayName: 'HappyWan Prime',
    vendor: '阿里云',
    description:
      'HappyWan Prime 视频模型：Prime 480p 参考 4 秒并生成 4 秒公开价合计 4×¥0.189 + 4×¥0.2475 = ¥1.746。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.2475,
    tiers: [{ match: { video_resolution: '480p' }, unitRmb: 0.2475 }],
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', '生成', 'Prime'],
    sort: 70,
  },
  {
    modelKey: 'seedance-2.0-cy',
    displayName: 'Seedance 2.0 CY',
    vendor: '火山引擎',
    description:
      '词源跳动 CY 路线，支持 480p/720p/1080p/4K，按火山方舟国内在线刊例价计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 68,
  },
  {
    modelKey: 'seedance-2.0-fast-cy',
    displayName: 'Seedance 2.0 Fast CY',
    vendor: '火山引擎',
    description:
      '词源跳动 CY 路线快速版，支持 480p/720p，按火山方舟国内在线刊例价计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 67,
  },
  {
    modelKey: 'seedance-2.0-mini-cy',
    displayName: 'Seedance 2.0 Mini CY',
    vendor: '火山引擎',
    description:
      '词源跳动 CY 路线轻量版，支持 480p/720p，按火山方舟国内在线刊例价计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 66,
  },
  {
    modelKey: 'seedance-2.0-mt',
    displayName: 'Seedance 2.0 MT',
    vendor: '火山引擎',
    description:
      'Mai-Token 路线，支持 480p/720p/1080p/4K，售价为方舟国内在线刊例价七折。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 65,
  },
  {
    modelKey: 'seedance-2.5-cy',
    displayName: 'Seedance 2.5 CY',
    vendor: '火山引擎',
    description:
      '词源跳动 CY 路线 2.5 标准版，支持 480p/720p/1080p/4K，按火山方舟国内在线刊例价计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 64,
  },
  {
    modelKey: 'seedance-2.5-flash-cy',
    displayName: 'Seedance 2.5 Flash CY',
    vendor: '火山引擎',
    description: '词源跳动 CY 路线 2.5 轻量版，支持 480p/720p。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 63,
  },
  {
    modelKey: 'seedance-2.5-flash-mt',
    displayName: 'Seedance 2.5 Flash MT',
    vendor: '火山引擎',
    description: 'Mai-Token 路线 2.5 轻量版，支持 480p/720p，刊例价七折。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 62,
  },
  {
    modelKey: 'seedance-2.5-mt',
    displayName: 'Seedance 2.5 MT',
    vendor: '火山引擎',
    description:
      'Mai-Token 路线 2.5 标准版，支持 480p/720p/1080p/4K，刊例价七折。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 61,
  },
  {
    modelKey: 'seedance-2.0-jm',
    displayName: 'Seedance 2.0 JM',
    vendor: '火山引擎',
    description:
      'JM 渠道，支持 480p/720p/1080p/4k、4–15 秒，按成片时长与分辨率计费。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 60,
  },
  {
    modelKey: 'seedance-2.0-fast-jm',
    displayName: 'Seedance 2.0 Fast JM',
    vendor: '火山引擎',
    description: 'JM 渠道快速版，支持 480p/720p、4–15 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 59,
  },
  {
    modelKey: 'seedance-2.0-mini-jm',
    displayName: 'Seedance 2.0 Mini JM',
    vendor: '火山引擎',
    description: 'JM 渠道轻量版，支持 480p/720p、4–15 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 58,
  },
  {
    modelKey: 'seedance-2.5-jm',
    displayName: 'Seedance 2.5 JM',
    vendor: '火山引擎',
    description: 'JM 渠道 2.5 标准版，支持 480p/720p/1080p/4k、4–30 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 57,
  },
  {
    modelKey: 'seedance-2.5-flash-jm',
    displayName: 'Seedance 2.5 Flash JM',
    vendor: '火山引擎',
    description: 'JM 渠道 2.5 轻量版，支持 480p/720p、4–30 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 56,
  },
  {
    modelKey: 'seedance-2.6-jm',
    displayName: 'Seedance 2.6 JM',
    vendor: '火山引擎',
    description:
      'JM 渠道 2.6 标准版，默认 720p/16:9/5 秒，支持 720p/1080p/4k、4–30 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 55,
  },
  {
    modelKey: 'seedance-2.6-flash-jm',
    displayName: 'Seedance 2.6 Flash JM',
    vendor: '火山引擎',
    description: 'JM 渠道 2.6 轻量版，支持 720p/1080p、4–30 秒。',
    billingUnit: 'second',
    category: 'video',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.15,
    modalities: {
      input: ['text', 'image', 'video', 'audio'],
      output: ['video'],
    },
    endpoints: ['/videos'],
    tags: ['视频', 'Seedance'],
    sort: 54,
  },
  {
    modelKey: 'indextts2.5',
    displayName: 'IndexTTS 2.5',
    vendor: 'AIPDD',
    description:
      '语音合成模型，中文，支持预设音色；按正文的 Unicode 字母与十进制数字计费。',
    billingUnit: 'character',
    category: 'audio',
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0.001,
    modalities: { input: ['text'], output: ['audio'] },
    endpoints: ['/audio/speech'],
    tags: ['语音', '合成'],
    sort: 40,
  },
];

/** 内置模型行的备注标记：确保只同步系统播种的行，不碰管理员自建的行。 */
export const AIPDD_SEED_REMARK = 'AIPDD 初始清单';

/** 模型 ID 清单（44 个 AIPDD 最新模型），供测试与同步逻辑核对。 */
export const AIPDD_MODEL_IDS: string[] = AIPDD_SEED_MODELS.map(
  (row) => row.modelKey,
);

const hasAnyPrice = (row: {
  inputRmbPrice: unknown;
  outputRmbPrice: unknown;
  callRmbPrice: unknown;
}) =>
  Number(row.inputRmbPrice || 0) > 0 ||
  Number(row.outputRmbPrice || 0) > 0 ||
  Number(row.callRmbPrice || 0) > 0;

/**
 * 幂等播种与内置清单同步：
 * - 缺失的 `provider=AIPDD` 模型按最新清单创建（默认上架）；
 * - 已存在的**系统内置**行（`createdBy === 'system'`）同步展示元数据（名称 / 厂商 / 说明 / 分类 /
 *   计费单位 / 端点 / 模态 / 标签 / 排序）与缺失的像素尺寸分档；
 *   保留管理员调过的 `enabled`、`discountRate` 与已有价格；已有行价格全为 0 时用清单价格补上；
 * - 旧内置行已不在最新 AIPDD 清单中时下架（`enabled=false`），不删除历史行；
 * - 非系统创建（管理员自建）的同名行一律不覆盖。
 *
 * 与 BillingRuleService.ensureSeed 同口径（首次读取时懒播种，不走 prisma db seed）。
 */
export async function ensurePlazaSeed(prisma: PrismaService): Promise<{
  created: number;
  skipped: number;
  updated: number;
  disabled: number;
}> {
  const existing = await prisma.modelCatalog.findMany({
    where: { provider: 'AIPDD' },
    select: {
      id: true,
      modelKey: true,
      displayName: true,
      vendor: true,
      description: true,
      quotaType: true,
      billingUnit: true,
      category: true,
      inputRmbPrice: true,
      outputRmbPrice: true,
      callRmbPrice: true,
      cacheReadRmbPrice: true,
      cacheWriteRmbPrice: true,
      minimumRmb: true,
      tiers: true,
      components: true,
      modalities: true,
      endpoints: true,
      tags: true,
      enabled: true,
      sort: true,
      contextWindow: true,
      maxOutputTokens: true,
      remark: true,
      createdBy: true,
    },
  });
  const byKey = new Map(existing.map((row) => [row.modelKey, row]));
  const seedKeys = new Set(AIPDD_SEED_MODELS.map((row) => row.modelKey));
  const isSystem = (row: { createdBy: string }) => row.createdBy === 'system';
  const isPixel = (tier: PlazaTier) =>
    typeof tier.match?.size === 'string' && /\d+x\d+/i.test(tier.match.size);

  const missing = AIPDD_SEED_MODELS.filter((row) => !byKey.has(row.modelKey));
  const updates: {
    id: number;
    data: Record<string, unknown>;
  }[] = [];

  for (const seed of AIPDD_SEED_MODELS) {
    const row = byKey.get(seed.modelKey);
    if (!row) continue;
    // 管理员自建的同名模型：不覆盖任何字段。
    if (!isSystem(row)) continue;

    const seedCategory = categoryOf(seed.endpoints, seed.category);
    const data: Record<string, unknown> = {};
    /** 只在值有变化时写入，避免每次读取目录都无谓更新整张表。 */
    const diff = (key: string, next: unknown, current: unknown) => {
      if (JSON.stringify(next) !== JSON.stringify(current)) data[key] = next;
    };
    diff('displayName', seed.displayName, row.displayName);
    diff('vendor', seed.vendor, row.vendor);
    diff('description', seed.description, row.description);
    diff('category', seedCategory, row.category);
    diff('billingUnit', seed.billingUnit, row.billingUnit);
    diff(
      'quotaType',
      seed.billingUnit === 'token' ? 'TOKEN' : 'CALL',
      row.quotaType,
    );
    diff('endpoints', seed.endpoints, row.endpoints);
    diff('modalities', seed.modalities, row.modalities);
    diff('tags', seed.tags, row.tags);
    diff('sort', seed.sort, row.sort);
    if (seed.contextWindow !== undefined)
      diff('contextWindow', seed.contextWindow, row.contextWindow);
    if (seed.maxOutputTokens !== undefined)
      diff('maxOutputTokens', seed.maxOutputTokens, row.maxOutputTokens);
    diff('remark', AIPDD_SEED_REMARK, row.remark);

    // 已有行价格全为 0（例如早期「从上游拉取」没拿到 aipdd.pricing）：用清单价格补上。
    if (!hasAnyPrice(row)) {
      diff('inputRmbPrice', seed.inputRmbPrice, Number(row.inputRmbPrice));
      diff('outputRmbPrice', seed.outputRmbPrice, Number(row.outputRmbPrice));
      diff('callRmbPrice', seed.callRmbPrice, Number(row.callRmbPrice));
      diff(
        'cacheReadRmbPrice',
        seed.cacheReadRmbPrice ?? 0,
        Number(row.cacheReadRmbPrice),
      );
      diff(
        'cacheWriteRmbPrice',
        seed.cacheWriteRmbPrice ?? 0,
        Number(row.cacheWriteRmbPrice),
      );
      diff('minimumRmb', seed.minimumRmb ?? 0, Number(row.minimumRmb));
      diff('tiers', toJsonInput(seed.tiers ?? []), row.tiers);
      diff('components', toJsonInput(seed.components ?? []), row.components);
    } else if (seed.tiers?.length) {
      // 保留原有档位；只补缺失的像素尺寸档位（旧版图像模型只有清晰度档位）。
      const stored = Array.isArray(row.tiers)
        ? fromJson<PlazaTier[]>(row.tiers)
        : [];
      if (!stored.some(isPixel)) {
        const added = seed.tiers
          .filter(isPixel)
          .filter(
            (tier) =>
              !stored.some((item) => item.match?.size === tier.match.size),
          );
        if (added.length) data.tiers = toJsonInput([...stored, ...added]);
      }
    }

    if (Object.keys(data).length) updates.push({ id: row.id, data });
  }

  for (const update of updates) {
    await prisma.modelCatalog.update({
      where: { id: update.id },
      data: update.data,
    });
  }

  // 旧内置模型已不在 AIPDD 最新清单里：下架（enabled=false），不删除历史行与用量关联。
  const obsolete = existing.filter(
    (row) => isSystem(row) && !seedKeys.has(row.modelKey) && row.enabled,
  );
  let disabled = 0;
  if (obsolete.length) {
    const result = await prisma.modelCatalog.updateMany({
      where: {
        id: { in: obsolete.map((row) => row.id) },
        provider: 'AIPDD',
        createdBy: 'system',
      },
      data: { enabled: false },
    });
    disabled = result.count;
  }

  if (missing.length) {
    await prisma.modelCatalog.createMany({
      data: missing.map((row) => ({
        upstreamId: 0,
        provider: 'AIPDD',
        modelKey: row.modelKey,
        upstreamModelKey: row.modelKey,
        displayName: row.displayName,
        vendor: row.vendor,
        description: row.description,
        quotaType: row.billingUnit === 'token' ? 'TOKEN' : 'CALL',
        billingUnit: row.billingUnit,
        category: categoryOf(row.endpoints, row.category),
        inputRmbPrice: row.inputRmbPrice,
        outputRmbPrice: row.outputRmbPrice,
        callRmbPrice: row.callRmbPrice,
        cacheReadRmbPrice: row.cacheReadRmbPrice ?? 0,
        cacheWriteRmbPrice: row.cacheWriteRmbPrice ?? 0,
        minimumRmb: row.minimumRmb ?? 0,
        tiers: toJsonInput(row.tiers ?? []),
        components: toJsonInput(row.components ?? []),
        discountRate: 1,
        contextWindow: row.contextWindow ?? 0,
        maxOutputTokens: row.maxOutputTokens ?? 0,
        modalities: row.modalities,
        endpoints: row.endpoints,
        tags: row.tags,
        enabled: true,
        sort: row.sort,
        remark: AIPDD_SEED_REMARK,
        createdBy: 'system',
      })),
    });
  }
  return {
    created: missing.length,
    skipped: existing.length - updates.length - obsolete.length,
    updated: updates.length,
    disabled,
  };
}
