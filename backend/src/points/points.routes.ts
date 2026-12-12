import type { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { z } from '@enterprise/contracts';
import { ok } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { CurrentUser } from '../auth/current-user';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import type { PointsSettingsService } from './points-settings.service';
import type { PointsService } from './points.service';
import type { PricingService } from './pricing.service';
import type { RechargeService } from './recharge.service';
import type { RechargeRefundService } from './recharge-refund.service';
import type { PaymentReconciliationService } from './payment-reconciliation.service';
import type { StripeWebhookService } from './stripe-webhook.service';
import type { CardService } from './card.service';
import type { SubscriptionService } from '../gaps/subscription.service';
import type { AwcoinClient } from './awcoin.client';
import type { AipddIntegrationService } from '../platform/aipdd-integration.service';

/** PointsModule 直接复用 services.ts 里已构造好的积分域实例（单一构造点）。 */
export class PointsModule {
  readonly settings: PointsSettingsService;
  readonly ledger: PointsService;
  readonly pricing: PricingService;
  readonly recharge: RechargeService;
  readonly refund: RechargeRefundService;
  readonly reconciliation: PaymentReconciliationService;
  readonly stripeWebhook: StripeWebhookService;
  readonly card: CardService;
  readonly subscription: SubscriptionService;
  readonly awcoin: AwcoinClient;
  readonly integration: AipddIntegrationService;

  constructor(services: Services) {
    this.settings = services.points.settings;
    this.ledger = services.points.ledger;
    this.pricing = services.points.pricing;
    this.recharge = services.points.recharge;
    this.refund = services.points.refund;
    this.reconciliation = services.points.reconciliation;
    this.stripeWebhook = services.points.stripeWebhook;
    this.card = services.gaps.card;
    this.subscription = services.gaps.subscription;
    this.awcoin = services.points.awcoin;
    this.integration = services.aipddIntegration;
  }
}

export function createPointsModule(services: Services): PointsModule {
  return new PointsModule(services);
}

function pageOf(c: Context<ApiEnv>, sizeDefault = 20) {
  const page = Math.max(1, Number(c.req.query('page') || 1) || 1);
  const size = Math.min(
    100,
    Math.max(1, Number(c.req.query('size') || sizeDefault) || sizeDefault),
  );
  return { page, size };
}

/** 统计窗口参数：ISO 日期字符串，解析失败即视为未传（用量页不因脏参数报错）。 */
function rangeOf(c: Context<ApiEnv>): { from?: Date; to?: Date } {
  const parse = (raw: string | undefined) => {
    const value = String(raw || '').trim();
    if (!value) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
  };
  return { from: parse(c.req.query('from')), to: parse(c.req.query('to')) };
}

/** 充值页可见的币种目录：两种币种各自的汇率 / 最低金额 / 档位 / 渠道可用性。 */
function currencyCatalog(cfg: {
  rate: number;
  rateUsd: number;
  rechargeMinCents: number;
  rechargeMinCentsUsd: number;
  rechargeTiers: Array<{ cents: number; bonusPercent: number }>;
  rechargeTiersUsd: Array<{ cents: number; bonusPercent: number }>;
  wechatEnabled: boolean;
  wechatConfigured: boolean;
  stripeEnabled: boolean;
  stripeConfigured: boolean;
}) {
  return [
    {
      code: 'CNY' as const,
      symbol: '¥',
      channel: 'WECHAT' as const,
      rate: cfg.rate,
      minCents: cfg.rechargeMinCents,
      tiers: cfg.rechargeTiers,
      available: cfg.wechatEnabled && cfg.wechatConfigured && cfg.rate > 0,
    },
    {
      code: 'USD' as const,
      symbol: '$',
      channel: 'STRIPE' as const,
      rate: cfg.rateUsd,
      minCents: cfg.rechargeMinCentsUsd,
      tiers: cfg.rechargeTiersUsd,
      available: cfg.stripeEnabled && cfg.stripeConfigured && cfg.rateUsd > 0,
    },
  ];
}

function refundPolicy(cfg: {
  refundEnabled: boolean;
  refundWindowDays: number;
  refundMaxPercent: number;
  refundMinCents: number;
  refundNeedReview: boolean;
}) {
  return {
    enabled: cfg.refundEnabled,
    windowDays: cfg.refundWindowDays,
    maxPercent: cfg.refundMaxPercent,
    minCents: cfg.refundMinCents,
    needReview: cfg.refundNeedReview,
  };
}

/**
 * 用户「积分中心」路由（挂 business，经统一鉴权；只需登录用户，不要求管理员）。
 * summary 同时返回本站积分余额与 AWcoin 双币（互不兑换，只读展示）。
 */
export function registerPointsRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: PointsModule,
  requireAdmin: (user: CurrentUser) => void,
) {
  const userOf = (c: Context<ApiEnv>): CurrentUser => {
    const user = c.get('user');
    if (!user) throw new BusinessException(ErrorCode.UNAUTHORIZED, '请先登录');
    return user;
  };
  const json = (c: Context<ApiEnv>, data: unknown, message = 'ok') =>
    c.json(ok(data, message));

  // ---------- 用户侧 ----------
  app.get('/enterprise/points/summary', async (c) => {
    const userId = userOf(c).userId;
    const [points, integration] = await Promise.all([
      module.ledger.summary(userId),
      module.integration.view(),
    ]);
    const awcoin = integration.enabled
      ? await module.awcoin.balance(userId)
      : { value: null, source: 'disabled' };
    return json(c, {
      points,
      awcoin: { value: awcoin.value, source: awcoin.source },
    });
  });
  app.get('/enterprise/points/transactions', async (c) => {
    const userId = userOf(c).userId;
    const { page, size } = pageOf(c);
    return json(
      c,
      await module.ledger.transactions(userId, {
        page,
        size,
        type: c.req.query('type') || undefined,
        scene: c.req.query('scene') || undefined,
      }),
    );
  });
  app.get('/enterprise/points/settings', async (c) => {
    // 用户可见的充值/赠送参数（不含敏感项）
    const cfg = await module.settings.view();
    return json(c, {
      rate: cfg.rate,
      rechargeMinCents: cfg.rechargeMinCents,
      rechargeTiers: cfg.rechargeTiers,
      wechatConfigured: cfg.wechatConfigured,
      transferEnabled: cfg.transferEnabled,
      transferMin: cfg.transferMin,
      transferFeePercent: cfg.transferFeePercent,
      defaultCurrency: cfg.currency,
      currencies: currencyCatalog(cfg),
      refund: refundPolicy(cfg),
    });
  });
  /** AI 用量（§4.4）：本人各板块花了多少 token / 积分，与后台同一张用量事实。 */
  app.get('/enterprise/points/ai-usage', async (c) => {
    const userId = userOf(c).userId;
    return json(
      c,
      await module.pricing.usageSummary({ userId, ...rangeOf(c) }),
    );
  });
  app.post('/enterprise/points/transfer/preview', async (c) => {
    const body = z
      .object({ to: z.string().min(1).max(64) })
      .parse(await c.req.json());
    return json(c, await module.ledger.previewTransfer(body.to));
  });
  app.post('/enterprise/points/transfer', async (c) => {
    const userId = userOf(c).userId;
    const body = z
      .object({ to: z.string().min(1).max(64), amount: z.number().gt(0) })
      .parse(await c.req.json());
    return json(
      c,
      await module.ledger.transfer(userId, body.to, body.amount),
      '赠送成功',
    );
  });

  // ---------- 充值下单与查询 ----------
  app.post('/enterprise/points/recharge/create', async (c) => {
    const userId = userOf(c).userId;
    const body = z
      .object({
        amountCents: z.number().int().positive().optional(),
        tierIndex: z.number().int().min(0).max(11).optional(),
        channel: z.enum(['NATIVE', 'H5', 'STRIPE']).default('NATIVE'),
      })
      .parse(await c.req.json());
    const clientIp =
      c.req.header('x-forwarded-for')?.split(',')[0].trim() ||
      c.req.header('x-real-ip') ||
      '127.0.0.1';
    return json(
      c,
      await module.recharge.createOrder(userId, { ...body, clientIp }),
      '下单成功',
    );
  });
  app.get('/enterprise/points/recharge/query/:orderNo', async (c) => {
    const userId = userOf(c).userId;
    return json(c, await module.recharge.query(userId, c.req.param('orderNo')));
  });
  app.get('/enterprise/points/recharge/orders', async (c) => {
    const userId = userOf(c).userId;
    const { page, size } = pageOf(c, 10);
    return json(c, await module.recharge.listOrders(userId, page, size));
  });
  app.post('/enterprise/points/recharge/refund', async (c) => {
    const userId = userOf(c).userId;
    const body = z
      .object({
        orderNo: z.string().min(1).max(32),
        amountMinor: z.number().int().positive().optional(),
        reason: z.string().max(200).optional(),
      })
      .parse(await c.req.json());
    return json(c, await module.refund.request(userId, body), '退款已提交');
  });
  app.get('/enterprise/points/recharge/refunds', async (c) => {
    const userId = userOf(c).userId;
    const { page, size } = pageOf(c, 10);
    return json(c, await module.refund.listUser(userId, page, size));
  });
  app.get('/enterprise/points/recharge/refunds/:refundNo', async (c) => {
    const userId = userOf(c).userId;
    return json(c, await module.refund.query(userId, c.req.param('refundNo')));
  });

  // ---------- 管理端「积分与充值」 ----------
  app.get('/enterprise/admin/points/settings', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.settings.view());
  });
  app.put('/enterprise/admin/points/settings', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    const body = z.record(z.string(), z.unknown()).parse(await c.req.json());
    const result = await module.settings.save(body);
    await module.settings.audit(
      admin.userId,
      'points.settings.save',
      Object.keys(body).join(','),
    );
    return json(c, result, '积分设置已保存');
  });
  app.put('/enterprise/admin/points/wechat', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    const body = z
      .object({
        appId: z.string().max(64).optional(),
        mchId: z.string().max(64).optional(),
        apiv3Key: z.string().max(128).optional(),
        certSerial: z.string().max(128).optional(),
        privateKey: z.string().max(16384).optional(),
        notifyUrl: z.string().max(512).optional(),
        refundNotifyUrl: z.string().max(512).optional(),
      })
      .parse(await c.req.json());
    await module.settings.saveWechatConfig(body);
    await module.settings.audit(
      admin.userId,
      'points.wechat.save',
      Object.keys(body).join(','),
    );
    return json(
      c,
      { wechatConfigured: (await module.settings.view()).wechatConfigured },
      '微信支付配置已保存',
    );
  });
  app.post('/enterprise/admin/points/wechat/test', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.recharge.testConnection(), '连接正常');
  });
  app.put('/enterprise/admin/points/stripe', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    const body = z
      .object({
        secretKey: z.string().max(256).optional(),
        webhookSecret: z.string().max(256).optional(),
        publishableKey: z.string().max(256).optional(),
        successUrl: z.string().max(512).optional(),
        cancelUrl: z.string().max(512).optional(),
        promotionCodes: z.boolean().optional(),
      })
      .parse(await c.req.json());
    await module.settings.saveStripeConfig(body);
    await module.settings.audit(
      admin.userId,
      'points.stripe.save',
      Object.keys(body).join(','),
    );
    const cfg = await module.settings.view();
    return json(
      c,
      {
        stripeConfigured: cfg.stripeConfigured,
        stripeMode: cfg.stripeMode,
      },
      'Stripe 配置已保存',
    );
  });
  app.post('/enterprise/admin/points/stripe/test', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.recharge.testStripeConnection(), '连接正常');
  });
  app.get('/enterprise/admin/points/pricing', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.pricing.list());
  });
  app.put('/enterprise/admin/points/pricing/:code', async (c) => {
    requireAdmin(userOf(c));
    const body = z
      .object({
        mode: z.enum(['FREE', 'METERED']).optional(),
        unit: z.string().max(32).optional(),
        unitPriceAmount: z.number().min(0).optional(),
        freeQuotaAmount: z.number().min(0).optional(),
        minChargeAmount: z.number().min(0).optional(),
        enabled: z.boolean().optional(),
      })
      .parse(await c.req.json());
    return json(
      c,
      await module.pricing.update(c.req.param('code'), body),
      '价目已更新',
    );
  });
  app.get('/enterprise/admin/points/usage', async (c) => {
    requireAdmin(userOf(c));
    const { page, size } = pageOf(c, 50);
    return json(
      c,
      await module.pricing.usage({
        code: c.req.query('code') || undefined,
        module: c.req.query('module') || undefined,
        userId: c.req.query('userId') || undefined,
        ...rangeOf(c),
        page,
        size,
      }),
    );
  });
  /** 统一 AI 用量汇总（§4.4）：按板块 + 科目聚合，含 AI 洞察产出条数。 */
  app.get('/enterprise/admin/points/usage/summary', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.pricing.usageSummary({
        userId: c.req.query('userId') || undefined,
        ...rangeOf(c),
      }),
    );
  });
  app.get('/enterprise/admin/points/accounts', async (c) => {
    requireAdmin(userOf(c));
    const { page, size } = pageOf(c);
    return json(
      c,
      await module.ledger.adminFindAccounts(
        c.req.query('keyword') || '',
        page,
        size,
      ),
    );
  });
  app.get('/enterprise/admin/points/transactions/:userId', async (c) => {
    requireAdmin(userOf(c));
    const { page, size } = pageOf(c);
    return json(
      c,
      await module.ledger.transactions(c.req.param('userId'), { page, size }),
    );
  });
  app.post('/enterprise/admin/points/adjust', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    const body = z
      .object({
        userId: z.string().min(1).max(64),
        delta: z.number(),
        remark: z.string().max(200).optional(),
      })
      .parse(await c.req.json());
    return json(
      c,
      await module.ledger.adminAdjust(
        admin.userId,
        body.userId,
        body.delta,
        body.remark || '',
      ),
      '已调整积分',
    );
  });
  app.get('/enterprise/admin/points/orders', async (c) => {
    requireAdmin(userOf(c));
    const { page, size } = pageOf(c, 20);
    return json(
      c,
      await module.recharge.adminListOrders({
        status: c.req.query('status') || undefined,
        keyword: c.req.query('keyword') || undefined,
        channel: c.req.query('channel') || undefined,
        currency: c.req.query('currency') || undefined,
        page,
        size,
      }),
    );
  });
  app.get('/enterprise/admin/points/orders/:orderNo', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.recharge.adminOrderDetail(c.req.param('orderNo')),
    );
  });
  app.get('/enterprise/admin/points/refunds', async (c) => {
    requireAdmin(userOf(c));
    const { page, size } = pageOf(c, 20);
    return json(
      c,
      await module.refund.adminList({
        status: c.req.query('status') || undefined,
        channel: c.req.query('channel') || undefined,
        currency: c.req.query('currency') || undefined,
        keyword: c.req.query('keyword') || undefined,
        page,
        size,
      }),
    );
  });
  app.post('/enterprise/admin/points/refunds/:refundNo/review', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    const body = z
      .object({ approve: z.boolean(), reason: z.string().max(200).optional() })
      .parse(await c.req.json());
    const result = await module.refund.review(
      admin.userId,
      c.req.param('refundNo'),
      body.approve,
      body.reason,
    );
    return json(c, result, body.approve ? '退款已通过' : '退款已驳回');
  });
  app.post('/enterprise/admin/points/refunds/:refundNo/retry', async (c) => {
    const admin = userOf(c);
    requireAdmin(admin);
    return json(
      c,
      await module.refund.retry(admin.userId, c.req.param('refundNo')),
      '已重新发起退款',
    );
  });
  app.get('/enterprise/admin/points/reconciliation', async (c) => {
    requireAdmin(userOf(c));
    const range = rangeOf(c);
    const to = range.to ? new Date(range.to) : new Date();
    if (!range.to) to.setHours(23, 59, 59, 999);
    const from = range.from
      ? new Date(range.from)
      : new Date(to.getTime() - 30 * 86400_000);
    return json(
      c,
      await module.reconciliation.summary({
        from,
        to,
        channel: c.req.query('channel') || undefined,
        currency: c.req.query('currency') || undefined,
      }),
    );
  });
}

/**
 * 微信支付回调（公开路由，挂根 app，不经业务鉴权与统一信封）：
 * 原样按微信规范应答——验签/结算成功回 200 {code:SUCCESS}，失败回 5xx 让微信重试。
 */
export function registerPointsPublicRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: PointsModule,
) {
  // 充值页 SSR/首屏可见参数：只出不入，不含任何商户敏感项。
  app.get('/api/points-config', async (c) => {
    const cfg = await module.settings.view();
    return c.json(
      ok({
        rate: cfg.rate,
        rechargeMinCents: cfg.rechargeMinCents,
        rechargeTiers: cfg.rechargeTiers,
        wechatConfigured: cfg.wechatConfigured,
        transferEnabled: cfg.transferEnabled,
        transferMin: cfg.transferMin,
        defaultCurrency: cfg.currency,
        currencies: currencyCatalog(cfg),
        refund: refundPolicy(cfg),
        // 邀请奖励规则（公开、可对外宣传）：/invite 页据此告诉用户邀请可得多少积分
        signupBonus: cfg.signupBonus,
        inviteeRewardSignup: cfg.inviteeRewardSignup,
        inviteRewardSignup: cfg.inviteRewardSignup,
        inviteRechargePercent: cfg.inviteRechargePercent,
        inviteRechargeCap: cfg.inviteRechargeCap,
        inviteDailyCount: cfg.inviteDailyCount,
      }),
    );
  });
  const wechatHeaders = (c: Context<ApiEnv>) => ({
    'wechatpay-serial': c.req.header('wechatpay-serial') || '',
    // 微信官方头名是 Wechatpay-Nonce；兼容历史代理映射的 -str 别名。
    'wechatpay-nonce-str':
      c.req.header('wechatpay-nonce-str') ||
      c.req.header('wechatpay-nonce') ||
      '',
    'wechatpay-timestamp': c.req.header('wechatpay-timestamp') || '',
    'wechatpay-signature': c.req.header('wechatpay-signature') || '',
  });
  /** 微信回调统一应答：成功 200，失败 5xx 让微信按策略重试。 */
  const ackNotify = async (
    c: Context<ApiEnv>,
    handle: () => Promise<unknown>,
  ) => {
    try {
      await handle();
      return c.json({ code: 'SUCCESS', message: '成功' }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : '处理失败';
      return c.json({ code: 'FAIL', message }, 500);
    }
  };
  app.post('/api/pay/wechat/notify', async (c) => {
    const rawBody = await c.req.text();
    return ackNotify(c, () =>
      module.recharge.handleNotify(rawBody, wechatHeaders(c)),
    );
  });
  // 购卡回调独立地址：与充值分开的下单来源，微信侧只需再配一个通知 URL。
  app.post('/api/pay/card/notify', async (c) => {
    const rawBody = await c.req.text();
    return ackNotify(c, () =>
      module.card.handleNotify(rawBody, wechatHeaders(c)),
    );
  });
  // 账号套餐订阅回调独立地址：微信侧需再配一个通知 URL。
  app.post('/api/pay/subscription/notify', (c) =>
    ackNotify(c, async () => {
      const rawBody = await c.req.text();
      return module.subscription.handleWechatNotify(rawBody, wechatHeaders(c));
    }),
  );
  // 充值退款回调独立地址：不影响支付回调；退款结果由退款单收敛。
  app.post('/api/pay/wechat/refund-notify', async (c) => {
    const rawBody = await c.req.text();
    return ackNotify(c, () =>
      module.refund.handleWechatNotify(rawBody, wechatHeaders(c)),
    );
  });
  // Stripe Webhook：公开、免登录、不走统一信封；验签失败 400，未配置 403，可重试错误 5xx。
  app.post('/api/pay/stripe/webhook', async (c) => {
    const rawBody = await c.req.text();
    const signature = c.req.header('stripe-signature') || '';
    const clientIp =
      c.req.header('x-forwarded-for')?.split(',')[0].trim() ||
      c.req.header('x-real-ip') ||
      '';
    try {
      await module.stripeWebhook.handle(rawBody, signature, clientIp);
      return c.json({ received: true }, 200);
    } catch (error) {
      const code =
        error instanceof BusinessException ? error.errorCode.code : 500;
      const httpStatus =
        code === ErrorCode.FORBIDDEN.code
          ? 403
          : code === ErrorCode.UNAUTHORIZED.code ||
              code === ErrorCode.BAD_REQUEST.code
            ? 400
            : 500;
      return c.json(
        { error: error instanceof Error ? error.message : 'webhook failed' },
        httpStatus,
      );
    }
  });
}
