import { randomBytes } from 'node:crypto';
import type { Context, Input } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@enterprise/contracts';
import {
  issueSsoSession,
  tokenRemainingSeconds,
  REMEMBER_TTL_SECONDS,
} from '../auth/token';
import { CurrentUser } from '../auth/current-user';
import { sessionToken, writeSessionCookie } from '../auth/session';
import { ok } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { resolveSiteUrl, joinSiteUrl } from '../common/site-url';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { AccountService, type LoginContext } from './account.service';
import { AccountSettingsService } from './account-settings.service';
import { CaptchaService } from './captcha.service';
import { NotifyChannelService } from './notify-channel.service';
import { AipddKeyService } from './aipdd-key.service';
import type { IndustryService } from '../industry/industry.service';
import { exchangeWechatCode, fetchWechatProfile } from './wechat-oauth';

/**
 * 会话 Cookie 的口径（名字、属性、旧名兜底）只在 `auth/session.ts` 一处定义，
 * 这里不复制第二套：两处过期时间/名字各写一遍正是上一版「同名 Cookie 被别的产品顶掉」的成因。
 */

export class AccountModule {
  readonly settings: AccountSettingsService;
  readonly channels: NotifyChannelService;
  readonly captcha: CaptchaService;
  readonly account: AccountService;
  readonly aipdd: AipddKeyService;
  /** 注册页可选行业（平台管理员在「行业配置」维护）。 */
  readonly industry: IndustryService;
  /** 微信回调地址要按站点域名拼，路由层借它读后台站点设置。 */
  readonly prisma: Services['prisma'];
  readonly services: Services;

  constructor(services: Services) {
    this.services = services;
    this.prisma = services.prisma;
    this.industry = services.industry;
    this.settings = new AccountSettingsService(services.prisma);
    this.channels = new NotifyChannelService(services.prisma, this.settings);
    this.captcha = new CaptchaService(services.prisma, this.settings);
    this.account = new AccountService(
      services.prisma,
      this.settings,
      this.channels,
      services.points.ledger,
      services.gaps.terms,
      this.captcha,
    );
    this.aipdd = new AipddKeyService(
      services.prisma,
      services.aipddIntegration,
    );
  }
}

export function createAccountModule(services: Services): AccountModule {
  return new AccountModule(services);
}

// ---------- 公开路由（挂在根 app，与 /api/auth/login 同一通道，不走业务鉴权中间件） ----------

const ipWindow = new Map<string, { count: number; resetAt: number }>();
function rateLimit(ip: string) {
  if (!ip) return;
  const now = Date.now();
  const entry = ipWindow.get(ip);
  if (!entry || entry.resetAt <= now) {
    ipWindow.set(ip, { count: 1, resetAt: now + 60_000 });
    return;
  }
  if (++entry.count > 30) {
    throw new BusinessException(
      ErrorCode.RATE_LIMITED,
      '请求过于频繁，请稍后再试',
    );
  }
}

const clientIp = (c: { req: { header(name: string): string | undefined } }) =>
  (
    c.req.header('x-forwarded-for')?.split(',')[0].trim() ||
    c.req.header('x-real-ip') ||
    ''
  ).slice(0, 64);
const loginContext = (c: {
  req: { header(name: string): string | undefined };
}): LoginContext => ({
  ip: clientIp(c),
  userAgent: c.req.header('user-agent'),
});

type LoginSession = {
  userId: string;
  username: string;
  role: string;
  tokenVersion: number;
  mustChangePassword: boolean;
  public: unknown;
  /** 子账号附加声明（主账号为空）。 */
  actorUserId?: string;
  subAccountId?: number;
  subAccountName?: string;
  scopes?: string[];
};
/** 签发会话令牌（勾选记住则 30 天）并写 Cookie。 */
function setSessionCookie(
  // 泛型写满：默认值里路径是 any，传给 auth/session 的会话工具会被判成不安全实参。
  c: Context<ApiEnv, string, Input>,
  session: LoginSession,
  remember?: boolean,
) {
  const token = issueSsoSession(
    session.userId,
    session.username,
    session.role,
    session.tokenVersion,
    remember === true ? REMEMBER_TTL_SECONDS : undefined,
    session.subAccountId
      ? {
          actorUserId: session.actorUserId,
          subAccountId: session.subAccountId,
          scopes: session.scopes,
          subAccountName: session.subAccountName,
        }
      : undefined,
  );
  parseIssue(token);
  writeSessionCookie(c, token);
}
/** 登录成功统一收口：写会话并返回登录页需要的数据。 */
function writeSession(
  c: Context<ApiEnv, string, Input>,
  session: LoginSession,
  remember?: boolean,
) {
  setSessionCookie(c, session, remember);
  c.header('x-login-next', '/');
  return ok({
    mustChangePassword: session.mustChangePassword,
    user: session.public,
  });
}

/**
 * 微信扫码的一次性 state（防 CSRF）与「待绑定」票据：进程内短 TTL，
 * 不落库；多实例部署时各实例独立，扫码回跳需落在同一实例（单实例网关下无影响）。
 */
const WECHAT_STATE_TTL_MS = 5 * 60_000;
const WECHAT_BIND_TTL_MS = 10 * 60_000;
type WechatState = {
  redirectUri: string;
  next: string;
  remember: boolean;
  /** 扫码前在登录页勾选认可的协议（编码/版本），自动注册时强校验并留痕。 */
  terms: { code: string; version: string }[];
  exp: number;
};
type WechatProfile = {
  provider: string;
  openId: string;
  unionId?: string;
  nickname?: string;
  avatarUrl?: string;
};
const wechatStates = new Map<string, WechatState>();
const wechatPendings = new Map<string, WechatProfile & { exp: number }>();

/** 条目积压到一定量时顺手清掉过期项，避免长期运行内存只增不减。 */
function purgeExpired<T extends { exp: number }>(map: Map<string, T>) {
  if (map.size < 500) return;
  const now = Date.now();
  for (const [key, value] of map) if (value.exp < now) map.delete(key);
}

/** 回跳登录页：callback 是浏览器跳转，不走 JSON 信封。 */
function loginRedirect(c: Context<ApiEnv>, location: string) {
  return c.redirect(location, 302);
}

/** 只接受站内相对路径，挡掉 //evil.com 与带协议的外链（防开放重定向）。 */
function safeNext(raw?: string): string {
  const value = (raw || '').trim();
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
  return value.slice(0, 300);
}

/** 访客当前来源（后台站点域名未配置时的兜底）。 */
function requestOrigin(c: Context<ApiEnv>): string {
  const forwardedProto = c.req
    .header('x-forwarded-proto')
    ?.split(',')[0]
    .trim();
  const forwardedHost = c.req.header('x-forwarded-host')?.split(',')[0].trim();
  const url = new URL(c.req.url);
  const proto = forwardedProto || url.protocol.replace(':', '');
  const host = forwardedHost || c.req.header('host') || url.host;
  return `${proto}://${host}`;
}

export function registerAccountRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: AccountModule,
) {
  // 登录/注册页配置：开放的注册通道、登录方式与各渠道可用性（微信只回「开没开」）
  app.get('/api/auth/account-config', async (c) => {
    const [modes, availability, login, industries] = await Promise.all([
      module.settings.registerModes(),
      module.settings.channelAvailability(),
      module.settings.publicLoginView(),
      module.industry.publicOptions(),
    ]);
    return c.json(
      ok({
        registerModes: modes,
        availability,
        loginMethods: login.loginMethods,
        loginAvailability: login.loginAvailability,
        loginMode: login.loginMode,
        passwordRecovery: login.passwordRecovery,
        wechat: login.wechat,
        captchaRequired: login.captchaRequired,
        industries,
      }),
    );
  });

  app.post('/api/auth/local/register-code', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
      })
      .parse(await c.req.json());
    await module.account.sendRegisterCode(body.channel, body.target);
    return c.json(ok({ sent: true }, '验证码已发送'));
  });

  app.post('/api/auth/local/register', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        mode: z.enum(['USERNAME', 'EMAIL', 'PHONE']).default('USERNAME'),
        username: z.string().max(64).optional(),
        password: z.string().min(1).max(128),
        email: z.string().max(160).optional(),
        phone: z.string().max(32).optional(),
        code: z.string().max(64).optional(),
        /** 选填：他人的 6 位邀请码（大小写不敏感），填错直接报错。 */
        inviteCode: z.string().max(32).optional(),
        /** 选填：行业名称，必须命中管理员配置的启用项。 */
        industry: z.string().max(64).optional(),
        /** 勾选认可的协议：后端按当前生效版本强校验，缺项/过期一律拒绝注册。 */
        terms: z
          .array(
            z.object({
              code: z.string().min(1).max(32),
              version: z.string().min(1).max(24),
            }),
          )
          .max(10)
          .optional(),
      })
      .parse(await c.req.json());
    const account = await module.account.register(body, loginContext(c));
    return c.json(ok(account, '注册成功'));
  });

  app.post('/api/auth/local/login', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        account: z.string().min(1).max(160),
        password: z.string().min(1).max(128),
        /** 图形验证码：管理员选择「普通验证码登录」时必传。 */
        captchaId: z.string().max(64).optional(),
        captchaCode: z.string().max(16).optional(),
        /** 勾选「30 天内自动登录」：会话令牌延长为 30 天。 */
        remember: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const session = await module.account.login(
      body.account,
      body.password,
      loginContext(c),
      { captchaId: body.captchaId, captchaCode: body.captchaCode },
    );
    return c.json(writeSession(c, session, body.remember));
  });

  // 登录图形验证码（普通验证码登录）：返回 captchaId + SVG data URL
  app.get('/api/auth/captcha', async (c) => {
    rateLimit(clientIp(c));
    return c.json(ok(await module.captcha.create()));
  });

  // 验证码登录：先发码，再用「邮箱/手机 + 验证码」换会话（与常规登录同收口）
  app.post('/api/auth/local/login-code', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
      })
      .parse(await c.req.json());
    await module.account.sendLoginCode(body.channel, body.target);
    return c.json(ok({ sent: true }, '验证码已发送'));
  });

  app.post('/api/auth/local/login-by-code', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
        code: z.string().min(4).max(128),
        remember: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const session = await module.account.loginByCode(
      body.channel,
      body.target,
      body.code,
      loginContext(c),
    );
    return c.json(writeSession(c, session, body.remember));
  });

  // 微信扫码：取授权地址（一次性 state）→ 微信回跳 callback → 登录 / 引导绑定
  app.get('/api/auth/local/wechat/authorize', async (c) => {
    const [wechat, configured] = await Promise.all([
      module.settings.wechat(),
      module.settings.wechatConfigured(),
    ]);
    if (!wechat?.enabled || !configured) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '微信登录未开启，请联系管理员',
      );
    }
    const siteUrl = await resolveSiteUrl(module.prisma);
    const redirectUri = joinSiteUrl(
      siteUrl || requestOrigin(c),
      '/api/auth/local/wechat/callback',
    );
    const state = randomBytes(24).toString('hex');
    purgeExpired(wechatStates);
    wechatStates.set(state, {
      redirectUri,
      next: safeNext(c.req.query('next')),
      remember: c.req.query('remember') === '1',
      // 前端按「code@version,code@version」传，避免再开一组 query 参数
      terms: (c.req.query('terms') || '')
        .split(',')
        .map((item) => item.split('@'))
        .filter(([code, version]) => code && version)
        .map(([code, version]) => ({ code, version })),
      exp: Date.now() + WECHAT_STATE_TTL_MS,
    });
    const query = new URLSearchParams({
      appid: wechat.appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: wechat.scopes || 'snsapi_login',
      state,
    });
    return c.json(
      ok({
        authorizeUrl: `https://open.weixin.qq.com/connect/qrconnect?${query.toString()}#wechat_redirect`,
        redirectUri,
      }),
    );
  });

  app.get('/api/auth/local/wechat/callback', async (c) => {
    const state = c.req.query('state') || '';
    const code = c.req.query('code') || '';
    const entry = wechatStates.get(state);
    if (!entry || entry.exp < Date.now()) {
      wechatStates.delete(state);
      return loginRedirect(c, '/login?wechat=error&reason=state');
    }
    // 一次性：校验即作废，重复回放直接失败
    wechatStates.delete(state);
    if (!code) return loginRedirect(c, '/login?wechat=error&reason=denied');
    try {
      const wechat = await module.settings.wechat();
      if (!wechat?.enabled || !(await module.settings.wechatConfigured())) {
        return loginRedirect(c, '/login?wechat=error&reason=disabled');
      }
      const token = await exchangeWechatCode(
        wechat.appId,
        module.settings.wechatSecret(wechat),
        code,
      );
      const profile = await fetchWechatProfile(token.accessToken, token.openId);
      const result = await module.account.wechatAuthenticate(
        {
          provider: wechat.provider || 'WECHAT_OPEN',
          openId: profile.openId,
          unionId: profile.unionId || token.unionId,
          nickname: profile.nickname,
          avatarUrl: profile.avatarUrl,
        },
        loginContext(c),
        entry.terms,
      );
      if (result.status === 'LOGIN') {
        setSessionCookie(c, result.session, entry.remember);
        // 扫码页是登录页内嵌的 iframe：先回登录页（同源），由它把父窗口带到 next，
        // 否则业务页会只加载在二维码 iframe 里。
        return loginRedirect(
          c,
          `/login?wechat=ok&next=${encodeURIComponent(entry.next)}`,
        );
      }
      const ticket = randomBytes(18).toString('hex');
      purgeExpired(wechatPendings);
      wechatPendings.set(ticket, {
        ...result.profile,
        exp: Date.now() + WECHAT_BIND_TTL_MS,
      });
      return loginRedirect(c, `/login?wechat=bind&ticket=${ticket}`);
    } catch (error) {
      const reason =
        error instanceof BusinessException ? error.message : 'network';
      return loginRedirect(
        c,
        `/login?wechat=error&reason=${encodeURIComponent(reason.slice(0, 120))}`,
      );
    }
  });

  // 未开自动注册时：用户用「账号密码」或「邮箱/手机验证码」证明身份后再绑定
  app.post('/api/auth/local/wechat/bind', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        ticket: z.string().min(8).max(128),
        account: z.string().max(160).optional(),
        password: z.string().max(128).optional(),
        channel: z.enum(['EMAIL', 'SMS']).optional(),
        target: z.string().max(160).optional(),
        code: z.string().max(64).optional(),
        remember: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const pending = wechatPendings.get(body.ticket);
    if (!pending || pending.exp < Date.now()) {
      wechatPendings.delete(body.ticket);
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '绑定已超时，请重新扫码',
      );
    }
    const ctx = loginContext(c);
    let session: LoginSession;
    if (body.channel && body.target && body.code) {
      session = await module.account.loginByCode(
        body.channel,
        body.target,
        body.code,
        ctx,
      );
    } else if (body.account && body.password) {
      session = await module.account.login(body.account, body.password, ctx);
    } else {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请填写账号密码或验证码以确认身份',
      );
    }
    await module.account.bindWechat(session.userId, {
      provider: pending.provider,
      openId: pending.openId,
      unionId: pending.unionId,
      nickname: pending.nickname,
      avatarUrl: pending.avatarUrl,
    });
    wechatPendings.delete(body.ticket);
    return c.json(writeSession(c, session, body.remember));
  });

  // 找回密码：管理员选择「发送重置邮件」时向账号邮箱发一次性重置链接
  app.post('/api/auth/local/forgot', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']).default('EMAIL'),
        target: z.string().min(3).max(160),
      })
      .parse(await c.req.json());
    const resetMode = await module.settings.passwordResetMode();
    if (resetMode !== 'EMAIL') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '管理员未开启邮件重置密码方式',
      );
    }
    if (body.channel !== 'EMAIL') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '当前密码重置方式只支持发送重置邮件到邮箱',
      );
    }
    const base =
      (await module.settings.resetLinkBase()) ||
      (await resolveSiteUrl(module.prisma)) ||
      requestOrigin(c).replace(/\/$/, '');
    await module.account.requestPasswordReset(
      'EMAIL',
      body.target.trim().toLowerCase(),
      base,
    );
    return c.json(ok({ sent: true }, '重置邮件已发送，请查收邮箱'));
  });

  app.post('/api/auth/local/reset', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
        code: z.string().min(4).max(128),
        password: z.string().min(1).max(128),
      })
      .parse(await c.req.json());
    const resetMode = await module.settings.passwordResetMode();
    if (resetMode !== 'EMAIL') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '管理员未开启邮件重置密码方式',
      );
    }
    await module.account.resetPassword(
      body.channel,
      body.target,
      body.code,
      body.password,
    );
    return c.json(ok({ reset: true }, '密码已重置，请用新密码登录'));
  });

  // 未登录：输入账号 + 旧密码 + 新密码重置（管理员选择「输入旧密码重置」时开放）
  app.post('/api/auth/local/reset-by-old-password', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        account: z.string().min(1).max(160),
        oldPassword: z.string().min(1).max(128),
        password: z.string().min(1).max(128),
      })
      .parse(await c.req.json());
    await module.account.resetPasswordByOldPassword(
      body.account,
      body.oldPassword,
      body.password,
    );
    return c.json(ok({ reset: true }, '密码已重置，请用新密码登录'));
  });

  // 邮件一次性链接：令牌换目标后重置，成功后旧会话全部失效（不自动登录）
  app.post('/api/auth/local/reset-by-token', async (c) => {
    rateLimit(clientIp(c));
    const body = z
      .object({
        token: z.string().min(16).max(128),
        password: z.string().min(1).max(128),
      })
      .parse(await c.req.json());
    await module.account.resetPasswordByToken(body.token, body.password);
    return c.json(ok({ reset: true }, '密码已重置，请用新密码登录'));
  });
}

/** 写 Cookie 前自验一次签名，避免签发异常令牌落到浏览器。 */
function parseIssue(token: string) {
  try {
    JSON.parse(
      Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8'),
    );
  } catch {
    throw new BusinessException(ErrorCode.INTERNAL_ERROR, '会话签发失败');
  }
}

// ---------- 登录态路由（挂在 business，经过统一鉴权中间件） ----------

export function registerAccountBusinessRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: AccountModule,
  requireAdmin: (user: CurrentUser) => void,
) {
  const userOf = (c: Context<ApiEnv>): CurrentUser => {
    const user = c.get('user');
    if (!user) throw new BusinessException(ErrorCode.UNAUTHORIZED, '请先登录');
    return user;
  };
  /** 统一信封应答：与全站 {code,message,data} 口径一致。 */
  const json = (c: Context<ApiEnv>, data: unknown, message = 'ok') =>
    c.json(ok(data, message));
  /** 改密/设密后换发当前设备 Cookie：其余旧会话由 tokenVersion 顶替失效。 */
  const refreshSession = (
    c: Context<ApiEnv, string, Input>,
    session: {
      userId: string;
      username: string;
      role: string;
      tokenVersion: number;
      actorUserId?: string;
      subAccountId?: number;
      subAccountName?: string;
      scopes?: string[];
    },
  ) => {
    const keepTtl = tokenRemainingSeconds(sessionToken(c));
    const token = issueSsoSession(
      session.userId,
      session.username,
      session.role,
      session.tokenVersion,
      keepTtl > 0 ? keepTtl : undefined,
      session.subAccountId
        ? {
            actorUserId: session.actorUserId,
            subAccountId: session.subAccountId,
            scopes: session.scopes,
            subAccountName: session.subAccountName,
          }
        : undefined,
    );
    writeSessionCookie(c, token);
  };

  app.get('/enterprise/account/profile', async (c) =>
    json(c, await module.account.me(userOf(c))),
  );
  app.put('/enterprise/account/profile', async (c) => {
    const body = z
      .object({
        avatar: z.string().max(512).optional(),
        intro: z.string().max(500).optional(),
        lang: z.string().max(16).optional(),
      })
      .parse(await c.req.json());
    return json(c, await module.account.updateProfile(userOf(c), body));
  });

  app.post('/enterprise/account/password', async (c) => {
    const body = z
      .object({
        oldPassword: z.string().min(1),
        newPassword: z.string().min(1),
      })
      .parse(await c.req.json());
    const result = await module.account.changePassword(
      userOf(c),
      body.oldPassword,
      body.newPassword,
    );
    // 当前设备保持登录，其他设备旧会话被 tokenVersion 顶替失效。
    refreshSession(c, result.session);
    return json(c, { changed: result.changed });
  });

  // 账号安全视图：绑定情况（脱敏）+ 可用的验证码设密通道
  app.get('/enterprise/account/security', async (c) =>
    json(c, await module.account.securityView(userOf(c))),
  );

  // 已登录验证码设密：独立 SET_PASSWORD 场景，只能发到当前账号已绑定目标
  app.post('/enterprise/account/password/code', async (c) => {
    const body = z
      .object({ channel: z.enum(['EMAIL', 'SMS']) })
      .parse(await c.req.json());
    return json(
      c,
      await module.account.sendSetPasswordCode(userOf(c), body.channel),
      '验证码已发送',
    );
  });
  app.post('/enterprise/account/password/set-by-code', async (c) => {
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        code: z.string().min(4).max(128),
        newPassword: z.string().min(1).max(128),
      })
      .parse(await c.req.json());
    const result = await module.account.setPasswordByCode(
      userOf(c),
      body.channel,
      body.code,
      body.newPassword,
    );
    refreshSession(c, result.session);
    return json(c, { changed: result.changed }, '密码已设置');
  });

  app.get('/enterprise/account/login-logs', async (c) =>
    json(
      c,
      await module.account.loginLogs(
        userOf(c),
        Number(c.req.query('limit') || 20),
      ),
    ),
  );

  // 我的邀请：邀请码（无码懒生成）+ 邀请人 + 已邀请人数
  app.get('/enterprise/account/invite', async (c) =>
    json(c, await module.account.inviteInfo(userOf(c))),
  );

  app.post('/enterprise/account/rebind-code', async (c) => {
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
      })
      .parse(await c.req.json());
    return json(
      c,
      await module.account.sendRebindCode(userOf(c), body.channel, body.target),
    );
  });
  app.post('/enterprise/account/rebind', async (c) => {
    const body = z
      .object({
        channel: z.enum(['EMAIL', 'SMS']),
        target: z.string().min(3).max(160),
        code: z.string().min(4).max(128),
      })
      .parse(await c.req.json());
    return json(
      c,
      await module.account.confirmRebind(
        userOf(c),
        body.channel,
        body.target,
        body.code,
      ),
    );
  });

  app.post('/enterprise/account/deactivate', async (c) =>
    json(c, await module.account.deactivate(userOf(c)), '账号已申请注销'),
  );

  // AIPDD APIKey 绑定（N:1）
  app.get('/enterprise/account/aipdd-key', async (c) =>
    json(c, await module.aipdd.status(userOf(c).userId)),
  );
  app.put('/enterprise/account/aipdd-key', async (c) => {
    const body = z
      .object({ key: z.string().min(8).max(200) })
      .parse(await c.req.json());
    return json(
      c,
      await module.aipdd.bind(userOf(c).userId, body.key),
      '绑定成功',
    );
  });
  app.delete('/enterprise/account/aipdd-key', async (c) => {
    const keyId = z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .parse(c.req.query('keyId'));
    const result = await module.aipdd.unbind(userOf(c).userId, keyId);
    return json(c, result, keyId ? '已解绑该 Key' : '已清空全部 Key');
  });

  // ---------- 平台管理员 ----------
  app.get('/enterprise/admin/account/settings', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.settings.maskedView());
  });
  app.put('/enterprise/admin/account/settings', async (c) => {
    requireAdmin(userOf(c));
    const body = z
      .object({
        registerModes: z
          .array(z.enum(['USERNAME', 'EMAIL', 'PHONE']))
          .optional(),
        loginMethods: z
          .array(z.enum(['PASSWORD', 'EMAIL_CODE', 'SMS_CODE', 'WECHAT']))
          .optional(),
        loginMode: z
          .enum(['CAPTCHA', 'SMS_CODE', 'EMAIL_CODE', 'PASSWORD'])
          .optional(),
        passwordResetMode: z.enum(['EMAIL', 'OLD_PASSWORD']).optional(),
        mailProtocol: z.enum(['SMTP', 'POP3', 'IMAP']).optional(),
        smtp: z
          .object({
            host: z.string(),
            port: z.number().optional(),
            secure: z.boolean().optional(),
            user: z.string(),
            from: z.string(),
            password: z.string().optional(),
          })
          .optional(),
        sms: z
          .object({
            accessKeyId: z.string(),
            accessKeySecret: z.string().optional(),
            signName: z.string(),
            templateCode: z.string(),
            dailyLimit: z.number().optional(),
          })
          .optional(),
        wechat: z
          .object({
            provider: z.string().optional(),
            appId: z.string(),
            appSecret: z.string().optional(),
            enabled: z.boolean().optional(),
            scopes: z.string().optional(),
            autoRegister: z.boolean().optional(),
          })
          .optional(),
        policy: z
          .object({
            cooldownDays: z.number().optional(),
            resetLinkBase: z.string().optional(),
          })
          .optional(),
      })
      .parse(await c.req.json());
    if (body.mailProtocol)
      await module.settings.saveMailProtocol(body.mailProtocol);
    if (body.smtp) await module.settings.saveSmtp(body.smtp);
    if (body.sms) await module.settings.saveSms(body.sms);
    if (body.wechat) await module.settings.saveWechat(body.wechat);
    if (body.policy) await module.settings.saveAccountPolicy(body.policy);
    if (body.registerModes) {
      await module.settings.saveRegisterModes(
        body.registerModes,
        await module.settings.channelAvailability(),
      );
    }
    if (body.loginMode) {
      await module.settings.saveLoginMode(
        body.loginMode,
        await module.settings.loginAvailability(),
      );
    } else if (body.loginMethods) {
      await module.settings.saveLoginMethods(
        body.loginMethods,
        await module.settings.loginAvailability(),
      );
    }
    if (body.passwordResetMode) {
      await module.settings.savePasswordResetMode(
        body.passwordResetMode,
        await module.settings.loginAvailability(),
      );
    }
    return json(c, await module.settings.maskedView(), '设置已保存');
  });

  // AIPDD 对接总开关：关闭后用户绑定入口与依赖 AIPDD 的功能全部隐藏。
  app.get('/enterprise/admin/account/aipdd-integration', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.services.aipddIntegration.view());
  });
  app.put('/enterprise/admin/account/aipdd-integration', async (c) => {
    requireAdmin(userOf(c));
    const body = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    return json(
      c,
      await module.services.aipddIntegration.save(userOf(c), body.enabled),
      body.enabled ? 'AIPDD 对接已开启' : 'AIPDD 对接已关闭',
    );
  });

  // 平台级 AIPDD APIKey（基础数据通道：省市字典 / 平台字典项）：加密入库、只回掩码
  app.get('/enterprise/admin/account/aipdd-platform-key', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.aipdd.platformKeyView());
  });
  app.put('/enterprise/admin/account/aipdd-platform-key', async (c) => {
    requireAdmin(userOf(c));
    const body = z
      .object({ key: z.string().min(8).max(200) })
      .parse(await c.req.json());
    const keyView = await module.aipdd.savePlatformKey(
      userOf(c).userId,
      body.key,
    );
    // 平台管理员保存 / 更新 AIPDD Key 后，自动重新拉取一遍 AIPDD 模型清单并同步到模型广场。
    // 拉取失败不影响 Key 已保存，结果随响应带回供界面提示。
    const modelSync = module.services.modelPlaza?.catalog
      ? await module.services.modelPlaza.catalog.syncAipddModels()
      : null;
    return json(
      c,
      { ...keyView, modelSync },
      modelSync?.pullError
        ? `平台 AIPDD APIKey 已保存，但重新拉取 AIPDD 模型列表失败：${modelSync.pullError}`
        : '平台 AIPDD APIKey 已保存，并已重新拉取 AIPDD 模型列表',
    );
  });
  app.delete('/enterprise/admin/account/aipdd-platform-key', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.aipdd.clearPlatformKey(userOf(c).userId),
      '平台 AIPDD APIKey 已清除',
    );
  });

  // 平台后台直接开通账号并配置多种身份（企业 / 服务商 / 代理商 / 成员 / 管理员）。
  app.post('/enterprise/admin/account/users', async (c) => {
    requireAdmin(userOf(c));
    const body = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    return json(
      c,
      await module.account.adminProvision(userOf(c), body),
      '账号已开通',
    );
  });

  app.get('/enterprise/admin/account/users', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.account.adminSearchUsers(
        userOf(c),
        c.req.query('keyword') || '',
        Number(c.req.query('limit') || 20),
      ),
    );
  });
  app.post(
    '/enterprise/admin/account/users/:userId/reset-password',
    async (c) => {
      requireAdmin(userOf(c));
      return json(
        c,
        await module.account.adminResetPassword(
          userOf(c),
          c.req.param('userId'),
        ),
        '请把一次性新密码告知用户',
      );
    },
  );
  app.post('/enterprise/admin/account/users/:userId/ban', async (c) => {
    requireAdmin(userOf(c));
    const body = z
      .object({ reason: z.string().max(255).default('') })
      .parse(await c.req.json().catch(() => ({})));
    return json(
      c,
      await module.account.adminSetStatus(
        userOf(c),
        c.req.param('userId'),
        'BANNED',
        body.reason,
      ),
      '已封禁',
    );
  });
  app.post('/enterprise/admin/account/users/:userId/unban', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.account.adminSetStatus(
        userOf(c),
        c.req.param('userId'),
        'ACTIVE',
      ),
      '已解封',
    );
  });
}
