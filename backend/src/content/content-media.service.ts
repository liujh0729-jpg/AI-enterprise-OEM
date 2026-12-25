import type { ContentMediaType } from '@enterprise/contracts';
import { text as readText } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from '../auth/current-user';
import { httpRequest, TransportError } from '../http/transport';
import { recordAiUsage } from '../ai/ai-gateway';
import { downloadMediaBytes } from './media-download';
import { ContentModelSettingService } from './model-setting.service';
import { protocolHeaders } from './model-catalog.service';
import { MediaKitClient } from './mediakit.client';
import { OpenspeechClient } from './openspeech.client';

const SUBMIT_TIMEOUT_MS = 120_000;
const IMAGE_POLL_INTERVAL_MS = 3_000;
const IMAGE_MAX_POLLS = 100;
const VIDEO_POLL_INTERVAL_MS = 5_000;
const VIDEO_MAX_POLLS = 120;

const FAILURE_STATUSES = new Set([
  'failed',
  'failure',
  'error',
  'cancelled',
  'canceled',
]);
const DONE_STATUSES = new Set(['completed', 'succeeded', 'success', 'done']);

/**
 * AIPDD 视频模型族：不同模型族在 POST /v1/videos 的参考素材字段互不相同
 * （官方文档 https://app.aipdd.work/docs/openai/videos-create/ 及 guides 下的 Muse / Kling /
 * HappyWan 页面）。按模型 ID 归族，避免把互斥字段同时发给同一模型。
 */
type VideoModelFamily = 'seedance' | 'happywan' | 'kling' | 'muse';
function videoModelFamily(model: string): VideoModelFamily {
  const id = String(model || '').toLowerCase();
  if (id.includes('happywan')) return 'happywan';
  if (id.includes('kling')) return 'kling';
  if (id.includes('muse')) return 'muse';
  return 'seedance';
}

/** 本轮用户选的模型（先选渠道再选模型）；没传就用「模型设置」的默认槽位。 */
export type ModelOverride = { channelId: number; model: string };
export type ModelOverrides = Partial<Record<ContentMediaType, ModelOverride>>;

/** 任务取消与进度：由任务调度池传入，一路透传到提交与轮询请求。 */
export type JobControl = {
  signal?: AbortSignal;
  /** 0-100；按轮询次数归一，不代表上游真实进度 */
  onProgress?: (percent: number) => void;
  /**
   * 上游已受理这一次生成：网关返回子任务号时带上来（同步出图没有子任务号传空串）。
   * 任务行据此记「上游受理时间 / 子任务号」，取消时能查上游是否已经计费。
   */
  onAccepted?: (taskId: string) => void;
  /**
   * 任务来源（tool / canvas / workbench）。画布 / 工作台的产物走本站 OSS 底座、
   * 由任务层 `store()` 入库，媒体层据此跳过 AIPDD 平台登记（不取 Key、不落内容资产行）。
   */
  source?: string;
};

type GatewaySlot = {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol?: 'openai' | 'anthropic';
};

function isAnthropic(slot: GatewaySlot) {
  return slot.protocol === 'anthropic';
}

/** Anthropic /messages 回的是 content 块数组，文本拼起来才是答案。 */
function anthropicText(node: Record<string, unknown>) {
  const blocks = Array.isArray(node.content) ? node.content : [];
  return blocks
    .map((block) =>
      block &&
      typeof block === 'object' &&
      (block as Record<string, unknown>).type === 'text'
        ? readText((block as Record<string, unknown>).text)
        : '',
    )
    .join('')
    .trim();
}

/** 上游 usage → 统一口径：OpenAI 是 prompt/completion_tokens，Anthropic 是 input/output_tokens。 */
function readUsage(
  raw: unknown,
  usage: { tokenIn: number; tokenOut: number; call: number },
) {
  if (!raw || typeof raw !== 'object') return;
  const node = raw as Record<string, unknown>;
  const num = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  usage.tokenIn = num(node.prompt_tokens ?? node.input_tokens);
  usage.tokenOut = num(node.completion_tokens ?? node.output_tokens);
}

function unwrap(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  const data = record.data;
  return data && typeof data === 'object' && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : record;
}

function statusOf(task: Record<string, unknown>) {
  return readText(task.status).toLowerCase();
}

function errorOf(task: Record<string, unknown>) {
  const error = task.error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === 'string') return message;
  }
  const message = task.message;
  return typeof message === 'string' ? message : '';
}

function urlOf(task: Record<string, unknown>) {
  for (const key of [
    'result_url',
    'content_url',
    'url',
    'video_url',
    'audio_url',
  ]) {
    const value = task[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const metadata = task.metadata;
  if (metadata && typeof metadata === 'object') {
    for (const key of ['url', 'video_url', 'audio_url']) {
      const value = (metadata as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  // AIPDD 图片任务结果在 data[].url（编辑与生成同形）；Seedance 查询成片在 content.video_url。
  const data = task.data;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === 'object') {
        const value = (item as Record<string, unknown>).url;
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
  }
  const content = task.content;
  if (content && typeof content === 'object') {
    for (const key of ['video_url', 'url']) {
      const value = (content as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return '';
}

/**
 * 上游错误报文 → 可诊断的细节文本：保留错误码 / 类型 / 消息，并附上游原文摘录，
 * 避免界面只剩一句「Invalid request」无从排查。
 */
function upstreamReason(body: string) {
  const raw = String(body || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  let message = '';
  const extras: string[] = [];
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const error = parsed.error;
    if (error && typeof error === 'object') {
      const node = error as Record<string, unknown>;
      if (typeof node.message === 'string') message = node.message;
      if (typeof node.type === 'string' && node.type)
        extras.push(`type=${node.type}`);
      if (typeof node.code === 'string' && node.code)
        extras.push(`code=${node.code}`);
    } else if (typeof error === 'string') {
      message = error;
    }
    if (!message && typeof parsed.message === 'string')
      message = parsed.message;
    if (!message && typeof parsed.detail === 'string') message = parsed.detail;
    if (!message && parsed.detail !== undefined && parsed.detail !== null)
      message = JSON.stringify(parsed.detail);
    if (typeof parsed.code === 'string' || typeof parsed.code === 'number')
      extras.push(`code=${String(parsed.code)}`);
  } catch {
    message = raw;
  }
  const head = [message.trim(), extras.join(', ')].filter(Boolean).join('；');
  const excerpt = raw.length > 600 ? `${raw.slice(0, 600)}…` : raw;
  if (!head) return excerpt;
  return head === excerpt ? head : `${head}（上游原文：${excerpt}）`;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (!signal) {
      setTimeout(resolve, ms);
      return;
    }
    if (signal.aborted) {
      reject(
        signal.reason instanceof Error ? signal.reason : new Error('已取消'),
      );
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error ? signal.reason : new Error('已取消'),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

/**
 * 内容创作与 Agent 的媒体生成：全部走模型网关（AIPDD 或自定义 OpenAI 兼容渠道），
 * 成功后自动把结果登记进 AIPDD 数字资产（登记失败只告警，不影响出片）。
 */
export type LocalMediaAsset = { id: number; url: string };
export type LocalMediaAssetSink = {
  putLocal: (
    userId: string,
    input: {
      bytes: Buffer;
      filename: string;
      labels?: string[];
      dir?: string;
      source?: string;
    },
  ) => Promise<LocalMediaAsset | null>;
  registerUrl: (
    userId: string,
    input: { url: string; filename: string; kind: string; source?: string },
  ) => Promise<LocalMediaAsset | null>;
};

export class ContentMediaService {
  private localAssets: LocalMediaAssetSink | null = null;

  constructor(private readonly settings: ContentModelSettingService) {}

  setLocalAssetSink(sink: LocalMediaAssetSink | null) {
    this.localAssets = sink;
  }

  private baseOf(slot: GatewaySlot) {
    return String(slot.baseUrl || '').replace(/\/+$/, '');
  }

  private async putLocalBytes(
    userId: string,
    bytes: Buffer,
    filename: string,
    kind: string,
  ): Promise<LocalMediaAsset> {
    const asset = await this.localAssets?.putLocal(userId, {
      bytes,
      filename,
      labels: ['ai-generated', kind],
      dir: 'outputs',
      source: 'media',
    });
    if (!asset) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '文件存储未配置，无法保存生成结果；请管理员在系统设置中配置 OSS',
      );
    }
    return asset;
  }

  /**
   * 产物登记：画布 / 工作台由任务层落 OSS；其余生成结果在此直接落本站 OSS 台账。
   * 不访问 AIPDD 数字资产接口，也不要求用户绑定 AIPDD Key。
   */
  private async registerDeliverable(
    control: JobControl | undefined,
    user: CurrentUser,
    input: { url: string; kind: string; name: string },
  ): Promise<{ ok: boolean; assetId: string; url: string; message: string }> {
    if (
      control?.source === 'canvas' ||
      control?.source === 'studio' ||
      control?.source === 'workbench'
    ) {
      return { ok: true, assetId: '', url: input.url, message: '' };
    }
    const asset = await this.localAssets?.registerUrl(user.userId, {
      url: input.url,
      filename: input.name,
      kind: input.kind,
      source: 'tool',
    });
    if (!asset) {
      return {
        ok: false,
        assetId: '',
        url: input.url,
        message:
          '产物已生成，但未能转存到本站存储（上游链接可能不可访问，或尚未配置文件存储），当前返回的是临时链接，之后可能打不开',
      };
    }
    return { ok: true, assetId: String(asset.id), url: asset.url, message: '' };
  }

  private authHeaders(slot: GatewaySlot) {
    return {
      ...protocolHeaders(
        slot.apiKey,
        isAnthropic(slot) ? 'anthropic' : 'openai',
      ),
      'Content-Type': 'application/json',
    };
  }

  private async post(
    url: string,
    slot: GatewaySlot,
    body: Record<string, unknown>,
    operation: string,
    signal?: AbortSignal,
  ) {
    try {
      const response = await httpRequest<string>(url, {
        method: 'POST',
        headers: this.authHeaders(slot),
        body: JSON.stringify(body),
        timeoutMs: SUBMIT_TIMEOUT_MS,
        readAs: 'text',
        operation,
        signal,
      });
      if (!response.ok) {
        const reason = upstreamReason(response.data);
        const model =
          typeof body.model === 'string' && body.model.trim()
            ? `，模型 ${body.model.trim()}`
            : '';
        const path = url.replace(/^https?:\/\/[^/]+/i, '');
        const fields = Object.keys(body).join('、') || '（空）';
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          `模型通道拒绝了这次生成（HTTP ${response.status}${model}，接口 ${path}）${reason ? `：${reason}` : ''}。已发送字段：${fields}。请核对模型名、比例、分辨率、时长是否符合该模型声明，以及渠道 Key 是否有权限`,
        );
      }
      try {
        return JSON.parse(response.data) as unknown;
      } catch {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '模型通道返回的不是合法 JSON',
        );
      }
    } catch (error) {
      if (error instanceof BusinessException) throw error;
      if (error instanceof TransportError && error.kind === 'timeout') {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '模型通道请求超时，请稍后重试',
        );
      }
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '模型通道不可达，请稍后重试',
      );
    }
  }

  private async poll(
    url: string,
    slot: GatewaySlot,
    intervalMs: number,
    maxPolls: number,
    operation: string,
    control?: JobControl,
    taskId = '',
  ) {
    // 走到轮询说明上游已经受理（提交拿到了子任务号）：先落一条受理记录，取消时才有据可查
    control?.onAccepted?.(taskId);
    let lastPollProblem = '';
    for (let index = 0; index < maxPolls; index += 1) {
      control?.signal?.throwIfAborted?.();
      await sleep(intervalMs, control?.signal);
      control?.onProgress?.(
        Math.min(90, 20 + Math.round((index / maxPolls) * 70)),
      );
      let parsed: Record<string, unknown> = {};
      try {
        const response = await httpRequest<string>(url, {
          headers: this.authHeaders(slot),
          timeoutMs: 30_000,
          readAs: 'text',
          operation,
          signal: control?.signal,
        });
        if (!response.ok) {
          const reason = upstreamReason(response.data);
          lastPollProblem = `轮询返回 HTTP ${response.status}${reason ? `：${reason}` : ''}`;
          continue;
        }
        const json = JSON.parse(response.data) as unknown;
        parsed = unwrap(json);
      } catch (error) {
        // 客户端断开或用户取消后不再空转，把中断如实抛回对话层
        if (error instanceof TransportError && error.kind === 'cancelled') {
          throw new BusinessException(ErrorCode.BAD_REQUEST, '生成已中断');
        }
        continue;
      }
      const mediaUrl = urlOf(parsed);
      if (mediaUrl) return mediaUrl;
      const status = statusOf(parsed);
      if (FAILURE_STATUSES.has(status)) {
        const detail = errorOf(parsed);
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          `生成失败${detail ? `：${detail.slice(0, 300)}` : ''}（任务 ${taskId}${status ? `，上游状态 ${status}` : ''}）`,
        );
      }
      if (DONE_STATUSES.has(status)) continue;
    }
    throw new BusinessException(
      ErrorCode.SERVICE_UNAVAILABLE,
      `生成任务超时未完成，请稍后在任务里重试（任务 ${taskId}${lastPollProblem ? `，${lastPollProblem}` : ''}）`,
    );
  }

  private extractImage(node: Record<string, unknown>) {
    const data = node.data;
    const first = Array.isArray(data)
      ? (data[0] as Record<string, unknown>)
      : node;
    const url = typeof first?.url === 'string' ? first.url : '';
    const b64 = typeof first?.b64_json === 'string' ? first.b64_json : '';
    return { url, b64 };
  }

  async generateImage(
    user: CurrentUser,
    token: string | undefined,
    input: { prompt: string; size?: string; model?: string },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'image',
      token,
      overrides?.image,
    );
    const model = String(input.model || '').trim() || slot.model;
    const payload: Record<string, unknown> = {
      model,
      prompt: input.prompt,
      n: 1,
    };
    if (input.size) payload.size = input.size;
    const base = this.baseOf(slot);
    const submitUrl = `${base}/images/generations`;
    const body = await this.post(
      submitUrl,
      slot,
      payload,
      'content:image',
      control?.signal,
    );
    const node = unwrap(body);
    const direct = this.extractImage(node);
    let url = direct.url;
    let localAsset: LocalMediaAsset | null = null;
    if (!url && direct.b64) {
      localAsset = await this.putLocalBytes(
        user.userId,
        Buffer.from(direct.b64, 'base64'),
        `image-${Date.now()}.png`,
        'image',
      );
      url = localAsset.url;
    }
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '图片生成没有返回图片或任务编号',
        );
      }
      url = await this.poll(
        `${submitUrl}/${taskId}`,
        slot,
        IMAGE_POLL_INTERVAL_MS,
        IMAGE_MAX_POLLS,
        'content:imagePoll',
        control,
        taskId,
      );
    }
    const asset =
      localAsset !== null
        ? {
            ok: true,
            assetId: String(localAsset.id),
            url,
            message: '',
          }
        : await this.registerDeliverable(control, user, {
            url,
            kind: 'image',
            name: `图片-${Date.now()}.png`,
          });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  async generateVideo(
    user: CurrentUser,
    token: string | undefined,
    input: {
      prompt: string;
      duration?: number;
      resolution?: string;
      ratio?: string;
      model?: string;
    },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'video',
      token,
      overrides?.video,
    );
    const model = String(input.model || '').trim() || slot.model;
    // AIPDD 官方 /v1/videos：
    // - 时长字段是 seconds（duration 是同义别名，两者只传其一）；
    // - HappyWan / Kling 4.5 / Muse 的 resolution / ratio 在顶层；
    //   Seedance 读 metadata.resolution / metadata.ratio。
    const payload: Record<string, unknown> = { model, prompt: input.prompt };
    if (input.duration) payload.seconds = input.duration;
    const family = videoModelFamily(model);
    if (family === 'seedance') {
      const metadata: Record<string, unknown> = {};
      if (input.resolution) metadata.resolution = input.resolution;
      if (input.ratio) metadata.ratio = input.ratio;
      if (Object.keys(metadata).length) payload.metadata = metadata;
    } else {
      if (input.resolution) payload.resolution = input.resolution;
      if (input.ratio) payload.ratio = input.ratio;
    }
    const base = this.baseOf(slot);
    let submitUrl = `${base}/videos`;
    let body: unknown;
    try {
      body = await this.post(
        submitUrl,
        slot,
        payload,
        'content:video',
        control?.signal,
      );
    } catch (error) {
      // 部分兼容网关只实现 /video/generations；404 时退到该路径再试一次
      if (
        error instanceof BusinessException &&
        /HTTP 404/.test(error.message)
      ) {
        submitUrl = `${base}/video/generations`;
        body = await this.post(
          submitUrl,
          slot,
          payload,
          'content:video',
          control?.signal,
        );
      } else {
        throw error;
      }
    }
    const node = unwrap(body);
    let url = urlOf(node);
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '视频生成没有返回任务编号',
        );
      }
      url = await this.poll(
        `${submitUrl}/${taskId}`,
        slot,
        VIDEO_POLL_INTERVAL_MS,
        VIDEO_MAX_POLLS,
        'content:videoPoll',
        control,
        taskId,
      );
    }
    const asset = await this.registerDeliverable(control, user, {
      url,
      kind: 'video',
      name: `视频-${Date.now()}.mp4`,
    });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /** 视频超清：走「模型设置 → 火山 AI MediaKit」渠道的生成式超分，结果另存一份视频资产。 */
  async upscaleVideo(
    user: CurrentUser,
    token: string | undefined,
    input: { videoUrl: string; resolution: string },
    control?: JobControl,
  ) {
    const credentials = await this.settings.mediakitCredentials(user);
    const kit = new MediaKitClient(credentials.baseUrl, credentials.apiKey);
    const url = await kit.enhance({
      videoUrl: input.videoUrl,
      resolution: input.resolution,
    });
    const asset = await this.registerDeliverable(control, user, {
      url,
      kind: 'video',
      name: `超清-${Date.now()}.mp4`,
    });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /**
   * 文本生成（口播稿、反推剧本等纯文本卡片与 Agent 共用）。
   * 传 meta 时把上游回的 usage 记成用量事实（工作流 AI 节点的成本归属走这里）。
   */
  async chat(
    user: CurrentUser,
    token: string | undefined,
    messages: { role: string; content: string }[],
    mediaType: 'text' | 'vision' = 'text',
    overrides?: ModelOverrides,
    meta?: { module: string; operation: string },
  ): Promise<{
    text: string;
    usage: { tokenIn: number; tokenOut: number; call: number };
  }> {
    const slot = await this.settings.resolveTarget(
      user,
      mediaType,
      token,
      overrides?.[mediaType],
    );
    const base = this.baseOf(slot);
    const usage = { tokenIn: 0, tokenOut: 0, call: 1 };
    if (isAnthropic(slot)) {
      const system = messages
        .filter((item) => item.role === 'system')
        .map((item) => item.content)
        .join('\n\n');
      const turns = messages
        .filter((item) => item.role !== 'system')
        .map((item) => ({
          role: item.role === 'assistant' ? 'assistant' : 'user',
          content: [{ type: 'text', text: item.content }],
        }));
      while (turns.length && turns[0].role !== 'user') turns.shift();
      const body = await this.post(
        `${base}/messages`,
        slot,
        {
          model: slot.model,
          max_tokens: 4000,
          ...(system ? { system } : {}),
          messages: turns,
        },
        'content:chat',
      );
      const node = unwrap(body);
      readUsage(node.usage, usage);
      const content = anthropicText(node);
      if (!content) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '模型没有返回文本内容',
        );
      }
      await this.meterChat(user, slot.model, usage, meta);
      return { text: content, usage };
    }
    const body = await this.post(
      `${base}/chat/completions`,
      slot,
      { model: slot.model, messages, stream: false },
      'content:chat',
    );
    const node = unwrap(body);
    readUsage(node.usage, usage);
    const choice = Array.isArray(node.choices)
      ? (node.choices[0] as Record<string, unknown>)
      : undefined;
    const message = choice?.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === 'string' ? message.content : '';
    if (!content.trim()) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '模型没有返回文本内容',
      );
    }
    await this.meterChat(user, slot.model, usage, meta);
    return { text: content, usage };
  }

  /** 只记用量不扣分：与网关调用落在同一张用量表，成本报表按板块汇总。 */
  private async meterChat(
    user: CurrentUser,
    model: string,
    usage: { tokenIn: number; tokenOut: number; call: number },
    meta: { module: string; operation: string } | undefined,
  ) {
    if (!meta) return;
    await recordAiUsage(user.userId, usage, {
      module: meta.module,
      operation: meta.operation,
      model,
    }).catch(() => undefined);
  }

  /** 多模态视频生成：复刻 / 数字人视频 / 视频换人换产品 / 混剪都走这里（网关的「全能参考」）。 */
  async generateVideoWithReferences(
    user: CurrentUser,
    token: string | undefined,
    input: {
      prompt: string;
      duration?: number;
      ratio?: string;
      resolution?: string;
      references: { type: 'video' | 'image' | 'audio'; url: string }[];
      /** 首帧 / 尾帧（图生视频 / 首尾帧）：AIPDD 走 first_frame / last_frame 专用槽。 */
      firstFrame?: string;
      lastFrame?: string;
    },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'video',
      token,
      overrides?.video,
    );
    const base = this.baseOf(slot);
    const payload: Record<string, unknown> = {
      model: slot.model,
      prompt: input.prompt,
    };
    if (input.duration) payload.seconds = input.duration;
    if (input.ratio) payload.ratio = input.ratio;
    if (input.resolution) payload.resolution = input.resolution;
    // 按模型族组装参考素材字段。
    // AIPDD 官方 /docs/openai/videos-create/ 的约束：
    // - 通用/Seedance 路径：首帧 `input_reference` 或 `image`、参考图 `images`、
    //   多模态参考 `metadata.content`，三者互斥（不能同时下发）；
    // - HappyWan：`content` 数组（type/role），编辑/延长用 omni_reference_task_type；
    // - Kling 4.5：顶层 `first_frame` / `last_frame`，不支持普通参考素材；
    // - Muse Video 2.0：`referenceImages` / `referenceVideos` / `referenceAudios`，不支持指定首尾帧。
    const family = videoModelFamily(slot.model);
    const frameUrls = new Set(
      [input.firstFrame, input.lastFrame].filter(
        (url): url is string => typeof url === 'string' && url !== '',
      ),
    );
    const imageUrls = input.references
      .filter((item) => item.type === 'image' && !frameUrls.has(item.url))
      .map((item) => item.url);
    const videoUrls = input.references
      .filter((item) => item.type === 'video')
      .map((item) => item.url);
    const audioUrls = input.references
      .filter((item) => item.type === 'audio')
      .map((item) => item.url);
    if (family === 'kling') {
      if (input.firstFrame) payload.first_frame = input.firstFrame;
      if (input.lastFrame) payload.last_frame = input.lastFrame;
    } else if (family === 'muse') {
      // 官方文档：Muse Video 2.0 暂不支持指定首尾帧，只支持多素材参考
      if (input.firstFrame || input.lastFrame) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          'Muse Video 2.0 不支持指定首帧 / 尾帧：请改为普通参考图，或不传首尾帧',
        );
      }
      if (imageUrls.length) payload.referenceImages = imageUrls;
      if (videoUrls.length) payload.referenceVideos = videoUrls;
      if (audioUrls.length) payload.referenceAudios = audioUrls;
    } else if (family === 'happywan') {
      const content: Record<string, unknown>[] = [];
      if (readText(input.prompt).trim()) {
        content.push({ type: 'text', text: input.prompt });
      }
      if (input.firstFrame) {
        content.push({
          type: 'image_url',
          role: 'first_frame',
          image_url: { url: input.firstFrame },
        });
      }
      if (input.lastFrame) {
        content.push({
          type: 'image_url',
          role: 'last_frame',
          image_url: { url: input.lastFrame },
        });
      }
      for (const url of imageUrls) {
        content.push({
          type: 'image_url',
          role: 'reference_image',
          image_url: { url },
        });
      }
      for (const url of videoUrls) {
        content.push({
          type: 'video_url',
          role: 'reference_video',
          video_url: { url },
        });
      }
      for (const url of audioUrls) {
        content.push({
          type: 'audio_url',
          role: 'reference_audio',
          audio_url: { url },
        });
      }
      if (content.length) payload.content = content;
      // HappyWan 不传 prompt，只认 content 里的文本项
      delete payload.prompt;
    } else {
      // Seedance / 通用 OpenAI 兼容网关
      const content: Record<string, unknown>[] = [];
      if (input.firstFrame) {
        content.push({
          type: 'image_url',
          role: 'first_frame',
          image_url: { url: input.firstFrame },
        });
      }
      if (input.lastFrame) {
        content.push({
          type: 'image_url',
          role: 'last_frame',
          image_url: { url: input.lastFrame },
        });
      }
      for (const url of imageUrls) {
        content.push({
          type: 'image_url',
          role: 'reference_image',
          image_url: { url },
        });
      }
      for (const url of videoUrls) {
        content.push({
          type: 'video_url',
          role: 'reference_video',
          video_url: { url },
        });
      }
      for (const url of audioUrls) {
        content.push({
          type: 'audio_url',
          role: 'reference_audio',
          audio_url: { url },
        });
      }
      // 官方 Seedance 路径：metadata.content 与 input_reference/images 互斥。
      // 含视频/音频参考或首尾帧时走 metadata.content；只有普通参考图时用 images。
      const needsMetadataContent =
        videoUrls.length > 0 ||
        audioUrls.length > 0 ||
        Boolean(input.firstFrame) ||
        Boolean(input.lastFrame);
      if (needsMetadataContent && content.length) {
        payload.metadata = { content };
      } else if (imageUrls.length) {
        payload.images = imageUrls;
      }
      // 没有多模态参考、只传首帧时，使用 input_reference / image 快捷字段
      if (
        !needsMetadataContent &&
        input.firstFrame &&
        !input.lastFrame &&
        imageUrls.length === 0
      ) {
        payload.input_reference = input.firstFrame;
      }
    }
    let submitUrl = `${base}/videos`;
    let body: unknown;
    try {
      body = await this.post(
        submitUrl,
        slot,
        payload,
        'content:videoRef',
        control?.signal,
      );
    } catch (error) {
      // 兼容网关只实现 /video/generations 时 404 退到该路径再试一次（与 generateVideo 同口径）
      if (
        error instanceof BusinessException &&
        /HTTP 404/.test(error.message)
      ) {
        submitUrl = `${base}/video/generations`;
        body = await this.post(
          submitUrl,
          slot,
          payload,
          'content:videoRef',
          control?.signal,
        );
      } else {
        throw error;
      }
    }
    const node = unwrap(body);
    let url = urlOf(node);
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '视频生成没有返回任务编号',
        );
      }
      url = await this.poll(
        `${submitUrl}/${taskId}`,
        slot,
        VIDEO_POLL_INTERVAL_MS,
        VIDEO_MAX_POLLS,
        'content:videoRefPoll',
        control,
        taskId,
      );
    }
    const asset = await this.registerDeliverable(control, user, {
      url,
      kind: 'video',
      name: `视频-${Date.now()}.mp4`,
    });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /**
   * 图片编辑（修图/去水印/参考出图）：OpenAI 兼容的 images/edits（multipart）。
   * 官方文档：multipart 只收 `image`（单个二进制文件，上限 10 MiB）；多张参考图走 `images`（URL 数组，
   * 或 JSON 请求里的 `images`）。因此单图上传 `image`，多图改用 JSON `images` 数组，
   * 不再使用非标准的 `image[]`。
   */
  async editImage(
    user: CurrentUser,
    token: string | undefined,
    input: {
      imageUrl?: string;
      imageUrls?: string[];
      prompt: string;
      size?: string;
      namePrefix?: string;
    },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'image',
      token,
      overrides?.image,
    );
    const base = this.baseOf(slot);
    const sources = (
      input.imageUrls?.length ? input.imageUrls : [input.imageUrl || '']
    )
      .map((item) => String(item).trim())
      .filter(Boolean)
      .slice(0, 6);
    if (!sources.length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '没有可用的参考图片');
    }
    let requestBody: FormData | Record<string, unknown>;
    if (sources.length === 1) {
      // 单张参考图：官方 multipart 只收 `image` 二进制
      const bytes = await downloadMediaBytes(sources[0]);
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      const form = new FormData();
      form.append('model', slot.model);
      form.append('prompt', input.prompt);
      form.append('n', '1');
      if (input.size) form.append('size', input.size);
      form.append('image', new Blob([buffer]), 'reference-1.png');
      requestBody = form;
    } else {
      // 多张参考图：官方 JSON 的 `images`（URL 数组，按顺序传参考图）
      requestBody = {
        model: slot.model,
        prompt: input.prompt,
        n: 1,
        ...(input.size ? { size: input.size } : {}),
        images: sources,
      };
    }
    let response;
    try {
      if (requestBody instanceof FormData) {
        response = await httpRequest<string>(`${base}/images/edits`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${slot.apiKey}` },
          body: requestBody,
          timeoutMs: SUBMIT_TIMEOUT_MS,
          readAs: 'text',
          operation: 'content:imageEdit',
        });
      } else {
        response = await httpRequest<string>(`${base}/images/edits`, {
          method: 'POST',
          headers: this.authHeaders(slot),
          body: JSON.stringify(requestBody),
          timeoutMs: SUBMIT_TIMEOUT_MS,
          readAs: 'text',
          operation: 'content:imageEdit',
        });
      }
    } catch (error) {
      if (error instanceof TransportError) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '模型通道不可达，请稍后重试',
        );
      }
      throw error;
    }
    if (!response.ok) {
      const reason = upstreamReason(response.data);
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        `图片编辑被模型通道拒绝（HTTP ${response.status}，模型 ${slot.model}，接口 /images/edits）${reason ? `：${reason}` : ''}。请核对模型名与参考图格式`,
      );
    }
    const node = unwrap(JSON.parse(response.data) as unknown);
    const direct = this.extractImage(node);
    let url = direct.url;
    let localAsset: LocalMediaAsset | null = null;
    if (!url && direct.b64) {
      localAsset = await this.putLocalBytes(
        user.userId,
        Buffer.from(direct.b64, 'base64'),
        `image-edit-${Date.now()}.png`,
        'image',
      );
      url = localAsset.url;
    }
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '图片编辑没有返回图片或任务编号',
        );
      }
      // 官方文档：查询编辑任务 GET /v1/images/edits/{id}（不是 /images/generations/{id}）
      url = await this.poll(
        `${base}/images/edits/${taskId}`,
        slot,
        IMAGE_POLL_INTERVAL_MS,
        IMAGE_MAX_POLLS,
        'content:imageEditPoll',
        control,
        taskId,
      );
    }
    const asset =
      localAsset !== null
        ? { ok: true, assetId: String(localAsset.id), url, message: '' }
        : await this.registerDeliverable(control, user, {
            url,
            kind: 'image',
            name: `${input.namePrefix || '修图'}-${Date.now()}.png`,
          });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /**
   * 语音合成：/v1/audio/speech 同步返回二进制音频（AIPDD 文档固定为 `audio/wav`，单声道 24kHz PCM16，
   * input 上限 100 字符，voice 必填）。自定义网关可返回 JSON 直链。
   * 上游 200 之外也可能是异步 JSON（带任务 id），按 Content-Type 区分并轮询任务号。
   */
  async speech(
    user: CurrentUser,
    token: string | undefined,
    input: { text: string; voice?: string; format?: string },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'audio',
      token,
      overrides?.audio,
    );
    const base = this.baseOf(slot);
    const format = 'wav';
    if (
      !String(input.voice || '').trim() &&
      (slot.provider === 'aipdd' ||
        /(?:^|[./])aipdd\.work(?::\d+)?(?:\/|$)/i.test(base))
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'AIPDD 语音合成必须提供音色（voice），请先查询预设音色并填写音色 ID',
      );
    }
    const payload: Record<string, unknown> = {
      model: slot.model,
      input: input.text,
      response_format: format,
    };
    if (input.voice) payload.voice = input.voice;
    let response;
    try {
      response = await httpRequest<Uint8Array>(`${base}/audio/speech`, {
        method: 'POST',
        headers: this.authHeaders(slot),
        body: JSON.stringify(payload),
        timeoutMs: SUBMIT_TIMEOUT_MS,
        readAs: 'bytes',
        operation: 'content:speech',
        signal: control?.signal,
      });
    } catch (error) {
      if (error instanceof TransportError) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '语音合成请求失败：模型通道不可达',
        );
      }
      throw error;
    }
    if (!response.ok) {
      const reason = upstreamReason(new TextDecoder().decode(response.data));
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        `语音合成被模型通道拒绝（HTTP ${response.status}，模型 ${readText(payload.model)}，接口 /audio/speech）${reason ? `：${reason}` : ''}。请核对音色、格式与模型名是否符合该模型声明`,
      );
    }
    const contentType = response.headers.get('content-type') || '';
    let url = '';
    let localAsset: LocalMediaAsset | null = null;
    // 官方成功响应是二进制 WAV（RIFF 头），JSON 只可能是错误/异步任务/自定义网关直链；
    // 不只看 Content-Type，避免上游漏写 application/json 时把 JSON 当成音频落盘。
    const looksLikeJson =
      contentType.includes('json') ||
      (response.data.length > 0 && response.data[0] === 0x7b);
    if (looksLikeJson) {
      const text = new TextDecoder().decode(response.data);
      let node: Record<string, unknown> = {};
      try {
        node = unwrap(JSON.parse(text) as unknown);
      } catch {
        node = {};
      }
      url = urlOf(node);
      if (!url) {
        const taskId = readText(node.task_id || node.id).trim();
        if (taskId) {
          url = await this.poll(
            `${base}/audio/speech/jobs/${taskId}`,
            slot,
            IMAGE_POLL_INTERVAL_MS,
            IMAGE_MAX_POLLS,
            'content:speechPoll',
            control,
            taskId,
          );
        } else if (node.error || node.message) {
          throw new BusinessException(
            ErrorCode.SERVICE_UNAVAILABLE,
            `语音合成失败：${upstreamReason(text)}`,
          );
        } else {
          throw new BusinessException(
            ErrorCode.SERVICE_UNAVAILABLE,
            `语音合成没有返回音频或任务编号：${upstreamReason(text)}`,
          );
        }
      }
    }
    if (!url) {
      localAsset = await this.putLocalBytes(
        user.userId,
        Buffer.from(response.data),
        `speech-${Date.now()}.${format}`,
        'audio',
      );
      url = localAsset.url;
    }
    const asset =
      localAsset !== null
        ? { ok: true, assetId: String(localAsset.id), url, message: '' }
        : await this.registerDeliverable(control, user, {
            url,
            kind: 'audio',
            name: `配音-${Date.now()}.${format}`,
          });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /** 语音识别：multipart 提交音视频，回文本。 */
  async transcribe(
    user: CurrentUser,
    token: string | undefined,
    input: { mediaUrl: string; language?: string },
    overrides?: ModelOverrides,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'asr',
      token,
      overrides?.asr,
    );
    if (slot.asrProtocol === 'openspeech') {
      // 豆包语音识别：openspeech v3 直连，用渠道里单独保存的 ASR Key
      const text = await new OpenspeechClient(slot.apiKey).transcribe({
        audioUrl: input.mediaUrl,
        model: slot.model,
      });
      if (!text.trim()) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '豆包语音识别没有识别出文字（音频可能没有语音内容）',
        );
      }
      return { text };
    }
    const base = this.baseOf(slot);
    const bytes = await downloadMediaBytes(input.mediaUrl);
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const name = input.mediaUrl.split('/').pop() || 'media.mp4';
    const form = new FormData();
    form.append('model', slot.model);
    form.append('response_format', 'json');
    if (input.language && input.language !== 'auto')
      form.append('language', input.language);
    form.append('file', new Blob([buffer]), name);
    let response;
    try {
      response = await httpRequest<string>(`${base}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${slot.apiKey}` },
        body: form,
        timeoutMs: 300_000,
        readAs: 'text',
        operation: 'content:transcribe',
      });
    } catch (error) {
      if (error instanceof TransportError) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '语音识别请求失败：模型通道不可达或超时',
        );
      }
      throw error;
    }
    if (!response.ok) {
      const reason = upstreamReason(response.data);
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        `语音识别被模型通道拒绝（HTTP ${response.status}，接口 /audio/transcriptions）${reason ? `：${reason}` : ''}。请核对音频格式与模型名是否符合该模型声明`,
      );
    }
    let text = '';
    let parsedNode: Record<string, unknown> | null = null;
    try {
      parsedNode = unwrap(JSON.parse(response.data) as unknown);
      text = readText(parsedNode.text || parsedNode.transcript).trim();
    } catch {
      text = response.data.trim();
    }
    // 异步转写（文档：funasr-c 等共享算力模型返回 HTTP 202 `{id,status:"queued"}`，
    // 用 `GET /v1/audio/transcriptions/{id}` 轮询，状态 succeeded 时读取 text）。
    if (!text && parsedNode) {
      const taskId = readText(parsedNode.id || parsedNode.task_id).trim();
      if (taskId) {
        text = await this.pollTranscription(
          `${base}/audio/transcriptions/${taskId}`,
          slot,
          taskId,
        );
      }
    }
    if (!text) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '语音识别没有返回文字内容',
      );
    }
    return { text };
  }

  /** 异步转写轮询：成功返回 text；失败抛出可诊断原因。 */
  private async pollTranscription(
    url: string,
    slot: GatewaySlot,
    taskId: string,
    control?: JobControl,
  ): Promise<string> {
    control?.onAccepted?.(taskId);
    for (let index = 0; index < IMAGE_MAX_POLLS; index += 1) {
      control?.signal?.throwIfAborted?.();
      await sleep(IMAGE_POLL_INTERVAL_MS, control?.signal);
      control?.onProgress?.(
        Math.min(90, 20 + Math.round((index / IMAGE_MAX_POLLS) * 70)),
      );
      let response;
      try {
        response = await httpRequest<string>(url, {
          headers: this.authHeaders(slot),
          timeoutMs: 30_000,
          readAs: 'text',
          operation: 'content:transcribePoll',
          signal: control?.signal,
        });
      } catch (error) {
        if (error instanceof TransportError && error.kind === 'cancelled') {
          throw new BusinessException(ErrorCode.BAD_REQUEST, '生成已中断');
        }
        continue;
      }
      if (!response.ok) continue;
      let node: Record<string, unknown> = {};
      try {
        node = unwrap(JSON.parse(response.data) as unknown);
      } catch {
        continue;
      }
      const text = readText(node.text || node.transcript).trim();
      if (text) return text;
      const status = statusOf(node);
      if (FAILURE_STATUSES.has(status)) {
        const detail = errorOf(node);
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          `语音识别失败${detail ? `：${detail.slice(0, 300)}` : ''}（任务 ${taskId}${status ? `，上游状态 ${status}` : ''}）`,
        );
      }
    }
    throw new BusinessException(
      ErrorCode.SERVICE_UNAVAILABLE,
      `语音识别任务超时未完成，请稍后在任务里重试（任务 ${taskId}）`,
    );
  }

  /**
   * 3D 生成（OEM 扩展）：POST /3d/generations，同步返回产物地址或异步任务号，
   * 异步时按任务号轮询 `/3d/generations/{id}`。
   * 官方 AIPDD 文档（https://app.aipdd.work/docs/）当前未定义 3D 接口，
   * 只有自建/扩展渠道声明该端点时才可用。
   */
  async generate3D(
    user: CurrentUser,
    token: string | undefined,
    input: { prompt: string; image?: string; size?: string; model?: string },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'threeD',
      token,
      overrides?.threeD,
    );
    if (slot.provider === 'aipdd') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '官方 AIPDD 文档（https://app.aipdd.work/docs/）当前未定义 3D 生成端点：请在「模型设置 → 3D 模型」选择自建/自定义 3D 渠道，或通过模型广场 LocalAPI 配置声明了 /3d/generations 的上游渠道',
      );
    }
    const model = String(input.model || '').trim() || slot.model;
    const base = this.baseOf(slot);
    const submitUrl = `${base}/3d/generations`;
    const payload: Record<string, unknown> = {
      model,
      prompt: input.prompt,
    };
    if (input.image) payload.image = input.image;
    if (input.size) payload.size = input.size;
    const body = await this.post(
      submitUrl,
      slot,
      payload,
      'content:3d',
      control?.signal,
    );
    const node = unwrap(body);
    let url = urlOf(node);
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '3D 生成没有返回结果地址或任务编号',
        );
      }
      url = await this.poll(
        `${submitUrl}/${taskId}`,
        slot,
        IMAGE_POLL_INTERVAL_MS,
        VIDEO_MAX_POLLS,
        'content:3dPoll',
        control,
        taskId,
      );
    }
    const asset = await this.registerDeliverable(control, user, {
      url,
      kind: 'file',
      name: `3D-${Date.now()}.glb`,
    });
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /**
   * 音乐生成：任务式，成功回音频直链。
   * 官方 AIPDD 文档（https://app.aipdd.work/docs/）没有音乐生成端点，
   * `/music/generations` 只适用于自建 OpenAI 兼容音乐渠道；AIPDD / LocalAPI 渠道直接给出明确提示，
   * 避免发到不存在的路径后只得到 404。
   */
  async music(
    user: CurrentUser,
    token: string | undefined,
    input: { prompt: string; lyrics?: string; duration?: number },
    overrides?: ModelOverrides,
    control?: JobControl,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'music',
      token,
      overrides?.music,
    );
    if (slot.provider === 'aipdd' || slot.provider === 'localapi') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'AIPDD 官方接口（https://app.aipdd.work/docs/）当前没有音乐生成端点：请在「模型设置 → 音乐」选择自建 OpenAI 兼容音乐渠道（custom），或改用语音合成 / 视频创作',
      );
    }
    const base = this.baseOf(slot);
    const payload: Record<string, unknown> = {
      model: slot.model,
      prompt: input.prompt,
    };
    if (input.lyrics) payload.lyrics = input.lyrics;
    if (input.duration) {
      payload.duration = input.duration;
    }
    const body = await this.post(
      `${base}/music/generations`,
      slot,
      payload,
      'content:music',
      control?.signal,
    );
    const node = unwrap(body);
    let url = urlOf(node);
    if (!url) {
      const taskId = readText(node.task_id || node.id).trim();
      if (!taskId) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '音乐生成没有返回任务编号',
        );
      }
      url = await this.poll(
        `${base}/music/generations/${taskId}`,
        slot,
        VIDEO_POLL_INTERVAL_MS,
        VIDEO_MAX_POLLS,
        'content:musicPoll',
        control,
        taskId,
      );
    }
    const asset = await this.registerDeliverable(control, user, {
      url,
      kind: 'audio',
      name: `音乐-${Date.now()}.mp3`,
    });
    // 转存成功时返回本站存储地址：上游临时链接（如 AIPDD 的文件域名）可能很快失效或本就不对外可访问。
    const finalUrl = asset.ok ? asset.url : url;
    return {
      url: finalUrl,
      assetId: asset.assetId,
      assetNote: asset.ok ? '' : asset.message,
    };
  }

  /** 视频理解（反推剧本）：把视频直链交给「视觉理解」模型；上游不支持视频输入时如实报错。 */
  async describeVideo(
    user: CurrentUser,
    token: string | undefined,
    input: { videoUrl: string; prompt: string },
    overrides?: ModelOverrides,
  ) {
    const slot = await this.settings.resolveTarget(
      user,
      'vision',
      token,
      overrides?.vision,
    );
    const base = this.baseOf(slot);
    if (isAnthropic(slot)) {
      // Claude 收图片不收视频直链；这里如实报错并指向换渠道，不拿视频地址去撞接口
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'Claude（Anthropic）渠道不支持视频输入：请在「模型设置」把「视觉理解」换成支持视频的模型（如 AIPDD 里的视觉模型）',
      );
    }
    const body = await this.post(
      `${base}/chat/completions`,
      slot,
      {
        model: slot.model,
        stream: false,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: input.prompt },
              { type: 'video_url', video_url: { url: input.videoUrl } },
            ],
          },
        ],
      },
      'content:videoUnderstand',
    );
    const node = unwrap(body);
    const choice = Array.isArray(node.choices)
      ? (node.choices[0] as Record<string, unknown>)
      : undefined;
    const message = choice?.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === 'string' ? message.content : '';
    if (!content.trim()) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '视觉模型没有返回内容（当前模型可能不支持视频输入，请在模型设置里换一个视觉模型）',
      );
    }
    return { text: content };
  }

  /** 纯文本生成：按角色拼消息，供口播稿/公众号等卡片使用。 */
  async generateText(
    user: CurrentUser,
    token: string | undefined,
    input: { system: string; user: string },
    overrides?: ModelOverrides,
  ) {
    return this.chat(
      user,
      token,
      [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
      'text',
      overrides,
    );
  }
}
