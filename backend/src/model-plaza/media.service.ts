import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { CurrentUser } from '../auth/current-user';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import type { SystemAssetService } from '../system-asset/system-asset.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { pageOf, pageParam, text } from '../common/api';
import { toJsonInput } from '../common/json-input';
import { httpRequest } from '../http/transport';
import { ModelUpstreamService } from './upstream.service';
import { ModelUsageService } from './usage.service';
import {
  mediaMetaOf,
  needsDurationProbe,
  parseMediaMetering,
} from './media.pricing';
import { estimateMedia, settleMedia } from './media.pricing';
import { MediaKitAdapter, adapterOf } from './media.adapters';
import type { MediaCredentials } from './media.adapters';
import { importMediaTools } from './media.seed';
import type { MediaMetering, MediaProvider } from './media.types';

type MediaSource = 'IN_APP' | 'API';

type TaskRow = {
  id: number;
  userId: string;
  apiKeyId: number | null;
  catalogId: number;
  upstreamId: number;
  provider: string;
  modelKey: string;
  source: string;
  requestId: string;
  upstreamTaskId: string;
  status: string;
  settleState: string;
  requestJson: unknown;
  resultJson: unknown;
  priceSnapshot: unknown;
  estimatedPoints: unknown;
  reservedPoints: unknown;
  chargedPoints: unknown;
  rmbCost: unknown;
  upstreamCostRmb: unknown;
  errorCode: string;
  errorMessage: string;
  callbackToken: string;
  expiresAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function amount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function taskProvider(value: string): MediaProvider {
  return value === 'VolcengineArk' || value === 'DoubaoSpeech'
    ? value
    : 'MediaKit';
}

function kindOf(metering: MediaMetering): string {
  return metering.outputKind === 'file' ? 'file' : metering.outputKind;
}

function extensionOf(url: string, fallback: string): string {
  const matched = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(url);
  return matched ? matched[1].toLowerCase() : fallback;
}

/**
 * 媒体任务服务：三条产品线共用一个任务表与多单位用量行。
 *
 * 结算顺序固定为「预扣 → 提交/执行 → 按实际结果多退少补 → 落用量行」；
 * 失败一定冲回，结果未知保留预扣等对账任务收敛。
 */
export class MediaTaskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly settings: PointsSettingsService,
    private readonly upstreams: ModelUpstreamService,
    private readonly usage: ModelUsageService,
    private readonly assets: SystemAssetService,
  ) {}

  private async rate() {
    const view = await this.settings.view();
    return view.rate > 0 ? view.rate : 0;
  }

  private async catalogOf(id: number) {
    const row = await this.prisma.modelCatalog.findUnique({ where: { id } });
    if (!row) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '模型不存在');
    }
    return row;
  }

  private meteringOf(row: {
    provider: string;
    modelKey: string;
    metering: unknown;
  }): MediaMetering {
    return parseMediaMetering(
      row.metering,
      taskProvider(row.provider),
      row.modelKey,
    );
  }

  private async estimateInput(
    row: {
      id: number;
      provider: string;
      modelKey: string;
      metering: unknown;
    },
    input: Record<string, unknown>,
    credentials: MediaCredentials,
  ): Promise<Record<string, unknown>> {
    const metering = this.meteringOf(row);
    if (!needsDurationProbe(metering, input)) return input;
    const durationHint = Number(
      input.duration ??
        input.duration_sec ??
        input.input_duration ??
        input.output_duration ??
        0,
    );
    if (credentials.protocol !== 'mediakit') {
      if (durationHint > 0) return input;
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该工具按时长计费，请在 input.duration 填写媒体秒数后再提交',
      );
    }
    const videoUrl =
      text(input.video_url) || text(input.videoUrl) || text(input.url);
    const audioUrl = text(input.audio_url) || text(input.audioUrl);
    if (!videoUrl && !audioUrl) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '无法确定媒体时长：请提供 video_url / audio_url 供 MediaKit 探测，或在 input.duration 填写秒数',
      );
    }
    const probe = videoUrl
      ? await new MediaKitAdapter(credentials).probeVideo(videoUrl)
      : await new MediaKitAdapter(credentials).probeAudio(audioUrl);
    const facts = objectOf(probe || {});
    const merged = {
      ...input,
      duration:
        Number(facts.duration) > 0 ? Number(facts.duration) : input.duration,
      resolution: facts.resolution || input.resolution,
      width: facts.width || input.width,
      height: facts.height || input.height,
      fps: facts.fps || input.fps,
    };
    if (needsDurationProbe(metering, merged)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'MediaKit 未能返回媒体时长：请在 input.duration 填写秒数后再提交',
      );
    }
    return merged;
  }

  async estimate(
    user: CurrentUser,
    body: { modelId: number; input: Record<string, unknown> },
  ) {
    const row = await this.catalogOf(body.modelId);
    if (!row.upstreamId) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '媒体工具未绑定媒体上游，请到管理端「媒体与对账」补绑后再试',
      );
    }
    const metering = this.meteringOf(row);
    const credentials = await this.upstreams.credentials(row.upstreamId);
    const input = await this.estimateInput(row, body.input || {}, credentials);
    const rate = await this.rate();
    const estimate = estimateMedia(
      { id: row.id, modelKey: row.modelKey, provider: row.provider },
      metering,
      rate,
      input,
    );
    if (
      metering.maxDurationSec > 0 &&
      (estimate.cost.billingUnit === 'minute' ||
        estimate.cost.billingUnit === 'second')
    ) {
      const quantity = estimate.cost.lines[0]?.quantity ?? 0;
      const seconds =
        estimate.cost.billingUnit === 'minute' ? quantity : quantity;
      if (seconds > metering.maxDurationSec) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          `该任务预计 ${Math.round(seconds)} 秒，超过 ${metering.maxDurationSec} 秒上限，请分段提交`,
        );
      }
    }
    return estimate;
  }

  async submit(
    user: CurrentUser,
    body: {
      modelId: number;
      input: Record<string, unknown>;
      callbackUrl: string;
    },
    options: { source: MediaSource; apiKeyId?: number | null },
  ) {
    const row = await this.catalogOf(body.modelId);
    if (!row.enabled) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '该媒体工具未上架');
    }
    if (!row.upstreamId) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '媒体工具未绑定媒体上游，请到管理端「媒体与对账」补绑后再试',
      );
    }
    const metering = this.meteringOf(row);
    const credentials = await this.upstreams.credentials(row.upstreamId);
    const input = await this.estimateInput(row, body.input || {}, credentials);
    const rate = await this.rate();
    const estimate = estimateMedia(
      { id: row.id, modelKey: row.modelKey, provider: row.provider },
      metering,
      rate,
      input,
    );
    const summary = await this.points.summary(user.userId);
    if (summary.status === 'ARREARS') {
      throw new BusinessException(
        ErrorCode.POINTS_ARREARS,
        '账号处于欠费状态，请先在「积分中心」结清后再提交媒体任务',
      );
    }
    if (estimate.points > 0 && summary.balance < estimate.points) {
      throw new BusinessException(
        ErrorCode.POINTS_INSUFFICIENT,
        `本次任务预计需要 ${estimate.points} 积分，当前余额 ${summary.balance}，请先充值`,
      );
    }
    const requestId = `mp-media-${randomUUID()}`;
    let reservedPoints = 0;
    if (estimate.points > 0) {
      const debit = await this.points.debit(
        user.userId,
        'SPEND',
        estimate.points,
        {
          scene: 'model_plaza',
          refType: 'media_task',
          refId: requestId,
          remark: `模型广场媒体任务 ${row.modelKey} 预扣`,
          idempotencyKey: `model_plaza_media:${requestId}`,
        },
      );
      reservedPoints = estimate.points;
      void debit;
    }
    const task = await this.prisma.modelTask.create({
      data: {
        userId: user.userId,
        apiKeyId: options.apiKeyId ?? null,
        catalogId: row.id,
        upstreamId: row.upstreamId,
        provider: row.provider,
        modelKey: row.modelKey,
        source: options.source,
        requestId,
        status: 'QUEUED',
        settleState: reservedPoints > 0 ? 'RESERVED' : 'FREE',
        requestJson: toJsonInput(input),
        priceSnapshot: toJsonInput({ ...metering, rate }),
        estimatedPoints: estimate.points,
        reservedPoints,
      },
    });
    try {
      const adapter = adapterOf(credentials, metering);
      const submitted =
        metering.callMode === 'mediakit_proxy' && metering.speech?.api
          ? await new MediaKitAdapter(credentials).callMaasProxy(
              metering.speech.api,
              input,
              body.callbackUrl || '',
            )
          : await adapter.submit(metering, input, body.callbackUrl || '');
      const patch: Record<string, unknown> = {
        upstreamTaskId: submitted.upstreamTaskId,
        status: submitted.status,
        resultJson: toJsonInput(submitted.result),
        expiresAt: submitted.expiresAt ?? null,
      };
      await this.prisma.modelTask.update({
        where: { id: task.id },
        data: patch,
      });
      if (submitted.bytes && submitted.bytes.length) {
        const url = await this.persistBytes(
          task,
          submitted.bytes,
          submitted.contentType || '',
        );
        submitted.result = {
          ...submitted.result,
          audio_url: submitted.result.audio_url || url,
        };
      }
      if (submitted.status === 'SUCCEEDED') {
        await this.settle(task, submitted.result, Boolean(submitted.bytes));
      }
      return this.view(task.id);
    } catch (error) {
      await this.refund(
        task.id,
        error instanceof Error ? error.message : '提交失败',
      );
      throw error;
    }
  }

  async query(user: CurrentUser | null, id: number) {
    const task = await this.prisma.modelTask.findUnique({ where: { id } });
    if (!task) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '任务不存在');
    }
    if (user && task.userId !== user.userId) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '任务不存在');
    }
    if (task.status === 'SUCCEEDED') {
      if (task.settleState === 'RESERVED' || task.settleState === 'UNKNOWN') {
        await this.settle(task, objectOf(task.resultJson), true);
      }
      return this.view(task.id);
    }
    if (task.status === 'FAILED') {
      return this.view(task.id);
    }
    if (!task.upstreamTaskId) {
      await this.prisma.modelTask.updateMany({
        where: { id: task.id, status: task.status },
        data: {
          status: 'UNKNOWN',
          settleState: 'UNKNOWN',
          errorMessage: '上游没有返回任务编号，请人工核对',
        },
      });
      return this.view(task.id);
    }
    const metering = parseMediaMetering(
      task.priceSnapshot,
      taskProvider(task.provider),
      task.modelKey,
    );
    const credentials = await this.upstreams.credentials(task.upstreamId);
    const adapter = adapterOf(credentials, metering);
    const result = await adapter.query(task.upstreamTaskId);
    if (result.status === 'SUCCEEDED') {
      await this.settle(task, result.result, false);
    } else if (result.status === 'FAILED') {
      await this.prisma.modelTask.update({
        where: { id: task.id },
        data: {
          status: 'FAILED',
          resultJson: toJsonInput(result.result),
          errorCode: result.errorCode || '',
          errorMessage: result.errorMessage || '上游任务失败',
          finishedAt: new Date(),
        },
      });
      await this.refund(task.id, result.errorMessage || '上游任务失败');
    } else {
      await this.prisma.modelTask.update({
        where: { id: task.id },
        data: {
          status: result.status === 'UNKNOWN' ? 'UNKNOWN' : 'RUNNING',
          resultJson: toJsonInput(result.result),
          errorMessage: result.errorMessage || '',
          ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
        },
      });
    }
    return this.view(task.id);
  }

  private async settle(
    task: TaskRow,
    result: Record<string, unknown>,
    assetsPersisted: boolean,
  ) {
    if (task.settleState === 'REFUNDED') return;
    if (task.status === 'SUCCEEDED' && task.settleState === 'SETTLED') return;
    const existingLines = await this.prisma.modelUsageLine.count({
      where: { taskId: task.id },
    });
    if (existingLines > 0) {
      await this.prisma.modelTask.updateMany({
        where: { id: task.id },
        data: {
          status: 'SUCCEEDED',
          settleState: 'SETTLED',
          finishedAt: new Date(),
        },
      });
      return;
    }
    const metering = parseMediaMetering(
      task.priceSnapshot,
      taskProvider(task.provider),
      task.modelKey,
    );
    const snapshot = objectOf(task.priceSnapshot);
    const rate = amount(snapshot.rate) || (await this.rate());
    const input = objectOf(task.requestJson);
    const cost = settleMedia(metering, rate, input, result);
    const reserved = amount(task.reservedPoints);
    const delta = Number((cost.points - reserved).toFixed(4));
    let charged = reserved;
    let message = cost.note;
    if (delta < 0) {
      const refunded = await this.adjustPoints(task, -delta);
      if (refunded) charged = cost.points;
    } else if (delta > 0) {
      try {
        await this.points.debit(task.userId, 'SPEND', delta, {
          scene: 'model_plaza',
          refType: 'media_task',
          refId: task.requestId,
          remark: `模型广场媒体任务 ${task.modelKey} 实际用量补扣`,
          idempotencyKey: `model_plaza_media:${task.requestId}:extra`,
        });
        charged = cost.points;
      } catch (error) {
        if (
          error instanceof BusinessException &&
          error.errorCode.code === ErrorCode.POINTS_INSUFFICIENT.code
        ) {
          await this.prisma.pointAccount
            .update({
              where: { userId: task.userId },
              data: { status: 'ARREARS', arrearsSince: new Date() },
            })
            .catch(() => undefined);
          message = `${message}；实际费用超出预扣，差额 ${delta} 积分已转欠费`;
        } else {
          throw error;
        }
      }
    }
    const log = await this.usage.log({
      userId: task.userId,
      catalogId: task.catalogId,
      upstreamId: task.upstreamId,
      provider: task.provider,
      modelKey: task.modelKey,
      source: task.source === 'API' ? 'API' : 'IN_APP',
      apiKeyId: task.apiKeyId,
      requestId: task.requestId,
      refId: task.requestId,
      endpoint: '/media/tasks',
      billingQuantity: cost.quantity,
      billingUnit: cost.billingUnit,
      pointsCost: charged,
      rmbCost: cost.rmb,
      status: 'SUCCESS',
      message,
    });
    for (const line of cost.lines) {
      await this.prisma.modelUsageLine.create({
        data: {
          usageLogId: log.id,
          taskId: task.id,
          userId: task.userId,
          catalogId: task.catalogId,
          upstreamId: line.unit === 'token' ? 0 : task.upstreamId,
          provider: line.unit === 'token' ? 'VolcengineArk' : task.provider,
          modelKey: task.modelKey,
          unit: line.unit,
          dimension: line.dimension,
          quantity: line.quantity,
          unitScale: line.unitScale,
          coefficient: line.coefficient,
          listUnitPriceRmb: line.listUnitPriceRmb,
          saleUnitPriceRmb: line.saleUnitPriceRmb,
          upstreamCostRmb: line.upstreamCostRmb,
          saleRmb: line.saleRmb,
          pointsCost: line.points,
          tierJson: toJsonInput(line.tier),
          settleState: 'SETTLED',
        },
      });
    }
    if (charged > 0) {
      await this.prisma.usageEvent
        .create({
          data: {
            userId: task.userId,
            code: 'model_plaza',
            quantityAmount: 1,
            occurredAt: new Date(),
            billed: 1,
            remark: `模型广场媒体任务 ${task.modelKey}（${task.provider}）`,
            module: 'model_plaza',
            operation: 'media-task',
            model: task.modelKey.slice(0, 128),
            pointsAmount: charged,
          },
        })
        .catch(() => undefined);
    }
    if (!assetsPersisted) {
      await this.persistAssets(task, result);
    }
    await this.prisma.modelTask.update({
      where: { id: task.id },
      data: {
        status: 'SUCCEEDED',
        settleState: 'SETTLED',
        chargedPoints: charged,
        rmbCost: cost.rmb,
        upstreamCostRmb: cost.upstreamCostRmb,
        resultJson: toJsonInput(result),
        errorMessage: message.slice(0, 500),
        finishedAt: new Date(),
      },
    });
  }

  private async adjustPoints(task: TaskRow, points: number): Promise<boolean> {
    const value = Number(points.toFixed(4));
    if (!(value > 0)) return true;
    try {
      let applied = false;
      await this.prisma.$transaction(async (tx) => {
        const flipped = await tx.modelTask.updateMany({
          where: { id: task.id, settleState: task.settleState },
          data: { settleState: 'SETTLED' },
        });
        if (!flipped.count) return;
        await this.points.refundTx(tx, task.userId, value, {
          scene: 'model_plaza',
          refType: 'media_task',
          refId: task.requestId,
          remark: `模型广场媒体任务 ${task.modelKey} 实际用量低于预扣，冲回差额`,
        });
        applied = true;
      });
      return applied;
    } catch {
      // 并发下已收敛；不重复退款
      return false;
    }
  }

  private async refund(taskId: number, reason: string) {
    const task = await this.prisma.modelTask.findUnique({
      where: { id: taskId },
    });
    if (!task) return;
    if (task.settleState !== 'RESERVED' && task.settleState !== 'UNKNOWN')
      return;
    const points = amount(task.reservedPoints);
    try {
      await this.prisma.$transaction(async (tx) => {
        const flipped = await tx.modelTask.updateMany({
          where: { id: task.id, settleState: task.settleState },
          data: {
            status: 'FAILED',
            settleState: 'REFUNDED',
            errorMessage: reason.slice(0, 500),
            finishedAt: new Date(),
          },
        });
        if (!flipped.count) return;
        if (points > 0) {
          await this.points.refundTx(tx, task.userId, points, {
            scene: 'model_plaza',
            refType: 'media_task',
            refId: task.requestId,
            remark: `模型广场媒体任务失败冲回：${reason}`.slice(0, 190),
          });
        }
      });
    } catch {
      // 已收敛
    }
  }

  private async persistBytes(
    task: TaskRow,
    bytes: Buffer,
    contentType: string,
  ): Promise<string> {
    const kind = contentType.includes('audio')
      ? 'audio'
      : kindOf(
          parseMediaMetering(
            task.priceSnapshot,
            taskProvider(task.provider),
            task.modelKey,
          ),
        );
    const ext = contentType.includes('wav')
      ? 'wav'
      : contentType.includes('mpeg') || contentType.includes('mp3')
        ? 'mp3'
        : 'bin';
    const name = `media-${task.id}.${ext}`;
    const path = `model-plaza/${task.userId}/${task.id}/${name}`;
    const saved = await this.assets.put({
      ownerUserId: task.userId,
      path,
      bytes,
      name,
      assetType: kind,
      bizRef: `model_task:${task.id}`,
      labels: ['model-plaza', task.provider],
    });
    await this.prisma.modelTaskAsset.create({
      data: {
        taskId: task.id,
        assetId: saved.assetId,
        kind,
        name,
        url: saved.url,
        status: 'SAVED',
      },
    });
    return saved.url;
  }

  private async persistAssets(task: TaskRow, result: Record<string, unknown>) {
    const metering = parseMediaMetering(
      task.priceSnapshot,
      taskProvider(task.provider),
      task.modelKey,
    );
    const urls: { url: string; kind: string }[] = [];
    const add = (value: unknown, kind: string) => {
      const url = text(value);
      if (url.startsWith('http')) urls.push({ url, kind });
    };
    for (const bag of [
      result,
      objectOf(result.content),
      objectOf(result.output),
      objectOf(result.result),
    ]) {
      add(bag.video_url, 'video');
      add(bag.image_url, 'image');
      add(bag.audio_url, 'audio');
      add(bag.url, kindOf(metering));
    }
    for (const key of ['video_urls', 'image_urls', 'audio_urls', 'urls']) {
      for (const item of Array.isArray(result[key])
        ? (result[key] as unknown[])
        : []) {
        add(item, kindOf(metering));
      }
    }
    for (const item of Array.isArray(result.data)
      ? (result.data as unknown[])
      : []) {
      const row = objectOf(item);
      add(row.url, kindOf(metering));
    }
    const seen = new Set<string>();
    for (const item of urls) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      const existing = await this.prisma.modelTaskAsset.findFirst({
        where: { taskId: task.id, upstreamUrl: item.url },
      });
      if (existing) continue;
      const ext = extensionOf(
        item.url,
        item.kind === 'video'
          ? 'mp4'
          : item.kind === 'image'
            ? 'png'
            : item.kind === 'audio'
              ? 'mp3'
              : 'bin',
      );
      const name = `media-${task.id}-${seen.size}.${ext}`;
      try {
        const response = await httpRequest<Uint8Array>(item.url, {
          method: 'GET',
          timeoutMs: 180_000,
          readAs: 'bytes',
          operation: 'model-plaza:media-asset-download',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const saved = await this.assets.put({
          ownerUserId: task.userId,
          path: `model-plaza/${task.userId}/${task.id}/${name}`,
          bytes: Buffer.from(response.data),
          name,
          assetType: item.kind,
          bizRef: `model_task:${task.id}`,
          labels: ['model-plaza', task.provider],
        });
        await this.prisma.modelTaskAsset.create({
          data: {
            taskId: task.id,
            assetId: saved.assetId,
            kind: item.kind,
            name,
            url: saved.url,
            upstreamUrl: item.url,
            expiresAt: new Date(Date.now() + 24 * 3600_000),
            status: 'SAVED',
          },
        });
      } catch (error) {
        await this.prisma.modelTaskAsset.create({
          data: {
            taskId: task.id,
            kind: item.kind,
            name,
            upstreamUrl: item.url,
            expiresAt: new Date(Date.now() + 24 * 3600_000),
            status: 'FAILED',
            message: (error instanceof Error
              ? error.message
              : '下载失败'
            ).slice(0, 200),
          },
        });
      }
    }
  }

  async view(id: number) {
    const task = await this.prisma.modelTask.findUnique({ where: { id } });
    if (!task) throw new BusinessException(ErrorCode.NOT_FOUND, '任务不存在');
    const [assets, catalog] = await Promise.all([
      this.prisma.modelTaskAsset.findMany({
        where: { taskId: id },
        orderBy: { id: 'asc' },
      }),
      this.prisma.modelCatalog.findUnique({
        where: { id: task.catalogId },
        select: { displayName: true, modelKey: true },
      }),
    ]);
    const metering = parseMediaMetering(
      task.priceSnapshot,
      taskProvider(task.provider),
      task.modelKey,
    );
    return {
      id: task.id,
      requestId: task.requestId,
      catalogId: task.catalogId,
      modelKey: task.modelKey,
      displayName: catalog?.displayName || task.modelKey,
      provider: task.provider,
      status: task.status,
      settleState: task.settleState,
      billingUnit: metering.unit,
      estimatedPoints: amount(task.estimatedPoints),
      chargedPoints: amount(task.chargedPoints),
      rmbCost: amount(task.rmbCost),
      upstreamCostRmb: amount(task.upstreamCostRmb),
      result: objectOf(task.resultJson),
      assets: assets.map((asset) => ({
        id: asset.id,
        assetId: asset.assetId,
        kind: asset.kind,
        name: asset.name,
        url: asset.url || asset.upstreamUrl,
        expiresAt: asset.expiresAt ? asset.expiresAt.toISOString() : null,
      })),
      error: task.errorMessage,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
      finishedAt: task.finishedAt ? task.finishedAt.toISOString() : null,
    };
  }

  async pendingTasks(limit: number) {
    return this.prisma.modelTask.findMany({
      where: {
        status: { in: ['QUEUED', 'RUNNING'] },
        updatedAt: { lt: new Date(Date.now() - 10_000) },
      },
      orderBy: { id: 'asc' },
      take: Math.max(1, limit),
      select: { id: true },
    });
  }

  async listTasks(
    user: CurrentUser,
    query: { page: number; pageSize: number; provider: string; status: string },
  ) {
    const { page, pageSize, offset } = pageParam(query.page, query.pageSize);
    const where = {
      userId: user.userId,
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.modelTask.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: offset,
        take: pageSize,
      }),
      this.prisma.modelTask.count({ where }),
    ]);
    const views = await Promise.all(rows.map((row) => this.view(row.id)));
    return pageOf(views, total, page, pageSize);
  }

  async usageLines(
    user: CurrentUser,
    query: {
      page: number;
      pageSize: number;
      provider: string;
      unit: string;
      modelKey: string;
      from: string;
      to: string;
    },
  ) {
    const { page, pageSize, offset } = pageParam(query.page, query.pageSize);
    const range: Record<string, Date> = {};
    if (query.from) {
      const from = new Date(query.from);
      if (!Number.isNaN(from.getTime())) range.gte = from;
    }
    if (query.to) {
      const to = new Date(query.to);
      if (!Number.isNaN(to.getTime())) {
        to.setHours(23, 59, 59, 999);
        range.lte = to;
      }
    }
    const where = {
      userId: user.userId,
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.unit ? { unit: query.unit } : {}),
      ...(query.modelKey ? { modelKey: query.modelKey } : {}),
      ...(Object.keys(range).length ? { createdAt: range } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.modelUsageLine.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: offset,
        take: pageSize,
      }),
      this.prisma.modelUsageLine.count({ where }),
    ]);
    return pageOf(
      rows.map((row) => ({
        id: row.id,
        taskId: row.taskId,
        provider: row.provider,
        modelKey: row.modelKey,
        unit: row.unit,
        dimension: row.dimension,
        quantity: amount(row.quantity),
        unitScale: amount(row.unitScale) || 1,
        coefficient: amount(row.coefficient) || 1,
        listUnitPriceRmb: amount(row.listUnitPriceRmb),
        saleUnitPriceRmb: amount(row.saleUnitPriceRmb),
        upstreamCostRmb: amount(row.upstreamCostRmb),
        saleRmb: amount(row.saleRmb),
        pointsCost: amount(row.pointsCost),
        settleState: row.settleState,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    );
  }

  async listTools() {
    const [rows, upstreams] = await Promise.all([
      this.prisma.modelCatalog.findMany({
        where: {
          OR: [
            { provider: 'MediaKit' },
            { provider: 'VolcengineArk' },
            { provider: 'DoubaoSpeech' },
          ],
        },
        orderBy: [{ sort: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.modelUpstream.findMany({
        select: { id: true, name: true, enabled: true, keyCipher: true },
      }),
    ]);
    const upstreamMap = new Map(upstreams.map((row) => [row.id, row]));
    return {
      list: rows.map((row) => {
        const upstream = upstreamMap.get(row.upstreamId);
        const available = Boolean(
          row.enabled && upstream?.enabled && upstream?.keyCipher,
        );
        return {
          id: row.id,
          upstreamId: row.upstreamId,
          upstreamName: upstream?.name ?? '',
          provider: row.provider,
          modelKey: row.modelKey,
          displayName: row.displayName || row.modelKey,
          category: row.category as
            | 'video'
            | 'image'
            | 'audio'
            | 'text'
            | 'embedding'
            | 'threeD'
            | 'other',
          billingUnit: row.billingUnit as MediaMetering['unit'],
          metering: objectOf(row.metering),
          enabled: row.enabled,
          available,
          unavailableReason: available
            ? ''
            : !upstream
              ? '未关联上游渠道'
              : !upstream.enabled
                ? '上游渠道已停用'
                : !upstream.keyCipher
                  ? '上游渠道未配置 Key'
                  : '该工具未上架',
          updatedAt: row.updatedAt.toISOString(),
        };
      }),
    };
  }

  async importTools(userId: string, upstreamId: number) {
    return importMediaTools(this.prisma, upstreamId, userId);
  }

  async saveTool(
    userId: string,
    id: number,
    body: {
      enabled: boolean;
      billingUnit: MediaMetering['unit'];
      metering: Record<string, unknown>;
    },
  ) {
    const row = await this.prisma.modelCatalog.findUnique({ where: { id } });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '工具不存在');
    const provider = taskProvider(row.provider);
    const metering = {
      ...body.metering,
      provider,
      tool: text(body.metering.tool) || row.modelKey,
    };
    const parsed = parseMediaMetering(metering, provider, row.modelKey);
    await this.prisma.modelCatalog.update({
      where: { id },
      data: {
        billingUnit: body.billingUnit,
        metering: toJsonInput({
          ...metering,
          unit: body.billingUnit,
          unitScale: parsed.unitScale,
          salePriceRmb: parsed.salePriceRmb,
          listPriceRmb: parsed.listPriceRmb,
        }),
        quotaType: body.billingUnit === 'token' ? 'TOKEN' : 'CALL',
        callRmbPrice: parsed.listPriceRmb,
        minimumRmb: parsed.minChargeRmb,
        enabled: body.enabled,
      },
    });
    await this.prisma.auditLog
      .create({
        data: {
          userId,
          action: body.enabled
            ? 'MODEL_MEDIA_TOOL_ENABLE'
            : 'MODEL_MEDIA_TOOL_DISABLE',
          detail: `#${id} ${row.provider}/${row.modelKey}`,
        },
      })
      .catch(() => undefined);
    const tools = await this.listTools();
    return tools.list.find((item) => item.id === id)!;
  }

  metaOf(row: { provider: string; modelKey: string; metering: unknown }) {
    return mediaMetaOf(this.meteringOf(row));
  }
}
