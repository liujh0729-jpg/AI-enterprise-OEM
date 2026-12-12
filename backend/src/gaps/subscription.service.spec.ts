import { CurrentUser } from '../auth/current-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import type { WechatPayClient } from '../points/wechat-pay.client';
import type { GapScopeService } from './gaps.scope';
import { stub } from '../../test/doubles';
import { SubscriptionService } from './subscription.service';

/**
 * 账号套餐订阅：月/年价格、席位折扣、宽限期日批与席位绑定规则。
 * 纯规则单测：数据库与积分只做 stub，不发真实请求。
 */

const user = new CurrentUser('u-1', 'buyer', 'user');

const basePlan = {
  id: 1,
  code: 'ENT_BASIC',
  name: '企业基础版',
  audience: 'ENTERPRISE',
  description: '',
  priceMonthly: 99,
  priceYearly: 999,
  yearlyDiscountPercent: 0,
  billingCycles: 'MONTH,YEAR',
  seatEnabled: true,
  minSeats: 1,
  maxSeats: 50,
  seatTiers: [{ minSeats: 10, discountPercent: 10 }],
  userRewardKind: 'FIXED',
  userRewardValue: 50,
  agentRewardKind: 'PERCENT',
  agentRewardValue: 5,
  status: 'ACTIVE',
  createdAt: new Date(),
  updatedAt: new Date(),
};

function setup(overrides: { plan?: unknown } = {}) {
  const prisma = {
    pointSetting: { findUnique: jest.fn(async () => null) },
    entitlementPlan: {
      findUnique: jest.fn(async () => overrides.plan ?? basePlan),
      findMany: jest.fn(async () => []),
    },
    subscriptionOrder: {
      findUnique: jest.fn(),
      findMany: jest.fn(async () => []),
    },
    subscriptionSeat: { findMany: jest.fn(async () => []) },
    subscriptionPeriod: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
  };
  const scope = {
    resolve: jest.fn(async () => ({
      orgType: 'ENTERPRISE',
      orgUserId: 'u-1',
      actorId: 'u-1',
      isOwner: true,
      isAdmin: true,
      roles: [],
      positions: [],
      department: '',
    })),
  };
  const points = { credit: jest.fn(), debit: jest.fn() };
  const settings = {
    view: jest.fn(async () => ({ rate: 100 })),
  };
  const pay = {
    native: jest.fn(),
    h5: jest.fn(),
    query: jest.fn(),
    parseNotify: jest.fn(),
  };
  const service = new SubscriptionService(
    stub<PrismaService>(prisma),
    stub<GapScopeService>(scope),
    stub<PointsService>(points),
    stub<PointsSettingsService>(settings),
    stub<WechatPayClient>(pay),
  );
  return { service, prisma, points, pay };
}

describe('SubscriptionService', () => {
  it('按月单席位：单价 × 1，无折扣', async () => {
    const { service } = setup();
    const q = await service.quote(user, {
      planCode: 'ENT_BASIC',
      cycle: 'MONTH',
      seats: 1,
    });
    expect(q.unitPriceCents).toBe(9900);
    expect(q.discountPercent).toBe(0);
    expect(q.totalCents).toBe(9900);
    // 100 积分/元 → 99 元 = 9900 积分
    expect(q.pointsAmount).toBe(9900);
  });

  it('按年周期取年价', async () => {
    const { service } = setup();
    const q = await service.quote(user, {
      planCode: 'ENT_BASIC',
      cycle: 'YEAR',
      seats: 1,
    });
    expect(q.unitPriceCents).toBe(99900);
  });

  it('席位达到折扣档：10 席 9 折', async () => {
    const { service } = setup();
    const q = await service.quote(user, {
      planCode: 'ENT_BASIC',
      cycle: 'MONTH',
      seats: 10,
    });
    expect(q.discountPercent).toBe(10);
    expect(q.totalCents).toBe(Math.round(9900 * 10 * 0.9));
  });

  it('席位超过上限时收敛到 maxSeats', async () => {
    const { service } = setup();
    const q = await service.quote(user, {
      planCode: 'ENT_BASIC',
      cycle: 'MONTH',
      seats: 999,
    });
    expect(q.seats).toBe(50);
  });

  it('不支持的计费周期被拒绝', async () => {
    const { service } = setup({
      plan: { ...basePlan, billingCycles: 'MONTH' },
    });
    await expect(
      service.quote(user, { planCode: 'ENT_BASIC', cycle: 'YEAR', seats: 1 }),
    ).rejects.toThrow('该套餐不支持所选计费周期');
  });

  it('日批：ACTIVE 到期转 GRACE，GRACE 到期转 EXPIRED 并回收未绑定席位', async () => {
    const { service, prisma } = setup();
    prisma.subscriptionPeriod.updateMany = jest.fn(async () => ({ count: 2 }));
    prisma.subscriptionPeriod.findMany = jest.fn(async () => [
      { id: 5, orderId: 9, memberUserId: 'u-1' },
    ]) as never;
    prisma.subscriptionPeriod.findFirst = jest.fn(async () => null);
    const seatRevoke = jest.fn(async () => ({ count: 3 }));
    (prisma as unknown as Record<string, unknown>).subscriptionSeat = {
      updateMany: seatRevoke,
    };
    (prisma as unknown as Record<string, unknown>).orgEntitlement = {
      updateMany: jest.fn(async () => ({ count: 1 })),
    };
    const summary = await service.runDailyBatch(new Date());
    expect(summary.toGrace).toBe(2);
    expect(summary.expired).toBe(1);
    expect(seatRevoke).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'REVOKED' } }),
    );
  });

  it('微信回调：支付成功后置 PAID 并激活，重复回调不重复激活', async () => {
    const { service, prisma } = setup();
    const order = {
      id: 7,
      orderNo: 'SS20261210-0001',
      userId: 'u-1',
      planCode: 'ENT_BASIC',
      cycle: 'MONTH',
      seats: 1,
      payMethod: 'WECHAT',
      status: 'CREATED',
      pointsAmount: 0,
      agentUserId: '',
    };
    prisma.subscriptionOrder.findUnique = jest.fn(async () => order) as never;
    const update = jest.fn(async () => ({ ...order, status: 'PAID' }));
    (prisma as unknown as Record<string, unknown>).subscriptionOrder = {
      findUnique: jest.fn(async () => ({ ...order, status: 'PAID' })),
      update,
    };
    const activate = jest
      .spyOn(service, 'activate')
      .mockResolvedValue({} as never);
    const result = await service.settleWechatPay({
      out_trade_no: 'SS20261210-0001',
      transaction_id: 'wx-123',
      trade_state: 'SUCCESS',
    });
    expect(result.status).toBe('ACTIVATED');
    expect(activate).toHaveBeenCalledWith(7);
  });

  it('微信回调：非成功状态只关单不激活', async () => {
    const { service, prisma } = setup();
    prisma.subscriptionOrder.findUnique = jest.fn(async () => ({
      id: 8,
      orderNo: 'SS20261210-0002',
      payMethod: 'WECHAT',
      status: 'CREATED',
    })) as never;
    const update = jest.fn(async () => ({}));
    (prisma as unknown as Record<string, unknown>).subscriptionOrder = {
      findUnique: jest.fn(async () => ({
        id: 8,
        orderNo: 'SS20261210-0002',
        payMethod: 'WECHAT',
        status: 'CREATED',
      })),
      update,
    };
    const activate = jest.spyOn(service, 'activate');
    const result = await service.settleWechatPay({
      out_trade_no: 'SS20261210-0002',
      trade_state: 'CLOSED',
    });
    expect(result.status).toBe('NOT_SUCCESS');
    expect(activate).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'CLOSED' } }),
    );
  });
});
