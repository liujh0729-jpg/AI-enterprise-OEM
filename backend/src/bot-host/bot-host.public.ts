import type { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  BOT_HOST_TOKEN_HEADER,
  type BotClientKind,
} from '@enterprise/contracts';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import type { AccountModule } from '../account/account.routes';
import type { AuthService } from '../auth/auth.service';
import type { PlatformModule } from '../platform/platform.routes';
import { CurrentUser } from '../auth/current-user';
import { issueSsoSession, REMEMBER_TTL_SECONDS } from '../auth/token';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { RateWindow } from '../common/rate-window';
import type { BotHostPrincipal } from './bot-host.service';

/**
 * Bot 主机的客户端通道：`/api/public/bot-host/**`，挂在根 app 上
 * （与硬件设备、本地 Chrome 插件同一套），免登录、不进功能开关。
 *
 * 两种身份分开：
 *  - 账号会话（Bearer <SSO JWT>）：只在登录、会话续期、申请/轮询配对码时用；
 *  - 主机令牌（x-bot-token: bot_...）：配对成功后心跳/进度/回执沿用，账号退出不影响已配对的主机。
 *
 * 与设备通道同一条底线（D3-A 的等价约束）：本机凭据与目标站点口令永不出站，
 * 本通道只传「做什么」与「做到哪了」。应答刻意保持极简 { ok, ... }。
 */

export interface BotHostPublicDeps {
  account: AccountModule;
  auth: AuthService;
  platform: PlatformModule;
}

function clientIp(c: Context<ApiEnv>): string {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return c.req.header('x-real-ip') || '';
}

function denied(message: string) {
  return { ok: false, message } as Record<string, unknown>;
}

/** 请求体只接受对象：数组与标量一律当空表（与设备通道同一宽松口径）。 */
async function bodyOf(c: Context<ApiEnv>): Promise<Record<string, unknown>> {
  const parsed = await c.req
    .json<Record<string, unknown>>()
    .catch((): null => null);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : {};
}

function text(value: unknown, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export interface BotHostPublicOptions {
  /** 通道前缀：桌面 /api/public/bot-host，AWBot 手机 /api/public/awbot，AWBotDSH 桌面 /api/public/awbotdsh。 */
  basePath?: string;
  /** 该通道只接受此类型的设备令牌；不传＝桌面通道。 */
  clientKind?: BotClientKind;
}

export function registerBotHostPublic(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
  deps: BotHostPublicDeps,
  options: BotHostPublicOptions = {},
) {
  const hosts = services.botHost;
  const basePath = options.basePath || '/api/public/bot-host';
  const requiredKind: BotClientKind =
    options.clientKind === 'AWBOT' ? 'AWBOT' : 'DESKTOP';
  // 客户端登录按 IP 兜底限流；账号维度的连续失败锁定仍在 AccountService 里。
  const loginLimit = new RateWindow(30, 10 * 60_000);
  // 扫码兑换免登录，按 IP 限流挡住暴力试码。
  const qrPairLimit = new RateWindow(20, 10 * 60_000);

  /** 只认令牌归属、不按通道设备类型收窄：手机跨到桌面通道取绑定票据时用。 */
  const authenticateAny = async (
    c: Context<ApiEnv>,
  ): Promise<BotHostPrincipal | Response> => {
    const host = await hosts.hostByToken(
      c.req.header(BOT_HOST_TOKEN_HEADER) || '',
    );
    if (!host) {
      return c.json(
        denied('主机令牌无效或已失效，请在客户端里重新配对本站账号'),
        401,
      );
    }
    return host;
  };

  const authenticate = async (
    c: Context<ApiEnv>,
  ): Promise<BotHostPrincipal | Response> => {
    const host = await authenticateAny(c);
    if (host instanceof Response) return host;
    if (host.clientKind !== requiredKind) {
      return c.json(
        denied('主机令牌无效或已失效，请在客户端里重新配对本站账号'),
        401,
      );
    }
    return host;
  };

  /** 账号会话：只认 Authorization: Bearer，不落 Cookie（客户端是独立进程）。 */
  const sessionUser = async (
    c: Context<ApiEnv>,
  ): Promise<CurrentUser | null> => {
    const raw = (c.req.header('authorization') || '')
      .trim()
      .replace(/^Bearer\s+/i, '');
    if (!raw) return null;
    try {
      return (
        (await deps.auth.authenticate(
          'POST',
          '/enterprise/bot-hosts/pair',
          raw,
        )) || null
      );
    } catch {
      return null;
    }
  };

  /** 登录/会话接口共用的账号侧信息：昵称、站点名、积分余额。 */
  const profileOf = async (user: CurrentUser) => {
    const [account, site, balance] = await Promise.all([
      services.prisma.account
        .findUnique({
          where: { id: Number(user.userId) },
          select: { username: true, avatar: true, email: true },
        })
        .catch(() => null),
      deps.platform.site.view().catch(() => null),
      services.points.ledger.balance(user.userId).catch(() => 0),
    ]);
    return {
      user: {
        userId: user.userId,
        username: account?.username || user.username,
        avatar: account?.avatar || '',
        email: account?.email || '',
        role: user.role,
      },
      site: {
        name: site?.siteName || '',
        logo: site?.siteLogo || '',
        url: site?.siteUrl || '',
      },
      points: { balance },
    };
  };

  /** 已鉴权主体的统一应答口径：成功 { ok:true, ... }，业务异常 { ok:false, message } + 对应状态码。 */
  const respond = async (
    c: Context<ApiEnv>,
    host: BotHostPrincipal,
    run: (
      host: BotHostPrincipal,
      body: Record<string, unknown>,
    ) => Promise<object>,
  ) => {
    try {
      return c.json({ ok: true, ...(await run(host, await bodyOf(c))) });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  };

  const handle = async (
    c: Context<ApiEnv>,
    run: (
      host: BotHostPrincipal,
      body: Record<string, unknown>,
    ) => Promise<object>,
  ) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    return respond(c, host, run);
  };

  const open = async (
    c: Context<ApiEnv>,
    run: (body: Record<string, unknown>) => Promise<object>,
  ) => {
    try {
      return c.json({ ok: true, ...(await run(await bodyOf(c))) });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  };

  /** 需要账号会话的开放接口：没登录直接 401，客户端据此把绑定区锁上。 */
  const signedIn = async (
    c: Context<ApiEnv>,
    run: (user: CurrentUser, body: Record<string, unknown>) => Promise<object>,
  ) => {
    const user = await sessionUser(c);
    if (!user) {
      return c.json(denied('请先在客户端登录平台账号'), 401);
    }
    return open(c, (body) => run(user, body));
  };

  // 客户端登录：平台账号密码换 30 天会话令牌。绑定连接码必须先走到这一步。
  app.post(basePath + '/login', async (c) => {
    const ip = clientIp(c) || 'unknown';
    try {
      loginLimit.consume(ip, '登录尝试过于频繁，请 10 分钟后再试');
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('登录失败'), 500);
    }
    return open(c, async (body) => {
      const username = text(body.username, 64);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!username || !password) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '请输入账号和密码');
      }
      const session = await deps.account.account.login(username, password, {
        ip,
        userAgent: c.req.header('user-agent') || 'AWBotDSH',
      });
      const token = issueSsoSession(
        session.userId,
        session.username,
        session.role,
        session.tokenVersion,
        REMEMBER_TTL_SECONDS,
      );
      return {
        token,
        mustChangePassword: session.mustChangePassword,
        ...(await profileOf(
          new CurrentUser(session.userId, session.username, session.role),
        )),
      };
    });
  });

  // 会话续期/校验：客户端启动时带旧令牌来换最新的昵称、站点名与积分余额。
  app.post(basePath + '/session', async (c) => {
    const user = await sessionUser(c);
    if (!user) return c.json(denied('登录已失效，请重新登录'), 401);
    return open(c, async () => profileOf(user));
  });

  // 申请配对码：客户端展示 6 位码，用户在站内「Bot 主机」页输入认领。
  // 码与账号绑定：谁登录客户端谁申请，站内必须用同一账号认领。
  app.post(basePath + '/pair', (c) =>
    signedIn(c, (user, body) =>
      // 通道即设备类型：桌面通道只能申请桌面码，AWBot 通道只能申请 AWBOT 码。
      hosts.requestPairCode(user, { ...body, clientKind: requiredKind }),
    ),
  );

  // 轮询配对结果：用户认领后取回一次性令牌并作废该码。
  app.post(basePath + '/pair/poll', (c) =>
    signedIn(c, (user, body) => hosts.pollPairCode(user, body)),
  );

  // 扫码配对：站内登录后生成二维码，手机扫码后免登录兑换一次性设备令牌。
  // 只在 AWBot 通道开放；码带 QR 前缀，旧的 6 位码进不来。
  if (requiredKind === 'AWBOT') {
    app.post(basePath + '/pair/qr', (c) => {
      try {
        qrPairLimit.consume(
          clientIp(c) || 'unknown',
          '配对尝试过于频繁，请稍后再试',
        );
      } catch (error) {
        if (error instanceof BusinessException) {
          return c.json(denied(error.message), error.getStatus());
        }
        return c.json(denied('配对失败'), 500);
      }
      return open(c, (body) => hosts.redeemPairQr(body));
    });
  }

  // PC 主机生成二维码：手机 AWBot APP 扫码后兑换为同一账号下的 AWBOT 手机设备。
  app.post(basePath + '/pair/qr/create', async (c) => {
    try {
      qrPairLimit.consume(
        clientIp(c) || 'unknown',
        '二维码生成过于频繁，请稍后再试',
      );
    } catch (error) {
      return error instanceof BusinessException
        ? c.json(denied(error.message), error.getStatus())
        : c.json(denied('生成失败'), 500);
    }
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const body = await bodyOf(c);
      const result = await hosts.createPairQr(
        { userId: host.userId } as CurrentUser,
        {
          ...body,
          hostId: host.id,
          siteUrl: body.siteUrl || c.req.header('origin') || '',
        },
      );
      return c.json({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成二维码失败';
      return c.json(
        denied(message),
        error instanceof BusinessException ? error.getStatus() : 400,
      );
    }
  });

  // PC 主机查看同账号下的手机设备。
  app.get(basePath + '/peers/phones', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    const result = await hosts.list(
      { userId: host.userId } as CurrentUser,
      'AWBOT',
    );
    return c.json({ ok: true, ...result });
  });

  // PC 主机向手机设备下发指令。
  app.post(basePath + '/peers/phones/send', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const body = await bodyOf(c);
      const result = await hosts.send(
        { userId: host.userId } as CurrentUser,
        text(body.hostId, 20),
        body,
      );
      return c.json({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : '下发失败';
      return c.json(
        denied(message),
        error instanceof BusinessException ? error.getStatus() : 400,
      );
    }
  });

  /**
   * 三方绑定推导 D1：主机配对到手机后，替手机向平台申请一次性挂账号票据。
   * 出的是扫码配对同款一次性码（5 分钟、单次有效、绑本主机所属账号），
   * 手机拿到后走既有 /pair/qr 兑换成同账号下的 AWBOT 设备行，兑换侧不改。
   */
  app.post(basePath + '/peers/phones/proxy-claim', (c) =>
    handle(c, (host, body) =>
      hosts.proxyClaimPhone(host, {
        hostPeerId: text(body.hostPeerId, 64),
        peerName: text(body.peerName, 80),
        platform: text(body.platform, 40),
      }),
    ),
  );

  // 账号会话（手机/站内）向自己的主机下发指令。
  app.post(basePath + '/hosts/send', async (c) => {
    const user = await sessionUser(c);
    if (!user) return c.json(denied('请先登录平台账号'), 401);
    try {
      const body = await bodyOf(c);
      const result = await hosts.send(user, text(body.hostId, 20), body);
      return c.json({ ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : '下发失败';
      return c.json(
        denied(message),
        error instanceof BusinessException ? error.getStatus() : 400,
      );
    }
  });

  /**
   * 三方绑定推导 D2：手机替刚配对好的主机向平台申请一次性设备绑定票据。
   * 手机令牌（awb_）在本通道本被设备类型挡在外面，这里按方案 §7 单独放行到手机：
   * 鉴权只认令牌归属，再显式要求 AWBOT，桌面/无效令牌分别回 403/401。
   * 票据是站内「设备绑定」同款 XXXX-XXXX 码，桌面确认后走既有 POST /api/v1/bind/claim 兑换。
   */
  app.post(basePath + '/hosts/host-claim-ticket', async (c) => {
    const phone = await authenticateAny(c);
    if (phone instanceof Response) return phone;
    if (phone.clientKind !== 'AWBOT') {
      return c.json(denied('仅手机设备可申请主机绑定票据'), 403);
    }
    return respond(c, phone, (principal, body) =>
      services.remoteBind.createHostClaimTicket(
        { userId: principal.userId } as CurrentUser,
        {
          phoneHostId: principal.id,
          hostPeerId: text(body.hostPeerId, 64),
          hostName: text(body.hostName, 80),
          siteUrl: text(body.siteUrl, 300) || c.req.header('origin') || '',
        },
      ),
    );
  });

  // 心跳：刷新在线态，顺带领取待执行指令、需要中断的指令码与积分余额。
  app.post(basePath + '/heartbeat', (c) =>
    handle(c, async (host, body) => ({
      ...(await hosts.heartbeat(host, body, clientIp(c))),
      points: await services.points.ledger.balance(host.userId).catch(() => 0),
    })),
  );

  // 流式进度：回传 ACP 片段，并取回平台的取消标记。
  app.post(basePath + '/progress', (c) =>
    handle(c, (host, body) => hosts.progress(host, body)),
  );

  /**
   * 账号「模型设置」的可用渠道（含解密后的 Key 与模型清单）：
   * AWBotDSH 连接后据此注册本机 DSH 模型供应商，营销插件 GEO 只从这份配置里选模型。
   */
  app.get(basePath + '/model-config', (c) => {
    c.header('cache-control', 'no-store');
    return handle(c, (host) => hosts.modelChannels(host));
  });

  // 终结回执：按 commandCode 幂等。
  app.post(basePath + '/result', (c) =>
    handle(c, (host, body) => hosts.result(host, body)),
  );

  /**
   * 已下线的旧公开写端点（平台模型授权）：只回 410 与可读提示，
   * 不读令牌、不读请求体、不碰业务；旧客户端据此引导到「模型设置 → 文本」。
   * 请求体仍要排空，否则连接上的未读字节会卡住后续复用。
   */
  const gone = (c: Context<ApiEnv>) => {
    const env = c.env as
      | { incoming?: { resume?: () => void } }
      | undefined;
    env?.incoming?.resume?.();
    return c.json(
      denied('该接口已下线：请在「模型设置 → 文本」配置账号模型'),
      410,
    );
  };
  app.post(basePath + '/model-settings', gone);
  app.delete(basePath + '/model-settings', gone);

  /**
   * AI 调用账号（本设备）：客户端按「Agent 绑定账号」取第三方平台凭据。
   * 主体即本机——设备类型由通道决定（DESKTOP/AWBOT），设备 ID 取令牌归属主机；
   * 严格放行：只列/只解密绑定给本机的启用账号，未绑定取不到。口令明文只在
   * credentials 端点解密一次并记审计，与 x-api-key 机器通道同一套服务。
   */
  const hostUser = (host: BotHostPrincipal) =>
    new CurrentUser(host.userId, host.name, 'user');
  app.get(basePath + '/ai-call/accounts', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const list = await services.aiCall.openList(
        hostUser(host),
        requiredKind,
        host.id,
        c.req.query('platform') || '',
      );
      return c.json({ ok: true, list });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });
  app.get(basePath + '/ai-call/accounts/:id/credentials', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const raw = c.req.param('id') || '';
      if (!/^\d+$/.test(raw)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '账号 ID 必须是正整数',
        );
      }
      const credentials = await services.aiCall.openCredentials(
        hostUser(host),
        Number(raw),
        requiredKind,
        host.id,
      );
      return c.json({ ok: true, ...credentials });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });

  /**
   * 技能中心（平台转发 SkillHub）：客户端「技能」页签的搜索 / 详情 / 下载包。
   * 与站内 /enterprise/skillhub/* 同一套服务、同一份公开目录；客户端只拿数据，
   * 技能入库落在本机（客户端自己解包 SKILL.md），平台不代客户端装技能。
   */
  app.get(basePath + '/skills', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const page = await services.controllers.skillHubController.list(
        hostUser(host),
        {
          keyword: c.req.query('keyword'),
          page: Number(c.req.query('page') || 1),
          pageSize: Number(c.req.query('pageSize') || 16),
        },
      );
      return c.json({ ok: true, ...page });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });
  app.get(basePath + '/skills/:slug', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const detail = await services.controllers.skillHubController.detail(
        hostUser(host),
        c.req.param('slug') || '',
      );
      return c.json({ ok: true, skill: detail });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });
  // 下载包：二进制响应，不进站内 code/message/data 信封；失败仍回 { ok:false }。
  app.get(basePath + '/skills/:slug/download', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const result = await services.controllers.skillHubController.download(
        hostUser(host),
        c.req.param('slug') || '',
      );
      const filename = encodeURIComponent(result.filename);
      const body = result.bytes.buffer.slice(
        result.bytes.byteOffset,
        result.bytes.byteOffset + result.bytes.byteLength,
      ) as ArrayBuffer;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`,
        },
      });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });

  /**
   * RPA「AWBotDSH 浏览器」设备：领任务与回传结果走这条主机令牌通道。
   * 与本地 Chrome 插件的设备通道同一口径——只认本机令牌、按 hostId 收窄可领范围，
   * 报文里只有「做什么」（Automa 工作流正文 + 运行参数）与「做到哪了」，
   * 没有任何目标平台口令（D3-A：口令永不出站，这条链路上平台本来也没存）。
   */
  app.get(basePath + '/rpa/tasks', async (c) => {
    const host = await authenticate(c);
    if (host instanceof Response) return host;
    try {
      const list = await services.rpaTaskService.botBuddyTasks(
        host.userId,
        host.id,
      );
      return c.json({ ok: true, ...list });
    } catch (error) {
      if (error instanceof BusinessException) {
        return c.json(denied(error.message), error.getStatus());
      }
      return c.json(denied('主机通道处理失败'), 500);
    }
  });
  // 领取：body.taskId 指定单条（界面/客户端点「立即执行」）；不带＝按队列派一条，没有就 404。
  app.post(basePath + '/rpa/claim', (c) =>
    handle(c, (host, body) => {
      const taskId = Number(text(body.taskId) || 0) || undefined;
      return services.rpaTaskService.claimBotBuddy(
        host.userId,
        host.id,
        taskId,
      );
    }),
  );
  // 回传终态：与比特浏览器执行端共用一套收口语义（失败且有重试次数则退回待执行）。
  app.post(basePath + '/rpa/finish', (c) =>
    handle(c, (host, body) =>
      services.rpaTaskService.finish(
        hostUser(host),
        Number(text(body.executionId) || 0),
        body,
      ),
    ),
  );
  // 窗口起不来、用户中断时把已抢到的任务退回待执行，别让它卡在「执行中」。
  app.post(basePath + '/rpa/release', (c) =>
    handle(c, async (host, body) => {
      await services.rpaTaskService.releaseBotBuddy(
        host.userId,
        Number(text(body.taskId) || 0),
      );
      return { released: true };
    }),
  );

  // 客户端退出配对：本机令牌保留，仅转离线（重新配对才换令牌）。
  app.post(basePath + '/logout', (c) =>
    handle(c, (host) => hosts.logout(host)),
  );
}

/**
 * AWBot 手机通道：与 Bot 主机共用登录、配对、心跳、指令与模型配置实现；
 * 独立前缀 + 强制 AWBOT 设备类型，桌面令牌进不来、AWBot 令牌也进不了桌面通道。
 */
export function registerAWBotPublic(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
  deps: BotHostPublicDeps,
) {
  registerBotHostPublic(app, services, deps, {
    basePath: '/api/public/awbot',
    clientKind: 'AWBOT',
  });
}

/**
 * AWBotDSH 桌面通道：底座换成 DSH 后的新一代桌面客户端。
 * 设备类型仍按 DESKTOP 落库（与旧 AWBotDSH 同一张设备表），靠独立前缀与新客户端
 * 心跳里的 caps.client.channel 区分新旧端；旧端令牌与新端令牌互相通用。
 */
export function registerAWBotDSHPublic(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
  deps: BotHostPublicDeps,
) {
  registerBotHostPublic(app, services, deps, {
    basePath: '/api/public/awbotdsh',
    clientKind: 'DESKTOP',
  });
}
