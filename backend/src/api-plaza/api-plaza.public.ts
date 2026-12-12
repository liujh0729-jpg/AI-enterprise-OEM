import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { ErrorCode } from '../common/error-code';
import { matrixOf, publicPathOfRow } from './api-plaza.matrix';
import { text } from '../common/api';
import { isLocalApiKey, parseLocalApiKey } from '../model-plaza/localapi';

/**
 * 对外通道：`POST /v1/media/{platform}/{operation}`，与上游 **同路径同契约**。
 *
 * 之所以照抄上游而不另设计一套信封：
 * 1. 用户从上游迁到本站只改 base URL 与 Key，代码零改动（转售的本意）；
 * 2. AWBotDSH 的「平台积分」与「AIPDD 直连」两条通道因此共用一份客户端逻辑；
 * 3. 空结果计费、游标续页、`accounting: pending` 这些容易被"善意误读"的语义原样传递。
 *
 * 鉴权接受 `ek_`（平台签发 Key，受日限额与积分额度约束）与 `lk_`（站内派生令牌）。
 */
type Principal = {
  userId: string;
  apiKeyId: number | null;
  internal: boolean;
  /** 客户端标识：AWBotDSH 带 x-client: awbotdsh 时用量记成 DSH，便于台账分列 */
  fromDsh: boolean;
};

function bearerToken(header: string | undefined): string | undefined {
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(header ?? '');
  return match?.[1];
}

/** OpenAI 风格错误体：外部 SDK 只认这个形状，不能套本站 `code/message/data` 信封。 */
function errorResponse(
  status: number,
  message: string,
  type = 'invalid_request_error',
  code: string | null = null,
): Response {
  return new Response(
    JSON.stringify({ error: { message, type, code, param: null } }),
    {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    },
  );
}

function json(text_: string, status: number): Response {
  return new Response(text_, {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function registerApiPlazaPublic(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  const plaza = services.apiPlaza;

  const authenticate = async (
    c: Context<ApiEnv>,
  ): Promise<Principal | Response> => {
    const token =
      c.req.header('x-api-key') || bearerToken(c.req.header('authorization'));
    if (!token) {
      return errorResponse(
        401,
        '缺少 API Key：请在 Authorization: Bearer <key> 或 x-api-key 头里提供',
        'authentication_error',
        'missing_api_key',
      );
    }
    if (isLocalApiKey(token)) {
      const userId = parseLocalApiKey(token);
      if (!userId) {
        return errorResponse(
          401,
          '内置凭据无效',
          'authentication_error',
          'invalid_api_key',
        );
      }
      return { userId, apiKeyId: null, internal: true, fromDsh: false };
    }
    const keyHash = createHash('sha256').update(token).digest('hex');
    const row = await services.prisma.apiKey.findFirst({
      where: { keyHash, status: 'ACTIVE' },
    });
    if (!row) {
      return errorResponse(
        401,
        'API Key 无效或已吊销',
        'authentication_error',
        'invalid_api_key',
      );
    }
    const account = await services.prisma.account.findUnique({
      where: { id: Number(row.userId) },
      select: { status: true },
    });
    if (!account || account.status !== 'ACTIVE') {
      return errorResponse(
        403,
        '账号不可用',
        'permission_error',
        'account_inactive',
      );
    }
    const rateLimitDay = Number(row.rateLimitDay || 0);
    if (rateLimitDay > 0) {
      const used = await plaza.usage.todayCallsByKey(row.id);
      if (used >= rateLimitDay) {
        return errorResponse(
          429,
          `该 API Key 今日调用已达上限（${rateLimitDay} 次），请明天再试`,
          'rate_limit_error',
          'rate_limit_exceeded',
        );
      }
    }
    if (row.pointsQuota !== null && row.pointsQuota !== undefined) {
      const quota = Number(row.pointsQuota);
      if (Number.isFinite(quota)) {
        const spent = await plaza.usage.pointsUsedByKey(row.id);
        if (spent >= quota) {
          return errorResponse(
            402,
            `该 API Key 的积分额度已用完（${quota} 积分），请在「模型服务 → API Key 管理」调高额度或重置`,
            'insufficient_quota',
            'points_quota_exhausted',
          );
        }
      }
    }
    const client = text(c.req.header('x-client')).trim().toLowerCase();
    return {
      userId: row.userId,
      apiKeyId: row.id,
      internal: false,
      fromDsh: client === 'awbotdsh',
    };
  };

  // 按目录动态匹配：媒体接口沿用上游同名路径，Google 搜索等模板为 /v1/<platform>/<operation>。
  const dispatch = async (c: Context<ApiEnv>) => {
    const path = c.req.path.replace(/\/+$/, '');
    const principal = await authenticate(c);
    if (principal instanceof Response) return principal;
    if (
      !(await services.feature.toggle.isOpen('api-plaza', principal.userId))
    ) {
      return errorResponse(
        403,
        'API 广场已被管理员关闭',
        'permission_error',
        'feature_closed',
      );
    }
    const rows = await services.prisma.apiCatalog.findMany({
      where: { enabled: true },
      orderBy: { id: 'asc' },
    });
    const row = rows.find((item) => publicPathOfRow(item) === path);
    if (!row) {
      return errorResponse(
        404,
        `不支持的接口：${c.req.method} ${path}；可用接口见 GET /v1/media`,
        'invalid_request_error',
        'unknown_endpoint',
      );
    }
    const item = matrixOf(row.platform, row.operation);
    // 方法必须与模板一致：GET 模板不接受 JSON 体，POST 模板不接受查询串。
    if (item && item.method !== c.req.method) {
      return errorResponse(
        405,
        `接口 ${path} 只接受 ${item.method}`,
        'invalid_request_error',
        'method_not_allowed',
      );
    }
    let body: Record<string, unknown> = {};
    if (c.req.method === 'GET') {
      body = { ...c.req.query() };
    } else {
      try {
        const raw = await c.req.text();
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        return errorResponse(
          400,
          '请求体不是合法 JSON',
          'invalid_request_error',
          'invalid_json',
        );
      }
    }
    let outcome;
    try {
      outcome = await plaza.calls.invoke(
        row,
        {
          // 媒体接口用 keyword；Google 搜索模板用上游的 q。
          keyword: text(body.keyword || body.q),
          id: text(
            body.note_id ||
              body.aweme_id ||
              body.user_id ||
              body.sec_user_id ||
              body.username,
          ),
          url: text(body.url),
          parentId: text(body.parent_id),
          commentId: text(body.comment_id),
          type: text(body.type),
          cursor: text(body.cursor),
          includeVideoUrl: body.include_video_url === true,
        },
        {
          userId: principal.userId,
          source: principal.fromDsh ? 'DSH' : 'API',
          apiKeyId: principal.apiKeyId,
        },
        c.req.raw.signal,
      );
    } catch (error) {
      const code =
        error instanceof Error && 'errorCode' in error
          ? (error as { errorCode: { code: number } }).errorCode.code
          : 0;
      const message = error instanceof Error ? error.message : '调用失败';
      if (
        code === ErrorCode.POINTS_INSUFFICIENT.code ||
        code === ErrorCode.POINTS_ARREARS.code
      ) {
        return errorResponse(
          402,
          message,
          'insufficient_quota',
          'insufficient_points',
        );
      }
      if (code === ErrorCode.RATE_LIMITED.code) {
        return errorResponse(429, message, 'rate_limit_error', 'rate_limited');
      }
      if (code === ErrorCode.NOT_FOUND.code) {
        return errorResponse(
          404,
          message,
          'invalid_request_error',
          'interface_not_found',
        );
      }
      if (code === ErrorCode.SERVICE_UNAVAILABLE.code) {
        return errorResponse(
          503,
          message,
          'upstream_error',
          'upstream_unavailable',
        );
      }
      return errorResponse(
        400,
        message,
        'invalid_request_error',
        'bad_request',
      );
    }
    // 上游成功：原样回传正文，并带上与上游同名的追踪头
    if (outcome.ok) {
      return new Response(outcome.rawText, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Request-ID': outcome.requestId,
          // 让客户端（含 AWBotDSH）能把「这次到底扣了多少积分」原样转述给用户，
          // 而不是等用户去用量页反查；待核销时回 0 并带 pending 头。
          'X-Points-Cost': String(outcome.pointsCost),
          ...(outcome.taskId ? { 'X-Task-ID': outcome.taskId } : {}),
          ...(outcome.settleState === 'PENDING'
            ? { 'X-UniAPI-Accounting': 'pending' }
            : {}),
        },
      });
    }
    // 上游失败：透传上游错误体；上游 402 是「平台 Key 的钱包不够」，不能报成用户的问题
    const status = outcome.httpStatus === 402 ? 503 : outcome.httpStatus || 502;
    const body_ =
      outcome.rawText ||
      JSON.stringify({ error: { message: outcome.message } });
    return json(body_, status);
  };
  // 媒体接口是 POST + JSON 体；Google 搜索模板是 GET + 查询串。两条都进同一个执行器。
  app.post('/v1/media/*', dispatch);
  app.get('/v1/google/search', dispatch);

  // 目录发现：与上游 /v1/models 同思路，只出已上架接口，字段用 snake_case 对外
  app.get('/v1/media', async (c) => {
    const principal = await authenticate(c);
    if (principal instanceof Response) return principal;
    if (
      !(await services.feature.toggle.isOpen('api-plaza', principal.userId))
    ) {
      return errorResponse(
        403,
        'API 广场已被管理员关闭',
        'permission_error',
        'feature_closed',
      );
    }
    const rows = await services.prisma.apiCatalog.findMany({
      where: { enabled: true },
      orderBy: [{ sort: 'desc' }, { id: 'asc' }],
    });
    const rate = (await services.points.settings.view()).rate;
    return c.json({
      object: 'list',
      data: rows.map((row) => ({
        template_key:
          matrixOf(row.platform, row.operation)?.templateKey ??
          `${row.platform}:${row.operation}`,
        method: matrixOf(row.platform, row.operation)?.method ?? 'POST',
        platform: row.platform,
        operation: row.operation,
        path: publicPathOfRow(row),
        name: row.name,
        locator: row.locator,
        id_field: row.idField,
        list_key: row.listKey,
        billing_unit: row.billingUnit,
        price_rmb: Number(row.priceRmb ?? 0),
        unit_points: Number((Number(row.priceRmb ?? 0) * rate).toFixed(4)),
        free_calls_daily: row.freeCallsDaily,
      })),
    });
  });
}
