import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { CurrentUser } from '../auth/current-user';
import type { PrismaService } from '../prisma/prisma.service';
import type { GapScopeService } from './gaps.scope';
import type { NotificationService } from '../notifications/notification.service';
import { issueSsoSession } from '../auth/token';
import { asNum, asText, iso, jsonArray, Row } from './gaps.helpers';

/**
 * 平台代理商：
 * - 服务商备案 PLATFORM_AGENT 通过后由平台管理员开档案（AgentProfile）；
 * - 帮企业注册管理员（Account + EnterpriseProfile + 关联），invitedBy＝代理商；
 * - 切换进入企业管理员账号做初始化：签发带 impersonatedBy/switchJti 的会话，
 *   每次请求由 AuthService 回库校验，管理员关闭开关即失效；
 * - 一切操作归属目标管理员账号，同时留代理商审计。
 */

/** 代理会话默认时长：8 小时（工作日内完成初始化），可用 AGENT_SWITCH_TTL_SECONDS 调整。 */
const DEFAULT_SWITCH_TTL_SECONDS = 8 * 3600;

export class AgentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: GapScopeService,
    private readonly notifications: NotificationService,
  ) {}

  private switchTtl(): number {
    const value = Number(process.env.AGENT_SWITCH_TTL_SECONDS || '');
    return Number.isFinite(value) && value > 0
      ? value
      : DEFAULT_SWITCH_TTL_SECONDS;
  }

  private async profileView(
    row: {
      id: number;
      userId: string;
      agentNo: string;
      province: string;
      city: string;
      serviceRegions: unknown;
      commissionPercent: unknown;
      openBonusPoints: unknown;
      status: string;
      remark: string;
      createdAt: Date;
    },
    count?: number,
  ) {
    const account = await this.prisma.account.findUnique({
      where: { id: Number(row.userId) },
      select: { username: true },
    });
    const app = await this.prisma.providerApplication.findFirst({
      where: { userId: row.userId, providerType: 'PLATFORM_AGENT' },
      orderBy: { id: 'desc' },
      select: { orgName: true },
    });
    let enterpriseCount = count;
    if (enterpriseCount === undefined) {
      enterpriseCount = await this.prisma.agentEnterpriseLink.count({
        where: { agentUserId: row.userId, status: 'ACTIVE' },
      });
    }
    return {
      id: row.id,
      userId: row.userId,
      agentNo: row.agentNo,
      username: account?.username || row.userId,
      orgName: app?.orgName || '',
      province: row.province,
      city: row.city,
      serviceRegions: jsonArray(row.serviceRegions).map((item) => ({
        province: asText(item.province),
        city: asText(item.city),
      })),
      commissionPercent: asNum(row.commissionPercent, -1),
      openBonusPoints: asNum(row.openBonusPoints, -1),
      status: row.status,
      remark: row.remark,
      enterpriseCount,
      createdAt: iso(row.createdAt),
    };
  }

  /** 代理商名录（登录用户可见）：按省市 / 关键词筛选。 */
  async directory(user: CurrentUser, query: Row) {
    await this.scope.resolve(user);
    const province = asText(query.province).trim();
    const city = asText(query.city).trim();
    const keyword = asText(query.keyword).trim();
    const rows = await this.prisma.agentProfile.findMany({
      where: {
        status: 'ACTIVE',
        ...(province ? { province } : {}),
        ...(city ? { city } : {}),
      },
      orderBy: [{ province: 'asc' }, { city: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    const views = await Promise.all(rows.map((row) => this.profileView(row)));
    return keyword
      ? views.filter(
          (item) =>
            item.username.includes(keyword) ||
            item.agentNo.includes(keyword) ||
            item.orgName.includes(keyword),
        )
      : views;
  }

  private async requireAgent(user: CurrentUser) {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId: user.userId },
    });
    if (!profile || profile.status !== 'ACTIVE') {
      throw new BusinessException(
        ErrorCode.ROLE_MISMATCH,
        '仅平台代理商可执行该操作',
      );
    }
    return profile;
  }

  async myProfile(user: CurrentUser) {
    const profile = await this.prisma.agentProfile.findUnique({
      where: { userId: user.userId },
    });
    return profile ? this.profileView(profile) : null;
  }

  /** 代理商名下的企业（含切换许可状态）。 */
  async myEnterprises(user: CurrentUser) {
    await this.requireAgent(user);
    const links = await this.prisma.agentEnterpriseLink.findMany({
      where: { agentUserId: user.userId, status: 'ACTIVE' },
      orderBy: { id: 'desc' },
    });
    return Promise.all(links.map((link) => this.linkView(link)));
  }

  /** 企业管理员视角：对本账号有授权关系的代理商（用于开关切换许可）。 */
  async linksForMe(user: CurrentUser) {
    const links = await this.prisma.agentEnterpriseLink.findMany({
      where: { enterpriseUserId: user.userId, status: 'ACTIVE' },
      orderBy: { id: 'desc' },
    });
    return Promise.all(links.map((link) => this.linkView(link)));
  }

  private async linkView(link: {
    id: number;
    agentUserId: string;
    enterpriseUserId: string;
    relation: string;
    switchAllowed: boolean;
    status: string;
    switchDisabledBy: string;
    switchDisabledAt: Date | null;
    createdAt: Date;
  }) {
    const [account, enterprise] = await Promise.all([
      this.prisma.account.findUnique({
        where: { id: Number(link.enterpriseUserId) },
        select: { username: true },
      }),
      this.prisma.enterpriseProfile.findFirst({
        where: { userId: link.enterpriseUserId },
        orderBy: { id: 'desc' },
        select: { name: true },
      }),
    ]);
    return {
      id: link.id,
      agentUserId: link.agentUserId,
      enterpriseUserId: link.enterpriseUserId,
      enterpriseUsername: account?.username || link.enterpriseUserId,
      enterpriseName: enterprise?.name || '',
      relation: link.relation,
      switchAllowed: link.switchAllowed,
      status: link.status,
      switchDisabledBy: link.switchDisabledBy,
      switchDisabledAt: iso(link.switchDisabledAt),
      createdAt: iso(link.createdAt),
    };
  }

  /**
   * 帮企业注册管理员：建号（mustChangePassword=1）+ 企业档案（待认证）+ 关联（REGISTERED）。
   * invitedBy＝代理商 Account.id，即「代理商作为企业的邀请者」。
   */
  async provision(user: CurrentUser, body: Row) {
    await this.requireAgent(user);
    const username = asText(body.username).trim();
    const email = asText(body.email).trim().toLowerCase() || null;
    const phone = asText(body.phone).trim() || null;
    const password = asText(body.password);
    const enterpriseName = asText(body.enterpriseName).trim();
    const uscc = asText(body.uscc).trim();
    if (!username || !password || !enterpriseName || !uscc) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请填写用户名、初始密码、企业名称与统一社会信用代码',
      );
    }
    const clash = await this.prisma.account.findFirst({
      where: {
        OR: [
          { username },
          ...(email ? [{ email }] : []),
          ...(phone ? [{ phone }] : []),
        ],
      },
      select: { username: true },
    });
    if (clash) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        `账号 ${clash.username} 已被占用（用户名/邮箱/手机号可能重复）`,
      );
    }
    const agentAccount = await this.prisma.account.findUnique({
      where: { id: Number(user.userId) },
      select: { id: true },
    });
    const passwordHash = await bcrypt.hash(password, 10);
    const created = await this.prisma.$transaction(async (tx) => {
      const account = await tx.account.create({
        data: {
          username,
          email,
          phone,
          passwordHash,
          emailVerified: email ? 1 : 0,
          phoneVerified: phone ? 1 : 0,
          mustChangePassword: 1,
          industry: asText(body.industry).slice(0, 64),
          invitedBy: agentAccount?.id ?? null,
        },
      });
      await tx.enterpriseProfile.create({
        data: {
          userId: String(account.id),
          name: enterpriseName.slice(0, 200),
          uscc: uscc.slice(0, 32),
          subjectType: ['COMPANY', 'INDIVIDUAL', 'PERSONAL'].includes(
            asText(body.subjectType),
          )
            ? asText(body.subjectType)
            : 'COMPANY',
          province: asText(body.province).slice(0, 48),
          city: asText(body.city).slice(0, 48),
          // 代理商开通的企业先进入待认证，由平台或管理员补全材料
          status: 'PENDING',
        },
      });
      return tx.agentEnterpriseLink.create({
        data: {
          agentUserId: user.userId,
          enterpriseUserId: String(account.id),
          relation: 'REGISTERED',
          switchAllowed: true,
          createdBy: user.userId,
        },
      });
    });
    await this.notifications
      .notify(created.enterpriseUserId, {
        category: 'identity',
        title: '您的企业管理员账号已开通',
        body: `由代理商 ${user.username} 为您开通，请尽快登录并修改初始密码、完善企业资料。`,
        link: '/identity',
        entityType: 'agent_enterprise_link',
        entityId: String(created.id),
      })
      .catch(() => null);
    return this.linkView(created);
  }

  /**
   * 切换进入企业管理员账号：校验授权与许可，登记审计，签发代理会话。
   * 调用方（控制器 / 会话路由）负责把 token 写进 Cookie。
   */
  async switchTo(
    user: CurrentUser,
    body: Row,
  ): Promise<{
    token: string;
    result: {
      switched: boolean;
      targetUserId: string;
      targetUsername: string;
      expiresAt: string;
    };
  }> {
    await this.requireAgent(user);
    const targetUserId = asText(body.enterpriseUserId).trim();
    const link = await this.prisma.agentEnterpriseLink.findUnique({
      where: {
        agentUserId_enterpriseUserId: {
          agentUserId: user.userId,
          enterpriseUserId: targetUserId,
        },
      },
    });
    if (!link || link.status !== 'ACTIVE') {
      throw new BusinessException(ErrorCode.FORBIDDEN, '未被授权切换该账号');
    }
    if (!link.switchAllowed) {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '管理员已关闭代理商切换',
      );
    }
    const target = await this.prisma.account.findUnique({
      where: { id: Number(targetUserId) },
      select: { username: true, role: true, tokenVersion: true, status: true },
    });
    if (!target || target.status !== 'ACTIVE') {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '目标账号不存在或已停用',
      );
    }
    const ttl = this.switchTtl();
    const jti = randomUUID().replace(/-/g, '');
    const expiresAt = new Date(Date.now() + ttl * 1000);
    await this.prisma.agentSwitchLog.create({
      data: {
        agentUserId: user.userId,
        targetUserId,
        tokenJti: jti,
        expiresAt,
      },
    });
    const token = issueSsoSession(
      targetUserId,
      target.username,
      target.role,
      target.tokenVersion,
      ttl,
      { impersonatedBy: user.userId, switchJti: jti },
    );
    return {
      token,
      result: {
        switched: true,
        targetUserId,
        targetUsername: target.username,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  /** 离开代理会话：结束本会话所有未结束的审计行（按代理人 + 目标）。 */
  async leave(user: CurrentUser) {
    if (!user.impersonatedBy) return { left: false };
    await this.prisma.agentSwitchLog.updateMany({
      where: {
        agentUserId: user.impersonatedBy,
        targetUserId: user.userId,
        endedAt: null,
      },
      data: { endedAt: new Date(), endReason: 'LOGOUT' },
    });
    return { left: true };
  }

  /**
   * 管理员控制代理商对本账号的切换许可：
   * 目标管理员本人（或平台管理员）可关；关闭时立即结束现存代理会话。
   */
  async setSwitchPermission(user: CurrentUser, body: Row) {
    const agentUserId = asText(body.agentUserId).trim();
    const allowed = body.allowed === true;
    const link = await this.prisma.agentEnterpriseLink.findUnique({
      where: {
        agentUserId_enterpriseUserId: {
          agentUserId,
          enterpriseUserId: user.userId,
        },
      },
    });
    if (!link) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '不存在该代理商与账号的关联',
      );
    }
    if (
      link.enterpriseUserId !== user.userId &&
      !this.scope.platformAdmin(user)
    ) {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '只能管理本账号的代理商授权',
      );
    }
    const updated = await this.prisma.agentEnterpriseLink.update({
      where: { id: link.id },
      data: allowed
        ? { switchAllowed: true, switchDisabledBy: '', switchDisabledAt: null }
        : {
            switchAllowed: false,
            switchDisabledBy: user.userId,
            switchDisabledAt: new Date(),
          },
    });
    if (!allowed) {
      await this.prisma.agentSwitchLog.updateMany({
        where: { agentUserId, targetUserId: user.userId, endedAt: null },
        data: { endedAt: new Date(), endReason: 'REVOKED' },
      });
    }
    return this.linkView(updated);
  }

  /** 平台后台：代理商列表（省市 / 关键词筛选）。 */
  async adminList(user: CurrentUser, query: Row) {
    this.scope.requirePlatformAdmin(user);
    return this.directory(user, query);
  }

  /** 平台后台：新建 / 更新代理商档案（用户必须已有 PLATFORM_AGENT 通过备案）。 */
  async adminSave(user: CurrentUser, body: Row) {
    this.scope.requirePlatformAdmin(user);
    const userId = asText(body.userId).trim();
    const app = await this.prisma.providerApplication.findFirst({
      where: { userId, providerType: 'PLATFORM_AGENT', status: 'APPROVED' },
      select: { id: true },
    });
    if (!app) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该用户尚无已通过的「平台代理商」备案，不能设为代理商',
      );
    }
    const data = {
      province: asText(body.province).slice(0, 48),
      city: asText(body.city).slice(0, 48),
      serviceRegions: jsonArray(body.serviceRegions) as unknown as object,
      commissionPercent: asNum(body.commissionPercent, -1),
      openBonusPoints: asNum(body.openBonusPoints, -1),
      status: asText(body.status) === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
      remark: asText(body.remark).slice(0, 300),
      createdBy: user.userId,
    };
    const existing = await this.prisma.agentProfile.findUnique({
      where: { userId },
    });
    let row;
    if (existing) {
      row = await this.prisma.agentProfile.update({
        where: { id: existing.id },
        data: {
          province: data.province,
          city: data.city,
          serviceRegions: data.serviceRegions as never,
          commissionPercent: data.commissionPercent,
          openBonusPoints: data.openBonusPoints,
          status: data.status,
          remark: data.remark,
        },
      });
    } else {
      const seq = (await this.prisma.agentProfile.count()) + 1;
      row = await this.prisma.agentProfile.create({
        data: {
          userId,
          agentNo: `AG${String(seq).padStart(5, '0')}`,
          ...data,
          serviceRegions: data.serviceRegions as never,
        },
      });
    }
    return this.profileView(row);
  }

  /** 代理会话内读取本会话信息（前端横幅用）。 */
  async switchContext(user: CurrentUser) {
    if (!user.impersonatedBy || !user.switchJti) return null;
    const log = await this.prisma.agentSwitchLog.findUnique({
      where: { tokenJti: user.switchJti },
      select: { expiresAt: true, startedAt: true },
    });
    const agent = await this.prisma.account.findUnique({
      where: { id: Number(user.impersonatedBy) },
      select: { username: true },
    });
    return {
      agentUserId: user.impersonatedBy,
      agentUsername: agent?.username || user.impersonatedBy,
      targetUserId: user.userId,
      expiresAt: iso(log?.expiresAt),
      startedAt: iso(log?.startedAt),
    };
  }
}
