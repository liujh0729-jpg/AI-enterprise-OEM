import { stub } from '../../test/doubles';
import type { PrismaService } from '../prisma/prisma.service';
import { AIPDD_SEED_MODELS, ensurePlazaSeed } from './model-plaza.seed';
import { matchTier, type PlazaTier } from './model-plaza.pricing';
import { categoryOf } from './model-plaza.category';

type SeedModel = (typeof AIPDD_SEED_MODELS)[number];

const LATEST_MODEL_IDS = [
  'deepseek-v4.1-flash',
  'deepseek-v4.1-flash-p',
  'deepseek-v4.1-flash-u',
  'deepseek-v4.1-flash-1214',
  'deepseek-v4-pro',
  'deepseek-v4-pro-u',
  'glm-5.2-u',
  'glm-5.3',
  'glm-5.3-u',
  'glm-5.3-flash',
  'glm-5.4',
  'glm-5.4-u',
  'kimi-k3',
  'kimi-k3-u',
  'kimi-k3.1-pro',
  'qwen3.8-max-u',
  'qwen4-max',
  'ap-image-2.0',
  'ap-image-flare-2.5',
  'ap-image-sunburst-2.5',
  'ap-nano-2.1',
  'doubao-seedream-5.0-pro',
  'doubao-seedream-5.5',
  'MiniMax-H3',
  'muse-video-2.0',
  'kling-4.5-preview',
  'happywan',
  'happywan-prime',
  'indextts2.5',
  'seedance-2.0-cy',
  'seedance-2.0-fast-cy',
  'seedance-2.0-fast-jm',
  'seedance-2.0-jm',
  'seedance-2.0-mini-cy',
  'seedance-2.0-mini-jm',
  'seedance-2.0-mt',
  'seedance-2.5-cy',
  'seedance-2.5-flash-cy',
  'seedance-2.5-flash-jm',
  'seedance-2.5-flash-mt',
  'seedance-2.5-jm',
  'seedance-2.5-mt',
  'seedance-2.6-flash-jm',
  'seedance-2.6-jm',
];

const OLD_MODEL_IDS = [
  'ap-deepseek-v4-flash',
  'ap-deepseek-v4-pro',
  'ap-qwen3.8-max',
  'ap-minimax-h3',
  'ap-indextts-2',
];

const TEXT_MODEL_IDS = LATEST_MODEL_IDS.filter(
  (id) =>
    !/^ap-image|^ap-nano|^doubao-seedream/.test(id) &&
    !/^(MiniMax-H3|muse-video-2\.0|kling-4\.5-preview|happywan|seedance-)/.test(
      id,
    ) &&
    id !== 'indextts2.5',
);

const IMAGE_MODEL_IDS = LATEST_MODEL_IDS.filter((id) =>
  /^ap-image|^ap-nano|^doubao-seedream/.test(id),
);

const VIDEO_MODEL_IDS = LATEST_MODEL_IDS.filter((id) =>
  /^(MiniMax-H3|muse-video-2\.0|kling-4\.5-preview|happywan|seedance-)/.test(
    id,
  ),
);

const findSeed = (modelKey: string): SeedModel => {
  const row = AIPDD_SEED_MODELS.find((item) => item.modelKey === modelKey);
  if (!row) throw new Error(`seed 缺少模型：${modelKey}`);
  return row;
};

const tierOf = (row: SeedModel, context: Record<string, string>) =>
  matchTier(row.tiers ?? [], context);

/** 内存替身：模拟 modelCatalog 的 findMany/findFirst/create/createMany/update/updateMany/delete。 */
function buildPrisma(initialRows: Record<string, unknown>[] = []) {
  const rows: Record<string, unknown>[] = initialRows.map((row) => ({
    ...row,
  }));
  let nextId =
    rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;

  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const filter = value as {
          equals?: unknown;
          in?: unknown[];
          notIn?: unknown[];
        };
        if ('equals' in filter) return row[key] === filter.equals;
        if (Array.isArray(filter.in)) return filter.in.includes(row[key]);
        if (Array.isArray(filter.notIn))
          return !filter.notIn.includes(row[key]);
      }
      return row[key] === value;
    });

  const resolveRow = (where: Record<string, unknown>) => {
    if (typeof where.id === 'number') {
      return rows.find((row) => row.id === where.id);
    }
    const composite = where.provider_modelKey as
      { provider?: string; modelKey?: string } | undefined;
    if (composite) {
      return rows.find(
        (row) =>
          row.provider === composite.provider &&
          row.modelKey === composite.modelKey,
      );
    }
    return rows.find((row) => matches(row, where));
  };

  const findMany = jest.fn(
    async (args?: { where?: Record<string, unknown> }) => {
      const where = args?.where ?? {};
      return rows
        .filter((row) => matches(row, where))
        .map((row) => ({ ...row }));
    },
  );
  const findFirst = jest.fn(
    async (args?: { where?: Record<string, unknown> }) => {
      const where = args?.where ?? {};
      const row = rows.find((item) => matches(item, where));
      return row ? { ...row } : null;
    },
  );
  const update = jest.fn(
    async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const target = resolveRow(where);
      if (!target)
        throw new Error(`modelCatalog 行不存在：${JSON.stringify(where)}`);
      Object.assign(target, data);
      return { ...target };
    },
  );
  const updateMany = jest.fn(
    async ({
      where,
      data,
    }: {
      where?: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      let count = 0;
      for (const row of rows) {
        if (matches(row, where ?? {})) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    },
  );
  const create = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: nextId++, ...data };
      rows.push(row);
      return { ...row };
    },
  );
  const createMany = jest.fn(
    async ({ data }: { data: Record<string, unknown>[] }) => {
      for (const item of data) {
        rows.push({ id: nextId++, ...item });
      }
      return { count: data.length };
    },
  );
  const remove = jest.fn(async ({ where }: { where: { id: number } }) => {
    const index = rows.findIndex((row) => row.id === where.id);
    if (index >= 0) rows.splice(index, 1);
    return {};
  });

  const modelCatalog = {
    findMany,
    findFirst,
    findUnique: jest.fn(
      async ({ where }: { where: { id: number } }) =>
        rows.find((row) => row.id === where.id) ?? null,
    ),
    create,
    createMany,
    update,
    updateMany,
    delete: remove,
    deleteMany: jest.fn(async () => ({ count: 0 })),
  };
  const prisma: Record<string, unknown> = { modelCatalog };
  prisma.$transaction = jest.fn(async (arg: unknown) => {
    if (typeof arg === 'function') {
      return (arg as (tx: unknown) => Promise<unknown>)(prisma);
    }
    if (Array.isArray(arg)) return Promise.all(arg as Promise<unknown>[]);
    return arg;
  });

  return {
    prisma: stub<PrismaService>(prisma),
    rows,
    modelCatalog,
  };
}

const baseCatalogRow = (over: Record<string, unknown> = {}) => ({
  id: 5,
  upstreamId: 0,
  provider: 'AIPDD',
  modelKey: 'ap-image-2.0',
  upstreamModelKey: 'ap-image-2.0',
  displayName: '旧名称',
  vendor: '旧厂商',
  description: '旧说明',
  quotaType: 'CALL',
  billingUnit: 'call',
  category: 'other',
  inputRmbPrice: 0,
  outputRmbPrice: 0,
  callRmbPrice: 0,
  cacheReadRmbPrice: 0,
  cacheWriteRmbPrice: 0,
  minimumRmb: 0,
  tiers: [],
  components: [],
  discountRate: 1,
  contextWindow: 0,
  maxOutputTokens: 0,
  modalities: { input: ['text'], output: ['text'] },
  endpoints: ['/chat/completions'],
  tags: ['旧标签'],
  enabled: true,
  sort: 1,
  remark: '',
  createdBy: 'system',
  ...over,
});

describe('AIPDD_SEED_MODELS 默认模型清单', () => {
  it('覆盖 AIPDD 最新 44 个模型 ID，且无重复 modelKey', () => {
    const keys = AIPDD_SEED_MODELS.map((row) => row.modelKey);
    expect(keys).toHaveLength(44);
    expect(new Set(keys).size).toBe(44);
    expect(LATEST_MODEL_IDS).toHaveLength(44);
    for (const id of LATEST_MODEL_IDS) {
      expect(keys).toContain(id);
    }
  });

  it('不再包含旧的 ap-* 模型 ID', () => {
    const keys = new Set(AIPDD_SEED_MODELS.map((row) => row.modelKey));
    for (const id of OLD_MODEL_IDS) {
      expect(keys.has(id)).toBe(false);
    }
  });

  it('文本模型使用 /chat/completions 与 token 计费，分类为 text', () => {
    expect(TEXT_MODEL_IDS).toHaveLength(17);
    for (const id of TEXT_MODEL_IDS) {
      const row = findSeed(id);
      expect(row.endpoints).toContain('/chat/completions');
      expect(row.billingUnit).toBe('token');
      expect(categoryOf(row.endpoints, row.category)).toBe('text');
      expect(typeof row.sort).toBe('number');
    }
  });

  it('图片模型使用 /images/generations 与 /images/edits 与 image 计费，分类为 image', () => {
    expect(IMAGE_MODEL_IDS).toHaveLength(6);
    for (const id of IMAGE_MODEL_IDS) {
      const row = findSeed(id);
      expect(row.endpoints).toContain('/images/generations');
      expect(row.endpoints).toContain('/images/edits');
      expect(row.billingUnit).toBe('image');
      expect(categoryOf(row.endpoints, row.category)).toBe('image');
    }
  });

  it('视频模型使用 /videos 与 second 计费，分类为 video', () => {
    expect(VIDEO_MODEL_IDS).toHaveLength(20);
    for (const id of VIDEO_MODEL_IDS) {
      const row = findSeed(id);
      expect(row.endpoints).toContain('/videos');
      expect(row.billingUnit).toBe('second');
      expect(categoryOf(row.endpoints, row.category)).toBe('video');
    }
  });

  it('indextts2.5 使用 /audio/speech 与 character 计费，分类为 audio', () => {
    const row = findSeed('indextts2.5');
    expect(row.endpoints).toContain('/audio/speech');
    expect(row.billingUnit).toBe('character');
    expect(categoryOf(row.endpoints, row.category)).toBe('audio');
  });

  it('doubao-seedream-5.5 公开价为 0.091 元，且包含 4096x4096 或 1K/2K 之外的分档', () => {
    const row = findSeed('doubao-seedream-5.5');
    expect(row.callRmbPrice).toBe(0.091);
    const tiers = row.tiers ?? [];
    const has4096 = tierOf(row, { size: '4096x4096' }) !== null;
    const otherTier = tiers.some((tier) => {
      const quality = tier.match?.quality;
      const size = tier.match?.size;
      if (quality && !['1K', '2K'].includes(quality)) return true;
      if (
        size &&
        !['1024x1024', '1024x1536', '1536x1024', '2048x2048'].includes(size)
      )
        return true;
      return false;
    });
    expect(has4096 || otherTier).toBe(true);
  });

  it('doubao-seedream-5.0-pro 公开价为 0.21 元', () => {
    const row = findSeed('doubao-seedream-5.0-pro');
    expect(row.callRmbPrice).toBe(0.21);
  });

  it('MiniMax-H3 分档为 480p=0.09 / 768p=0.12 / 1080p=0.20 / 2k=0.24 / 4k=0.30', () => {
    const row = findSeed('MiniMax-H3');
    expect(tierOf(row, { resolution: '480p' })).toBe(0.09);
    expect(tierOf(row, { resolution: '768p' })).toBe(0.12);
    expect(tierOf(row, { resolution: '1080p' })).toBe(0.2);
    expect(tierOf(row, { resolution: '2k' })).toBe(0.24);
    expect(tierOf(row, { resolution: '4k' })).toBe(0.3);
  });

  it('muse-video-2.0 公开价为 0.14 元', () => {
    const row = findSeed('muse-video-2.0');
    expect(row.callRmbPrice).toBe(0.14);
  });
});

describe('ensurePlazaSeed 幂等播种与内置清单同步', () => {
  it('空库时创建全部 44 个模型，并返回 created=44', async () => {
    const { prisma, modelCatalog, rows } = buildPrisma();
    const result = await ensurePlazaSeed(prisma);
    expect(result.created).toBe(44);
    expect(rows).toHaveLength(44);
    const created =
      modelCatalog.createMany.mock.calls[0]?.[0]?.data ??
      modelCatalog.create.mock.calls.map(
        (call: [{ data: Record<string, unknown> }]) => call[0].data,
      );
    expect(created).toHaveLength(44);
    for (const item of created) {
      expect(item.provider).toBe('AIPDD');
      expect(item.createdBy).toBe('system');
      expect(item.enabled).toBe(true);
      expect(Number(item.discountRate)).toBe(1);
    }
  });

  it('已有系统行同步展示元数据，但保留 enabled=false、discountRate=0.8 与已有价格', async () => {
    const seed = findSeed('ap-image-2.0');
    const existing = baseCatalogRow({
      id: 5,
      modelKey: 'ap-image-2.0',
      displayName: '旧名称',
      vendor: '旧厂商',
      description: '旧说明',
      billingUnit: 'call',
      category: 'other',
      inputRmbPrice: 1,
      outputRmbPrice: 2,
      callRmbPrice: 9,
      cacheReadRmbPrice: 0,
      cacheWriteRmbPrice: 0,
      minimumRmb: 0,
      discountRate: 0.8,
      enabled: false,
      sort: 1,
      createdBy: 'system',
    });
    const { prisma, rows } = buildPrisma([existing]);
    const result = await ensurePlazaSeed(prisma);
    expect(result.created).toBe(43);
    expect(rows).toHaveLength(44);
    const row = rows.find((item) => item.modelKey === 'ap-image-2.0');
    expect(row).toBeDefined();
    expect(row?.enabled).toBe(false);
    expect(Number(row?.discountRate)).toBe(0.8);
    expect(Number(row?.inputRmbPrice)).toBe(1);
    expect(Number(row?.outputRmbPrice)).toBe(2);
    expect(Number(row?.callRmbPrice)).toBe(9);
    expect(row?.displayName).toBe(seed.displayName);
    expect(row?.vendor).toBe(seed.vendor);
    expect(row?.description).toBe(seed.description);
    expect(row?.billingUnit).toBe(seed.billingUnit);
    expect(row?.category).toBe(categoryOf(seed.endpoints, seed.category));
    expect(row?.endpoints).toEqual(seed.endpoints);
    expect(row?.modalities).toEqual(seed.modalities);
    expect(row?.tags).toEqual(seed.tags);
    expect(row?.sort).toBe(seed.sort);
  });

  it('已有系统行价格为全 0 时用 seed 价格补上', async () => {
    const seed = findSeed('ap-image-2.0');
    const existing = baseCatalogRow({
      id: 5,
      modelKey: 'ap-image-2.0',
      displayName: seed.displayName,
      vendor: seed.vendor,
      description: seed.description,
      billingUnit: seed.billingUnit,
      category: 'image',
      inputRmbPrice: 0,
      outputRmbPrice: 0,
      callRmbPrice: 0,
      cacheReadRmbPrice: 0,
      cacheWriteRmbPrice: 0,
      minimumRmb: 0,
      tiers: [],
      discountRate: 1,
      modalities: seed.modalities,
      endpoints: seed.endpoints,
      tags: seed.tags,
      enabled: true,
      sort: seed.sort,
      createdBy: 'system',
    });
    const { prisma, rows } = buildPrisma([existing]);
    await ensurePlazaSeed(prisma);
    const row = rows.find((item) => item.modelKey === 'ap-image-2.0');
    expect(Number(row?.callRmbPrice)).toBe(seed.callRmbPrice);
  });

  it('旧系统行不在最新清单中时被下架（enabled=false）且不删除', async () => {
    const existing = baseCatalogRow({
      id: 9,
      modelKey: 'ap-deepseek-v4-flash',
      displayName: 'DeepSeek V4 Flash',
      vendor: 'DeepSeek',
      description: '旧模型',
      billingUnit: 'token',
      category: 'text',
      inputRmbPrice: 3,
      outputRmbPrice: 9,
      callRmbPrice: 0,
      endpoints: ['/chat/completions'],
      enabled: true,
      sort: 100,
      createdBy: 'system',
    });
    const { prisma, modelCatalog, rows } = buildPrisma([existing]);
    const result = await ensurePlazaSeed(prisma);
    expect(result.created).toBe(44);
    expect(rows).toHaveLength(45);
    const row = rows.find((item) => item.modelKey === 'ap-deepseek-v4-flash');
    expect(row).toBeDefined();
    expect(row?.enabled).toBe(false);
    expect(
      modelCatalog.updateMany.mock.calls.length +
        modelCatalog.update.mock.calls.filter(
          (
            call: [
              { where: Record<string, unknown>; data: Record<string, unknown> },
            ],
          ) =>
            (call[0].where.id === 9 ||
              (call[0].where.provider_modelKey as { modelKey?: string })
                ?.modelKey === 'ap-deepseek-v4-flash') &&
            call[0].data.enabled === false,
        ).length,
    ).toBeGreaterThan(0);
    expect(modelCatalog.delete).not.toHaveBeenCalled();
  });

  it('非系统创建的同名行不被当成内置行覆盖', async () => {
    const existing = baseCatalogRow({
      id: 12,
      modelKey: 'deepseek-v4.1-flash',
      displayName: '管理员自建',
      vendor: '自定义',
      description: '',
      billingUnit: 'token',
      category: 'text',
      endpoints: ['/chat/completions'],
      tags: [],
      enabled: true,
      sort: 0,
      createdBy: 'admin',
    });
    const { prisma, rows } = buildPrisma([existing]);
    await ensurePlazaSeed(prisma);
    const row = rows.find((item) => item.id === 12);
    expect(row?.displayName).toBe('管理员自建');
    expect(row?.createdBy).toBe('admin');
    expect(row?.enabled).toBe(true);
  });

  it('幂等：再次运行不会重复创建', async () => {
    const { prisma, rows } = buildPrisma();
    const first = await ensurePlazaSeed(prisma);
    expect(first.created).toBe(44);
    const second = await ensurePlazaSeed(prisma);
    expect(second.created).toBe(0);
    expect(rows).toHaveLength(44);
  });

  it('旧行缺少像素尺寸分档时补齐，不覆盖已有档位', async () => {
    const seed = findSeed('ap-image-2.0');
    const existingTiers: PlazaTier[] = [
      { match: { quality: '1K' }, unitRmb: 0.11 },
    ];
    const existing = baseCatalogRow({
      id: 5,
      modelKey: 'ap-image-2.0',
      displayName: seed.displayName,
      vendor: seed.vendor,
      description: seed.description,
      billingUnit: seed.billingUnit,
      category: 'image',
      callRmbPrice: seed.callRmbPrice,
      tiers: existingTiers,
      discountRate: 1,
      modalities: seed.modalities,
      endpoints: seed.endpoints,
      tags: seed.tags,
      enabled: true,
      sort: seed.sort,
      createdBy: 'system',
    });
    const { prisma, rows } = buildPrisma([existing]);
    await ensurePlazaSeed(prisma);
    const row = rows.find((item) => item.modelKey === 'ap-image-2.0');
    const tiers = row?.tiers as PlazaTier[];
    expect(tiers).toContainEqual({ match: { quality: '1K' }, unitRmb: 0.11 });
    expect(tiers.some((tier) => tier.match?.size === '4096x4096')).toBe(true);
  });
});
