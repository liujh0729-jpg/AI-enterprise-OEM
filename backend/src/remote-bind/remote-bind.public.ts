import type { OpenAPIHono } from '@hono/zod-openapi';
import { remoteBindResolveSchema } from '@enterprise/contracts';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { RemoteBindError, safeEqual } from './remote-bind.service';

/**
 * awbot-remote 消费绑定码的内部通道：只认共享密钥，不暴露给浏览器。
 * 路径挂在 /api/public/awbotdsh 下，与 DS-Bot 设备通道同一公开前缀。
 * `confirm` 供新版 awbot-remote 在本地设备预检通过后调用；`resolve` 保留给旧版远程服务。
 */
export function registerRemoteBindPublic(
  app: OpenAPIHono<ApiEnv>,
  services: Services,
) {
  for (const [path, method] of [
    ['/api/public/awbotdsh/bind/resolve', 'resolve'],
    ['/api/public/awbotdsh/bind/confirm', 'confirm'],
  ] as const) {
    app.post(path, async (c) => {
      const expected = process.env.AWBOT_REMOTE_INTERNAL_SECRET || '';
      const given = c.req.header('x-awbot-remote-secret') || '';
      if (!safeEqual(expected, given)) {
        return c.json(
          {
            ok: false,
            code: 'BINDING_DENIED',
            message: 'internal secret rejected',
          },
          403,
        );
      }
      const parsed = remoteBindResolveSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            code: 'BIND_CODE_INVALID',
            message: 'invalid bind request',
          },
          422,
        );
      }
      try {
        const value =
          method === 'confirm'
            ? await services.remoteBind.confirm(parsed.data)
            : await services.remoteBind.resolve(parsed.data);
        return c.json({ ok: true as const, ...value });
      } catch (error) {
        if (error instanceof RemoteBindError) {
          return c.json(
            { ok: false as const, code: error.code, message: error.message },
            error.status,
          );
        }
        throw error;
      }
    });
  }
}
