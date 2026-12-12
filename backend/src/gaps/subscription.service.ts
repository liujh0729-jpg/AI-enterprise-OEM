import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { CurrentUser } from '../auth/current-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import { allocateNo } from '../common/document-number';
import type {
  WechatPayClient,
  WechatTransaction,
} from '../points/wechat-pay.client';
import type { GapScopeService } from './gaps.scope';
import { asInt, asNum, asText, iso, jsonArray, Row } from './gaps.helpers';

/**
 * 账号套餐订阅：按月/年开通 + 席位包（N 个独立账号）。
 * - 价格在建单时快照（单价 × 席位 × 折扣），永不追溯；
 * - 订单号走 document-number 的 SS 前缀，渠道 transactionId 唯一索引＝回调幂等键；
 * - 一个席位＝一个独立账号（独立登录、独立数据），子账号共享主账号数据、不占席位；
 * - 到期进入 14 天只读宽限期（长短由 point_settings.subscription_grace_days 配置）。
 */

const DEFAULT_GRACE_DAYS = 14;
/** 积分钱包支付时，1 元默认对应 100 积分最近似值仅作回退，真实汇率取 PointsSettings.rate。 */
const FALLBACK_POINTS_PER_CNY = 100;
/** 微信订阅支付回调独立地址（与充值 / 购卡回调分开，微信侧需单独配置通知 URL）。 */
const SUBSCRIPTION_NOTIFY_PATH = '/api/pay/subscription/notify';

type SeatTier = { minSeats: number; discountPercent: number };

/** 现金支付下单结果：微信返回扫码 / H5 链接，由前端展示。 */
export type SubscriptionCashPay = {
  channel: 'WECHAT';
  codeUrl: string;
  h5Url: string;
};

export class SubscriptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: GapScopeService,
    private readonly points: PointsService,
    private readonly settings: PointsSettingsService,
    private readonly pay: WechatPayClient,
  ) {}

  /** 微信订阅支付回调地址：由已配置的充值回调域名改写路径。 */
  private wechatNotifyUrl(fallback: string): string {
    const raw = asText(fallback).trim();
    if (!raw) return '';
    try {
      const url = new URL(raw);
      url.pathname = SUBSCRIPTION_NOTIFY_PATH;
      return url.toString();
    } catch {
      return raw;
    }
  }

  /** 宽限期天数：point_settings 可配，缺省 14 天。 */
  private async graceDays(): Promise<number> {
    const row = await this.prisma.pointSetting.findUnique({
      where: { key: 'subscription_grace_days' },
    });
    const days = Math.trunc(Number(row?.value ?? ''));
    return Number.isFinite(days) && days >= 0 ? days : DEFAULT_GRACE_DAYS;
  }

  /** 多席折扣：取 minSeats 满足的最高档。 */
  private tierDiscount(tiers: SeatTier[], seats: number): number {
    return tiers
      .filter((t) => seats >= t.minSeats)
      .reduce((max, t) => Math.max(max, t.discountPercent), 0);
  }

  private cycleCents(
    plan: {
      priceMonthly: unknown;
      priceYearly: unknown;
      yearlyDiscountPercent: number;
    },
    cycle: string,
  ): number {
    if (cycle === 'YEAR') {
      const base =
        asNum(plan.priceYearly) > 0
          ? asNum(plan.priceYearly)
          : asNum(plan.priceMonthly) * 12;
      const discounted =
        base *
        (1 - Math.min(100, Math.max(0, plan.yearlyDiscountPercent)) / 100);
      return Math.round(discounted * 100);
    }
    return Math.round(asNum(plan.priceMonthly) * 100);
  }

  private async pointsPerCny(): Promise<number> {
    const cfg = await this.settings.view();
    const rate = asNum(cfg.rate);
    return rate > 0 ? rate : FALLBACK_POINTS_PER_CNY;
  }

  private centsToPoints(cents: number, pointsPerCny: number): number {
    return Number(((cents / 100) * pointsPerCny).toFixed(4));
  }

  /** 试算：给前端实时显示单价 × 席位 × 折扣。 */
  async quote(user: CurrentUser, body: Row) {
    await this.scope.resolve(user);
    const planCode = asText(body.planCode).trim();
    const cycle = asText(body.cycle) === 'YEAR' ? 'YEAR' : 'MONTH';
    const seats = Math.max(1, asInt(body.seats, 1));
    const plan = await this.prisma.entitlementPlan.findUnique({
      where: { code: planCode },
    });
    if (!plan || plan.status !== 'ACTIVE') {
      throw new BusinessException(ErrorCode.NOT_FOUND, '套餐不存在或已下架');
    }
    const cycles = String(plan.billingCycles || 'MONTH').split(',');
    if (!cycles.includes(cycle)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该套餐不支持所选计费周期',
      );
    }
    if (!plan.seatEnabled && seats > 1) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该套餐不支持席位包购买',
      );
    }
    const boundedSeats = plan.seatEnabled
      ? Math.min(plan.maxSeats, Math.max(plan.minSeats, seats))
      : 1;
    const unit = this.cycleCents(plan, cycle);
    const discount = this.tierDiscount(
      jsonArray(plan.seatTiers) as SeatTier[],
      boundedSeats,
    );
    const total = Math.round(unit * boundedSeats * (1 - discount / 100));
    const pointsPerCny = await this.pointsPerCny();
    return {
      planCode: plan.code,
      planName: plan.name,
      cycle,
      seats: boundedSeats,
      unitPriceCents: unit,
      discountPercent: discount,
      totalCents: total,
      currency: 'CNY',
      pointsAmount: this.centsToPoints(total, pointsPerCny),
    };
  }

  /**
   * 下单：积分钱包即时扣款激活；微信先建单并返回扫码 / H5 链接，由回调结算激活。
   * Stripe 暂不支持（订阅暂只开放积分钱包与微信）。
   */
  async createOrder(
    user: CurrentUser,
    body: Row,
    clientIp = '',
  ): Promise<
    Awaited<ReturnType<SubscriptionService['orderView']>> & {
      pay?: SubscriptionCashPay;
    }
  > {
    await this.scope.resolve(user);
    const quote = await this.quote(user, body);
    const requested = asText(body.payMethod);
    const payMethod = requested === 'WECHAT' ? 'WECHAT' : 'POINTS';
    if (requested === 'STRIPE') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '订阅暂只支持积分钱包与微信支付',
      );
    }
    const orderNo = await allocateNo(this.prisma, 'SS');
    const order = await this.prisma.subscriptionOrder.create({
      data: {
        orderNo,
        userId: user.userId,
        planCode: quote.planCode,
        cycle: quote.cycle,
        seats: quote.seats,
        unitPriceCents: quote.unitPriceCents,
        discountPercent: quote.discountPercent,
        totalCents: quote.totalCents,
        currency: quote.currency,
        payMethod,
        pointsAmount: quote.pointsAmount,
        channel: 'SELF',
        status: 'CREATED',
      },
    });
    if (payMethod === 'POINTS') {
      await this.payWithPoints(order.id, user.userId);
      return this.orderView(order.id);
    }
    const pay = await this.startWechatPayment(order, clientIp);
    return { ...(await this.orderView(order.id)), pay };
  }

  /** 微信下单：NATIVE 扫码 / H5（按 clientIp 是否有值），返回支付链接并回写订单。 */
  private async startWechatPayment(
    order: {
      id: number;
      orderNo: string;
      totalCents: number;
      planCode: string;
    },
    clientIp: string,
  ): Promise<SubscriptionCashPay> {
    const credentials = await this.settings.wechatCredentials();
    const cfg = await this.settings.view();
    if (!credentials.configured) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '微信支付尚未配置，请联系管理员在「积分与计费」补齐商户参数',
      );
    }
    const notifyUrl = this.wechatNotifyUrl(
      credentials.notifyUrl || cfg.wechatNotifyUrl,
    );
    if (!notifyUrl) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '微信支付回调地址未配置，请在后台补齐',
      );
    }
    const channel = clientIp ? 'H5' : 'NATIVE';
    const description = `账号套餐 ${order.planCode}`.slice(0, 120);
    let codeUrl = '';
    let h5Url = '';
    try {
      if (channel === 'H5') {
        h5Url = await this.pay.h5(credentials, {
          outTradeNo: order.orderNo,
          description,
          amountCents: order.totalCents,
          notifyUrl,
          clientIp: clientIp || '127.0.0.1',
        });
      } else {
        codeUrl = await this.pay.native(credentials, {
          outTradeNo: order.orderNo,
          description,
          amountCents: order.totalCents,
          notifyUrl,
        });
      }
    } catch (error) {
      await this.prisma.subscriptionOrder.update({
        where: { id: order.id },
        data: { status: 'CLOSED' },
      });
      throw error;
    }
    await this.prisma.subscriptionOrder.update({
      where: { id: order.id },
      data: { providerRef: codeUrl || h5Url },
    });
    return { channel: 'WECHAT', codeUrl, h5Url };
  }

  /**
   * 微信订阅支付回调：验签 → 按订单号定位 → 置 PAID 并激活。
   * 幂等三层：transactionId 唯一索引挡并发重复回调；已 ACTIVATED 直接返回；
   * 状态条件更新，抢不到的路径只补齐激活。
   */
  async handleWechatNotify(rawBody: string, headers: Record<string, string>) {
    const credentials = await this.settings.wechatCredentials();
    if (!credentials.configured) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '微信支付未配置',
      );
    }
    const txn = await this.pay.parseNotify(credentials, headers, rawBody);
    return this.settleWechatPay(txn);
  }

  async settleWechatPay(txn: WechatTransaction) {
    const orderNo = asText(txn.out_trade_no).trim();
    if (!orderNo) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '回调缺少商户订单号');
    }
    const order = await this.prisma.subscriptionOrder.findUnique({
      where: { orderNo },
    });
    if (!order) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '订阅订单不存在');
    }
    if (order.payMethod !== 'WECHAT') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '订单支付渠道与回调不匹配',
      );
    }
    if (txn.trade_state !== 'SUCCESS') {
      if (order.status === 'CREATED') {
        await this.prisma.subscriptionOrder.update({
          where: { id: order.id },
          data: { status: txn.trade_state === 'CLOSED' ? 'CLOSED' : 'CLOSED' },
        });
      }
      return { orderNo, status: 'NOT_SUCCESS', tradeState: txn.trade_state };
    }
    if (order.status === 'ACTIVATED') {
      return { orderNo, status: 'ACTIVATED', duplicated: true };
    }
    const transactionId = asText(txn.transaction_id).trim();
    if (!transactionId) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '回调缺少微信交易号');
    }
    if (order.status === 'CREATED') {
      try {
        await this.prisma.subscriptionOrder.update({
          where: { id: order.id },
          data: { status: 'PAID', transactionId, paidAt: new Date() },
        });
      } catch (error) {
        // 并发重复回调撞唯一键：另一路已在处理，这里只补齐激活。
        if ((error as { code?: string } | null)?.code !== 'P2002') throw error;
      }
    }
    await this.activate(order.id);
    return { orderNo, status: 'ACTIVATED' };
  }

  /** 前端轮询：本地仍 CREATED 时主动查一次上游兜底（回调丢失场景）。 */
  async queryOrder(user: CurrentUser, orderNoRaw: string) {
    const orderNo = asText(orderNoRaw).trim();
    const order = await this.prisma.subscriptionOrder.findFirst({
      where: { orderNo, userId: user.userId },
    });
    if (!order) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '订阅订单不存在');
    }
    if (order.status === 'CREATED' && order.payMethod === 'WECHAT') {
      const credentials = await this.settings.wechatCredentials();
      if (credentials.configured) {
        try {
          const txn = await this.pay.query(credentials, orderNo);
          if (txn.trade_state === 'SUCCESS') await this.settleWechatPay(txn);
        } catch {
          // 查单失败不阻断，保持 CREATED 让前端继续轮询
        }
      }
    }
    return this.orderView(order.id);
  }

  /** 积分钱包支付：扣分 + 激活同事务，幂等键防重复扣。 */
  private async payWithPoints(orderId: number, userId: string) {
    const order = await this.prisma.subscriptionOrder.findUnique({
      where: { id: orderId },
    });
    if (!order || order.status !== 'CREATED') return;
    if (order.userId !== userId) {
      throw new BusinessException(ErrorCode.FORBIDDEN, '无权支付他人订单');
    }
    await this.points.debit(userId, 'SPEND', asNum(order.pointsAmount), {
      scene: 'subscription',
      refType: 'subscription_order',
      refId: order.orderNo,
      remark: `购买账号套餐 ${order.planCode}`,
      idempotencyKey: `sub:order:${order.orderNo}:pay`,
    });
    await this.prisma.subscriptionOrder.update({
      where: { id: order.id },
      data: { status: 'PAID', paidAt: new Date() },
    });
    await this.activate(order.id);
  }

  /**
   * 激活：写账期（ACTIVE，graceEnd = end + 宽限天数）、按席位建 seat 行、
   * 给购方发放套餐奖励。幂等：已 ACTIVATED 直接返回。
   */
  async activate(orderId: number) {
    const order = await this.prisma.subscriptionOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (order.status === 'ACTIVATED') return this.orderView(order.id);
    if (order.status !== 'PAID') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '订单未支付，不能激活',
      );
    }
    const plan = await this.prisma.entitlementPlan.findUnique({
      where: { code: order.planCode },
    });
    if (!plan) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '套餐不存在，无法激活');
    }
    const now = new Date();
    // 续费顺延：该购方已有生效账期则从最晚 endAt 起算
    const latest = await this.prisma.subscriptionPeriod.findFirst({
      where: {
        memberUserId: order.userId,
        status: { in: ['ACTIVE', 'GRACE'] },
      },
      orderBy: { endAt: 'desc' },
    });
    const start = latest && latest.endAt > now ? latest.endAt : now;
    const end = new Date(start);
    if (order.cycle === 'YEAR') end.setFullYear(end.getFullYear() + 1);
    else end.setMonth(end.getMonth() + 1);
    const grace = await this.graceDays();
    const graceEnd = new Date(end.getTime() + grace * 86400_000);

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.subscriptionOrder.updateMany({
        where: { id: order.id, status: 'PAID' },
        data: {
          status: 'ACTIVATED',
          periodStart: start,
          periodEnd: end,
          activatedAt: now,
        },
      });
      if (claimed.count === 0) return; // 并发：另一路已激活
      for (let seatNo = 1; seatNo <= order.seats; seatNo += 1) {
        await tx.subscriptionSeat.upsert({
          where: { orderId_seatNo: { orderId: order.id, seatNo } },
          create: {
            orderId: order.id,
            seatNo,
            planCode: order.planCode,
            expiresAt: end,
          },
          update: { planCode: order.planCode, expiresAt: end },
        });
      }
      await tx.subscriptionPeriod.create({
        data: {
          orderId: order.id,
          planCode: order.planCode,
          memberUserId: order.userId,
          cycle: order.cycle,
          startAt: start,
          endAt: end,
          graceEndAt: graceEnd,
          status: 'ACTIVE',
          remark: `订单 ${order.orderNo}`,
        },
      });
      // 组织权益同步（组织维度）：到期时间随订单账期
      await tx.orgEntitlement.upsert({
        where: {
          orgType_orgUserId: { orgType: 'ENTERPRISE', orgUserId: order.userId },
        },
        create: {
          orgType: 'ENTERPRISE',
          orgUserId: order.userId,
          planCode: order.planCode,
          source: 'ORDER',
          expiresAt: end,
          updatedBy: order.agentUserId || order.userId,
        },
        update: {
          planCode: order.planCode,
          source: 'ORDER',
          status: 'ACTIVE',
          expiresAt: end,
          updatedBy: order.agentUserId || order.userId,
        },
      });
    });
    await this.grantRewards(order);
    return this.orderView(order.id);
  }

  /** 套餐奖励：购方按 plan.userReward，代理商按 plan.agentReward（代理商即邀请人时以代理奖励为准，不再走邀请返奖）。 */
  private async grantRewards(order: {
    orderNo: string;
    userId: string;
    planCode: string;
    pointsAmount: unknown;
    agentUserId: string;
  }) {
    const plan = await this.prisma.entitlementPlan.findUnique({
      where: { code: order.planCode },
    });
    if (!plan) return;
    const paid = asNum(order.pointsAmount);
    const userReward =
      plan.userRewardKind === 'PERCENT'
        ? (paid * asNum(plan.userRewardValue)) / 100
        : asNum(plan.userRewardValue);
    if (userReward > 0) {
      await this.points
        .credit(order.userId, 'EARN', Number(userReward.toFixed(4)), {
          scene: 'plan',
          refType: 'subscription_order',
          refId: order.orderNo,
          remark: `套餐购买奖励 ${plan.name}`,
          idempotencyKey: `plan:order:${order.orderNo}:user`,
        })
        .catch(() => undefined);
    }
    if (order.agentUserId) {
      const agentReward =
        plan.agentRewardKind === 'PERCENT'
          ? (paid * asNum(plan.agentRewardValue)) / 100
          : asNum(plan.agentRewardValue);
      if (agentReward > 0) {
        await this.points
          .credit(order.agentUserId, 'EARN', Number(agentReward.toFixed(4)), {
            scene: 'agent',
            counterparty: order.userId,
            refType: 'subscription_order',
            refId: order.orderNo,
            remark: `代理商开通套餐奖励 ${plan.name}`,
            idempotencyKey: `agent:order:${order.orderNo}:reward`,
          })
          .catch(() => undefined);
      }
    }
  }

  /** 席位绑定：把订单里的一个 OPEN 席位绑到一个独立账号（必须是该购方组织的成员，且非子账号）。 */
  async bindSeat(user: CurrentUser, body: Row) {
    const orderId = asInt(body.orderId, 0);
    const seatNo = asInt(body.seatNo, 0);
    const memberUserId = asText(body.memberUserId).trim();
    const order = await this.prisma.subscriptionOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (order.userId !== user.userId && !user.isAdmin()) {
      throw new BusinessException(ErrorCode.FORBIDDEN, '无权操作他人订单');
    }
    if (!['PAID', 'ACTIVATED'].includes(order.status)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '订单未支付，不能绑定席位',
      );
    }
    if (!memberUserId) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请选择要绑定的账号');
    }
    // 席位绑独立账号：子账号共享主账号数据，不占席位。
    const target = await this.prisma.account.findFirst({
      where: {
        OR: [{ username: memberUserId }, { id: Number(memberUserId) || -1 }],
      },
      select: { id: true, username: true },
    });
    if (!target) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '目标账号不存在');
    }
    const targetUserId = String(target.id);
    const sub = await this.prisma.subAccount.findUnique({
      where: { accountId: target.id },
    });
    if (sub) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '子账号共享主账号数据，不占席位，请绑定独立账号',
      );
    }
    // 必须是同一组织成员（或购方本人）
    if (targetUserId !== order.userId) {
      const member = await this.prisma.orgStaff.findFirst({
        where: {
          orgType: 'ENTERPRISE',
          orgUserId: order.userId,
          memberUserId: targetUserId,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      if (!member) {
        throw new BusinessException(
          ErrorCode.FORBIDDEN,
          '只能绑定本企业成员账号',
        );
      }
    }
    const taken = await this.prisma.subscriptionSeat.findFirst({
      where: {
        orderId,
        memberUserId: targetUserId,
        status: 'BOUND',
        NOT: { seatNo },
      },
    });
    if (taken) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        '该账号已占用本订单其他席位',
      );
    }
    const seat = await this.prisma.subscriptionSeat.findUnique({
      where: { orderId_seatNo: { orderId, seatNo } },
    });
    if (!seat) throw new BusinessException(ErrorCode.NOT_FOUND, '席位不存在');
    if (seat.status === 'REVOKED') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '席位已回收');
    }
    await this.prisma.subscriptionSeat.update({
      where: { id: seat.id },
      data: {
        memberUserId: targetUserId,
        status: 'BOUND',
        boundBy: user.userId,
        boundAt: new Date(),
        expiresAt: order.periodEnd,
      },
    });
    return this.orderView(orderId);
  }

  private async orderView(orderId: number) {
    const order = await this.prisma.subscriptionOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    const plan = await this.prisma.entitlementPlan.findUnique({
      where: { code: order.planCode },
      select: { name: true },
    });
    const seats = await this.prisma.subscriptionSeat.findMany({
      where: { orderId },
      orderBy: { seatNo: 'asc' },
    });
    const names = new Map<string, string>();
    const boundIds = seats
      .map((s) => s.memberUserId)
      .filter(Boolean)
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id));
    if (boundIds.length) {
      const accounts = await this.prisma.account.findMany({
        where: { id: { in: boundIds } },
        select: { id: true, username: true },
      });
      for (const a of accounts) names.set(String(a.id), a.username);
    }
    return {
      id: order.id,
      orderNo: order.orderNo,
      userId: order.userId,
      planCode: order.planCode,
      planName: plan?.name || order.planCode,
      cycle: order.cycle,
      seats: order.seats,
      unitPriceCents: order.unitPriceCents,
      discountPercent: order.discountPercent,
      totalCents: order.totalCents,
      currency: order.currency,
      payMethod: order.payMethod,
      pointsAmount: asNum(order.pointsAmount),
      channel: order.channel,
      agentUserId: order.agentUserId,
      status: order.status,
      periodStart: iso(order.periodStart),
      periodEnd: iso(order.periodEnd),
      paidAt: iso(order.paidAt),
      activatedAt: iso(order.activatedAt),
      remark: order.remark,
      createdAt: iso(order.createdAt),
      seatsDetail: seats.map((s) => ({
        id: s.id,
        seatNo: s.seatNo,
        planCode: s.planCode,
        memberUserId: s.memberUserId,
        memberUsername: names.get(s.memberUserId) || '',
        status: s.status,
        boundAt: iso(s.boundAt),
        expiresAt: iso(s.expiresAt),
      })),
    };
  }

  async myOrders(user: CurrentUser) {
    const rows = await this.prisma.subscriptionOrder.findMany({
      where: { userId: user.userId },
      orderBy: { id: 'desc' },
      take: 100,
    });
    return Promise.all(rows.map((r) => this.orderView(r.id)));
  }

  /**
   * 日批（可重入）：ACTIVE 且已过 endAt → GRACE（只读宽限）；GRACE 且已过 graceEndAt → EXPIRED，
   * 同时把该订单未绑定的席位置 REVOKED，并回写组织权益过期。每步条件更新，多实例并发安全。
   */
  async runDailyBatch(now = new Date()) {
    const summary = { toGrace: 0, expired: 0 };
    const graced = await this.prisma.subscriptionPeriod.updateMany({
      where: { status: 'ACTIVE', endAt: { lte: now } },
      data: { status: 'GRACE' },
    });
    summary.toGrace = graced.count;
    const expired = await this.prisma.subscriptionPeriod.findMany({
      where: { status: 'GRACE', graceEndAt: { lte: now } },
      select: { id: true, orderId: true, memberUserId: true },
      take: 1000,
    });
    for (const period of expired) {
      const claimed = await this.prisma.subscriptionPeriod.updateMany({
        where: { id: period.id, status: 'GRACE' },
        data: { status: 'EXPIRED' },
      });
      if (claimed.count === 0) continue;
      summary.expired += 1;
      await this.prisma.subscriptionSeat.updateMany({
        where: { orderId: period.orderId, status: 'OPEN' },
        data: { status: 'REVOKED' },
      });
      // 该账号还有其它生效账期时不动组织权益
      const stillActive = await this.prisma.subscriptionPeriod.findFirst({
        where: {
          memberUserId: period.memberUserId,
          status: { in: ['ACTIVE', 'GRACE'] },
        },
        select: { endAt: true },
        orderBy: { endAt: 'desc' },
      });
      await this.prisma.orgEntitlement.updateMany({
        where: { orgType: 'ENTERPRISE', orgUserId: period.memberUserId },
        data: stillActive
          ? { expiresAt: stillActive.endAt }
          : { status: 'EXPIRED', expiresAt: now },
      });
    }
    return summary;
  }

  /** 我的生效账期：含宽限期状态与剩余天数。 */
  async myPeriods(user: CurrentUser) {
    const rows = await this.prisma.subscriptionPeriod.findMany({
      where: { memberUserId: user.userId, status: { in: ['ACTIVE', 'GRACE'] } },
      orderBy: { endAt: 'desc' },
      take: 50,
    });
    const codes = [...new Set(rows.map((r) => r.planCode))];
    const plans = codes.length
      ? await this.prisma.entitlementPlan.findMany({
          where: { code: { in: codes } },
          select: { code: true, name: true },
        })
      : [];
    const names = new Map(plans.map((p) => [p.code, p.name]));
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      planCode: r.planCode,
      planName: names.get(r.planCode) || r.planCode,
      cycle: r.cycle,
      startAt: iso(r.startAt),
      endAt: iso(r.endAt),
      graceEndAt: iso(r.graceEndAt),
      status: r.status,
      graceDaysLeft:
        r.status === 'GRACE'
          ? Math.max(0, Math.ceil((r.graceEndAt.getTime() - now) / 86400_000))
          : 0,
    }));
  }
}
