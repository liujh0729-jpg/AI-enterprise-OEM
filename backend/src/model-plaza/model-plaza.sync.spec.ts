import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import type { ModelUpstreamService } from './upstream.service';
import { ModelCatalogService } from './catalog.service';
import { AIPDD_SEED_MODELS } from './model-plaza.seed';
import { stub } from '../../test/doubles';

process.env.EXTERNAL_CRED_KEY =
  process.env.EXTERNAL_CRED_KEY || 'unit-test-external-cred-key';

const existingRows = AIPDD_SEED_MODELS.map((row, index) => ({
  id: index + 1,
  provider: 'AIPDD',
  modelKey: row.modelKey,
  displayName: row.displayName,
  vendor: row.vendor,
  description: row.description,
  quotaType: row.billingUnit === 'token' ? 'TOKEN' : 'CALL',
  billingUnit: row.billingUnit,
  category: row.category ?? 'text',
  inputRmbPrice: row.inputRmbPrice,
  outputRmbPrice: row.outputRmbPrice,
  callRmbPrice: row.callRmbPrice,
  cacheReadRmbPrice: row.cacheReadRmbPrice ?? 0,
  cacheWriteRmbPrice: row.cacheWriteRmbPrice ?? 0,
  minimumRmb: row.minimumRmb ?? 0,
  tiers: row.tiers ?? [],
  components: row.components ?? [],
  modalities: row.modalities,
  endpoints: row.endpoints,
  tags: row.tags,
  enabled: true,
  sort: row.sort,
  contextWindow: row.contextWindow ?? 0,
  maxOutputTokens: row.maxOutputTokens ?? 0,
  remark: 'AIPDD 初始清单',
  createdBy: 'system',
}));

function build(
  options: {
    discovered?: { modelKey: string }[];
    discoverError?: Error;
  } = {},
) {
  // ensurePlazaSeed 读 modelCatalog.findMany（带 select）→ 返回已有 44 行；
  // syncAipddModels 第二次 findMany（只 select modelKey）→ 也返回 44 行。
  const findMany = jest.fn(async () => existingRows);
  const create = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 100,
      ...data,
    }),
  );
  const update = jest.fn(
    async ({
      where,
      data,
    }: {
      where: { id: number };
      data: Record<string, unknown>;
    }) => ({
      id: where.id,
      ...data,
    }),
  );
  const updateMany = jest.fn(async () => ({ count: 0 }));
  const createMany = jest.fn(async () => ({ count: 0 }));
  const auditCreate = jest.fn(async () => ({}));
  const prisma = {
    modelCatalog: { findMany, create, update, updateMany, createMany },
    auditLog: { create: auditCreate },
  };
  const discoverModels = jest.fn(async () => {
    if (options.discoverError) throw options.discoverError;
    return {
      credentials: {
        upstreamId: 0,
        provider: 'AIPDD',
        baseUrl: 'https://api.aipdd.work/v1',
        apiKey: 'sk-upstream',
        protocol: 'openai' as const,
        upstreamName: 'AIPDD',
        config: {},
      },
      models: (options.discovered ?? []).map((item) => ({
        modelKey: item.modelKey,
        kind: 'text',
        vision: false,
        endpoints: ['/chat/completions'],
        displayName: item.modelKey,
        billingUnit: 'token' as const,
        category: 'text' as const,
        inputRmbPrice: 0,
        outputRmbPrice: 0,
        callRmbPrice: 0,
        cacheReadRmbPrice: 0,
        cacheWriteRmbPrice: 0,
        minimumRmb: 0,
        tiers: [],
        components: [],
      })),
    };
  });
  const service = new ModelCatalogService(
    stub<PrismaService>(prisma),
    stub<PointsService>({}),
    stub<PointsSettingsService>({}),
    stub<ModelUpstreamService>({ discoverModels }),
  );
  return { service, prisma, discoverModels, create, auditCreate };
}

describe('ModelCatalogService.syncAipddModels（更新平台 Key 后重新拉取 AIPDD 模型清单）', () => {
  it('上游模型都已在内置清单里时，只拉取不新增，写 AIPDD_MODELS_SYNC 审计', async () => {
    const { service, discoverModels, create, auditCreate } = build({
      discovered: [
        { modelKey: 'deepseek-v4.1-flash' },
        { modelKey: 'qwen4-max' },
      ],
    });
    const result = await service.syncAipddModels();
    expect(discoverModels).toHaveBeenCalledWith({
      upstreamId: 0,
      baseUrl: '',
      apiKey: '',
      protocol: 'openai',
    });
    expect(result).toMatchObject({ pulled: 2, added: 0, pullError: '' });
    expect(create).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'AIPDD_MODELS_SYNC',
          detail: expect.stringContaining('pulled=2'),
        }),
      }),
    );
  });

  it('上游出现内置清单外的新模型时，以待核价状态入库（默认不上架，避免 0 元免费调用）', async () => {
    const { service, create } = build({
      discovered: [
        { modelKey: 'deepseek-v4.1-flash' },
        { modelKey: 'brand-new-model' },
      ],
    });
    const result = await service.syncAipddModels();
    expect(result).toMatchObject({ pulled: 2, added: 1, pullError: '' });
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      provider: 'AIPDD',
      modelKey: 'brand-new-model',
      enabled: false,
      remark: 'AIPDD 拉取待核价',
      createdBy: 'system',
    });
  });

  it('拉取失败时不抛错，把错误带回 pullError 且不新增模型', async () => {
    const { service, create } = build({
      discoverError: new Error('API Key 校验失败（上游 HTTP 401）'),
    });
    const result = await service.syncAipddModels();
    expect(result.pullError).toContain('HTTP 401');
    expect(result.pulled).toBe(0);
    expect(result.added).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });
});
