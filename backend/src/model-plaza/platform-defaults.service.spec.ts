import { stub } from '../../test/doubles';
import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import { ContentModelSettingService } from '../content/model-setting.service';
import {
  PLATFORM_CAPABILITIES,
  PLATFORM_CAPABILITY_LABELS,
  PLATFORM_DEFAULT_SETTINGS_KEY,
  PlatformDefaultsService,
  capacityOfMediaType,
  platformModelFor,
} from './platform-defaults.service';
import { categoryOf } from './model-plaza.category';
import { PLAZA_ENDPOINTS } from './upstream.service';

const catalogRow = (over: Record<string, unknown> = {}) => ({
  id: 7,
  upstreamId: 0,
  modelKey: 'hy3d-2.1',
  displayName: 'Hy3D 2.1',
  vendor: '',
  description: '',
  billingUnit: 'call',
  endpoints: ['/3d/generations'],
  modalities: { input: ['text', 'image'], output: ['3d'] },
  enabled: true,
  sort: 100,
  inputRmbPrice: 0,
  outputRmbPrice: 0,
  callRmbPrice: 0.5,
  cacheReadRmbPrice: 0,
  cacheWriteRmbPrice: 0,
  minimumRmb: 0,
  tiers: [],
  components: [],
  discountRate: 1,
  ...over,
});

/** 只有平台默认配置键有值：threeD 指向目录编号 7。 */
function buildPrisma(row: Record<string, unknown> = catalogRow()) {
  const platformConfig = JSON.stringify({
    enabled: true,
    models: { threeD: { catalogId: 7, modelKey: 'hy3d-2.1' } },
    limits: { perCallPoints: 0, dailyPoints: 0, monthlyPoints: 0 },
    updatedBy: 'admin',
    updatedAt: '2026-12-01T00:00:00.000Z',
    history: [],
  });
  return {
    systemSetting: {
      findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
        where.key === PLATFORM_DEFAULT_SETTINGS_KEY
          ? { key: where.key, value: platformConfig }
          : where.key === 'aipdd_platform_key'
            ? {
                key: where.key,
                value: 'platform-key-cipher',
                updatedAt: new Date('2026-12-01T00:00:00.000Z'),
              }
            : null,
      ),
    },
    modelCatalog: {
      findUnique: jest.fn(async () => row),
      findMany: jest.fn(async () => [row]),
    },
    modelUpstream: {
      findMany: jest.fn(async () => []),
    },
    rechargeOrder: {
      count: jest.fn(async () => 1),
    },
    aipddKey: {
      findFirst: jest.fn(async () => null),
    },
    userAipddBinding: {
      findFirst: jest.fn(async () => null),
    },
    modelUsageLog: {
      aggregate: jest.fn(async () => ({ _sum: { pointsCost: 0 } })),
    },
  };
}

describe('平台默认模型：3D 模型能力', () => {
  it('PLATFORM_CAPABILITIES 包含 threeD 且有中文标签', () => {
    expect(PLATFORM_CAPABILITIES).toContain('threeD');
    expect(PLATFORM_CAPABILITY_LABELS.threeD).toBeTruthy();
  });

  it('capacityOfMediaType 把 threeD 映射为 threeD，music / enhance 不参与', () => {
    expect(capacityOfMediaType('threeD')).toBe('threeD');
    expect(capacityOfMediaType('image')).toBe('image');
    expect(capacityOfMediaType('music')).toBeNull();
    expect(capacityOfMediaType('enhance')).toBeNull();
    expect(capacityOfMediaType('unknown')).toBeNull();
  });

  it('管理端 view 给出 threeD 槽位，并按 3D 端点列出候选模型', async () => {
    const prisma = buildPrisma();
    const service = new PlatformDefaultsService(
      stub<PrismaService>(prisma),
      stub<PointsService>({}),
      stub<PointsSettingsService>({
        view: jest.fn(async () => ({ rate: 10 })),
      }),
    );
    const view = await service.view();
    const slot = view.slots.find((item) => item.capability === 'threeD');
    expect(slot).toBeDefined();
    expect(slot?.label).toBe(PLATFORM_CAPABILITY_LABELS.threeD);
    expect(slot?.catalogId).toBe(7);
    expect(slot?.candidates.map((item) => item.modelKey)).toEqual(['hy3d-2.1']);
  });

  it('platformModelFor 命中目录里的 3D 模型，音乐 / 增强返回 null', async () => {
    const prisma = buildPrisma();
    await expect(
      platformModelFor(stub<PrismaService>(prisma), 'u1', 'threeD'),
    ).resolves.toEqual({ catalogId: 7, modelKey: 'hy3d-2.1' });
    await expect(
      platformModelFor(stub<PrismaService>(prisma), 'u1', 'music'),
    ).resolves.toBeNull();
    await expect(
      platformModelFor(stub<PrismaService>(prisma), 'u1', 'enhance'),
    ).resolves.toBeNull();
  });

  it('目录行没有声明 3D 端点时不能作为 threeD 平台默认模型', async () => {
    const prisma = buildPrisma(
      catalogRow({ endpoints: ['/images/generations'] }),
    );
    await expect(
      platformModelFor(stub<PrismaService>(prisma), 'u1', 'threeD'),
    ).resolves.toBeNull();
  });
});

describe('模型广场分类与槽位：3D 模型', () => {
  it('3D 端点归到 threeD，且优先于 /images', () => {
    expect(categoryOf(['/3d/generations'])).toBe('threeD');
    expect(categoryOf(['/images/3d'])).toBe('threeD');
    expect(categoryOf(['/images/generations'])).toBe('image');
    expect(categoryOf([], 'threeD')).toBe('threeD');
    expect(categoryOf(['/videos'])).toBe('video');
  });

  it('广场对外端点白名单包含 3D 生成端点', () => {
    expect(PLAZA_ENDPOINTS).toContain('/3d/generations');
  });

  it('LocalAPI 槽位把声明 3D 端点的目录模型归为 threeD', async () => {
    const prisma = buildPrisma(
      catalogRow({ modelKey: 'tripo-v2', endpoints: ['/3d/generations'] }),
    );
    const settings = new ContentModelSettingService(
      stub<PrismaService>(prisma),
      stub({}),
      stub({}),
      stub({}),
      stub({}),
      stub({}),
    );
    const result = await settings.models(stub({ userId: 'u1' }), -1);
    expect(result.models).toHaveLength(1);
    expect(result.models[0]).toMatchObject({ id: 'tripo-v2', kind: 'threeD' });
  });

  it('threeD 槽位未配置时提示可继承平台默认模型', async () => {
    const prisma = {
      systemSetting: { findUnique: jest.fn(async () => null) },
      contentModelSlot: { findUnique: jest.fn(async () => null) },
    };
    const settings = new ContentModelSettingService(
      stub<PrismaService>(prisma),
      stub({}),
      stub({}),
      stub({}),
      stub({}),
      stub({}),
    );
    await expect(
      settings.resolveTarget(
        stub({ userId: 'u1' }),
        'threeD',
        undefined,
        undefined,
        false,
      ),
    ).rejects.toThrow(
      /请先在「模型设置」里为「3D 模型」选择默认模型；完成充值并到账后，未配置的类型也会自动继承平台默认模型/,
    );
  });
});
