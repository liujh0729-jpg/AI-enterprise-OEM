import { OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import type { McpService } from '../mcp/mcp.service';
import { CurrentUser } from '../auth/current-user';
import { stub } from '../../test/doubles';
import { registerRpaChromePublic } from './rpa-chrome.public';

const device = {
  deviceByToken: jest.fn(async () => ({
    id: 1,
    userId: 'u1',
    clientId: 'chrome-client-1',
    name: 'Chrome',
  })),
  currentUser: jest.fn(async () => new CurrentUser('u1', 'owner', 'user')),
  settingsOf: jest.fn(async () => ({
    maxSteps: 25,
    stepTimeoutSeconds: 120,
    sessionTimeoutSeconds: 900,
    blockedHosts: [],
    confirmSensitive: true,
    retainDays: 7,
  })),
  deviceCaps: jest.fn(async () => ({
    version: '1.6.0',
    protocol: 1,
    primitives: [],
  })),
  availablePrimitives: jest.fn(async () => []),
};

function build(options: { slotModel?: string } = {}) {
  const catalogRow = {
    id: 1,
    upstreamId: 5,
    provider: 'AIPDD',
    modelKey: 'deepseek-v4.1-flash',
    displayName: 'DeepSeek V4.1 Flash',
    quotaType: 'TOKEN',
    billingUnit: 'token',
    endpoints: ['/chat/completions'],
    modalities: { input: ['text'] },
    enabled: true,
    sort: 100,
    inputRmbPrice: 0,
    outputRmbPrice: 0,
    callRmbPrice: 0,
    cacheReadRmbPrice: 0,
    cacheWriteRmbPrice: 0,
    minimumRmb: 0,
    tiers: [],
    components: [],
    discountRate: 1,
    vendor: '',
    description: '',
    category: 'text',
    contextWindow: 0,
    maxOutputTokens: 0,
    tags: [],
    remark: '',
    createdBy: 'system',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
  const services = stub<Services>({
    rpaChrome: {
      device,
      catalog: {
        userCatalog: jest.fn(async () => ({
          rate: 10,
          balance: 100,
          list: [
            {
              id: 1,
              modelKey: 'deepseek-v4.1-flash',
              displayName: 'DeepSeek V4.1 Flash',
              available: true,
            },
            {
              id: 2,
              modelKey: 'own-text',
              displayName: 'Own Text',
              available: true,
            },
          ],
          total: 2,
          providers: [],
          vendors: [],
          tags: [],
          platformDefaults: {
            text: {
              catalogId: 1,
              modelKey: 'deepseek-v4.1-flash',
              displayName: 'DeepSeek V4.1 Flash',
            },
          },
        })),
      },
    },
    prisma: {
      contentModelSlot: {
        findUnique: jest.fn(async () =>
          options.slotModel
            ? {
                id: 1,
                userId: 'u1',
                mediaType: 'text',
                channelId: -1,
                model: options.slotModel,
              }
            : null,
        ),
      },
      systemSetting: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === 'model_platform_defaults'
            ? {
                key: where.key,
                value: JSON.stringify({
                  enabled: true,
                  models: {
                    text: { catalogId: 1, modelKey: 'deepseek-v4.1-flash' },
                  },
                  limits: {
                    perCallPoints: 0,
                    dailyPoints: 0,
                    monthlyPoints: 0,
                  },
                }),
              }
            : null,
        ),
      },
      modelCatalog: {
        findMany: jest.fn(async () => [catalogRow]),
      },
      modelUpstream: {
        findUnique: jest.fn(async () => ({
          enabled: true,
          keyCipher: 'cipher',
        })),
      },
    },
  });
  const app = new OpenAPIHono<ApiEnv>();
  registerRpaChromePublic(app, services, stub<McpService>({}));
  return { app };
}

function bootstrapRequest(app: OpenAPIHono<ApiEnv>) {
  return app.request('/api/public/rpa-chrome/bootstrap', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-chrome-token': 'rc_token',
    },
    body: JSON.stringify({}),
  });
}

describe('浏览器插件 bootstrap 读取平台默认模型', () => {
  it('账号未配置文本槽位时，defaultModelKey 回落模型广场配置的默认模型', async () => {
    const { app } = build();
    const res = await bootstrapRequest(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      defaultModelKey: string;
      models: { key: string }[];
    };
    expect(body.ok).toBe(true);
    expect(body.defaultModelKey).toBe('deepseek-v4.1-flash');
    expect(body.models.map((item) => item.key)).toContain(
      'deepseek-v4.1-flash',
    );
  });

  it('账号配置了文本槽位且模型可用时，优先使用账号自己的默认模型', async () => {
    const { app } = build({ slotModel: 'own-text' });
    const res = await bootstrapRequest(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { defaultModelKey: string };
    expect(body.defaultModelKey).toBe('own-text');
  });
});
