import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import type { ModelUpstreamService } from './upstream.service';
import { ModelCatalogService } from './catalog.service';
import { stub } from '../../test/doubles';

process.env.EXTERNAL_CRED_KEY =
  process.env.EXTERNAL_CRED_KEY || 'unit-test-external-cred-key';

type Row = { id: number; data: Record<string, unknown> };

/** 内存替身：只实现 importModels 用到的 modelCatalog 与 auditLog。 */
function build(existing: boolean) {
  const rows: Row[] = [];
  const prisma = {
    modelCatalog: {
      findUnique: jest.fn(async () => (existing ? { id: 7 } : null)),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: number };
          data: Record<string, unknown>;
        }) => {
          rows.push({ id: where.id, data });
          return { id: where.id, ...data };
        },
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        rows.push({ id: 8, data });
        return { id: 8, ...data };
      }),
    },
    auditLog: { create: jest.fn(async () => ({})) },
  };
  const upstreams = {
    credentials: jest.fn(async () => ({
      upstreamId: 1,
      provider: 'LocalAPI',
      baseUrl: 'https://upstream.example.com',
      apiKey: 'sk-test',
      protocol: 'openai' as const,
      upstreamName: '测试渠道',
      config: {},
    })),
  };
  const service = new ModelCatalogService(
    stub<PrismaService>(prisma),
    stub<PointsService>({}),
    stub<PointsSettingsService>({}),
    stub<ModelUpstreamService>(upstreams),
  );
  const run = (models: Record<string, unknown>[]) =>
    service.importModels('u1', { upstreamId: 1, models, enabled: true });
  return { prisma, rows, run };
}

describe('模型广场批量入库：细节字段按「提供」写入', () => {
  it('更新已存在条目时，未提供细节的字段整键跳过，不覆盖成零值', async () => {
    const { prisma, rows, run } = build(true);
    await run([{ modelKey: 'gpt-x', displayName: 'GPT X' }]);
    expect(prisma.modelCatalog.update).toHaveBeenCalledTimes(1);
    const data = rows[0].data;
    for (const key of [
      'vendor',
      'description',
      'contextWindow',
      'maxOutputTokens',
      'modalities',
      'metering',
    ]) {
      expect(data).not.toHaveProperty(key);
    }
  });

  it('更新时，上游声明过的细节原样写入', async () => {
    const { rows, run } = build(true);
    await run([
      {
        modelKey: 'gpt-x',
        vendor: 'Acme',
        description: '说明',
        contextWindow: 128000,
        maxOutputTokens: 8192,
        modalities: { input: ['text', 'image'], output: ['text'] },
        capabilities: { sizes: ['1024x1024'] },
      },
    ]);
    const data = rows[0].data;
    expect(data.vendor).toBe('Acme');
    expect(data.description).toBe('说明');
    expect(data.contextWindow).toBe(128000);
    expect(data.maxOutputTokens).toBe(8192);
    expect(data.modalities).toEqual({
      input: ['text', 'image'],
      output: ['text'],
    });
    expect(data.metering).toEqual({ capabilities: { sizes: ['1024x1024'] } });
  });

  it('新建条目保留默认值（0 / 空串 / 文本模态 / 空计量）', async () => {
    const { prisma, rows, run } = build(false);
    await run([{ modelKey: 'gpt-y' }]);
    expect(prisma.modelCatalog.create).toHaveBeenCalledTimes(1);
    const data = rows[0].data;
    expect(data.vendor).toBe('');
    expect(data.description).toBe('');
    expect(data.contextWindow).toBe(0);
    expect(data.maxOutputTokens).toBe(0);
    expect(data.modalities).toEqual({ input: ['text'], output: ['text'] });
    expect(data.metering).toEqual({});
  });

  it('空模态对象不当作已提供，避免写入空数组', async () => {
    const { rows, run } = build(true);
    await run([{ modelKey: 'gpt-x', modalities: { input: [], output: [] } }]);
    expect(rows[0].data).not.toHaveProperty('modalities');
  });
});
