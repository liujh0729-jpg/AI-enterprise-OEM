import { OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { handleError } from '../http/error-handler';
import { stub } from '../../test/doubles';
import { registerServiceDeskPublic } from './service-desk.public';

/**
 * 访客公开通道的读消息端点：query 令牌只为兼容保留（记录弃用日志），
 * 且与发送端点一样按 IP/站点/令牌前缀限流。
 */
function build() {
  const openMessages = jest.fn().mockResolvedValue({
    messages: [],
    conversation: { id: 1 },
  });
  const services = stub<Services>({
    controllers: { serviceDeskController: { openMessages } },
    serviceDesk: {},
  });
  const app = new OpenAPIHono<ApiEnv>();
  app.onError(handleError);
  registerServiceDeskPublic(app, services);
  return { app, openMessages };
}

const path = '/api/public/service-desk/open/messages/1';

describe('GET open/messages/:id', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('query 令牌仍可用，但记录不含令牌值的弃用日志', async () => {
    const { app, openMessages } = build();
    const res = await app.request(`${path}?token=secret-visitor-token`, {
      headers: { 'x-forwarded-for': '10.0.0.1' },
    });

    expect(res.status).toBe(200);
    expect(openMessages).toHaveBeenCalledWith('secret-visitor-token', 1, 0);
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('query 传令牌已弃用，请改用 x-desk-token');
    expect(logged).not.toContain('secret-visitor-token');
  });

  it('头传令牌不记录弃用日志', async () => {
    const { app, openMessages } = build();
    const res = await app.request(path, {
      headers: {
        'x-forwarded-for': '10.0.0.2',
        'x-desk-token': 'header-token',
      },
    });

    expect(res.status).toBe(200);
    expect(openMessages).toHaveBeenCalledWith('header-token', 1, 0);
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).not.toContain('已弃用');
  });

  it('非法 afterId（NaN/Infinity/负数/小数）规整后不再透传给下游', async () => {
    const { app, openMessages } = build();
    const headers = { 'x-forwarded-for': '10.0.0.4', 'x-desk-token': 't' };
    for (const raw of ['abc', 'Infinity', '-5', '1.9', '']) {
      openMessages.mockClear();
      const res = await app.request(`${path}?afterId=${raw}`, { headers });
      expect(res.status).toBe(200);
      expect(openMessages).toHaveBeenCalledWith(
        't',
        1,
        raw === '1.9' ? 1 : 0,
      );
    }
  });

  it('合法 afterId 原样透传', async () => {
    const { app, openMessages } = build();
    const res = await app.request(`${path}?afterId=42`, {
      headers: { 'x-forwarded-for': '10.0.0.5', 'x-desk-token': 't' },
    });
    expect(res.status).toBe(200);
    expect(openMessages).toHaveBeenCalledWith('t', 1, 42);
  });

  it('超过 IP 窗口阈值返回 SERVICE_UNAVAILABLE', async () => {
    const { app } = build();
    const headers = { 'x-forwarded-for': '10.0.0.3' };
    for (let i = 0; i < 120; i += 1) {
      const res = await app.request(path, { headers });
      expect(res.status).toBe(200);
    }
    const res = await app.request(path, { headers });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: number; message: string };
    expect(body.code).toBe(503);
    expect(body.message).toBe('请求过于频繁');
  });
});
