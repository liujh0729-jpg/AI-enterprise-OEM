import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import type { ModelUpstreamService } from '../model-plaza/upstream.service';
import { httpRequest } from '../http/transport';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { text } from '../common/api';
import {
  buildUpstreamPayload,
  countItems,
  matrixOf,
  nextCursorOf,
  requestIdOf,
  type MatrixRow,
  type TrialInput,
} from './api-plaza.matrix';
import {
  computeApCost,
  isAccountingPending,
  toAmount,
} from './api-plaza.pricing';
import { readApPolicy } from './api-plaza.policy';
import { ApiUsageService, type ApSource } from './usage.service';

/** 计量目录行（Decimal 字段按 unknown 收口）。 */
export type CallableRow = {
  id: number;
  upstreamId: number;
  provider: string;
  platform: string;
  operation: string;
  billingUnit: string;
  locator: string;
  idField: string;
  listKey: string;
  upstreamPath: string;
  priceRmb: unknown;
  costAwcoin: unknown;
  costRmb: unknown;
  minimumRmb: unknown;
  freeCallsDaily: number;
  enabled: boolean;
};

export type CallOutcome = {
  /** 上游 HTTP 状态：对外网关原样回传，保证与上游契约一致 */
  httpStatus: number;
  ok: boolean;
  /** 上游响应正文（原样，不改写） */
  rawText: string;
  parsed: unknown;
  requestId: string;
  taskId: string;
  nextCursor: string;
  itemCount: number;
  emptyResult: boolean;
  pointsCost: number;
  rmbCost: number;
  costRmb: number;
  settleState: string;
  elapsedMs: number;
  logId: number;
  message: string;
};

const DEFAULT_TIMEOUT_MS = 30_000;
/** 评论与搜索翻页略慢，给到 45 秒；再长就交给客户端超时。 */
const SLOW_TIMEOUT_MS = 45_000;

/**
 * 背靠背执行器：一次调用 = 预扣积分 → 打上游 → 结算/冲回 → 落一行流水。
 *
 * 站内试用、对外 `/v1/media/**` 网关、MCP 与 AWBotDSH 积分通道全部走这里，
 * 计费口径因此只有一处实现。上游响应原样回传，不做二次封装。
 */
export class ApiCallService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly settings: PointsSettingsService,
    private readonly upstreams: ModelUpstreamService,
    private readonly usage: ApiUsageService,
  ) {}

  /** 目录行 + 矩阵默认值 → 映射用的矩阵形状。 */
  private matrixRow(row: CallableRow): MatrixRow {
    const base = matrixOf(row.platform, row.operation);
    return {
      platform: row.platform as MatrixRow['platform'],
      operation: row.operation as MatrixRow['operation'],
      templateKey: base?.templateKey ?? `${row.platform}:${row.operation}`,
      method: base?.method ?? 'POST',
      credential: base?.credential ?? 'header',
      name: row.provider,
      summary: '',
      docUrl: base?.docUrl || '',
      tags: [],
      locator: (row.locator ||
        base?.locator ||
        'id_or_url') as MatrixRow['locator'],
      idField: row.idField || base?.idField || '',
      listKey: row.listKey || base?.listKey || '',
      upstreamPath: row.upstreamPath || base?.upstreamPath || '',
      params: base?.params || [],
      notices: [],
    };
  }

  private timeoutOf(operation: string): number {
    return operation === 'comments' || operation === 'search'
      ? SLOW_TIMEOUT_MS
      : DEFAULT_TIMEOUT_MS;
  }

  /**
   * 执行一次计量调用。
   * @param row 目录行（须已上架）
   * @param input 归一入参
   * @param principal 调用者与来源
   */
  async invoke(
    row: CallableRow,
    input: TrialInput,
    principal: { userId: string; source: ApSource; apiKeyId?: number | null },
    signal?: AbortSignal,
  ): Promise<CallOutcome> {
    if (!row.enabled) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '该接口未上架，暂不可调用',
      );
    }
    const item = this.matrixRow(row);
    // SerpAPI 等自带固定端点的模板允许目录行不存上游路径，由转发层按模板给出。
    if (!item.upstreamPath && item.platform !== 'google') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该接口没有配置上游路径，请联系管理员在「API 广场」补齐',
      );
    }
    const payload = buildUpstreamPayload(item, input);
    const [rate, policy] = await Promise.all([
      this.settings.view().then((view) => view.rate),
      readApPolicy(this.prisma),
    ]);
    const planned = computeApCost(row, rate, 1);
    await this.usage.assertCanCall(principal.userId, planned, policy);

    const usedToday = await this.usage.freeUsedToday(principal.userId, row.id);
    const free = this.usage.freeQuotaHits(row.freeCallsDaily, usedToday);
    const cost = free ? { ...planned, points: 0, rmb: planned.rmb } : planned;
    const requestId = randomUUID();
    const isPaging = Boolean(text(input.cursor));

    // 先落 PENDING 行：任何一步崩溃，积分账本里都能找到带 requestId 的业务行
    const logId = await this.usage.open({
      userId: principal.userId,
      catalogId: row.id,
      upstreamId: row.upstreamId,
      provider: row.provider,
      platform: row.platform,
      operation: row.operation,
      source: principal.source,
      apiKeyId: principal.apiKeyId ?? null,
      path: item.upstreamPath,
      requestId,
      isPaging,
      cost,
      settleState: free ? 'FREE' : 'PENDING',
    });

    let pointTxId = 0;
    if (!free && cost.points > 0) {
      pointTxId = await this.usage.reserve(
        principal.userId,
        requestId,
        cost,
        row,
        principal.source,
      );
      await this.usage.attachTx(logId, pointTxId);
    }

    const startedAt = Date.now();
    let upstream: {
      status: number;
      ok: boolean;
      text: string;
      headers: Headers;
    };
    try {
      upstream = await this.forward(row, item.upstreamPath, payload, signal);
    } catch (error) {
      // 传输层失败：没有上游响应也没有调用记录可查，按「用户没拿到结果」冲回，
      // 偶发「上游其实已扣但我方不可知」的成本由平台吸收——比让用户为拿不到的数据付费更合理。
      const message = error instanceof Error ? error.message : '上游请求失败';
      await this.usage.refund(logId, `网络异常：${message}`);
      await this.usage.writeUsageEvent({
        userId: principal.userId,
        row,
        source: principal.source,
        requestId,
        points: 0,
        txId: 0,
        billed: 0,
        remark: `API 广场网络异常已冲回：${message}`,
      });
      if (principal.apiKeyId) await this.usage.touchKey(principal.apiKeyId);
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        `上游接口暂时不可达：${message}。本次预扣已冲回，若稍后看到一条扣费又一条退款，属正常对账结果`,
      );
    }
    const elapsedMs = Date.now() - startedAt;

    let parsed: unknown = null;
    try {
      parsed = upstream.text ? JSON.parse(upstream.text) : null;
    } catch {
      parsed = null;
    }
    const headerRequestId = upstream.headers.get('x-request-id') || '';
    const headerTaskId = upstream.headers.get('x-task-id') || '';
    const foundTaskId =
      headerTaskId || text((parsed as { task_id?: unknown } | null)?.task_id);
    const foundRequestId = headerRequestId || requestIdOf(parsed) || requestId;

    if (!upstream.ok) {
      // 502/504 是「查询失败但可能已计费」：有调用记录句柄就保留扣分交给对账，没有才冲回
      const checkable =
        (upstream.status === 502 || upstream.status === 504) &&
        Boolean(foundTaskId);
      if (!checkable) {
        await this.usage.refund(logId, `上游返回 HTTP ${upstream.status}`);
      } else {
        await this.usage.close(logId, {
          settleState: 'PENDING',
          taskId: foundTaskId,
          message: `上游返回 HTTP ${upstream.status}，正在核对该次调用是否已计费`,
        });
      }
      await this.usage.writeUsageEvent({
        userId: principal.userId,
        row,
        source: principal.source,
        requestId,
        points: checkable ? cost.points : 0,
        txId: checkable ? pointTxId : 0,
        billed: checkable ? 1 : 0,
        remark: `API 广场调用失败（HTTP ${upstream.status}）`,
      });
      if (principal.apiKeyId) await this.usage.touchKey(principal.apiKeyId);
      return {
        httpStatus: upstream.status,
        ok: false,
        rawText: upstream.text,
        parsed,
        requestId: foundRequestId,
        taskId: foundTaskId,
        nextCursor: '',
        itemCount: 0,
        emptyResult: false,
        pointsCost: checkable ? toAmount(cost.points) : 0,
        rmbCost: checkable ? toAmount(cost.rmb) : 0,
        costRmb: 0,
        settleState: checkable ? 'PENDING' : 'REFUNDED',
        elapsedMs,
        logId,
        message: `上游返回 HTTP ${upstream.status}`,
      };
    }

    const itemCount = countItems(parsed, item);
    const nextCursor = nextCursorOf(parsed);
    const pending = isAccountingPending(
      upstream.headers.get('x-uniapi-accounting'),
    );
    const settleState = free ? 'FREE' : pending ? 'PENDING' : 'SETTLED';
    await this.usage.close(logId, {
      settleState,
      status: 'SUCCESS',
      taskId: foundTaskId,
      itemCount,
      emptyResult: itemCount === 0,
      elapsedMs,
      message: pending
        ? '上游正在结算本次费用，系统会自动核对，不会重复扣费'
        : free
          ? '命中每日免费额度，本次未扣积分'
          : '',
    });
    if (!free) {
      await this.usage.writeUsageEvent({
        userId: principal.userId,
        row,
        source: principal.source,
        requestId,
        points: cost.points,
        txId: pointTxId,
        billed: 1,
      });
    } else {
      await this.usage.writeUsageEvent({
        userId: principal.userId,
        row,
        source: principal.source,
        requestId,
        points: 0,
        txId: 0,
        billed: 0,
        remark: 'API 广场命中每日免费额度',
      });
    }
    if (principal.apiKeyId) await this.usage.touchKey(principal.apiKeyId);

    return {
      httpStatus: 200,
      ok: true,
      rawText: upstream.text,
      parsed,
      requestId: foundRequestId,
      taskId: foundTaskId,
      nextCursor,
      itemCount,
      emptyResult: itemCount === 0,
      pointsCost: free ? 0 : toAmount(cost.points),
      rmbCost: free ? 0 : toAmount(cost.rmb),
      costRmb: toAmount(cost.costRmb),
      settleState,
      elapsedMs,
      logId,
      message: '',
    };
  }

  /** 带凭据转发：出站一律经统一 httpRequest（网络收口红线），返回原样响应。 */
  private async forward(
    row: CallableRow,
    path: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ status: number; ok: boolean; text: string; headers: Headers }> {
    const item = this.matrixRow(row);
    const credentials = await this.upstreams.credentials(row.upstreamId);
    const base = String(credentials.baseUrl || '').replace(/\/+$/, '');
    // 模板自带固定端点（SerpAPI 的 /search.json）时，目录行可以不存上游路径。
    const target = path || (item.platform === 'google' ? '/search.json' : '');
    const url = new URL(
      `${base}${target.startsWith('/') ? target : `/${target}`}`,
    );
    if (item.method === 'GET') {
      for (const [key, value] of Object.entries(payload)) {
        // 查询串只收标量；对象/数组参数属于 POST JSON 体，不在这里序列化。
        if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          url.searchParams.set(key, String(value));
        }
      }
      if (item.credential === 'query') {
        url.searchParams.set('api_key', credentials.apiKey);
      }
    }
    const result = await httpRequest<string>(url.toString(), {
      method: item.method,
      headers: {
        Accept: 'application/json',
        ...(item.method === 'POST'
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(item.credential === 'header'
          ? credentials.protocol === 'anthropic'
            ? { 'x-api-key': credentials.apiKey }
            : { Authorization: `Bearer ${credentials.apiKey}` }
          : {}),
      },
      ...(item.method === 'POST' ? { body: JSON.stringify(payload) } : {}),
      signal,
      timeoutMs: this.timeoutOf(row.operation),
      readAs: 'text',
      operation: 'api-plaza:relay',
    });
    return {
      status: result.status,
      ok: result.ok,
      text: result.data,
      headers: result.headers,
    };
  }
}

/** 上游 402 是「平台 Key 的钱包不够」，对外不能报成用户的余额问题；网关按此改状态码。 */
export const UPSTREAM_STATUS_MAP: Record<number, number> = {
  402: 503,
  429: 429,
  503: 503,
};
