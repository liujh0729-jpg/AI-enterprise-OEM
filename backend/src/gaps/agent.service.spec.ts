import { CurrentUser } from '../auth/current-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationService } from '../notifications/notification.service';
import type { GapScopeService } from './gaps.scope';
import { stub } from '../../test/doubles';
import { AgentService } from './agent.service';

/**
 * 平台代理商：切换会话、许可撤销、开户建号。
 * 纯规则单测：数据库与通知只做 stub。
 */

const agentUser = new CurrentUser('10', 'agent01', 'user');

function basePrisma() {
  return {
    agentProfile: {
      findUnique: jest.fn(async () => ({
        id: 1,
        userId: '10',
        agentNo: 'AG00001',
        province: '广东省',
        city: '深圳市',
        serviceRegions: [],
        commissionPercent: -1,
        openBonusPoints: -1,
        status: 'ACTIVE',
        remark: '',
        createdAt: new Date(),
      })),
      count: jest.fn(async () => 0),
      create: jest.fn(),
      update: jest.fn(),
    },
    agentEnterpriseLink: {
      findUnique: jest.fn(),
      findMany: jest.fn(async () => []),
      create: jest.fn(),
      update: jest.fn(),
    },
    agentSwitchLog: {
      create: jest.fn(async () => ({ id: 1 })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUnique: jest.fn(async () => ({
        expiresAt: new Date(),
        startedAt: new Date(),
      })),
    },
    account: {
      findUnique: jest.fn(async () => ({
        username: 'boss',
        role: 'user',
        tokenVersion: 0,
        status: 'ACTIVE',
      })),
      findFirst: jest.fn(async () => null),
    },
    enterpriseProfile: {
      findFirst: jest.fn(async () => ({ name: '某公司' })),
      create: jest.fn(),
    },
    providerApplication: {
      findFirst: jest.fn(async () => ({ orgName: '某代理机构' })),
    },
  };
}

function setup(prismaOverrides: Record<string, unknown> = {}) {
  const prisma = { ...basePrisma(), ...prismaOverrides } as Record<
    string,
    unknown
  >;
  const scope = { platformAdmin: jest.fn(() => false), resolve: jest.fn() };
  const notifications = { notify: jest.fn() };
  const service = new AgentService(
    stub<PrismaService>(prisma),
    stub<GapScopeService>(scope),
    stub<NotificationService>(notifications),
  );
  return { service, prisma, scope, notifications };
}

// 本机测试环境无 JWT_SECRET 时 issueSsoSession 会抛错，这里给一个最小密钥
beforeAll(() => {
  process.env.JWT_SECRET ||= 'test-secret-for-agent-spec';
});

describe('AgentService', () => {
  it('切换：授权且许可开启时签发代理会话并登记审计', async () => {
    const prisma = basePrisma();
    prisma.agentEnterpriseLink.findUnique = jest.fn(async () => ({
      id: 3,
      agentUserId: '10',
      enterpriseUserId: '77',
      relation: 'REGISTERED',
      switchAllowed: true,
      status: 'ACTIVE',
      switchDisabledBy: '',
      switchDisabledAt: null,
      createdAt: new Date(),
    })) as never;
    const { service } = setup(prisma);
    const { token, result } = await service.switchTo(agentUser, {
      enterpriseUserId: '77',
    });
    expect(result.switched).toBe(true);
    expect(result.targetUserId).toBe('77');
    expect(token.split('.')).toHaveLength(3);
    expect(prisma.agentSwitchLog.create).toHaveBeenCalledTimes(1);
  });

  it('切换：管理员关闭许可时拒绝', async () => {
    const prisma = basePrisma();
    prisma.agentEnterpriseLink.findUnique = jest.fn(async () => ({
      id: 3,
      agentUserId: '10',
      enterpriseUserId: '77',
      switchAllowed: false,
      status: 'ACTIVE',
    })) as never;
    const { service } = setup(prisma);
    await expect(
      service.switchTo(agentUser, { enterpriseUserId: '77' }),
    ).rejects.toThrow('管理员已关闭代理商切换');
  });

  it('切换：无授权关系时拒绝', async () => {
    const prisma = basePrisma();
    prisma.agentEnterpriseLink.findUnique = jest.fn(async () => null) as never;
    const { service } = setup(prisma);
    await expect(
      service.switchTo(agentUser, { enterpriseUserId: '99' }),
    ).rejects.toThrow('未被授权切换该账号');
  });

  it('关闭许可：写关闭人并立即结束现存代理会话', async () => {
    const target = new CurrentUser('77', 'boss', 'user');
    const prisma = basePrisma();
    prisma.agentEnterpriseLink.findUnique = jest.fn(async () => ({
      id: 3,
      agentUserId: '10',
      enterpriseUserId: '77',
      relation: 'REGISTERED',
      switchAllowed: true,
      status: 'ACTIVE',
      switchDisabledBy: '',
      switchDisabledAt: null,
      createdAt: new Date(),
    })) as never;
    prisma.agentEnterpriseLink.update = jest.fn(async () => ({
      id: 3,
      agentUserId: '10',
      enterpriseUserId: '77',
      relation: 'REGISTERED',
      switchAllowed: false,
      status: 'ACTIVE',
      switchDisabledBy: '77',
      switchDisabledAt: new Date(),
      createdAt: new Date(),
    })) as never;
    prisma.account.findUnique = jest.fn(async () => ({
      username: 'boss',
    })) as never;
    prisma.enterpriseProfile.findFirst = jest.fn(async () => ({
      name: '某公司',
    })) as never;
    const { service } = setup(prisma);
    const view = await service.setSwitchPermission(target, {
      agentUserId: '10',
      allowed: false,
    });
    expect(view.switchAllowed).toBe(false);
    expect(prisma.agentSwitchLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ endReason: 'REVOKED' }),
      }),
    );
  });

  it('非代理商账号调用切换被拒绝', async () => {
    const prisma = basePrisma();
    prisma.agentProfile.findUnique = jest.fn(async () => null) as never;
    const { service } = setup(prisma);
    await expect(
      service.switchTo(agentUser, { enterpriseUserId: '77' }),
    ).rejects.toThrow('仅平台代理商可执行该操作');
  });
});
