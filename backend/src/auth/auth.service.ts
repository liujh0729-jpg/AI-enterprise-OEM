import { createHash } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { UserLookupService } from '../directory/user-lookup.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from './current-user';
import {
  isSsoSession,
  parseAccessToken,
  ssoSessionTokenVersion,
} from './token';
import type { AccountService } from '../account/account.service';

/**
 * 免登录的公开请求：健康检查、类目字典，以及飞书事件订阅 / Agent 助理回填 / 获客插件拉取回报。
 * 回调路径里带每条绑定独有的随机 token，校验在各业务服务内做；
 * 获客插件用的是页面签发的 5 分钟令牌，只够 pull/report，校验在插件桥内做。
 */
export const isPublicRequest = (method: string, path: string) =>
  (method === 'GET' &&
    (/^\/health(?:\/(ready|version))?\/?$/.test(path) ||
      path === '/enterprise/aiworkin/categories' ||
      // 企业微信 / 公众号 / 微信客服接入时要先 GET 校验签名
      /^\/enterprise\/agent\/assistant\/[a-f0-9]{32}$/.test(path) ||
      // 企微 SCRM 回调 URL 校验：路径里是每条企业接入独有的随机 callbackKey
      /^\/enterprise\/wecom-scrm\/callback\/[a-f0-9]{32}$/i.test(path))) ||
  (method === 'POST' &&
    (/^\/enterprise\/feishu\/events\/[a-f0-9]{32}$/.test(path) ||
      // 企微 SCRM 事件回调（安全模式验签在回调服务内做）
      /^\/enterprise\/wecom-scrm\/callback\/[a-f0-9]{32}$/i.test(path) ||
      // IM 连接（飞书 / 企微）回调：路径里是每条连接器独有的随机 token
      /^\/enterprise\/im\/events\/[a-z]+\/[a-z0-9]{8,64}$/i.test(path) ||
      // 获客浏览器插件：页面签发 5 分钟一次性令牌，插件只拿令牌拉任务/回报，不带会话
      /^\/enterprise\/acquisition\/plugin\/(pull|report)$/.test(path) ||
      /^\/enterprise\/agent\/assistant\/[a-f0-9]{32}$/.test(path)));

export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UserLookupService,
    /** 开源版本地账户：传入后对自签会话校验封禁与 token_version；不传保持原行为。 */
    private readonly accounts?: AccountService,
  ) {}
  async authenticate(
    method: string,
    path: string,
    token?: string,
    apiKey?: string,
  ) {
    if (path.startsWith('/api/v1/')) {
      if (!apiKey) {
        throw new BusinessException(
          ErrorCode.UNAUTHORIZED,
          '机器通道必须带 x-api-key 请求头，或以 Authorization: Bearer ek_... 传入同一把 Key',
        );
      }
      const keyHash = createHash('sha256').update(apiKey).digest('hex');
      const row = await this.prisma.apiKey.findFirst({
        where: { keyHash, status: 'ACTIVE' },
      });
      if (!row)
        throw new BusinessException(ErrorCode.UNAUTHORIZED, 'invalid api key');
      await this.users.requireActiveUser(row.userId);
      const threshold = new Date(Date.now() - 60_000);
      if (!row.lastUsedAt || row.lastUsedAt < threshold)
        await this.prisma.apiKey.updateMany({
          where: {
            id: row.id,
            OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: threshold } }],
          },
          data: { lastUsedAt: new Date() },
        });
      await this.prisma.auditLog.create({
        data: {
          userId: row.userId,
          action: 'API_CALL',
          detail: `#${row.id} ${method} ${path}`,
        },
      });
      return new CurrentUser(row.userId, row.userId, 'user');
    }
    if (isPublicRequest(method, path)) {
      try {
        return token ? parseAccessToken(token) : undefined;
      } catch {
        return undefined;
      }
    }
    const user = parseAccessToken(token);
    // 开源版只接受本系统自签的本地会话：遗留的平台/上游令牌不再直达（设计：删除 SSO 依赖）。
    if (!token || !isSsoSession(token) || !this.accounts) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '会话无效，请使用本站账户登录',
      );
    }
    await this.accounts.assertSessionValid(
      user.userId,
      ssoSessionTokenVersion(token),
    );
    if (user.impersonatedBy && user.switchJti) {
      await this.assertAgentSwitchValid(user);
    }
    const subId = user.subAccountId;
    if (typeof subId !== 'number' || subId <= 0) return user;
    // 子账号：每次请求回库取最新授权，停用/改权限/删除即时生效。
    const sub = await this.prisma.subAccount.findUnique({
      where: { id: subId },
    });
    if (
      !sub ||
      sub.status !== 'ACTIVE' ||
      sub.ownerUserId !== user.userId ||
      sub.accountId !== Number(user.actorUserId)
    ) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '子账号已被停用或删除，请重新登录',
      );
    }
    const scopes = Array.isArray(sub.scopesJson)
      ? (sub.scopesJson as unknown[]).filter(
          (item): item is string => typeof item === 'string',
        )
      : [];
    return new CurrentUser(
      user.userId,
      user.username,
      user.role,
      user.actorUserId,
      sub.id,
      scopes,
      sub.name,
      user.tokenVersion,
    );
  }

  /**
   * 代理商切换会话：每次请求回库核对审计行仍有效（未结束、未过期），且对应授权关系
   * 仍 ACTIVE、管理员未关闭切换许可。管理员一关开关，下一次请求即被拒绝，不必等令牌过期。
   */
  private async assertAgentSwitchValid(user: CurrentUser) {
    const log = await this.prisma.agentSwitchLog.findUnique({
      where: { tokenJti: user.switchJti },
      select: {
        agentUserId: true,
        targetUserId: true,
        endedAt: true,
        expiresAt: true,
      },
    });
    const invalid =
      !log ||
      log.endedAt !== null ||
      log.expiresAt.getTime() <= Date.now() ||
      log.agentUserId !== user.impersonatedBy ||
      log.targetUserId !== user.userId;
    if (invalid) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '代理商代理会话已结束，请重新切换',
      );
    }
    const link = await this.prisma.agentEnterpriseLink.findUnique({
      where: {
        agentUserId_enterpriseUserId: {
          agentUserId: log.agentUserId,
          enterpriseUserId: log.targetUserId,
        },
      },
      select: { switchAllowed: true, status: true },
    });
    if (!link || !link.switchAllowed || link.status !== 'ACTIVE') {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '管理员已关闭代理商切换，请联系管理员',
      );
    }
  }
}
