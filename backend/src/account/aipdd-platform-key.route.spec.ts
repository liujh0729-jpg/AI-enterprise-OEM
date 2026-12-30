import { OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from '../http/types';
import { stub } from '../../test/doubles';
import { CurrentUser } from '../auth/current-user';
import { registerAccountBusinessRoutes } from './account.routes';

const admin = new CurrentUser('1', 'admin', 'admin');

function build(
  options: {
    syncResult?: Record<string, unknown>;
    saveRejects?: boolean;
  } = {},
) {
  const savePlatformKey = options.saveRejects
    ? jest.fn(async () => {
        throw new Error('save failed');
      })
    : jest.fn(async () => ({
        configured: true,
        source: 'db' as const,
        masked: 'sk-****ecb7',
        updatedAt: '2026-12-30T00:00:00.000Z',
      }));
  const syncAipddModels = jest.fn(
    async () =>
      options.syncResult ?? {
        created: 40,
        updated: 4,
        disabled: 10,
        skipped: 0,
        pulled: 44,
        added: 0,
        pullError: '',
      },
  );
  const module = {
    aipdd: { savePlatformKey, platformKeyView: jest.fn() },
    services: { modelPlaza: { catalog: { syncAipddModels } } },
  };
  const app = new OpenAPIHono<ApiEnv>();
  app.use('*', async (c, next) => {
    c.set('user', admin);
    await next();
  });
  registerAccountBusinessRoutes(app, stub(module), () => undefined);
  return { app, savePlatformKey, syncAipddModels };
}

describe('平台 AIPDD API Key 保存后自动重新拉取模型清单', () => {
  it('PUT /enterprise/admin/account/aipdd-platform-key 保存 Key 后调用 syncAipddModels 并带回结果', async () => {
    const { app, savePlatformKey, syncAipddModels } = build();
    const res = await app.request(
      '/enterprise/admin/account/aipdd-platform-key',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          key: 'sk-e7bbeea6ab78487f51361d5b003ef77e814f2f2ac1d5ecb7',
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(savePlatformKey).toHaveBeenCalledTimes(1);
    expect(syncAipddModels).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as {
      code: number;
      message: string;
      data: {
        masked: string;
        modelSync: { pulled: number; created: number; pullError: string };
      };
    };
    expect(body.code).toBe(0);
    expect(body.message).toContain('已重新拉取 AIPDD 模型列表');
    expect(body.data.masked).toBe('sk-****ecb7');
    expect(body.data.modelSync).toMatchObject({
      pulled: 44,
      created: 40,
      pullError: '',
    });
  });

  it('拉取失败时 Key 仍保存成功，提示原因', async () => {
    const { app } = build({
      syncResult: {
        created: 0,
        updated: 0,
        disabled: 0,
        skipped: 0,
        pulled: 0,
        added: 0,
        pullError: 'API Key 校验失败（上游 HTTP 401）',
      },
    });
    const res = await app.request(
      '/enterprise/admin/account/aipdd-platform-key',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          key: 'sk-e7bbeea6ab78487f51361d5b003ef77e814f2f2ac1d5ecb7',
        }),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      message: string;
      data: { modelSync: { pullError: string } };
    };
    expect(body.message).toContain('重新拉取 AIPDD 模型列表失败');
    expect(body.message).toContain('HTTP 401');
    expect(body.data.modelSync.pullError).toContain('HTTP 401');
  });
});
