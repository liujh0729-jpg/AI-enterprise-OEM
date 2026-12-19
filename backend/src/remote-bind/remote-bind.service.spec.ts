import { createHash } from 'node:crypto';
import type { RemoteBindResolveRequest } from '@enterprise/contracts';
import type { CurrentUser } from '../auth/current-user';
import type { BotHostService } from '../bot-host/bot-host.service';
import type { PrismaService } from '../prisma/prisma.service';
import { RemoteBindService } from './remote-bind.service';

const codeHash = (code: string) =>
  createHash('sha256').update(code.toUpperCase()).digest('hex');

const prisma = {
  remoteBindCode: {
    create: jest.fn(),
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  account: {
    findUnique: jest.fn(),
  },
};
const botHost = {
  issueBindingHost: jest.fn(),
};
const service = new RemoteBindService(
  prisma as unknown as PrismaService,
  botHost as unknown as BotHostService,
);

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'code1',
    userId: '42',
    codeHash: codeHash('ABCD-EFGH'),
    kind: 'DESKTOP',
    roles: ['host', 'client'],
    serverUrl: 'https://aaa.com',
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    consumedBy: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function input(
  overrides: Partial<RemoteBindResolveRequest> = {},
): RemoteBindResolveRequest {
  return {
    v: 1,
    code: 'ABCD-EFGH',
    serverUrl: 'https://aaa.com',
    devices: [
      {
        deviceId: 'devhost01',
        name: 'PC',
        role: 'host',
        platform: 'win32',
        identityKey: 'a'.repeat(43),
        clientVersion: '1.0.0',
      },
    ],
    ...overrides,
  };
}

beforeAll(() => {
  process.env.JWT_SECRET ||= 'test-secret';
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.remoteBindCode.findUnique.mockResolvedValue(row());
  prisma.remoteBindCode.updateMany.mockResolvedValue({ count: 1 });
  prisma.account.findUnique.mockResolvedValue({
    id: 42,
    username: 'u',
    role: 'USER',
    status: 'ACTIVE',
    tokenVersion: 0,
  });
  botHost.issueBindingHost.mockResolvedValue({
    hostId: 7,
    token: 'bot_x',
    hostName: 'PC',
  });
});

describe('RemoteBindService.createCode', () => {
  it('uses the current browser origin without requiring site settings', async () => {
    prisma.remoteBindCode.create.mockResolvedValue({});
    const result = await service.createCode(
      { userId: '42' } as CurrentUser,
      'DESKTOP',
      'http://192.168.1.10:15890',
    );
    expect(result.serverUrl).toBe('http://192.168.1.10:15890');
    expect(prisma.remoteBindCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: '42',
        kind: 'DESKTOP',
        serverUrl: 'http://192.168.1.10:15890',
      }),
    });
  });
});

type Row = Record<string, unknown>;

/**
 * 内存绑定码表：让「手机签发票据 → 桌面既有 resolve 链路兑换」在同一次调用里真正走通，
 * 而不是靠 mock 回填一张长得像的码。
 */
function bindStore() {
  const rows: Row[] = [];
  const audits: Row[] = [];
  const prismaStub = {
    remoteBindCode: {
      create: ({ data }: { data: Row }) => {
        rows.push({ id: `c${rows.length + 1}`, consumedAt: null, ...data });
        return Promise.resolve(data);
      },
      findUnique: ({ where }: { where: Row }) =>
        Promise.resolve(
          rows.find((row) => row.codeHash === where.codeHash) ?? null,
        ),
      updateMany: ({ where, data }: { where: Row; data: Row }) => {
        const hits = rows.filter(
          (row) => row.id === where.id && row.consumedAt === null,
        );
        hits.forEach((row) => Object.assign(row, data));
        return Promise.resolve({ count: hits.length });
      },
    },
    auditLog: {
      create: ({ data }: { data: Row }) => {
        audits.push(data);
        return Promise.resolve(data);
      },
    },
    account: {
      findUnique: () =>
        Promise.resolve({
          id: 42,
          username: 'u',
          role: 'USER',
          status: 'ACTIVE',
          tokenVersion: 0,
        }),
    },
  };
  const issuingBotHost = {
    issueBindingHost: jest.fn().mockResolvedValue({
      hostId: 9,
      token: 'bot_x',
      hostName: 'PC',
    }),
  };
  const store = new RemoteBindService(
    prismaStub as unknown as PrismaService,
    issuingBotHost as unknown as BotHostService,
  );
  return { service: store, rows, audits, botHost: issuingBotHost };
}

describe('RemoteBindService.createHostClaimTicket', () => {
  it('手机代主机签的票据是 5 分钟一次性 DESKTOP 码，既有绑定链路认它', async () => {
    const minted = bindStore();
    const issuedAt = Date.now();
    const ticket = await minted.service.createHostClaimTicket(
      { userId: '42' } as CurrentUser,
      {
        phoneHostId: 9,
        hostPeerId: 'peer-abc',
        hostName: '客厅主机',
        siteUrl: 'https://aaa.com',
      },
    );
    const settledAt = Date.now();

    expect(ticket.bindCode).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // 5 分钟有效期从签发时刻起算，签发落在 [issuedAt, settledAt] 区间内，
    // 所以到期时间必须落在对应的 [issuedAt+5min, settledAt+5min] 区间。
    const expiresAtMs = new Date(ticket.expiresAt).getTime();
    expect(expiresAtMs).toBeGreaterThanOrEqual(issuedAt + 300_000);
    expect(expiresAtMs).toBeLessThanOrEqual(settledAt + 300_000);
    expect(minted.rows[0]).toMatchObject({
      userId: '42',
      kind: 'DESKTOP',
      roles: ['host', 'client'],
      serverUrl: 'https://aaa.com',
    });
    // 表里没有元数据列：来源走审计日志，兑换仍按 hash 命中。
    expect(minted.audits[0]).toMatchObject({
      userId: '42',
      action: 'AWBOT_HOST_CLAIM_TICKET',
    });
    expect(String(minted.audits[0].detail)).toContain('phone=9');
    expect(String(minted.audits[0].detail)).toContain('peer=peer-abc');
    expect(String(minted.rows[0].codeHash)).not.toContain(ticket.bindCode);

    const resolved = await minted.service.resolve(
      input({ code: ticket.bindCode }),
    );
    expect(resolved.roles).toEqual(['host', 'client']);
    expect(resolved.bot).toMatchObject({ hostId: 9 });
    expect(minted.botHost.issueBindingHost).toHaveBeenCalled();

    // 一次性：同一张票据兑第二台主机被拒。
    await expect(
      minted.service.resolve(input({ code: ticket.bindCode })),
    ).rejects.toMatchObject({ code: 'BIND_CODE_USED' });
  });

  it('票据兑换仍受站点地址约束', async () => {
    const minted = bindStore();
    const ticket = await minted.service.createHostClaimTicket(
      { userId: '42' } as CurrentUser,
      { siteUrl: 'https://aaa.com' },
    );
    await expect(
      minted.service.resolve(
        input({ code: ticket.bindCode, serverUrl: 'https://bbb.com' }),
      ),
    ).rejects.toMatchObject({ code: 'BIND_CODE_INVALID' });
  });
});

describe('RemoteBindService.resolve', () => {
  it('consumes a desktop code once and issues bot host credentials', async () => {
    const result = await service.resolve(input());
    expect(result.account).toEqual({ userId: '42', username: 'u' });
    expect(result.roles).toEqual(['host', 'client']);
    expect(result.platformToken).toEqual(expect.any(String));
    expect(result.bot).toEqual({ hostId: 7, token: 'bot_x', hostName: 'PC' });
    expect(botHost.issueBindingHost).toHaveBeenCalledWith(
      '42',
      expect.stringContaining('PC'),
      'win32',
    );
    expect(prisma.remoteBindCode.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'code1', consumedAt: null },
      }),
    );
  });

  it('does not create a bot host for a mobile (client-only) claim', async () => {
    prisma.remoteBindCode.findUnique.mockResolvedValue(
      row({ roles: ['client'], kind: 'MOBILE' }),
    );
    const result = await service.resolve(
      input({
        devices: [
          {
            deviceId: 'devclient1',
            name: 'Phone',
            role: 'client',
            platform: 'android',
            identityKey: 'b'.repeat(43),
            clientVersion: '1.0.0',
          },
        ],
      }),
    );
    expect(result.bot).toBeUndefined();
    expect(botHost.issueBindingHost).not.toHaveBeenCalled();
  });

  it('rejects a used code', async () => {
    prisma.remoteBindCode.findUnique.mockResolvedValue(
      row({ consumedAt: new Date() }),
    );
    await expect(service.resolve(input())).rejects.toMatchObject({
      code: 'BIND_CODE_USED',
    });
  });

  it('rejects an expired code', async () => {
    prisma.remoteBindCode.findUnique.mockResolvedValue(
      row({ expiresAt: new Date(Date.now() - 1_000) }),
    );
    await expect(service.resolve(input())).rejects.toMatchObject({
      code: 'BIND_CODE_EXPIRED',
    });
  });

  it('rejects a claim from another server origin', async () => {
    await expect(
      service.resolve(input({ serverUrl: 'https://bbb.com' })),
    ).rejects.toMatchObject({ code: 'BIND_CODE_INVALID' });
  });

  it('rejects a role the code does not allow', async () => {
    prisma.remoteBindCode.findUnique.mockResolvedValue(
      row({ roles: ['client'] }),
    );
    await expect(service.resolve(input())).rejects.toMatchObject({
      code: 'BIND_ROLE_DENIED',
    });
  });
});

describe('RemoteBindService.confirm', () => {
  it('confirms a valid claim and consumes the code', async () => {
    const result = await service.confirm(input());
    expect(result.platformToken).toEqual(expect.any(String));
    expect(prisma.remoteBindCode.updateMany).toHaveBeenCalledTimes(1);
  });

  it('does not consume the code when the target account is inactive', async () => {
    prisma.account.findUnique.mockResolvedValue({
      id: 42,
      username: 'u',
      role: 'USER',
      status: 'DISABLED',
      tokenVersion: 0,
    });
    await expect(service.confirm(input())).rejects.toMatchObject({
      code: 'BINDING_DENIED',
    });
    expect(prisma.remoteBindCode.updateMany).not.toHaveBeenCalled();
  });

  it('does not consume the code when a device role is not allowed', async () => {
    prisma.remoteBindCode.findUnique.mockResolvedValue(
      row({ roles: ['client'] }),
    );
    await expect(service.confirm(input())).rejects.toMatchObject({
      code: 'BIND_ROLE_DENIED',
    });
    expect(prisma.remoteBindCode.updateMany).not.toHaveBeenCalled();
  });

  it('does not leave the code consumed when issuing the bot host fails', async () => {
    prisma.remoteBindCode.updateMany.mockResolvedValue({ count: 1 });
    botHost.issueBindingHost.mockRejectedValueOnce(new Error('remote down'));
    await expect(service.confirm(input())).rejects.toThrow('remote down');
    const calls = prisma.remoteBindCode.updateMany.mock.calls;
    expect(calls).toHaveLength(2);
    const [consume, release] = calls.map(
      ([arg]: [{ where: Record<string, unknown>; data: Record<string, unknown> }]) => arg,
    );
    expect(consume.where).toEqual({ id: 'code1', consumedAt: null });
    // 释放只针对本次占用：按同一个 consumedAt 时间戳条件回滚，不会放掉别的请求刚消费的码。
    expect(release.where).toEqual({
      id: 'code1',
      consumedAt: consume.data.consumedAt,
    });
    expect(release.data).toMatchObject({ consumedAt: null });
    expect(release.data.consumedBy).toBeDefined();
  });
});

describe('RemoteBindService concurrency', () => {
  it('两个并发请求只有一次成功，另一次拿到 BIND_CODE_USED', async () => {
    const minted = bindStore();
    const ticket = await minted.service.createHostClaimTicket(
      { userId: '42' } as CurrentUser,
      { siteUrl: 'https://aaa.com' },
    );
    const results = await Promise.allSettled([
      minted.service.resolve(input({ code: ticket.bindCode })),
      minted.service.resolve(input({ code: ticket.bindCode })),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((item) => item.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'BIND_CODE_USED' },
    });
    expect(minted.botHost.issueBindingHost).toHaveBeenCalledTimes(1);
  });
});
