import { PrismaService } from '../prisma/prisma.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import {
  classify,
  classifyOutbound,
  isBotUserAgent,
  type GuardCategory,
} from './service-desk.guard-rules';
import {
  ServiceDeskGuardTicket,
  ipRangeOf,
  uaFingerprint,
} from './service-desk.guard-ticket';

/** 防中转开关与预算（账号级；纯AI客服员工只继承、不覆盖）。 */
export type GuardState = {
  enabled: boolean;
  level: 'STANDARD' | 'STRICT';
  dailyTurnLimit: number;
  visitorDailyTurnLimit: number;
  maxTurnPerConversation: number;
  blockOffTopic: boolean;
  /** 平台统一强制开启：租户侧开关只读 */
  forced: boolean;
  /** 防中转开启时的出站短答上限（tokens）；平台可按需调低，默认沿用客服口径 800 */
  shortAnswerTokens: number;
};

/** 平台强制位存在 systemSetting，与租户级开关分权：平台置强制时租户开关只读。 */
export const GUARD_PLATFORM_FORCE_KEY = 'service_desk.guard.force';

const CACHE_TTL_MS = 15_000;

const dayKey = (at = new Date()) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(
    at.getDate(),
  ).padStart(2, '0')}`;

/** 命中后的固定引导话术：不承诺、不报错，复用客服既有话术体系。 */
export const GUARD_BLOCK_TEXT =
  '这块我帮不上，您是想了解我们的服务吗？可以留下联系方式，我们尽快回复你。';

export type VisitorBinding = {
  siteId: number;
  origin: string;
  ua: string;
  ip: string;
};

export type GuardAccess = {
  /** 请求来源的证据（Origin / Sec-Fetch-* / Referer / UA / IP） */
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  secFetchMode?: string;
  userAgent?: string;
  ip?: string;
  /** STRICT 档要求的一次性票据 */
  ticket?: string;
};

/**
 * AI客服防中转：五道闸的服务侧实现。
 *
 * - 入口证据：Origin 必填且命中站点白名单（白名单为空不再放行），UA/抓取元数据一致性；
 * - 令牌绑定：访客令牌绑定 siteId + origin + UA 指纹 + IP 段，禁止客户端自带续用；
 * - 消耗封顶：站点/访客/会话/账号按日持久化原子累加，判定在调用模型之前；
 * - 域外硬拦：规则引擎（纯函数）入站拦截、出站兜底；
 * - 取证：命中只存类别与特征摘要，不保存访客原文。
 */
export class ServiceDeskGuard {
  readonly ticket: ServiceDeskGuardTicket;
  private readonly cache = new Map<string, { at: number; state: GuardState }>();
  private forcedCache: { at: number; value: boolean } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    ticket?: ServiceDeskGuardTicket,
  ) {
    this.ticket = ticket || new ServiceDeskGuardTicket();
  }

  /** 平台是否统一强制开启（systemSetting 单键，短缓存与账号状态同寿命）。 */
  async platformForced(): Promise<boolean> {
    if (this.forcedCache && Date.now() - this.forcedCache.at < CACHE_TTL_MS) {
      return this.forcedCache.value;
    }
    const row = await this.prisma.systemSetting
      .findUnique({ where: { key: GUARD_PLATFORM_FORCE_KEY } })
      .catch(() => null);
    const value = row?.value === '1';
    this.forcedCache = { at: Date.now(), value };
    return value;
  }

  /** 平台管理端保存强制位：置强制后租户侧开关只读。 */
  async setPlatformForced(forced: boolean): Promise<boolean> {
    await this.prisma.systemSetting.upsert({
      where: { key: GUARD_PLATFORM_FORCE_KEY },
      create: { key: GUARD_PLATFORM_FORCE_KEY, value: forced ? '1' : '0' },
      update: { value: forced ? '1' : '0' },
    });
    this.forcedCache = null;
    this.cache.clear();
    return forced;
  }

  /** 账号级防中转状态：15 秒缓存，保存设置后显式失效（照 AiGuardService 的缓存范式）。 */
  async state(ownerUserId: string): Promise<GuardState> {
    const cached = this.cache.get(ownerUserId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.state;
    const [row, forced] = await Promise.all([
      this.prisma.serviceDeskSetting.findUnique({
        where: { ownerUserId },
        select: {
          guardAntiProxy: true,
          guardLevel: true,
          guardDailyTurnLimit: true,
          guardVisitorDailyTurnLimit: true,
          guardMaxTurnPerConversation: true,
          guardBlockOffTopic: true,
        },
      }),
      this.platformForced(),
    ]);
    const state: GuardState = {
      // 平台强制位压过租户开关；没建过设置行的账号按默认值：开启、STANDARD、预算不限
      enabled: forced || (row ? row.guardAntiProxy : true),
      level: row?.guardLevel === 'STRICT' ? 'STRICT' : 'STANDARD',
      dailyTurnLimit: Math.max(0, row?.guardDailyTurnLimit || 0),
      visitorDailyTurnLimit: Math.max(0, row?.guardVisitorDailyTurnLimit || 0),
      maxTurnPerConversation: Math.max(
        0,
        row?.guardMaxTurnPerConversation || 0,
      ),
      blockOffTopic: row ? row.guardBlockOffTopic : true,
      forced,
      shortAnswerTokens: 800,
    };
    this.cache.set(ownerUserId, { at: Date.now(), state });
    return state;
  }

  invalidate(ownerUserId: string) {
    this.cache.delete(ownerUserId);
  }

  /** 令牌农场特征：同一 IP 段在 1 小时内的活跃令牌数（只告警不自动封）。 */
  private readonly tokenFarms = new Map<string, Map<string, number>>();

  noteToken(ipRange: string, tokenHash: string): number {
    const now = Date.now();
    const bucket = this.tokenFarms.get(ipRange) || new Map<string, number>();
    bucket.set(tokenHash, now);
    for (const [key, at] of bucket) {
      if (now - at > 3_600_000) bucket.delete(key);
    }
    this.tokenFarms.set(ipRange, bucket);
    return bucket.size;
  }

  /** 命中取证：只写类别与摘要，失败不影响主流程。 */
  async recordHit(input: {
    ownerUserId: string;
    siteId?: number;
    visitorId?: number;
    conversationId?: number;
    category: GuardCategory;
    detail?: string;
  }) {
    await this.prisma.serviceDeskGuardHit
      .create({
        data: {
          ownerUserId: input.ownerUserId,
          siteId: input.siteId || 0,
          visitorId: input.visitorId || 0,
          conversationId: input.conversationId || 0,
          category: input.category,
          detail: String(input.detail || '').slice(0, 500),
        },
      })
      .catch(() => undefined);
  }

  /**
   * 闸1 · 入口证据：防中转开启时，来源必须显式且命中白名单。
   * 白名单为空＝站点还没配域名：拒绝并在管理端提示，而不是「留空＝不限制」。
   */
  checkEntry(
    allowedOrigins: string[],
    access: GuardAccess,
  ): { ok: true } | { ok: false; category: GuardCategory; detail: string } {
    const origin = String(access.origin || '').trim();
    if (!origin)
      return { ok: false, category: 'NO_ORIGIN', detail: 'missing-origin' };
    const normalized = originOf(origin);
    const allowed = allowedOrigins.map(originOf).filter(Boolean);
    if (!allowed.length) {
      return { ok: false, category: 'BAD_ORIGIN', detail: 'whitelist-empty' };
    }
    if (!allowed.includes(normalized)) {
      return {
        ok: false,
        category: 'BAD_ORIGIN',
        detail: `origin-not-allowed:${normalized.slice(0, 120)}`,
      };
    }
    const ua = String(access.userAgent || '');
    if (isBotUserAgent(ua)) {
      return {
        ok: false,
        category: 'BOT_UA',
        detail: ua.slice(0, 60) || 'empty-ua',
      };
    }
    const fetchSite = String(access.secFetchSite || '').toLowerCase();
    if (
      fetchSite &&
      fetchSite !== 'cross-site' &&
      fetchSite !== 'same-site' &&
      fetchSite !== 'same-origin'
    ) {
      return {
        ok: false,
        category: 'BAD_FETCH_META',
        detail: `sec-fetch-site:${fetchSite}`,
      };
    }
    const fetchMode = String(access.secFetchMode || '').toLowerCase();
    if (
      fetchMode &&
      !['cors', 'navigate', 'same-origin', 'no-cors'].includes(fetchMode)
    ) {
      return {
        ok: false,
        category: 'BAD_FETCH_META',
        detail: `sec-fetch-mode:${fetchMode}`,
      };
    }
    return { ok: true };
  }

  /** 闸2 · STRICT 档强制一次性票据。 */
  checkTicket(
    state: GuardState,
    siteKey: string,
    access: GuardAccess,
  ): { ok: true } | { ok: false; category: GuardCategory; detail: string } {
    if (state.level !== 'STRICT') return { ok: true };
    const ticket = String(access.ticket || '');
    if (!ticket)
      return { ok: false, category: 'TICKET_MISSING', detail: 'strict' };
    const ipRange = ipRangeOf(access.ip || '');
    if (!this.ticket.verify(ticket, siteKey, ipRange)) {
      return {
        ok: false,
        category: 'TICKET_REPLAY',
        detail: 'invalid-or-used',
      };
    }
    return { ok: true };
  }

  /** 令牌绑定校验：来源 / UA 指纹 / IP 段任一不符即视为访客身份失效。 */
  bindingMatches(
    visitor: {
      siteId: number;
      boundOrigin: string;
      boundUaHash: string;
      boundIpRange: string;
      tokenExpiresAt: Date | null;
    },
    siteId: number,
    binding: VisitorBinding,
  ): boolean {
    if (visitor.siteId !== siteId) return false;
    if (
      visitor.tokenExpiresAt &&
      visitor.tokenExpiresAt.getTime() < Date.now()
    ) {
      return false;
    }
    // 老访客行没有绑定字段：不拦，等下一次 openSession 补齐绑定
    if (!visitor.boundOrigin && !visitor.boundUaHash && !visitor.boundIpRange) {
      return true;
    }
    if (
      visitor.boundOrigin &&
      visitor.boundOrigin !== originOf(binding.origin)
    ) {
      return false;
    }
    if (
      visitor.boundUaHash &&
      visitor.boundUaHash !== uaFingerprint(binding.ua)
    ) {
      return false;
    }
    if (
      visitor.boundIpRange &&
      visitor.boundIpRange !== ipRangeOf(binding.ip)
    ) {
      return false;
    }
    return true;
  }

  /**
   * 闸3 · 消耗封顶：调用模型之前预判。
   * 站点/访客/会话/账号四维按日计数，任一超限即拒绝（不调模型、不扣积分）。
   */
  async checkBudget(
    ownerUserId: string,
    state: GuardState,
    scope: { siteId: number; visitorId: number; conversationId: number },
  ): Promise<
    { ok: true } | { ok: false; category: GuardCategory; detail: string }
  > {
    const day = dayKey();
    // 账号维：把所有站点的当日轮次加起来，与服务台其它 AI 用量隔离
    const accountRow = await this.prisma.serviceDeskGuardUsage.aggregate({
      where: { ownerUserId, day },
      _sum: { aiTurns: true },
    });
    const accountTurns = accountRow._sum.aiTurns || 0;
    if (state.dailyTurnLimit > 0) {
      const siteRow = await this.prisma.serviceDeskGuardUsage.findUnique({
        where: {
          siteId_visitorId_conversationId_day: {
            siteId: scope.siteId,
            visitorId: 0,
            conversationId: 0,
            day,
          },
        },
      });
      if ((siteRow?.aiTurns || 0) >= state.dailyTurnLimit) {
        return {
          ok: false,
          category: 'LIMIT_SITE',
          detail: `site:${state.dailyTurnLimit}`,
        };
      }
    }
    if (state.visitorDailyTurnLimit > 0) {
      const visitorRow = await this.prisma.serviceDeskGuardUsage.findUnique({
        where: {
          siteId_visitorId_conversationId_day: {
            siteId: 0,
            visitorId: scope.visitorId,
            conversationId: 0,
            day,
          },
        },
      });
      if ((visitorRow?.aiTurns || 0) >= state.visitorDailyTurnLimit) {
        return {
          ok: false,
          category: 'LIMIT_VISITOR',
          detail: `visitor:${state.visitorDailyTurnLimit}`,
        };
      }
    }
    if (state.maxTurnPerConversation > 0) {
      const convRow = await this.prisma.serviceDeskGuardUsage.findUnique({
        where: {
          siteId_visitorId_conversationId_day: {
            siteId: 0,
            visitorId: 0,
            conversationId: scope.conversationId,
            day,
          },
        },
      });
      if ((convRow?.aiTurns || 0) >= state.maxTurnPerConversation) {
        return {
          ok: false,
          category: 'LIMIT_CONV',
          detail: `conv:${state.maxTurnPerConversation}`,
        };
      }
    }
    // 账号维硬上限：与站主其它 AI 用量隔离后，客服链路自己的日预算
    if (state.dailyTurnLimit > 0 && accountTurns >= state.dailyTurnLimit * 10) {
      return {
        ok: false,
        category: 'LIMIT_SITE',
        detail: `account:${accountTurns}`,
      };
    }
    return { ok: true };
  }

  /** 预算计数：按日原子累加（upsert + increment）。 */
  async consume(
    ownerUserId: string,
    scope: { siteId: number; visitorId: number; conversationId: number },
    delta: {
      aiTurns?: number;
      blockedHits?: number;
      tokensIn?: number;
      tokensOut?: number;
    },
  ) {
    const day = dayKey();
    const rows = [
      { siteId: scope.siteId, visitorId: 0, conversationId: 0 },
      { siteId: 0, visitorId: scope.visitorId, conversationId: 0 },
      { siteId: 0, visitorId: 0, conversationId: scope.conversationId },
    ];
    for (const row of rows) {
      await this.prisma.serviceDeskGuardUsage
        .upsert({
          where: {
            siteId_visitorId_conversationId_day: { ...row, day },
          },
          create: {
            ownerUserId,
            ...row,
            day,
            aiTurns: delta.aiTurns || 0,
            blockedHits: delta.blockedHits || 0,
            tokensIn: BigInt(delta.tokensIn || 0),
            tokensOut: BigInt(delta.tokensOut || 0),
          },
          update: {
            aiTurns: { increment: delta.aiTurns || 0 },
            blockedHits: { increment: delta.blockedHits || 0 },
            tokensIn: { increment: BigInt(delta.tokensIn || 0) },
            tokensOut: { increment: BigInt(delta.tokensOut || 0) },
          },
        })
        .catch(() => undefined);
    }
  }

  /** 闸4 · 入站域外拦截（规则引擎）。 */
  classifyInbound(textValue: string, maxLength?: number) {
    return classify(textValue, { maxLength });
  }

  /** 闸4 · 出站兜底。 */
  classifyOutbound(reply: string) {
    return classifyOutbound(reply);
  }

  /** 管理端：一键停用访客通道（关掉该账号全部站点的 enabled）。 */
  async disableVisitorChannel(ownerUserId: string) {
    const result = await this.prisma.serviceDeskSite.updateMany({
      where: { ownerUserId },
      data: { enabled: false },
    });
    return { disabled: result.count };
  }

  /** 拦截记录：最近 N 条，供设置页只读列表。 */
  async recentHits(ownerUserId: string, take = 50) {
    const rows = await this.prisma.serviceDeskGuardHit.findMany({
      where: { ownerUserId },
      orderBy: { id: 'desc' },
      take: Math.min(200, Math.max(1, take)),
    });
    return rows.map((row) => ({
      id: row.id,
      siteId: row.siteId,
      conversationId: row.conversationId,
      category: row.category,
      categoryLabel: GUARD_CATEGORY_LABELS[row.category] || row.category,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** 消耗统计：近 N 天的站点维与账号维合计。 */
  async usageStats(ownerUserId: string, days = 7) {
    const since = new Date(Date.now() - days * 86_400_000);
    const from = dayKey(since);
    const rows = await this.prisma.serviceDeskGuardUsage.findMany({
      where: { ownerUserId, day: { gte: from } },
    });
    const totals = { aiTurns: 0, blockedHits: 0, tokensIn: 0, tokensOut: 0 };
    for (const row of rows) {
      totals.aiTurns += row.aiTurns;
      totals.blockedHits += row.blockedHits;
      totals.tokensIn += Number(row.tokensIn);
      totals.tokensOut += Number(row.tokensOut);
    }
    return { days, ...totals };
  }
}

export const GUARD_CATEGORY_LABELS: Record<string, string> = {
  NO_ORIGIN: '缺来源',
  BAD_ORIGIN: '来源不在白名单',
  BAD_FETCH_META: '抓取元数据异常',
  BOT_UA: '脚本客户端',
  TICKET_MISSING: '缺浏览器票据',
  TICKET_REPLAY: '票据无效或重放',
  TOKEN_BINDING: '令牌绑定不符',
  LIMIT_SITE: '站点预算超限',
  LIMIT_VISITOR: '访客预算超限',
  LIMIT_CONV: '会话轮次超限',
  OFF_TOPIC: '域外请求',
  OUTBOUND_CODE: '输出含代码',
};

/** Origin 归一：只留 scheme://host[:port]，非法值返回空串。 */
export function originOf(value: string): string {
  try {
    return new URL(String(value || '')).origin.toLowerCase();
  } catch {
    return '';
  }
}

/** 防中转拒绝：统一 FORBIDDEN，并带上可操作入口。 */
export function guardError(category: GuardCategory): BusinessException {
  const label = GUARD_CATEGORY_LABELS[category] || category;
  if (category === 'BAD_ORIGIN' || category === 'NO_ORIGIN') {
    return new BusinessException(
      ErrorCode.FORBIDDEN,
      `当前站点未允许该来源访问（${label}）：请在「站点与接入」里填写允许嵌入的域名`,
    );
  }
  if (category === 'TOKEN_BINDING') {
    return new BusinessException(
      ErrorCode.UNAUTHORIZED,
      '访客身份已失效，请重新发起咨询',
    );
  }
  if (
    category === 'LIMIT_SITE' ||
    category === 'LIMIT_VISITOR' ||
    category === 'LIMIT_CONV'
  ) {
    return new BusinessException(
      ErrorCode.RATE_LIMITED,
      `今日 AI 接待次数已达上限（${label}）：可转人工继续咨询`,
    );
  }
  return new BusinessException(
    ErrorCode.FORBIDDEN,
    `请求被防中转保护拦截（${label}）`,
  );
}
