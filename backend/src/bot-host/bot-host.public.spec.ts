import { OpenAPIHono } from '@hono/zod-openapi';
import { BOT_HOST_TOKEN_HEADER } from '@enterprise/contracts';
import type { AccountModule } from '../account/account.routes';
import type { AuthService } from '../auth/auth.service';
import type { PlatformModule } from '../platform/platform.routes';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { ErrorCode } from '../common/error-code';
import { BusinessException } from '../common/business.exception';
import type { BotHostPrincipal } from './bot-host.service';
import { stub } from '../../test/doubles';
import { registerAWBotDSHPublic } from './bot-host.public';

/**
 * 三方绑定推导的两个 public 端点（docs/平台-主机-手机三方绑定模型方案.md §4/§7）：
 * 只测通道这层的鉴权口径与应答信封，出码语义在 bot-host.service.spec / remote-bind.service.spec 里钉。
 */

const desktop = stub<BotHostPrincipal>({
  id: 3,
  userId: 'u1',
  name: 'AWBotDSH · 工位机',
  clientKind: 'DESKTOP',
});
const phone = stub<BotHostPrincipal>({
  id: 9,
  userId: 'u1',
  name: 'AWBot · 手机',
  clientKind: 'AWBOT',
});

function build(input: {
  host?: BotHostPrincipal | null;
  claim?: (
    host: BotHostPrincipal,
    body: Record<string, unknown>,
  ) => Promise<object>;
  ticket?: (
    user: { userId: string },
    hint: Record<string, unknown>,
  ) => Promise<object>;
}) {
  const botHost = {
    hostByToken: jest
      .fn()
      .mockResolvedValue(input.host === undefined ? desktop : input.host),
    proxyClaimPhone:
      input.claim ||
      jest.fn().mockResolvedValue({
        claimCode: 'QRABCDE2FG3H',
        expiresAt: '2026-01-01T00:05:00.000Z',
      }),
  };
  const remoteBind = {
    createHostClaimTicket:
      input.ticket ||
      jest.fn().mockResolvedValue({
        bindCode: 'ABCD-EFGH',
        expiresAt: '2026-01-01T00:05:00.000Z',
        serverUrl: 'https://aaa.com',
      }),
  };
  const services = stub<Services>({ botHost, remoteBind });
  const deps = stub<{
    account: AccountModule;
    auth: AuthService;
    platform: PlatformModule;
  }>({});
  const app = new OpenAPIHono<ApiEnv>();
  registerAWBotDSHPublic(app, services, deps);
  return { app, botHost, remoteBind };
}

async function post(
  app: OpenAPIHono<ApiEnv>,
  path: string,
  token: string,
  body: Record<string, unknown>,
) {
  const res = await app.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [BOT_HOST_TOKEN_HEADER]: token,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const proxyClaimPath = '/api/public/awbotdsh/peers/phones/proxy-claim';
const ticketPath = '/api/public/awbotdsh/hosts/host-claim-ticket';

describe('AWBotDSH 通道 · D1 proxy-claim', () => {
  it('桌面令牌换到一次性挂账号票据，来源字段按位截断后交给服务', async () => {
    const spy = jest
      .fn()
      .mockResolvedValue({ claimCode: 'QRABCDE2FG3H', expiresAt: 'x' });
    const { app } = build({ claim: spy });

    const res = await post(app, proxyClaimPath, 'bot_token', {
      hostPeerId: 'p'.repeat(80),
      peerName: '小明的手机',
      platform: 'android',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      claimCode: 'QRABCDE2FG3H',
      expiresAt: 'x',
    });
    expect(spy).toHaveBeenCalledWith(desktop, {
      hostPeerId: 'p'.repeat(64),
      peerName: '小明的手机',
      platform: 'android',
    });
  });

  it('手机令牌进不了桌面通道：401 且不出码', async () => {
    const { app, botHost } = build({ host: phone });
    const res = await post(app, proxyClaimPath, 'awb_token', {});
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ ok: false });
    expect(botHost.proxyClaimPhone).not.toHaveBeenCalled();
  });

  it('服务层业务异常按状态码回 { ok:false, message }', async () => {
    const { app } = build({
      claim: () =>
        Promise.reject(
          new BusinessException(ErrorCode.BAD_REQUEST, '缺少手机配对信息'),
        ),
    });
    const res = await post(app, proxyClaimPath, 'bot_token', {});
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, message: '缺少手机配对信息' });
  });
});

describe('AWBotDSH 通道 · 已下线的模型设置写端点', () => {
  it('POST/DELETE model-settings 统一 410，带可读提示且不碰服务', async () => {
    const { app, botHost } = build({});
    for (const method of ['POST', 'DELETE']) {
      const res = await app.request('/api/public/awbotdsh/model-settings', {
        method,
        headers: {
          'content-type': 'application/json',
          [BOT_HOST_TOKEN_HEADER]: 'bot_token',
        },
        ...(method === 'POST' ? { body: JSON.stringify({ model: 'x' }) } : {}),
      });
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({
        ok: false,
        message: '该接口已下线：请在「模型设置 → 文本」配置账号模型',
      });
    }
    expect(botHost.hostByToken).not.toHaveBeenCalled();
  });
});

describe('AWBotDSH 通道 · D2 host-claim-ticket', () => {
  it('手机令牌可签主机绑定票据，账号归属取令牌主体', async () => {
    const spy = jest.fn().mockResolvedValue({
      bindCode: 'ABCD-EFGH',
      expiresAt: '2026-01-01T00:05:00.000Z',
      serverUrl: 'https://aaa.com',
    });
    const { app } = build({ host: phone, ticket: spy });

    const res = await post(app, ticketPath, 'awb_token', {
      hostPeerId: 'peer-abc',
      hostName: '客厅主机',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      bindCode: 'ABCD-EFGH',
      expiresAt: '2026-01-01T00:05:00.000Z',
      serverUrl: 'https://aaa.com',
    });
    expect(spy.mock.calls[0][0]).toEqual({ userId: 'u1' });
    expect(spy.mock.calls[0][1]).toMatchObject({
      phoneHostId: 9,
      hostPeerId: 'peer-abc',
      hostName: '客厅主机',
    });
  });

  it('桌面令牌来取票据：403 明确拒绝，不签码', async () => {
    const { app, remoteBind } = build({ host: desktop });
    const res = await post(app, ticketPath, 'bot_token', {
      hostPeerId: 'peer-abc',
    });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      ok: false,
      message: '仅手机设备可申请主机绑定票据',
    });
    expect(remoteBind.createHostClaimTicket).not.toHaveBeenCalled();
  });

  it('无效令牌仍然 401，与通道其它接口同一口径', async () => {
    const { app, remoteBind } = build({ host: null });
    const res = await post(app, ticketPath, 'awb_wrong', {});
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ ok: false });
    expect(remoteBind.createHostClaimTicket).not.toHaveBeenCalled();
  });
});
