import { CurrentUser } from '../auth/current-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import { stub } from '../../test/doubles';
import { ServiceMarketService } from './service-market.service';

/**
 * 积分商城：入驻闸门、保证金开店、实物发货、核销、自动收货。
 * 纯规则单测：数据库与积分只做 stub。
 */

const user = new CurrentUser('u-1', 'seller', 'user');

function createPrisma(overrides: Record<string, unknown> = {}) {
  const prisma: Record<string, unknown> = {
    serviceMarketSetting: { findUnique: jest.fn(async () => null) },
    serviceMarketStore: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async (args: { data: Record<string, unknown> }) => ({
        id: 1,
        rating: 0,
        salesCount: 0,
        auditNote: '',
        isOfficial: false,
        appliedCategoryIds: [],
        shippingExcludedRegions: [],
        ...args.data,
      })),
      update: jest.fn(async (args: { data: Record<string, unknown> }) => ({
        id: 1,
        rating: 0,
        salesCount: 0,
        auditNote: '',
        isOfficial: false,
        appliedCategoryIds: [],
        shippingExcludedRegions: [],
        ...args.data,
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => []),
    },
    serviceMarketCategorySetting: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
    },
    serviceMarketDeposit: { findUnique: jest.fn(async () => null) },
    serviceMarketDepositTx: { create: jest.fn(async () => ({ id: 1 })) },
    serviceMarketOrder: {
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async () => ({})),
      findMany: jest.fn(async () => []),
      update: jest.fn(async () => ({})),
    },
    serviceMarketOrderItem: {
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 0 })),
      update: jest.fn(async () => ({})),
    },
    serviceMarketShipment: {
      create: jest.fn(async () => ({ id: 1 })),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    serviceMarketVerificationCode: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    serviceMarketDelivery: {
      findMany: jest.fn(async () => []),
      upsert: jest.fn(async () => ({ id: 1 })),
    },
    serviceMarketDigitalAccess: { findMany: jest.fn(async () => []) },
    serviceMarketProductCategory: { findMany: jest.fn(async () => []) },
  };
  Object.assign(prisma, overrides);
  prisma.$transaction = jest.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb(prisma),
  );
  return prisma;
}

function setup(prismaOverrides: Record<string, unknown> = {}) {
  const prisma = createPrisma(prismaOverrides);
  const points = {
    summary: jest.fn(),
    balance: jest.fn(async () => 0),
    debitTx: jest.fn(async () => ({ txId: 1 })),
  };
  const service = new ServiceMarketService(
    stub<PrismaService>(prisma),
    stub<PointsService>(points),
    stub<PointsSettingsService>({ view: jest.fn() }),
  );
  return { service, prisma, points };
}

describe('ServiceMarketService', () => {
  it('入驻关闭时拒绝提交申请', async () => {
    const { service } = setup({
      serviceMarketSetting: {
        findUnique: jest.fn(async () => ({ value: { onboardingOpen: false } })),
      },
    });
    await expect(
      service.storeSave(user, { name: '店', categoryIds: ['digital_goods'] }),
    ).rejects.toThrow('积分商城暂未开放入驻');
  });

  it('入驻申请提交后为待审核，不再直接开店', async () => {
    const { service, prisma } = setup();
    const row = await service.storeSave(user, {
      name: '我的店',
      categoryIds: ['digital_goods'],
    });
    expect(row.status).toBe('PENDING');
    const storeCreate = (
      prisma as unknown as { serviceMarketStore: { create: jest.Mock } }
    ).serviceMarketStore.create;
    expect(storeCreate.mock.calls[0][0].data.status).toBe('PENDING');
  });

  it('审核通过后缴清保证金即开店（零保证金类目直接开店）', async () => {
    const store = {
      id: 7,
      providerUserId: 'u-1',
      name: '店',
      logo: '',
      intro: '',
      status: 'APPROVED',
      isOfficial: false,
      appliedCategoryIds: ['digital_goods'],
      shippingExcludedRegions: [],
      serviceDeskSiteId: '',
      serviceDeskAiAgentId: '',
      rating: 0,
      salesCount: 0,
      auditNote: '',
    };
    const update = jest.fn(async () => ({ ...store, status: 'ACTIVE' }));
    const { service } = setup({
      serviceMarketStore: {
        findUnique: jest.fn(async () => store),
        update,
      },
    });
    await service.depositPay(user, {});
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'ACTIVE' } }),
    );
  });

  it('实物发货写入快递并生成自动收货截止时间', async () => {
    const order = { id: 9, status: 'PAID', providerUserId: 'u-1' };
    const update = jest.fn(async () => ({ ...order, status: 'SHIPPED' }));
    const shipmentCreate = jest.fn(async () => ({ id: 1 }));
    const { service } = setup({
      serviceMarketOrder: {
        findFirst: jest.fn(async () => order),
        findUnique: jest.fn(async () => ({ ...order, status: 'SHIPPED' })),
        update,
      },
      serviceMarketShipment: {
        create: shipmentCreate,
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    });
    const before = Date.now();
    await service.ship(user, {
      id: 9,
      expressCompany: '顺丰',
      trackingNo: 'SF123',
    });
    expect(shipmentCreate).toHaveBeenCalled();
    const data = (update as jest.Mock).mock.calls[0][0].data as {
      status: string;
      autoReceiveAt: Date;
    };
    expect(data.status).toBe('SHIPPED');
    // 默认实物自动收货 10 天
    expect(data.autoReceiveAt.getTime()).toBeGreaterThanOrEqual(
      before + 10 * 86400000 - 5000,
    );
  });

  it('核销码已使用则拒绝重复核销', async () => {
    const { service } = setup({
      serviceMarketVerificationCode: {
        findUnique: jest.fn(async () => ({
          id: 1,
          providerUserId: 'u-1',
          status: 'VERIFIED',
          expiresAt: new Date(Date.now() + 3600_000),
          orderItemId: 2,
          orderId: 3,
        })),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    });
    await expect(
      service.verifyCode(user, { code: '12345678' }),
    ).rejects.toThrow('核销码已使用');
  });

  it('自动收货批处理完成到期的已发货订单', async () => {
    const complete = jest.fn(async () => ({ id: 5 }) as never);
    const { service } = setup({
      serviceMarketOrder: {
        findMany: jest.fn(async (args: { where: { status: string } }) =>
          args.where.status === 'SHIPPED' ? [{ id: 5 }] : [],
        ),
        findUnique: jest.fn(async () => ({})),
        findFirst: jest.fn(async () => null),
        update: jest.fn(async () => ({})),
      },
    });
    (service as unknown as { completeOrder: jest.Mock }).completeOrder =
      complete;
    const result = await service.autoReceiveSweep(new Date());
    expect(complete).toHaveBeenCalledWith(5);
    expect(result.completed).toBe(1);
  });
});
