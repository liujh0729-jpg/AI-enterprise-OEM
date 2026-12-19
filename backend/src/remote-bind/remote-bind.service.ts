import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
  REMOTE_BIND_CODE_TTL_SECONDS,
  type RemoteBindCodeView,
  type RemoteBindDeviceKind,
  type RemoteBindDeviceView,
  type RemoteBindResolveRequest,
} from '@enterprise/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import type { BotHostService } from '../bot-host/bot-host.service';
import type { CurrentUser } from '../auth/current-user';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { normalizeSiteUrl, resolveSiteUrl } from '../common/site-url';
import { issueSsoSession, REMEMBER_TTL_SECONDS } from '../auth/token';
import { httpRequest } from '../http/transport';
import { Prisma } from '../../generated/prisma';

/** 绑定码 alphabet：去掉 0/O/1/I，8 位用户可手抄。 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/**
 * 三方绑定推导 D2：手机代主机申请的绑定票据有效期。
 * 比站内手输码（10 分钟）短——票据只经直连加密帧转一次就兑换，见方案 §6。
 */
const HOST_CLAIM_TICKET_TTL_SECONDS = 300;

export class RemoteBindError extends Error {
  constructor(
    readonly code: string,
    readonly status: 403 | 404 | 409 | 410 | 422,
    message: string = code,
  ) {
    super(message);
  }
}

function makeCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

function rolesOf(kind: RemoteBindDeviceKind): Array<'host' | 'client'> {
  return kind === 'DESKTOP' ? ['host', 'client'] : ['client'];
}

function remoteBaseUrl(): string {
  return (process.env.AWBOT_REMOTE_URL || 'http://127.0.0.1:8081').replace(
    /\/+$/,
    '',
  );
}

function remoteSecret(): string {
  return process.env.AWBOT_REMOTE_INTERNAL_SECRET || '';
}

function remoteHeaders(user: CurrentUser): Record<string, string> {
  return {
    accept: 'application/json',
    'x-awbot-remote-secret': remoteSecret(),
    'x-account-id': `platform:${user.userId}`,
  };
}

export class RemoteBindService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly botHost: BotHostService,
  ) {}

  /**
   * 生成一次性绑定码：一码一设备、10 分钟。
   * 平台地址优先用调用方传入的当前访问地址（含 IP），未传时才回落到站点设置，
   * 因此没配置站点域名也能用 IP 直接配对。
   */
  async createCode(
    user: CurrentUser,
    kind: RemoteBindDeviceKind,
    siteUrlRaw?: string,
  ): Promise<RemoteBindCodeView> {
    const serverUrl =
      normalizeSiteUrl(siteUrlRaw) || (await resolveSiteUrl(this.prisma));
    if (!serverUrl) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '无法确定平台访问地址，请通过浏览器页面生成配对码',
      );
    }
    return this.mintCode(user, kind, serverUrl, REMOTE_BIND_CODE_TTL_SECONDS);
  }

  /** 落一张一次性绑定码：库内只存 sha256，明文只在响应里出现一次。 */
  private async mintCode(
    user: CurrentUser,
    kind: RemoteBindDeviceKind,
    serverUrl: string,
    ttlSeconds: number,
  ): Promise<RemoteBindCodeView> {
    const code = makeCode();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.prisma.remoteBindCode.create({
      data: {
        userId: user.userId,
        codeHash: hashCode(code),
        kind,
        roles: rolesOf(kind),
        serverUrl,
        expiresAt,
      },
    });
    return { code, expiresAt: expiresAt.toISOString(), serverUrl };
  }

  /**
   * 三方绑定推导 D2：手机（已绑平台）替刚配好的主机申请一次性设备绑定票据。
   * 码与站内「设备绑定」完全同一台机器（同一张 remote_bind_codes、同一套 XXXX-XXXX）：
   * kind=DESKTOP 即 roles=['host','client']，桌面确认后照常走
   * POST /api/v1/bind/claim → bind/resolve 兑换，兑换侧不改。
   * 该表没有元数据列（consumed_by 在兑换时才回填），来源只落审计日志，不改表结构。
   */
  async createHostClaimTicket(
    user: CurrentUser,
    input: {
      phoneHostId?: number;
      hostPeerId?: string;
      hostName?: string;
      siteUrl?: string;
    } = {},
  ) {
    const serverUrl =
      normalizeSiteUrl(input.siteUrl) || (await resolveSiteUrl(this.prisma));
    if (!serverUrl) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '无法确定平台访问地址，请稍后重试',
      );
    }
    const ticket = await this.mintCode(
      user,
      'DESKTOP',
      serverUrl,
      HOST_CLAIM_TICKET_TTL_SECONDS,
    );
    const detail =
      `phone=${input.phoneHostId || 0}` +
      ` peer=${input.hostPeerId || ''}` +
      ` name=${input.hostName || ''}`;
    await this.prisma.auditLog
      .create({
        data: {
          userId: user.userId,
          action: 'AWBOT_HOST_CLAIM_TICKET',
          detail: detail.slice(0, 500),
        },
      })
      .catch(() => undefined);
    return {
      bindCode: ticket.code,
      expiresAt: ticket.expiresAt,
      serverUrl: ticket.serverUrl,
    };
  }

  /** 平台内部消费：校验账号/角色/origin，一次性标记后签发平台会话。 */
  async resolve(input: RemoteBindResolveRequest) {
    return this.exchange(input);
  }

  /**
   * 两阶段兑换的确认步：调用方（awbot-remote）先完成本地设备预检再调用，
   * 校验失败不消费绑定码，确认成功后平台才标记一次性码并签发会话。
   */
  async confirm(input: RemoteBindResolveRequest) {
    return this.exchange(input);
  }

  private async exchange(input: RemoteBindResolveRequest) {
    const now = Date.now();
    const row = await this.prisma.remoteBindCode.findUnique({
      where: { codeHash: hashCode(input.code) },
    });
    if (!row) throw new RemoteBindError('BIND_CODE_NOT_FOUND', 404);
    if (row.consumedAt) throw new RemoteBindError('BIND_CODE_USED', 409);
    if (row.expiresAt.getTime() <= now)
      throw new RemoteBindError('BIND_CODE_EXPIRED', 410);
    const requestOrigin = normalizeSiteUrl(input.serverUrl);
    if (!requestOrigin || requestOrigin !== row.serverUrl) {
      throw new RemoteBindError('BIND_CODE_INVALID', 422);
    }
    const allowed = Array.isArray(row.roles)
      ? row.roles.filter(
          (item): item is 'host' | 'client' =>
            item === 'host' || item === 'client',
        )
      : [];
    if (input.devices.some((device) => !allowed.includes(device.role))) {
      throw new RemoteBindError('BIND_ROLE_DENIED', 403);
    }
    if (
      new Set(input.devices.map((device) => device.role)).size !==
      input.devices.length
    ) {
      throw new RemoteBindError('BIND_CODE_INVALID', 422);
    }
    if (
      new Set(input.devices.map((device) => device.deviceId)).size !==
      input.devices.length
    ) {
      throw new RemoteBindError('BIND_CODE_INVALID', 422);
    }
    const accountId = Number(row.userId);
    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
      throw new RemoteBindError('BINDING_DENIED', 403);
    }
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
    });
    if (!account || account.status !== 'ACTIVE') {
      throw new RemoteBindError('BINDING_DENIED', 403);
    }
    // 条件更新（consumedAt: null）是并发闸门：两个请求只有一个 count=1，另一个拿到 USED。
    const consumedAt = new Date();
    const consumed = await this.prisma.remoteBindCode.updateMany({
      where: { id: row.id, consumedAt: null },
      data: {
        consumedAt,
        consumedBy: input.devices.map((device) => ({
          deviceId: device.deviceId,
          role: device.role,
          name: device.name,
          platform: device.platform,
        })),
      },
    });
    if (consumed.count !== 1) throw new RemoteBindError('BIND_CODE_USED', 409);
    const role = account.role === 'PLATFORM_ADMIN' ? 'admin' : 'user';
    const platformToken = issueSsoSession(
      String(account.id),
      account.username,
      role,
      account.tokenVersion,
      REMEMBER_TTL_SECONDS,
    );
    const hostDevice = input.devices.find((device) => device.role === 'host');
    // 只有桌面绑定（host 角色）才顺带登记 Bot 主机；手机只注册 client，不产生 Bot 主机。
    const botName = `${hostDevice?.name?.trim() || 'AWBotDSH'} · ${
      hostDevice?.deviceId?.slice(0, 8) || 'device'
    }`;
    let bot;
    if (hostDevice) {
      try {
        bot = await this.botHost.issueBindingHost(
          String(account.id),
          botName,
          hostDevice.platform,
        );
      } catch (error) {
        // 登记失败不白烧一次性码：只释放本次占用，调用方可原码重试。
        await this.prisma.remoteBindCode
          .updateMany({
            where: { id: row.id, consumedAt },
            data: { consumedAt: null, consumedBy: Prisma.DbNull },
          })
          .catch(() => undefined);
        throw error;
      }
    }
    return {
      account: { userId: String(account.id), username: account.username },
      roles: allowed,
      platformToken,
      platformTokenExpiresAt: now + REMEMBER_TTL_SECONDS * 1000,
      ...(bot === undefined ? {} : { bot }),
    };
  }

  /** 账号下已绑定的 Remote 设备（来自 awbot-remote 内部接口）。 */
  async devices(user: CurrentUser): Promise<RemoteBindDeviceView[]> {
    const secret = remoteSecret();
    if (!secret) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'Remote 服务未配置内部密钥',
      );
    }
    const result = await httpRequest<{ items?: RemoteBindDeviceView[] }>(
      `${remoteBaseUrl()}/api/v1/internal/account/devices`,
      {
        headers: remoteHeaders(user),
        timeoutMs: 10000,
        operation: 'remote-bind.devices',
      },
    ).catch(() => null);
    if (!result?.ok || !Array.isArray(result.data?.items)) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'Remote 服务暂不可用',
      );
    }
    return result.data.items;
  }

  async revoke(user: CurrentUser, deviceId: string): Promise<void> {
    const secret = remoteSecret();
    if (!secret) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'Remote 服务未配置内部密钥',
      );
    }
    const result = await httpRequest(
      `${remoteBaseUrl()}/api/v1/internal/account/devices/${encodeURIComponent(deviceId)}`,
      {
        method: 'DELETE',
        headers: remoteHeaders(user),
        timeoutMs: 10000,
        readAs: 'empty',
        operation: 'remote-bind.revoke',
      },
    ).catch(() => null);
    if (!result?.ok) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '设备不存在或已解绑');
    }
  }
}

/** 内部密钥比较：空值直接拒绝，避免 timingSafeEqual 长度异常。 */
export function safeEqual(expected: string, given: string): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
