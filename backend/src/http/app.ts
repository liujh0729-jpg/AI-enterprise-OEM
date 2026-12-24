import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { randomUUID } from 'node:crypto';
import { MCP_ENDPOINT_PATH, endpoints } from '@enterprise/contracts';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { runInRequestContext, currentRequest } from '../common/request-context';
import { resolveSiteUrl } from '../common/site-url';
import { AuthService } from '../auth/auth.service';
import {
  registerUpstreamTokenResolver,
  registerBaseDataTokenResolver,
} from '../common/upstream-token';
import {
  registerSessionRoutes,
  sessionToken,
  SESSION_COOKIE,
  LEGACY_SESSION_COOKIE,
} from '../auth/session';
import { issueSsoSession } from '../auth/token';
import { registerDevSessionRoutes } from '../auth/dev-session';
import {
  createAccountModule,
  registerAccountBusinessRoutes,
  registerAccountRoutes,
} from '../account/account.routes';
import {
  createPlatformModule,
  registerPlatformAdminRoutes,
  registerPlatformPublicRoutes,
} from '../platform/platform.routes';
import { registerQxyAdminRoutes } from '../qixiangyun/qxy-admin.routes';
import { registerCapabilityAdminRoutes } from '../capability/capability-admin.routes';
import {
  createPointsModule,
  registerPointsRoutes,
  registerPointsPublicRoutes,
} from '../points/points.routes';
import {
  createServicePackageModule,
  registerServicePackageRoutes,
} from '../service-package/service-package.routes';
import { registerRoutes } from './routes';
import { registerAutomationRoutes } from './automation-routes';
import { featureGateMiddleware } from '../feature/feature-gate.middleware';
import { toolLaunchGateMiddleware } from '../tool-launch/tool-launch-gate.middleware';
import {
  TOOL_LAUNCH_PUBLIC_PREFIXES,
  toolLaunchMeterMiddleware,
} from '../tool-launch/tool-launch.meter.middleware';
import { rbacMiddleware } from '../rbac/rbac.middleware';
import { publishReviewMiddleware } from '../moderation/publish-review.middleware';
import { registerPublishReviewRoutes } from '../moderation/publish-review.routes';
import { registerMcpRoutes } from '../mcp/mcp-routes';
import { registerLivecodePublic } from '../livecode/livecode.public';
import { registerGeoSitePublic } from '../geo-site/geo-site.public';
import { registerServiceDeskPublic } from '../service-desk/service-desk.public';
import { registerSurveyPublic } from '../survey/survey.public';
import { registerQuizPublic } from '../quiz/quiz.public';
import { registerMechanismPublic } from '../mechanisms/mechanism.public';
import { registerAssetFolderPublic } from '../content/asset-folder.public';
import { registerScrmPublic } from '../wecom-scrm/scrm-callback';
import { registerScrmSidebarPublic } from '../wecom-scrm/scrm-sidebar.service';
import { registerGapsPublic } from '../gaps/gaps.public';
import { registerModelPlazaPublic } from '../model-plaza/model-plaza.public';
import { registerApiPlazaPublic } from '../api-plaza/api-plaza.public';
import { registerHardwarePublic } from '../hardware/hardware.public';
import { registerRpaChromePublic } from '../rpa/rpa-chrome.public';
import {
  registerBotHostPublic,
  registerAWBotPublic,
  registerAWBotDSHPublic,
} from '../bot-host/bot-host.public';
import { registerRemoteBindPublic } from '../remote-bind/remote-bind.public';
import { registerHardwareMachineRoutes } from '../hardware/hardware.machine';
import { registerWechatMpPublic } from '../wechat-mp/wechat-mp.public';
import { registerKnowledgePayPublic } from '../knowledge-pay/kp.public';
import { registerOnsitePublic } from '../onsite/onsite.public';
import { registerOnsiteStaffApi } from '../onsite/onsite.staff-api';
import { registerOnsiteAgentApi } from '../onsite/onsite.agent-api';
import { registerOnsiteUpload } from '../onsite/onsite.upload';
import { registerRentalPublic } from '../rental/rental.public';
import { registerRentalUpload } from '../rental/rental.upload';
import { registerParkPublic } from '../park/park.public';
import { registerParkUpload } from '../park/park.upload';
import { registerBrandPublic } from '../brand-mall/brand.public';
import { registerTakeoutPublic } from '../takeout/takeout.public';
import { registerMarketplacePublic } from '../marketplace/mp.public';
import { registerMarketplaceBuyerApi } from '../marketplace/mp.buyer.routes';
import { registerMarketplaceMerchantApi } from '../marketplace/mp.merchant.routes';
import { registerCardShopPublic } from '../card-shop/card-shop.public';
import { registerKuaidiPublic } from '../kuaidi/kuaidi.public';
import { registerCirclePublic } from '../circle/circle.public';
import { registerErrandPublic } from '../errand/errand.public';
import { registerDigitalHumanPublic } from '../digital-human/dh.public';
import { registerHealthPublic } from '../health/health.public';
import { registerHealthStaffPublic } from '../health/health.staff.public';
import { registerMiniProgramPublic } from '../miniprogram/miniprogram.public';
import { McpService } from '../mcp/mcp.service';
import { handleError, validationHook } from './error-handler';
import { bearerApiKey } from '../mcp/mcp-auth';
import { agentIntentMiddleware } from '../agent-memory/agent-memory.middleware';
import { maintenanceMiddleware } from '../upgrade/upgrade.middleware';
import type { Services } from './services';
import type { Context, Input } from 'hono';
import type { ApiEnv } from './types';

export function canonicalPath(path: string) {
  return path.replace(/^\/api\/backend(?=\/|$)/, '') || '/';
}
export function requestBodyLimit(path: string) {
  const canonical = canonicalPath(path).replace(/\/+$/, '');
  if (
    canonical === '/enterprise/identity/provider-application/attachments' ||
    canonical === '/enterprise/flex/onboardings/attachments'
  )
    return 16 * 1024 * 1024;
  // 内容创作的素材上传：与业务侧 UPLOAD_MAX_BYTES 对齐，单件上限 1GB
  if (canonical === '/enterprise/content/uploads') return 1024 * 1024 * 1024;
  // 创意社区运行表单的输入图：Comfy Cloud 对 >50MiB 的图片输入直接拒收，取到 50MB 即可
  if (canonical === '/enterprise/community/uploads') return 50 * 1024 * 1024;
  // 平台升级包：Release 源码包可能到数百 MB，与 UpgradePackageService 的 512MB 上限对齐
  if (canonical === '/enterprise/admin/upgrade/upload')
    return 512 * 1024 * 1024;
  // 数字资产直传本站 OSS 的接口：业务侧上限 1GB（MEDIA_DOWNLOAD_MAX_BYTES，与 content.controller 的
  // UPLOAD_MAX_BYTES 一致），这里必须放到同级，否则 12MB 默认值会先拦一刀，用户看到的是没有说明的 413。
  if (canonical === '/enterprise/content/digital-assets/upload')
    return 1024 * 1024 * 1024;
  // 数字人小程序顾客端上传（头像/素材）：与 dh.public 的 UPLOAD_LIMIT_BYTES=100MB 对齐。
  if (canonical === '/api/public/digital-human/upload')
    return 100 * 1024 * 1024;
  return 12 * 1024 * 1024;
}
/**
 * 来源校验：白名单 + 管理员配置的站点域名 + 同源（Origin 主机 = X-Forwarded-Host/Host）始终放行；
 * 开发态再放宽 loopback 与内网来源，生产不放宽，避免削弱 CSRF 防护。
 */
function originAllowed(
  origin: string | undefined,
  origins: string[],
  hosts: (string | undefined)[] = [],
  siteOrigin = '',
) {
  if (!origin) return false;
  // 浏览器扩展（本地 Chrome 插件）的设备通道请求来自 chrome-extension://<id>：
  // 它不带业务会话、只走设备令牌，来源本身不是 CSRF 面，放行以便预检通过。
  if (origin.startsWith('chrome-extension://')) return true;
  if (origins.includes(origin)) return true;
  // 站点域名在后台改过就立刻生效，不必回来重启或改环境变量
  if (siteOrigin && origin === siteOrigin) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    // 同源放行：Next/Nginx 转发时 Origin 与原始 Host 一致（局域网 IP、预览域名都适用）
    if (hosts.some((host) => host && host.split(',')[0].trim() === url.host)) {
      return true;
    }
    if (
      process.env.NODE_ENV === 'production' ||
      process.env.ENTERPRISE_ENV === 'production'
    ) {
      return false;
    }
    if (['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)) {
      return true;
    }
    // 开发态还会用局域网 / Tailscale / .local 访问前端，放行这些内网来源
    if (/\.local$/i.test(url.hostname)) return true;
    const parts = url.hostname.split('.').map((item) => Number(item));
    if (parts.length !== 4 || parts.some((item) => !Number.isInteger(item))) {
      return false;
    }
    const [a, b] = parts;
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  } catch {
    return false;
  }
}

function cookieValues(header: string, name: string): string[] {
  const prefix = `${name}=`;
  const out: string[] = [];
  for (const item of header.split(';')) {
    const pair = item.trim();
    if (!pair.startsWith(prefix)) continue;
    const raw = pair.slice(prefix.length);
    if (!raw) continue;
    try {
      out.push(decodeURIComponent(raw));
    } catch {
      out.push(raw);
    }
  }
  return out;
}

/**
 * 401 时凭证是从哪儿带来的：新名会话 Cookie、旧名 Cookie，还是 Authorization 头。
 * 同 host 上别的产品也写会话 Cookie 时（旧名时期发生过），这一列直接指出带的哪一份。
 */
function credentialSource(
  cookieHeader: string,
  authorization?: string,
): 'header' | 'session-cookie' | 'legacy-cookie' | 'none' {
  if (authorization) return 'header';
  if (cookieValues(cookieHeader, SESSION_COOKIE).length)
    return 'session-cookie';
  if (cookieValues(cookieHeader, LEGACY_SESSION_COOKIE).length)
    return 'legacy-cookie';
  return 'none';
}

export function createApp(services: Services) {
  const app = new OpenAPIHono<ApiEnv>({ defaultHook: validationHook });
  // 开源版本地账户模块：先于 AuthService 构建，自签会话的封禁/改密失效核对依赖它。
  const account = createAccountModule(services);
  // M3 上游通道改造：全系统访问 AIworkin 的凭证统一换成用户绑定的 AIPDD Key（设计 3.3）。
  registerUpstreamTokenResolver((userId) => account.aipdd.resolveToken(userId));
  // 基础数据通道（省市字典、平台字典项）：平台 Key 优先，未配置回落用户 Key。
  registerBaseDataTokenResolver((userId) =>
    account.aipdd.baseDataToken(userId),
  );
  // M4 平台后台：站点设置（前端 SSR 读取）。
  const platform = createPlatformModule(services);
  // 积分与充值：复用 services.ts 已构造的积分域实例，仅负责路由组装。
  const points = createPointsModule(services);
  // 官方服务套餐：目录 + 积分直购 + 平台整合交付，复用 services.ts 已构造实例。
  const servicePackages = createServicePackageModule(services);
  const auth = new AuthService(
    services.prisma,
    services.users,
    account.account,
  );
  const origins = (
    process.env.CORS_ORIGIN_PATTERNS ||
    'http://localhost:15890,http://127.0.0.1:15890'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.use('*', (c, next) => {
    const started = Date.now(),
      requestId = randomUUID();
    return runInRequestContext(
      async () => {
        c.set('requestId', requestId);
        c.header('X-Request-Id', requestId);
        await next();
        if (process.env.NODE_ENV !== 'test') {
          // 401 只有状态码定不了因（丢 Cookie、令牌过期、版本被顶替看起来一模一样），
          // 所以补上「哪个路径 + 凭证从哪儿带来」，不写令牌值本身。
          const unauthorized = c.res.status === 401;
          const cookieHeader = unauthorized
            ? (c.req.header('cookie') ?? '')
            : '';
          console.info(
            JSON.stringify({
              event: 'http',
              requestId,
              method: c.req.method,
              route: c.req.routePath,
              ...(unauthorized
                ? {
                    path: new URL(c.req.url).pathname.slice(0, 160),
                    credential: credentialSource(
                      cookieHeader,
                      c.req.header('authorization'),
                    ),
                  }
                : {}),
              status: c.res.status,
              elapsedMs: Date.now() - started,
              ...currentRequest()?.metrics,
              memoryRss: process.memoryUsage().rss,
              sqlQueriesTotal: services.prisma.databaseMetrics.queryCount,
              sqlMsTotal: services.prisma.databaseMetrics.queryMs,
            }),
          );
        }
      },
      { requestId, signal: c.req.raw.signal },
    );
  });
  app.use(
    '*',
    cors({
      origin: async (origin) =>
        originAllowed(
          origin,
          origins,
          [],
          await resolveSiteUrl(services.prisma),
        )
          ? origin
          : undefined,
      credentials: true,
      exposeHeaders: ['X-Request-Id', 'X-Login-Next'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'X-Api-Key',
        'X-Chrome-Token',
        'X-Desk-Token',
        'Idempotency-Key',
        'X-Locale',
      ],
    }),
  );
  app.use('*', async (c: Context<ApiEnv, string, Input>, next) => {
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) &&
      (c.req.header('cookie') || c.req.path.startsWith('/api/auth/'))
    ) {
      const origin = c.req.header('origin');
      if (
        !originAllowed(
          origin,
          origins,
          [c.req.header('x-forwarded-host'), c.req.header('host')],
          await resolveSiteUrl(services.prisma),
        )
      ) {
        console.warn(
          JSON.stringify({
            event: 'origin_rejected',
            method: c.req.method,
            path: c.req.path,
            origin,
            host: c.req.header('host'),
            forwardedHost: c.req.header('x-forwarded-host'),
          }),
        );
        throw new BusinessException(ErrorCode.FORBIDDEN, '请求来源未通过校验');
      }
    }
    return bodyLimit({
      maxSize: requestBodyLimit(c.req.path),
      onError: () => {
        throw new BusinessException(ErrorCode.PAYLOAD_TOO_LARGE);
      },
    })(c, next);
  });
  registerSessionRoutes(app, account);
  registerAccountRoutes(app, account);
  registerDevSessionRoutes(app, account);
  registerPlatformPublicRoutes(app, platform);
  // 微信支付回调：公开、免登录、不走统一信封，按微信规范原样应答。
  registerPointsPublicRoutes(app, points);
  const business = new OpenAPIHono<ApiEnv>({ defaultHook: validationHook });
  business.onError(handleError);
  business.use('*', async (c: Context<ApiEnv, string, Input>, next) => {
    const path = canonicalPath(c.req.path);
    const apiKey =
      c.req.header('x-api-key') ?? bearerApiKey(c.req.header('authorization'));
    const token =
      apiKey && path.startsWith('/api/v1/') ? undefined : sessionToken(c);
    c.set('accessToken', token);
    c.set('user', await auth.authenticate(c.req.method, path, token, apiKey));
    await next();
  });
  // 意图中间件在鉴权之后、业务路由之前：全站写请求只在这一处进记忆，业务服务不各自埋点。
  business.use('*', agentIntentMiddleware(services.agentMemory));
  // 租户 RBAC：子账号按模块授权拦截，主/子账号写操作统一留痕。
  business.use(
    '*',
    rbacMiddleware(services.controllers.rbacService, services.tenantScope),
  );
  // 平台升级维护闸：升级/还原期间只放行读请求与升级后台自身，其余写请求 503。
  // 放在意图采集之后，维护期被拒的写请求不进入记忆。
  business.use('*', maintenanceMiddleware(services.upgrade.jobs));
  // §5.10 功能开关拦截：鉴权后、路由前，菜单隐藏的板块直链/MCP 转发同口径 403 FEATURE_CLOSED；
  // 平台管理/认证会话/账户计费/合规退出四组 protected 前缀在中间件内部直接跳过。
  business.use('*', featureGateMiddleware(services.feature.toggle));
  // 建站工具启动闸门：工具未启动 / 欠费停服期间，该工具域下的写操作一律 403 TOOL_NOT_STARTED，
  // 读与充值自救照常（放行名单见 tool-launch.catalog 的 LAUNCH_GATE_ALLOW_PREFIXES）。
  business.use('*', toolLaunchGateMiddleware(services.toolLaunch.service));
  // 发布审核：鉴权与功能开关之后、业务路由之前，按路径拦截发帖 / 简历 / 需求 / 服务发布。
  business.use('*', publishReviewMiddleware(services.publishReview));
  registerRoutes(business, services);
  registerAccountBusinessRoutes(business, account, (user) =>
    services.identity.requireAdmin(user),
  );
  registerPlatformAdminRoutes(business, platform, (user) =>
    services.identity.requireAdmin(user),
  );
  // 平台「财税管理」：企享云报税 API Key 账号池与税号匹配（命令式路由，不进 contracts）。
  registerQxyAdminRoutes(business, services.qxySettings, (user) =>
    services.identity.requireAdmin(user),
  );
  // 平台「财税管理 · 已开通」：OPEN 能力清单（开通时间 / 匹配账号）。
  registerCapabilityAdminRoutes(business, services.capability, (user) =>
    services.identity.requireAdmin(user),
  );
  // 积分中心（用户侧）+ 积分与充值管理（后台）：统一 requireAdmin 注入。
  registerPointsRoutes(business, points, (user) =>
    services.identity.requireAdmin(user),
  );
  // 官方服务套餐（用户侧展示/直购/我的套餐）+ 后台目录与交付管理：统一 requireAdmin 注入。
  registerServicePackageRoutes(business, servicePackages, (user) =>
    services.identity.requireAdmin(user),
  );
  // L0 平台治理（§5.9/§5.10/§5.12）由契约 moduleHandlers 注册（Platform_/Points_），
  // 菜单对登录用户开放，其余管理端动作在控制器内统一 requireAdmin。
  // 发布审核（阿里云内容安全）：配置、测试与拦截台账，平台管理员专属。
  registerPublishReviewRoutes(business, services.publishReview, (user) =>
    services.identity.requireAdmin(user),
  );
  // L1 知识库底座（§10）由契约 moduleHandlers 注册（Kb_*），可见性闸在服务内部收口。
  // AI 社交由契约 AiSocial_ 注册（automation-routes）；社交数据与操作全部在 AIworkin 侧。
  registerAutomationRoutes(business, services);
  // 外部 MCP 端点与 Agent 的「本站 MCP Server」连接器共用同一个服务实例、同一条授权闸。
  const mcpService = new McpService(services);
  services.builtinMcp.current = (user, requestId, name, args) =>
    mcpService.callTool(user, requestId, name, args);
  // 工作流动作节点复用同一个内部自执行器：同一张路由表、同一份校验、同一条留痕。
  services.workflowRunOperation.current = (
    user,
    requestId,
    operationId,
    input,
  ) => mcpService.runOperation(user, requestId, operationId, input);
  registerMcpRoutes(business, services, mcpService);
  // 智能硬件对外通道：REST `/api/v1/hardware/**` 与独立 MCP `/api/v1/hardware/mcp`，
  // 与平台 MCP 各自一套；继承 business 的 ek_ Key 鉴权、功能开关与审计。
  registerHardwareMachineRoutes(business, services);
  // IM 连接事件回调（飞书 / 企业微信）：原样回挑战值，不经契约层信封。
  business.post('/enterprise/im/events/:provider/:token', async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => undefined);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ code: 400, message: 'invalid payload' }, 400);
    }
    try {
      const result = await services.controllers.imController.handleEvent(
        c.req.param('provider').toLowerCase(),
        c.req.param('token'),
        body,
      );
      return c.json(result);
    } catch (error) {
      const message =
        error instanceof BusinessException ? error.message : 'invalid event';
      const status =
        error instanceof BusinessException ? error.getStatus() : 400;
      return c.json({ code: status, message }, status);
    }
  });
  // 飞书事件订阅回调：飞书要求原样返回 { challenge }，所以不经契约层的统一信封。
  business.post('/enterprise/feishu/events/:token', async (c) => {
    const body = await c.req
      .json<Record<string, unknown>>()
      .catch(() => undefined);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ code: 400, message: 'invalid payload' }, 400);
    }
    const result =
      await services.controllers.dataTableFeishuController.handleEvent(
        c.req.param('token'),
        body,
      );
    return c.json(result);
  });
  // Agent 助理的第三方回调：各平台要求的应答格式不同（空串 / success / {code:0} / 204），
  // 所以和飞书事件一样原样返回，不经契约层的统一信封。
  business.all('/enterprise/agent/assistant/:token', async (c) => {
    const method = c.req.method === 'GET' ? 'GET' : 'POST';
    const query: Record<string, string> = {};
    new URL(c.req.url).searchParams.forEach((value, key) => {
      query[key] = value;
    });
    const result =
      await services.controllers.contentController.handleAssistantCallback(
        c.req.param('token'),
        {
          method,
          query,
          rawBody: method === 'POST' ? await c.req.text() : '',
          headers: {
            timestamp: c.req.header('timestamp') || '',
            sign: c.req.header('sign') || '',
            authorization: c.req.header('authorization') || '',
            'content-type': c.req.header('content-type') || '',
          },
        },
      );
    return c.body(result.body, result.status as 200, {
      'content-type': result.contentType || 'text/plain; charset=utf-8',
    });
  });
  app.get('/api/openapi.json', (c) => {
    const document = app.getOpenAPIDocument({
      openapi: '3.0.0',
      info: { title: 'AIworkin Enterprise API', version: '1.0.0' },
    });
    for (const path of Object.keys(document.paths || {})) {
      if (path.startsWith('/api/backend/api/v1/')) {
        document.paths[path.replace('/api/backend', '')] = document.paths[path];
        delete document.paths[path];
      }
    }
    return c.json(document);
  });
  // 多店铺商城平台·商户后台：只认商户令牌（x-mp-token / Bearer），不走站内会话。
  // 必须先于 /api/backend 挂载，否则请求会先命中 business 的会话鉴权直接 401。
  registerMarketplaceMerchantApi(app, services);
  app.route('/api/backend', business);
  // Legacy service-to-service URLs share handlers but do not duplicate OpenAPI operation IDs.
  for (const endpoint of Object.values(endpoints)) {
    app.on(endpoint.method.toUpperCase(), endpoint.path, (c) =>
      business.fetch(c.req.raw),
    );
  }
  app.post('/enterprise/feishu/events/:token', (c) =>
    business.fetch(c.req.raw),
  );
  app.all('/enterprise/agent/assistant/:token', (c) =>
    business.fetch(c.req.raw),
  );
  // MCP 端点不在统一信封的 `endpoints` 表里（它按 JSON-RPC 自成一格），所以单独转发一次。
  app.post(MCP_ENDPOINT_PATH, (c) => business.fetch(c.req.raw));
  // 硬件机器通道（含独立 MCP 端点）也不在契约表里，整段前缀转发给 business 走 Key 鉴权。
  app.all('/api/v1/hardware/*', (c) => business.fetch(c.req.raw));
  // 建站工具公开通道计量：闸门放行时把「工具 + 站主」记在请求上下文，这里统一累计 PV 与响应字节。
  // 必须注册在所有公开通道之前，否则中间件排在路由后面就不会被执行。
  for (const prefix of TOOL_LAUNCH_PUBLIC_PREFIXES) {
    app.use(
      `${prefix}/*`,
      toolLaunchMeterMiddleware(services.toolLaunch.meter),
    );
  }

  // 活码落地页 / 官网脚本 / 访客客服通道：公开、免登录，不走统一信封
  registerLivecodePublic(app, services);
  registerServiceDeskPublic(app, services);
  registerSurveyPublic(app, services);
  registerQuizPublic(app, services);
  // 资产公开分享与 OIDC 外部身份源回跳：免登录，路径带 /api/public 前缀。
  registerMechanismPublic(app, services);
  // 数字资产虚拟文件夹公开页：分享给互联网所有人（含未登录），关闭即刻失效。
  registerAssetFolderPublic(app, services);
  // 企微事件回调（安全模式验签）与员工侧边栏 H5：免登录，靠密钥/票据自证。
  registerScrmPublic(app, services);
  registerScrmSidebarPublic(app, services);
  // 附录 B 公开通道：预约 / 报价 PDF / 条款正文，路径带 /api/public 前缀。
  registerGapsPublic(app, services);
  // 模型广场对外网关：OpenAI 兼容的 /v1/*，自带 Key 鉴权与积分结算，不走统一信封。
  registerModelPlazaPublic(app, services);
  // API 广场对外网关：/v1/media/** 与上游同路径同契约，站内积分按次结算，同样不走统一信封。
  registerApiPlazaPublic(app, services);
  // 智能硬件设备通道：/api/public/hardware/**，只认设备令牌，免登录、不进功能开关（关板块不掐心跳）。
  registerHardwarePublic(app, services);
  // 本地 Chrome 插件设备通道：/api/public/rpa-chrome/**，同样只认设备令牌（x-chrome-token）。
  // 账号模块在 services 之后构造，登录校验所需的账号实例在这里注入。
  services.rpaChrome.device.bindAccounts(account.account);
  // 能力目录同样晚于设备服务构造：原语派发门与降级菜单以它为唯一口径。
  services.rpaChrome.device.bindCatalog(services.extensionCatalog);
  registerRpaChromePublic(app, services, mcpService);
  // Bot 主机客户端通道：/api/public/bot-host/**，只认主机令牌（x-bot-token）。
  registerBotHostPublic(app, services, { account, auth, platform });
  // AWBot 手机：与 Bot 主机同一服务，独立通道与 AWBOT 设备类型。
  registerAWBotPublic(app, services, { account, auth, platform });
  // AWBotDSH 桌面：DSH 底座的新客户端，设备类型沿用 DESKTOP，只区分通道。
  registerAWBotDSHPublic(app, services, { account, auth, platform });
  // Remote 设备绑定：awbot-remote 用共享密钥消费绑定码（不暴露给浏览器）。
  registerRemoteBindPublic(app, services);
  // 微信服务号：服务器配置回调与微信内网页授权（免登录，靠微信签名/state 自证）。
  registerWechatMpPublic(app, services, {
    issueSession: async (userId) => {
      const row = await account.account.activeAccount(userId);
      if (!row) return null;
      return {
        token: issueSsoSession(
          String(row.id),
          row.username,
          row.role === 'PLATFORM_ADMIN' ? 'admin' : 'user',
          row.tokenVersion,
        ),
      };
    },
  });
  // 用户版小程序：启动配置与 wx 免登 / 账号密码登录（免登录，公开通道靠 code 自证）。
  registerMiniProgramPublic(app, services, { account: account.account });
  // 知识付费小程序公开通道（终端会员免登录）：刻意不进功能开关拦截，站点级启停在服务内自检。
  registerKnowledgePayPublic(app, services);
  // 上门服务小程序公开通道：店铺启动配置 + 顾客令牌登录；免登录、不走站内鉴权。
  registerOnsitePublic(app, services);
  // 上门服务小程序技师端：顾客令牌换技师令牌（bind）后，一切读写按 shopId + staffId 双条件过滤。
  registerOnsiteStaffApi(app, services);
  // 上门服务小程序代理端：店铺码 + 手机号换代理令牌后，按 shopId + role + refId 三条件过滤。
  registerOnsiteAgentApi(app, services);
  // 上门服务公开上传：打卡照 / 签名图 / 评价图，顾客或技师令牌任一有效即可，产物不落库只回直链。
  registerOnsiteUpload(app, services);
  // 租赁管理小程序：顾客端与员工端免登录公开通道，身份只认各自令牌。
  registerRentalPublic(app, services);
  registerRentalUpload(app, services);
  // 园区小程序公开通道：园区码/AppID 反查，顾客令牌场景固定 PARK，员工令牌独立 issuer。
  registerParkPublic(app, services);
  registerParkUpload(app, services);
  // 电商小程序顾客端公开通道：店铺 bootstrap + 顾客令牌登录 + 商品/购物车/下单/支付回调。
  // 免站内鉴权，但一切顾客态读写都要带顾客令牌并按 shopId + customerId 双条件过滤。
  registerBrandPublic(app, services);
  // 外卖点餐小程序公开通道：独立 takeout_* 数据域，只复用登录/支付/SCRM/算价公共服务。
  registerTakeoutPublic(app, services);
  // 多店铺商城平台公开通道：市场入驻页下拉 + 商户入驻申请 + 商户登录（免登录、按 IP 限流）。
  registerMarketplacePublic(app, services);
  // 买家侧：浏览 / 顾客登录 / 地址 / 购物车 / 拆单结算 / 父单支付回调 / 订单。
  registerMarketplaceBuyerApi(app, services);
  // 卡密商城小程序公开通道：商店 bootstrap + 顾客令牌登录 + 商品/下单/查单取卡/支付回调。
  // 免站内鉴权，但一切顾客态读写按 siteId + customerId 双条件过滤，查单另设独立限流防单号枚举。
  registerCardShopPublic(app, services);
  // 快递寄件小程序公开通道：站点配置 / 报价 / 登录 / 下单支付 / 查单取消 / 地址簿 / 支付回调。
  // 免站内鉴权，但顾客态读写按 siteId + customerId 双条件过滤，查单另设独立限流防单号枚举。
  registerKuaidiPublic(app, services);
  registerCirclePublic(app, services);
  // 跑腿小程序公开通道：站点配置 / 报价 / 登录 / 下单支付 / 查单取消 / 地址簿 / 优惠券 / 骑手报名与工作台。
  // 免站内鉴权：顾客令牌与骑手令牌分属独立 issuer，越权一律按站点 + 身份双条件过滤。
  registerErrandPublic(app, services);
  // 健康管理小程序公开通道：店铺启动配置 / 微信登录 / 服务与内容 / 号源 / 统一下单与支付回调。
  // 免站内鉴权，顾客态一律按 shopId + customerId 双条件过滤，就诊人再校验归属。
  registerHealthPublic(app, services);
  // 医护工作台：医护令牌通道（绑定 / 就诊人 / 随访 / 排班 / 核销 / 收益 / 科普投稿）。
  // 与顾客通道共用店铺闸门，但一切读写按 shopId + practitionerId 双条件过滤。
  registerHealthStaffPublic(app, services);
  // 数字人小程序公开通道：站点配置 / 登录 / 上传 / 合成任务 / 支付回调 / 供应商 webhook。
  // 免站内鉴权，但一切会员态读写都要带会员令牌并按 siteId + memberId 双条件过滤。
  registerDigitalHumanPublic(app, services);
  // GEO 独立站公开投递：泛子域/自定义域名按 Host 反查，本站路径按 slug；免登录、不走统一信封。
  registerGeoSitePublic(app, services);
  app.notFound((c) =>
    c.json({ code: 404, message: '接口不存在', data: null }, 404),
  );
  app.onError(handleError);
  return app;
}
