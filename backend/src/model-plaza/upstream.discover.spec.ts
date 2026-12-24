jest.mock('../http/transport', () => ({
  httpRequest: jest.fn(),
  TransportError: class TransportError extends Error {
    kind = 'network';
  },
}));

import { httpRequest } from '../http/transport';
import { stub } from '../../test/doubles';
import type { PrismaService } from '../prisma/prisma.service';
import { ModelUpstreamService } from './upstream.service';

const mockHttp = httpRequest as unknown as jest.Mock;

describe('ModelUpstreamService 拉取 3D 模型', () => {
  beforeEach(() => {
    mockHttp.mockReset();
  });

  it('3D 模型归为 threeD 分类和 /3d/generations 端点，默认按次计费', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({
        data: [
          { id: 'hy3d-2.1' },
          { id: 'tripo-v2' },
          { id: 'seedream-4.0' },
          { id: 'seedance-1.0' },
          { id: 'ap-deepseek-v4-flash' },
        ],
      }),
    });
    const service = new ModelUpstreamService(stub<PrismaService>({}));
    const models = await service.discover(
      'https://upstream.example.com/v1',
      'sk-test',
      'openai',
    );
    const byKey = new Map(models.map((item) => [item.modelKey, item]));
    expect(byKey.get('hy3d-2.1')).toMatchObject({
      kind: 'threeD',
      category: 'threeD',
      endpoints: ['/3d/generations'],
      billingUnit: 'call',
    });
    expect(byKey.get('tripo-v2')).toMatchObject({
      kind: 'threeD',
      category: 'threeD',
      endpoints: ['/3d/generations'],
    });
    expect(byKey.get('seedream-4.0')).toMatchObject({
      kind: 'image',
      category: 'image',
      endpoints: ['/images/generations', '/images/edits'],
    });
    expect(byKey.get('seedance-1.0')).toMatchObject({
      kind: 'video',
      category: 'video',
      endpoints: ['/videos'],
    });
    expect(byKey.get('ap-deepseek-v4-flash')).toMatchObject({
      kind: 'text',
      category: 'text',
      endpoints: ['/chat/completions'],
    });
  });

  it('上游显式声明 3D 端点时原样保留，已声明价格单位时不被默认值覆盖', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({
        data: [
          {
            id: 'hy3d-2.1',
            aipdd: {
              kind: 'threeD',
              endpoint: ['/3d/generations'],
              pricing: { billing_unit: 'image', unit_rmb: 0.3 },
            },
          },
          {
            id: 'custom-3d',
            aipdd: {
              endpoint: ['/images/3d'],
              pricing: { billing_unit: 'call', unit_rmb: 1 },
            },
          },
        ],
      }),
    });
    const service = new ModelUpstreamService(stub<PrismaService>({}));
    const models = await service.discover(
      'https://upstream.example.com/v1',
      'sk-test',
      'openai',
    );
    const byKey = new Map(models.map((item) => [item.modelKey, item]));
    expect(byKey.get('hy3d-2.1')).toMatchObject({
      kind: 'threeD',
      category: 'threeD',
      endpoints: ['/3d/generations'],
      billingUnit: 'image',
      callRmbPrice: 0.3,
    });
    // 名字不在 3D 模型族里、上游又没给 kind：kind 按名字兜底为文本模型，
    // 但声明了 3D 端点，分类按 threeD 收口，端点归一到对外网关支持的 /3d/generations
    expect(byKey.get('custom-3d')).toMatchObject({
      kind: 'text',
      category: 'threeD',
      endpoints: ['/3d/generations'],
      billingUnit: 'call',
    });
  });

  it('决策模型（systemone / decision）识别为 /systemone 端点', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({
        data: [
          { id: 'systemone-decision' },
          { id: 'jev-1.13' },
          { id: 'ap-deepseek-v4-flash' },
        ],
      }),
    });
    const service = new ModelUpstreamService(stub<PrismaService>({}));
    const models = await service.discover(
      'https://upstream.example.com/v1',
      'sk-test',
      'openai',
    );
    const byKey = new Map(models.map((item) => [item.modelKey, item]));
    expect(byKey.get('systemone-decision')).toMatchObject({
      endpoints: ['/systemone'],
    });
    // 未命中 systemone/decision 的模型仍按 kind 默认 /chat/completions
    expect(byKey.get('ap-deepseek-v4-flash')).toMatchObject({
      endpoints: ['/chat/completions'],
    });
  });
});
