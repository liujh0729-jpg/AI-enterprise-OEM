import type { PrismaService } from '../prisma/prisma.service';
import type { PointsService } from '../points/points.service';
import type { PointsSettingsService } from '../points/points-settings.service';
import { AipddKeyService } from '../account/aipdd-key.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { pageOf, pageParam, text } from '../common/api';
import { aipddBaseUrl } from '../content/content-shared';
import {
  AP_OPERATION_LABELS,
  publicPathOfRow,
  AP_PLATFORM_LABELS,
  MEDIA_MATRIX,
  matrixOf,
  type ApLocator,
  type ApOperation,
  type ApPlatform,
} from './api-plaza.matrix';
import { computeApCost, toAmount } from './api-plaza.pricing';
import { readApPolicy } from './api-plaza.policy';
import type { ApiUsageService } from './usage.service';

/** api_catalog 行（Decimal 字段按 unknown 收口，统一走 toAmount）。 */
type CatalogRow = {
  id: number;
  upstreamId: number;
  provider: string;
  platform: string;
  operation: string;
  name: string;
  summary: string;
  docUrl: string;
  tags: unknown;
  locator: string;
  idField: string;
  listKey: string;
  upstreamPath: string;
  billingUnit: string;
  priceRmb: unknown;
  costAwcoin: unknown;
  costRmb: unknown;
  minimumRmb: unknown;
  freeCallsDaily: number;
  enabled: boolean;
  sort: number;
  remark: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

type AipddView = {
  baseUrl: string;
  configured: boolean;
  masked: string;
  source: 'db' | 'env' | 'none';
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => text(item)).filter(Boolean)
    : [];
}

/**
 * API 广场目录：用户侧目录/详情，管理侧定价与上下架。
 *
 * 「可售」的判定只有两个条件——目录已上架 + 上游凭据可用；
 * 单价由管理员自设，积分价一律按系统汇率换算，用户侧不可改。
 */
export class ApiCatalogService {
  private aipddKeys: AipddKeyService | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly settings: PointsSettingsService,
    private readonly usage: ApiUsageService,
  ) {
    this.aipddKeys = new AipddKeyService(prisma);
  }

  private async aipddView(): Promise<AipddView> {
    const view = await (this.aipddKeys as AipddKeyService).platformKeyView();
    return {
      baseUrl: aipddBaseUrl(),
      configured: Boolean(view.configured),
      masked: view.masked,
      source: view.source,
    };
  }

  /** 目录行 → 对外视图；成本与毛利如实输出（毛利可为负，不做粉饰）。 */
  private view(
    row: CatalogRow,
    rate: number,
    extras: {
      available: boolean;
      unavailableReason: string;
      upstreamName: string;
      myCalls?: { calls: number; pointsCost: number; rmbCost: number };
      myFreeToday?: number;
      withAdminFields?: boolean;
      usage7d?: { calls: number; pointsCost: number; rmbCost: number };
    },
  ) {
    const unitRmb = toAmount(row.priceRmb);
    const costRmb = toAmount(row.costRmb);
    const matrix = matrixOf(row.platform, row.operation);
    const base = {
      id: row.id,
      provider: row.provider,
      templateKey: matrix?.templateKey ?? `${row.platform}:${row.operation}`,
      method: matrix?.method ?? 'POST',
      platform: row.platform as ApPlatform,
      platformLabel:
        AP_PLATFORM_LABELS[row.platform as ApPlatform] || row.platform,
      operation: row.operation as ApOperation,
      operationLabel:
        AP_OPERATION_LABELS[row.operation as ApOperation] || row.operation,
      name: row.name || matrix?.name || `${row.platform}/${row.operation}`,
      summary: row.summary || matrix?.summary || '',
      docUrl: row.docUrl || matrix?.docUrl || '',
      tags: strings(row.tags).length ? strings(row.tags) : matrix?.tags || [],
      locator: (row.locator || matrix?.locator || 'id_or_url') as ApLocator,
      idField: row.idField || matrix?.idField || '',
      listKey: row.listKey || matrix?.listKey || '',
      path: publicPathOfRow({
        platform: row.platform,
        operation: row.operation,
        upstreamPath: row.upstreamPath || matrix?.upstreamPath || '',
      }),
      billingUnit: row.billingUnit,
      price: {
        billingUnit: row.billingUnit,
        unitRmb,
        unitPoints: computeApCost(row, rate, 1).points,
        minimumRmb: toAmount(row.minimumRmb),
        costAwcoin: toAmount(row.costAwcoin),
        costRmb,
        marginRmb: Number((unitRmb - costRmb).toFixed(6)),
        freeCallsDaily: row.freeCallsDaily,
      },
      params: matrix?.params || [],
      paging: (matrix?.params || []).includes('cursor'),
      upstreamName: extras.upstreamName,
      available: extras.available,
      unavailableReason: extras.unavailableReason,
      myUsage7d: extras.myCalls || { calls: 0, pointsCost: 0, rmbCost: 0 },
      myFreeToday: extras.myFreeToday || 0,
    };
    if (!extras.withAdminFields) return base;
    return {
      ...base,
      upstreamId: row.upstreamId,
      upstreamPath: row.upstreamPath,
      enabled: row.enabled,
      sort: row.sort,
      remark: row.remark,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      usage7d: extras.usage7d || { calls: 0, pointsCost: 0, rmbCost: 0 },
    };
  }

  /** 上游可用性：0＝AIPDD 平台 Key，>0＝管理员保存的渠道（须存在且启用）。 */
  private async availabilityMap(): Promise<{
    aipddReady: boolean;
    channels: Map<number, { name: string; enabled: boolean }>;
  }> {
    const [aipdd, rows] = await Promise.all([
      this.aipddView(),
      this.prisma.modelUpstream.findMany({
        select: { id: true, name: true, enabled: true },
      }),
    ]);
    return {
      aipddReady: aipdd.configured,
      channels: new Map(rows.map((row) => [row.id, row])),
    };
  }

  private availability(
    row: CatalogRow,
    map: {
      aipddReady: boolean;
      channels: Map<number, { name: string; enabled: boolean }>;
    },
  ): { available: boolean; unavailableReason: string; upstreamName: string } {
    if (!row.enabled) {
      return {
        available: false,
        unavailableReason: '该接口未上架',
        upstreamName: '',
      };
    }
    if (!row.upstreamId) {
      return {
        available: map.aipddReady,
        unavailableReason: map.aipddReady
          ? ''
          : '平台还没有配置 AIPDD API Key：请到「平台管理后台 → 系统设置 → AIPDD 平台 Key」填写后再调用',
        upstreamName: 'AIPDD',
      };
    }
    const channel = map.channels.get(row.upstreamId);
    if (!channel) {
      return {
        available: false,
        unavailableReason: '上游渠道已被删除，请联系管理员',
        upstreamName: '',
      };
    }
    if (!channel.enabled) {
      return {
        available: false,
        unavailableReason: `上游渠道「${channel.name}」已停用`,
        upstreamName: channel.name,
      };
    }
    return {
      available: true,
      unavailableReason: '',
      upstreamName: channel.name,
    };
  }

  // ---------- 用户侧 ----------

  async userCatalog(
    user: { userId: string },
    query: { platform: string; operation: string; keyword: string },
    options: { enabled: boolean },
  ) {
    const [rate, summary, map, mine, aipdd] = await Promise.all([
      this.settings.view().then((view) => view.rate),
      this.points.summary(user.userId),
      this.availabilityMap(),
      this.usage.myUsageByInterface(user.userId, 7),
      this.aipddView(),
    ]);
    const where: Record<string, unknown> = { enabled: true };
    if (query.platform && query.platform !== 'ALL')
      where.platform = query.platform;
    if (query.operation && query.operation !== 'ALL')
      where.operation = query.operation;
    if (query.keyword) {
      where.OR = [
        { name: { contains: query.keyword } },
        { summary: { contains: query.keyword } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.apiCatalog.findMany({
        where,
        orderBy: [{ sort: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.apiCatalog.count({ where }),
    ]);
    const list = [];
    for (const row of rows) {
      const freeToday =
        row.freeCallsDaily > 0
          ? await this.usage.freeUsedToday(user.userId, row.id)
          : 0;
      list.push(
        this.view(row, rate, {
          ...this.availability(row, map),
          myCalls: mine.get(row.id),
          myFreeToday: freeToday,
        }),
      );
    }
    const platforms = new Map<string, number>();
    const operations = new Map<string, number>();
    for (const row of list) {
      platforms.set(row.platform, (platforms.get(row.platform) || 0) + 1);
      operations.set(row.operation, (operations.get(row.operation) || 0) + 1);
    }
    return {
      rate,
      balance: summary.balance,
      list,
      total,
      platforms: Array.from(platforms, ([name, count]) => ({ name, count })),
      operations: Array.from(operations, ([name, count]) => ({ name, count })),
      aipdd,
      enabled: options.enabled,
    };
  }

  async detail(user: { userId: string }, id: number) {
    const row = await this.prisma.apiCatalog.findUnique({ where: { id } });
    if (!row) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '接口不存在，请刷新后重试',
      );
    }
    const [rate, map, mine] = await Promise.all([
      this.settings.view().then((view) => view.rate),
      this.availabilityMap(),
      this.usage.myUsageByInterface(user.userId, 3650),
    ]);
    const base = this.view(row, rate, {
      ...this.availability(row, map),
      // 详情对管理员也开放，未上架行不因「未上架」被判定为不可用以外的问题
      available: row.enabled ? this.availability(row, map).available : false,
      myCalls: mine.get(row.id),
    });
    return {
      ...base,
      notices: matrixOf(row.platform, row.operation)?.notices || [],
      myUsageTotal: mine.get(row.id) || { calls: 0, pointsCost: 0, rmbCost: 0 },
    };
  }

  // ---------- 管理侧 ----------

  async overview() {
    const [rate, total, enabled, aipdd, policy, summary7] = await Promise.all([
      this.settings.view().then((view) => view.rate),
      this.prisma.apiCatalog.count(),
      this.prisma.apiCatalog.count({ where: { enabled: true } }),
      this.aipddView(),
      readApPolicy(this.prisma),
      this.usage.adminSummary(7),
    ]);
    const userIds = await this.prisma.apiUsageLog.findMany({
      where: { createdAt: { gte: new Date(Date.now() - 6 * 86_400_000) } },
      select: { userId: true },
      distinct: ['userId'],
    });
    return {
      rate,
      catalogTotal: total,
      catalogEnabled: enabled,
      aipdd,
      policy,
      calls7d: summary7.calls,
      points7d: summary7.pointsCost,
      revenue7d: summary7.rmbCost,
      cost7d: summary7.costRmb,
      gross7d: summary7.grossRmb,
      pending7d: summary7.pendingCalls,
      activeUsers7d: userIds.length,
    };
  }

  async adminList(query: {
    page: number;
    pageSize: number;
    keyword: string;
    platform: string;
    operation: string;
    enabled: string;
  }) {
    const { page, pageSize, offset } = pageParam(query.page, query.pageSize);
    const where: Record<string, unknown> = {};
    if (query.platform && query.platform !== 'ALL')
      where.platform = query.platform;
    if (query.operation && query.operation !== 'ALL')
      where.operation = query.operation;
    if (query.enabled === 'ON') where.enabled = true;
    if (query.enabled === 'OFF') where.enabled = false;
    if (query.keyword) {
      where.OR = [
        { name: { contains: query.keyword } },
        { summary: { contains: query.keyword } },
        { upstreamPath: { contains: query.keyword } },
      ];
    }
    const [rows, total, rate, map, channels, aipdd] = await Promise.all([
      this.prisma.apiCatalog.findMany({
        where,
        orderBy: [{ sort: 'desc' }, { id: 'asc' }],
        skip: offset,
        take: pageSize,
      }),
      this.prisma.apiCatalog.count({ where }),
      this.settings.view().then((view) => view.rate),
      this.availabilityMap(),
      this.prisma.modelUpstream.findMany({
        select: { id: true, name: true, provider: true },
        orderBy: { id: 'asc' },
      }),
      this.aipddView(),
    ]);
    const usage7d = await this.usage.adminUsageByInterface(
      rows.map((row) => row.id),
      7,
    );
    const list = [];
    for (const row of rows) {
      list.push(
        this.view(row, rate, {
          ...this.availability(row, map),
          withAdminFields: true,
          usage7d: usage7d.get(row.id) || {
            calls: 0,
            pointsCost: 0,
            rmbCost: 0,
          },
        }),
      );
    }
    return {
      ...pageOf(list, total, page, pageSize),
      rate,
      upstreams: channels,
      aipdd,
    };
  }

  async save(userId: string, body: Record<string, unknown>) {
    const id = Number(body.id || 0);
    const templateKey = text(body.templateKey);
    // 模板确定 Schema：给了模板键就以模板为准，平台/操作/路径/定位等字段一律取模板值，不允许自由改写。
    const template = templateKey
      ? MEDIA_MATRIX.find((item) => item.templateKey === templateKey)
      : undefined;
    if (templateKey && !template) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '未知的接口模板');
    }
    const platform = template ? template.platform : text(body.platform);
    const operation = template ? template.operation : text(body.operation);
    if (!platform || !operation) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请选择平台与操作类型',
      );
    }
    if (!matrixOf(platform, operation) && !text(body.upstreamPath)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该组合不在内置接口矩阵里，请填写上游路径后再保存',
      );
    }
    if (
      !id &&
      (await this.prisma.apiCatalog.findFirst({
        where: { platform, operation },
        select: { id: true },
      }))
    ) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        '该接口已存在：每个接口只能添加一次，请直接修改它的价格',
      );
    }
    const priceRmb = Number(body.priceRmb ?? 0);
    if (!Number.isFinite(priceRmb) || priceRmb < 0) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '售价必须是非负数字');
    }
    const matrix = matrixOf(platform, operation);
    const data = {
      upstreamId: Math.max(0, Math.floor(Number(body.upstreamId || 0))),
      provider: text(body.provider) || matrix?.tags[0] || 'AIPDD',
      platform,
      operation,
      name: text(body.name) || matrix?.name || '',
      summary: text(body.summary) || matrix?.summary || '',
      docUrl: text(body.docUrl) || matrix?.docUrl || '',
      tags: strings(body.tags).length ? strings(body.tags) : matrix?.tags || [],
      locator: text(body.locator) || matrix?.locator || 'id_or_url',
      idField: text(body.idField) || matrix?.idField || '',
      listKey: text(body.listKey) || matrix?.listKey || '',
      upstreamPath: text(body.upstreamPath) || matrix?.upstreamPath || '',
      billingUnit: text(body.billingUnit) || 'call',
      priceRmb: Number(priceRmb.toFixed(6)),
      costAwcoin: Number(Math.max(0, Number(body.costAwcoin || 0)).toFixed(4)),
      costRmb: Number(Math.max(0, Number(body.costRmb || 0)).toFixed(6)),
      minimumRmb: Number(Math.max(0, Number(body.minimumRmb || 0)).toFixed(6)),
      freeCallsDaily: Math.max(0, Math.floor(Number(body.freeCallsDaily || 0))),
      enabled: body.enabled === true,
      sort: Math.floor(Number(body.sort || 0)),
      remark: text(body.remark),
    };
    if (platform === 'google' && !data.upstreamId) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'Google 搜索使用 SerpAPI 凭据：请在「上游渠道」里新建一个 SerpAPI 渠道（Base URL + Key）并选择它',
      );
    }
    if (data.upstreamId) {
      const channel = await this.prisma.modelUpstream.findUnique({
        where: { id: data.upstreamId },
      });
      if (!channel) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          '上游渠道不存在，请重新选择',
        );
      }
      if (platform === 'google' && !/serp/i.test(channel.provider)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          `Google 搜索需要 SerpAPI 渠道，当前选择的是「${channel.provider}」`,
        );
      }
    }
    const key = {
      provider: data.provider,
      platform: data.platform,
      operation: data.operation,
    };
    const row = id
      ? await this.prisma.apiCatalog
          .update({ where: { id }, data: { ...data, createdBy: undefined } })
          .catch(() => null)
      : await this.prisma.apiCatalog
          .upsert({
            where: { provider_platform_operation: key },
            create: { ...data, ...key, createdBy: String(userId) },
            update: data,
          })
          .catch(() => null);
    if (!row) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '接口保存失败，请检查平台与操作组合是否重复',
      );
    }
    const rate = await this.settings.view().then((view) => view.rate);
    const map = await this.availabilityMap();
    return this.view(row, rate, {
      ...this.availability(row, map),
      withAdminFields: true,
    });
  }

  /** 批量设价：一次把 12 行的售价/成本/免费额度铺平（按平台与操作范围收窄）。 */
  async batchPrice(body: {
    priceRmb?: number;
    costAwcoin?: number;
    costRmb?: number;
    freeCallsDaily?: number;
    platforms: string[];
    operations: string[];
    enabled?: boolean;
  }) {
    // 契约承诺「空＝全部已上架接口」，所以默认只作用在 enabled 行上：
    // 批量设价扫到未上架行会让管理员以为改了个没人看见的价格，实际改了全站目录。
    const where: Record<string, unknown> = { enabled: true };
    if (body.platforms.length) where.platform = { in: body.platforms };
    if (body.operations.length) where.operation = { in: body.operations };
    const data: Record<string, unknown> = {};
    if (body.priceRmb !== undefined)
      data.priceRmb = Number(body.priceRmb.toFixed(6));
    if (body.costAwcoin !== undefined)
      data.costAwcoin = Number(body.costAwcoin.toFixed(4));
    if (body.costRmb !== undefined)
      data.costRmb = Number(body.costRmb.toFixed(6));
    if (body.freeCallsDaily !== undefined)
      data.freeCallsDaily = Math.max(0, Math.floor(body.freeCallsDaily));
    if (body.enabled !== undefined) data.enabled = body.enabled;
    if (!Object.keys(data).length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '没有要修改的字段');
    }
    const result = await this.prisma.apiCatalog.updateMany({ where, data });
    return { updated: result.count };
  }

  async toggle(userId: string, id: number, enabled: boolean) {
    const row = await this.prisma.apiCatalog.findUnique({ where: { id } });
    if (!row) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '接口不存在，请刷新后重试',
      );
    }
    await this.prisma.apiCatalog.update({
      where: { id },
      data: { enabled, createdBy: row.createdBy || String(userId) },
    });
    return { id, enabled };
  }

  async remove(userId: string, id: number) {
    const row = await this.prisma.apiCatalog.findUnique({ where: { id } });
    if (!row) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        '接口不存在，请刷新后重试',
      );
    }
    const calls = await this.prisma.apiUsageLog.count({
      where: { catalogId: id },
    });
    if (calls) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        `该接口已有 ${calls} 条调用记录，请改为「下架」而不是删除，保留账目可追溯`,
      );
    }
    await this.prisma.apiCatalog.delete({ where: { id } });
    void userId;
    return { id };
  }

  /** 内置 12 接口补齐：已存在的行不动（价格由管理员维护），缺的按矩阵建行、默认不上架。 */
  async seed() {
    let created = 0;
    let skipped = 0;
    for (const item of MEDIA_MATRIX) {
      // Google 搜索用 SerpAPI 渠道，不能按平台 AIPDD Key 建行（upstreamId=0 会调错上游）。
      if (item.platform === 'google') {
        skipped += 1;
        continue;
      }
      const existing = await this.prisma.apiCatalog.findFirst({
        where: {
          provider: 'AIPDD',
          platform: item.platform,
          operation: item.operation,
        },
      });
      if (existing) {
        skipped += 1;
        continue;
      }
      await this.prisma.apiCatalog.create({
        data: {
          upstreamId: 0,
          provider: 'AIPDD',
          platform: item.platform,
          operation: item.operation,
          name: item.name,
          summary: item.summary,
          docUrl: item.docUrl,
          tags: item.tags,
          locator: item.locator,
          idField: item.idField,
          listKey: item.listKey,
          upstreamPath: item.upstreamPath,
          billingUnit: 'call',
          priceRmb: 0,
          costAwcoin: 0,
          costRmb: 0,
          minimumRmb: 0,
          freeCallsDaily: 0,
          enabled: false,
          sort: 0,
          remark: '',
          createdBy: 'seed',
        },
      });
      created += 1;
    }
    return { created, skipped };
  }

  /** 上游渠道视图：与模型广场共用 model_upstreams，只回掩码。 */
  async upstreams() {
    const [rows, aipdd] = await Promise.all([
      this.prisma.modelUpstream.findMany({ orderBy: { id: 'asc' } }),
      this.aipddView(),
    ]);
    const counts = await this.prisma.apiCatalog.groupBy({
      by: ['upstreamId'],
      _count: { _all: true },
    });
    const countOf = (id: number) =>
      counts.find((item) => item.upstreamId === id)?._count._all ?? 0;
    return {
      list: rows.map((row) => ({
        id: row.id,
        name: row.name,
        provider: row.provider,
        baseUrl: row.baseUrl,
        enabled: row.enabled,
        remark: row.remark,
        keyMasked: row.keyCipher
          ? `••••${String(row.keyCipher).slice(-4)}`
          : '',
        interfaceCount: countOf(row.id),
      })),
      aipdd,
    };
  }
}
