import {
  Prisma,
  type ServiceMarketOrder as ServiceMarketOrderRow,
  type ServiceMarketProduct as ServiceMarketProductRow,
} from '../../generated/prisma';
import { createHash, randomInt } from 'node:crypto';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { allocateNo } from '../common/document-number';
import { CurrentUser } from '../auth/current-user';
import { PrismaService } from '../prisma/prisma.service';
import { PointsService } from '../points/points.service';
import { PointsSettingsService } from '../points/points-settings.service';
import { MODULE_CATEGORIES } from '../aiworkin/category-catalog';

const DEFAULT_SETTINGS = {
  defaultCommissionRateBps: 0,
  withdrawFeeRateBps: 0,
  withdrawFeeFixedPoints: 0,
  withdrawMinPoints: 0,
  withdrawMaxPoints: 0,
  withdrawMinFeePoints: 0,
  withdrawMaxFeePoints: 0,
  autoConfirmDays: 7,
  acceptTimeoutHours: 24,
  refundWindowDays: 7,
  /** 是否开放积分商城入驻（关闭后不再接受新的入驻申请） */
  onboardingOpen: true,
  /** 核销码有效期（小时） */
  verifyCodeTtlHours: 24,
  /** 各商品类型的售后窗口（天） */
  refundWindowDaysByType: { SERVICE: 7, DIGITAL: 7, PHYSICAL: 7 },
  /** 各商品类型的自动确认/自动收货天数 */
  autoReceiveDaysByType: { SERVICE: 7, DIGITAL: 7, PHYSICAL: 10 },
  platformServiceDeskSiteId: '',
};

const SERVICE_AFTER_SALE_TYPES = [
  'ONLY_REFUND',
  'RETURN_REFUND',
  'EXCHANGE',
  'REFUND',
  'PARTIAL_REFUND',
  'DISPUTE',
];

type CategoryInfo = {
  name: string;
  parentName: string;
  parentKey: string;
  domain: string;
  label: string;
};

export const DIGITAL_MARKET_CATEGORY_ID = 'digital_goods';

const CATEGORY_INFO = new Map<string, CategoryInfo>();
for (const module of MODULE_CATEGORIES) {
  for (const leaf of module.children) {
    CATEGORY_INFO.set(leaf.id, {
      name: leaf.name,
      parentName: module.parentName,
      parentKey: module.parentKey,
      domain: module.domain,
      label: module.label,
    });
  }
}
CATEGORY_INFO.set('physical_goods', {
  name: '实物商品',
  parentName: '实物商城',
  parentKey: 'physical_mall',
  domain: 'PHYSICAL',
  label: '实物商城',
});
CATEGORY_INFO.set(DIGITAL_MARKET_CATEGORY_ID, {
  name: '数字资产',
  parentName: '数字商城',
  parentKey: 'digital_mall',
  domain: 'DIGITAL',
  label: '数字商城',
});

function num(value: Prisma.Decimal | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

function decimal(value: number): Prisma.Decimal {
  return new Prisma.Decimal(Number(value || 0).toFixed(4));
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function str(value: unknown, max = 200): string {
  if (typeof value === 'string') return value.trim().slice(0, max);
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).slice(0, max);
  }
  return '';
}

export class ServiceMarketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly pointSettings: PointsSettingsService,
  ) {}

  async settings() {
    const row = await this.prisma.serviceMarketSetting.findUnique({
      where: { key: 'defaults' },
    });
    const stored =
      row?.value && typeof row.value === 'object'
        ? (row.value as Record<string, unknown>)
        : {};
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (stored[key] !== undefined && stored[key] !== null)
        out[key] = stored[key];
    }
    return out as typeof DEFAULT_SETTINGS;
  }

  async saveSettings(_user: CurrentUser, body: Record<string, unknown>) {
    const current = await this.settings();
    const next = { ...current, ...body } as Record<string, unknown>;
    await this.prisma.serviceMarketSetting.upsert({
      where: { key: 'defaults' },
      create: { key: 'defaults', value: next as Prisma.InputJsonValue },
      update: { value: next as Prisma.InputJsonValue },
    });
    return this.settings();
  }

  private async categoryRows() {
    return this.prisma.serviceMarketCategorySetting.findMany({
      orderBy: [{ sortOrder: 'asc' }, { categoryId: 'asc' }],
    });
  }

  private categoryView(row: {
    categoryId: string;
    domain: string;
    enabled: boolean;
    commissionRateBps: number;
    depositPoints: Prisma.Decimal;
    sortOrder: number;
  }) {
    const info = CATEGORY_INFO.get(row.categoryId);
    return {
      categoryId: row.categoryId,
      domain: row.domain || info?.domain || '',
      name: info?.name || row.categoryId,
      parentName: info?.parentName || '',
      parentKey: info?.parentKey || '',
      enabled: row.enabled,
      commissionRateBps: row.commissionRateBps,
      depositPoints: num(row.depositPoints),
      sortOrder: row.sortOrder,
    };
  }

  async categories(_user: CurrentUser, query: { domain?: string }) {
    const rows = await this.categoryRows();
    const existing = new Map(rows.map((row) => [row.categoryId, row]));
    const out = [];
    for (const [categoryId, info] of CATEGORY_INFO) {
      if (query.domain && info.domain !== String(query.domain).toUpperCase())
        continue;
      const row = existing.get(categoryId);
      out.push(
        this.categoryView(
          row || {
            categoryId,
            domain: info.domain,
            enabled: true,
            commissionRateBps: 0,
            depositPoints: decimal(0),
            sortOrder: 0,
          },
        ),
      );
    }
    return out.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async adminCategories(_user: CurrentUser, query: { domain?: string }) {
    const rows = await this.categoryRows();
    const existing = new Map(rows.map((row) => [row.categoryId, row]));
    const out = [];
    for (const [categoryId, info] of CATEGORY_INFO) {
      if (query.domain && info.domain !== String(query.domain).toUpperCase())
        continue;
      const row = existing.get(categoryId);
      out.push(
        this.categoryView(
          row || {
            categoryId,
            domain: info.domain,
            enabled: true,
            commissionRateBps: 0,
            depositPoints: decimal(0),
            sortOrder: 0,
          },
        ),
      );
    }
    return out.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async saveCategory(_user: CurrentUser, body: Record<string, unknown>) {
    const categoryId = str(body.categoryId, 64);
    const info = CATEGORY_INFO.get(categoryId);
    if (!info) throw new BusinessException(ErrorCode.BAD_REQUEST, '未知类目');
    const row = await this.prisma.serviceMarketCategorySetting.upsert({
      where: { categoryId },
      create: {
        categoryId,
        domain: str(body.domain, 16) || info.domain,
        enabled: body.enabled !== false,
        commissionRateBps: Number(body.commissionRateBps || 0),
        depositPoints: decimal(Number(body.depositPoints || 0)),
        sortOrder: Number(body.sortOrder || 0),
      },
      update: {
        domain: str(body.domain, 16) || info.domain,
        enabled: body.enabled !== false,
        commissionRateBps: Number(body.commissionRateBps || 0),
        depositPoints: decimal(Number(body.depositPoints || 0)),
        sortOrder: Number(body.sortOrder || 0),
      },
    });
    return this.categoryView(row);
  }

  private categorySetting(categoryId: string) {
    return this.prisma.serviceMarketCategorySetting.findUnique({
      where: { categoryId },
    });
  }

  private async commissionRateBps(categoryId: string) {
    const setting = await this.categorySetting(categoryId);
    if (setting) return setting.commissionRateBps;
    const defaults = await this.settings();
    return defaults.defaultCommissionRateBps;
  }

  private storeView(row: {
    id: number;
    providerUserId: string;
    name: string;
    logo: string;
    intro: string;
    status: string;
    isOfficial?: boolean;
    appliedCategoryIds?: Prisma.JsonValue;
    shippingExcludedRegions?: Prisma.JsonValue;
    serviceDeskSiteId: string;
    serviceDeskAiAgentId: string;
    rating: Prisma.Decimal;
    salesCount: number;
    auditNote: string;
  }) {
    const applied = Array.isArray(row.appliedCategoryIds)
      ? row.appliedCategoryIds.map((item) => str(item, 64)).filter(Boolean)
      : [];
    const excluded = Array.isArray(row.shippingExcludedRegions)
      ? (row.shippingExcludedRegions as unknown[])
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === 'object',
          )
          .map((item) => ({
            province: str(item.province, 48),
            city: str(item.city, 48),
          }))
      : [];
    return {
      id: row.id,
      providerUserId: row.providerUserId,
      name: row.name,
      logo: row.logo,
      intro: row.intro,
      status: row.status,
      isOfficial: row.isOfficial === true,
      appliedCategoryIds: applied,
      shippingExcludedRegions: excluded,
      serviceDeskSiteId: row.serviceDeskSiteId,
      serviceDeskAiAgentId: row.serviceDeskAiAgentId,
      rating: num(row.rating),
      salesCount: row.salesCount,
      auditNote: row.auditNote,
    };
  }

  private specView(row: {
    id: number;
    name: string;
    pricePoints: Prisma.Decimal;
    guideMode: string;
    standardPoints: Prisma.Decimal | null;
    referencePoints: Prisma.Decimal | null;
    deliveryDays: number;
    licenseCount: number;
    assetId: string;
    folderId: number | null;
    licenseMeta: Prisma.JsonValue;
    enabled: boolean;
    sortOrder: number;
  }) {
    return {
      id: row.id,
      name: row.name,
      pricePoints: num(row.pricePoints),
      guideMode: row.guideMode,
      standardPoints:
        row.standardPoints === null ? null : num(row.standardPoints),
      referencePoints:
        row.referencePoints === null ? null : num(row.referencePoints),
      deliveryDays: row.deliveryDays,
      licenseCount: row.licenseCount,
      assetId: row.assetId,
      folderId: row.folderId,
      licenseMeta:
        row.licenseMeta && typeof row.licenseMeta === 'object'
          ? (row.licenseMeta as Record<string, unknown>)
          : {},
      enabled: row.enabled,
      sortOrder: row.sortOrder,
    };
  }

  private async productView(row: ServiceMarketProductRow) {
    const specs = await this.prisma.serviceMarketProductSpec.findMany({
      where: { productId: Number(row.id) },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const store = await this.prisma.serviceMarketStore.findUnique({
      where: { id: Number(row.storeId) },
      select: { name: true },
    });
    const info = CATEGORY_INFO.get(String(row.categoryId));
    const links = await this.prisma.serviceMarketProductCategory.findMany({
      where: { productId: Number(row.id) },
      select: { categoryId: true },
    });
    const enabled = specs.filter((item) => item.enabled);
    const minPoints = enabled.length
      ? Math.min(...enabled.map((item) => num(item.pricePoints)))
      : null;
    return {
      id: Number(row.id),
      productNo: String(row.productNo || ''),
      storeId: Number(row.storeId),
      providerUserId: String(row.providerUserId || ''),
      domain: String(row.domain || ''),
      categoryId: String(row.categoryId || ''),
      categoryName: info?.name || '',
      title: String(row.title || ''),
      subtitle: String(row.subtitle || ''),
      description: String(row.description || ''),
      tags: String(row.tags || ''),
      type: String(row.type || 'SERVICE'),
      digitalScope: String(row.digitalScope || ''),
      specMode: String(row.specMode || 'GENERIC'),
      priceGuideMode: String(row.priceGuideMode || 'NONE'),
      status: String(row.status || 'DRAFT'),
      deliveryMode: String(row.deliveryMode || ''),
      province: String(row.province || ''),
      city: String(row.city || ''),
      responseTime: String(row.responseTime || ''),
      salesCount: Number(row.salesCount || 0),
      auditNote: String(row.auditNote || ''),
      storeName: store?.name || '',
      minPoints,
      mallCategoryIds: links.map((item) => item.categoryId),
      specs: specs.map((item) => this.specView(item)),
      createdAt:
        row.createdAt instanceof Date ? row.createdAt.toISOString() : undefined,
    };
  }

  private async orderView(order: ServiceMarketOrderRow) {
    const items = await this.prisma.serviceMarketOrderItem.findMany({
      where: { orderId: Number(order.id) },
      orderBy: { id: 'asc' },
    });
    const deliveries = await this.prisma.serviceMarketDelivery.findMany({
      where: { orderItemId: { in: items.map((item) => item.id) } },
    });
    const accesses = await this.prisma.serviceMarketDigitalAccess.findMany({
      where: { orderItemId: { in: items.map((item) => item.id) } },
    });
    const store = await this.prisma.serviceMarketStore.findUnique({
      where: { id: Number(order.storeId) },
      select: { name: true },
    });
    const shipments = await this.prisma.serviceMarketShipment.findMany({
      where: { orderId: Number(order.id) },
      orderBy: { id: 'asc' },
    });
    const codes = await this.prisma.serviceMarketVerificationCode.findMany({
      where: { orderId: Number(order.id) },
    });
    const byItem = new Map(deliveries.map((row) => [row.orderItemId, row]));
    const accessByItem = new Map(accesses.map((row) => [row.orderItemId, row]));
    return {
      id: Number(order.id),
      orderNo: String(order.orderNo || ''),
      buyerUserId: String(order.buyerUserId || ''),
      buyerSubject: String(order.buyerSubject || 'PERSONAL'),
      enterpriseId:
        order.enterpriseId === null || order.enterpriseId === undefined
          ? null
          : Number(order.enterpriseId),
      storeId: Number(order.storeId),
      providerUserId: String(order.providerUserId || ''),
      storeName: store?.name || '',
      totalPoints: num(order.totalPoints),
      commissionPoints: num(order.commissionPoints),
      incomePoints: num(order.incomePoints),
      refundedPoints: num(order.refundedPoints),
      status: String(order.status || ''),
      remark: String(order.remark || ''),
      receiverName: String(order.receiverName || ''),
      receiverPhone: String(order.receiverPhone || ''),
      receiverProvince: String(order.receiverProvince || ''),
      receiverCity: String(order.receiverCity || ''),
      receiverDistrict: String(order.receiverDistrict || ''),
      receiverAddress: String(order.receiverAddress || ''),
      autoReceiveAt: iso(order.autoReceiveAt),
      shipments: shipments.map((row) => ({
        id: row.id,
        kind: row.kind,
        expressCompany: row.expressCompany,
        trackingNo: row.trackingNo,
        status: row.status,
        shippedAt: iso(row.shippedAt) || '',
        receivedAt: iso(row.receivedAt),
      })),
      verificationCode: codes.length
        ? {
            code: '',
            status: codes[0].status,
            expiresAt: iso(codes[0].expiresAt) || '',
            verifiedAt: iso(codes[0].verifiedAt),
          }
        : null,
      items: items.map((item) => {
        const delivery = byItem.get(item.id);
        const access = accessByItem.get(item.id);
        return {
          id: item.id,
          productId: item.productId,
          specId: item.specId,
          title: item.title,
          specName: item.specName,
          type: item.type,
          unitPoints: num(item.unitPoints),
          quantity: item.quantity,
          categoryId: item.categoryId,
          commissionRateBps: item.commissionRateBps,
          commissionPoints: num(item.commissionPoints),
          incomePoints: num(item.incomePoints),
          refundedPoints: num(item.refundedPoints),
          fulfillmentStatus: item.fulfillmentStatus,
          delivery: delivery
            ? {
                id: delivery.id,
                type: delivery.type,
                note: delivery.note,
                assetKey: delivery.assetKey,
                cardBatch: delivery.cardBatch,
                licenseFile: delivery.licenseFile,
                deliveredAt: iso(delivery.deliveredAt),
                confirmedAt: iso(delivery.confirmedAt),
              }
            : null,
          access: access
            ? {
                id: access.id,
                scopeType: access.scopeType,
                assetId: access.assetId,
                folderId: access.folderId,
                status: access.status,
              }
            : null,
        };
      }),
      createdAt:
        order.createdAt instanceof Date
          ? order.createdAt.toISOString()
          : undefined,
    };
  }

  /** 平台统一核销码：8 位数字，哈希查重。 */
  private async newVerifyCode(tx: Prisma.TransactionClient): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = String(randomInt(0, 100_000_000)).padStart(8, '0');
      const hit = await tx.serviceMarketVerificationCode.findUnique({
        where: { codeHash: createHash('sha256').update(code).digest('hex') },
        select: { id: true },
      });
      if (!hit) return code;
    }
    throw new BusinessException(
      ErrorCode.INTERNAL_ERROR,
      '核销码生成失败，请重试',
    );
  }

  /** 买家查看本人订单的核销码（明文只在本人这里出现）。 */
  async orderCode(user: CurrentUser, query: { id: number }) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(query.id), buyerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    const row = await this.prisma.serviceMarketVerificationCode.findFirst({
      where: { orderId: order.id },
    });
    if (!row)
      throw new BusinessException(ErrorCode.NOT_FOUND, '该订单无需核销');
    return {
      code: row.codeMasked,
      status: row.status,
      expiresAt: iso(row.expiresAt) || '',
      verifiedAt: iso(row.verifiedAt),
    };
  }

  /** 商家核销：一码一次，核销即交付。 */
  async verifyCode(user: CurrentUser, body: Record<string, unknown>) {
    const raw = str(body.code, 32).replace(/\s+/g, '');
    if (!raw)
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请输入核销码');
    const row = await this.prisma.serviceMarketVerificationCode.findUnique({
      where: { codeHash: createHash('sha256').update(raw).digest('hex') },
    });
    if (!row || row.providerUserId !== user.userId) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '核销码无效');
    }
    if (row.status === 'VERIFIED') {
      throw new BusinessException(ErrorCode.CONFLICT, '核销码已使用');
    }
    if (row.status !== 'WAITING' || row.expiresAt.getTime() <= Date.now()) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '核销码已过期或作废');
    }
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.serviceMarketVerificationCode.updateMany({
        where: { id: row.id, status: 'WAITING' },
        data: {
          status: 'VERIFIED',
          verifiedBy: user.userId,
          verifiedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new BusinessException(ErrorCode.CONFLICT, '核销码已使用');
      }
      await tx.serviceMarketOrderItem.update({
        where: { id: row.orderItemId },
        data: { fulfillmentStatus: 'DELIVERED' },
      });
      await tx.serviceMarketDelivery.upsert({
        where: { orderItemId: row.orderItemId },
        create: {
          orderItemId: row.orderItemId,
          type: 'VERIFY',
          note: '到店核销完成',
          deliveredAt: new Date(),
        },
        update: {
          type: 'VERIFY',
          note: '到店核销完成',
          deliveredAt: new Date(),
        },
      });
      const items = await tx.serviceMarketOrderItem.findMany({
        where: { orderId: row.orderId },
      });
      if (items.every((item) => item.fulfillmentStatus === 'DELIVERED')) {
        await tx.serviceMarketOrder.update({
          where: { id: row.orderId },
          data: { status: 'DELIVERED' },
        });
      }
    });
    const order = await this.prisma.serviceMarketOrder.findUnique({
      where: { id: row.orderId },
    });
    return this.orderView(order!);
  }

  /** 实物发货：填快递并开始自动收货倒计时。 */
  async ship(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (!['PAID', 'ACCEPTED'].includes(order.status)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前订单不能发货');
    }
    const cfg = await this.settings();
    const days =
      Number((cfg.autoReceiveDaysByType as Record<string, number>).PHYSICAL) ||
      10;
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.serviceMarketShipment.create({
        data: {
          orderId: order.id,
          providerUserId: user.userId,
          kind: 'DELIVER',
          expressCompany: str(body.expressCompany, 64),
          trackingNo: str(body.trackingNo, 64),
          note: str(body.note, 300),
          createdBy: user.userId,
        },
      });
      return tx.serviceMarketOrder.update({
        where: { id: order.id },
        data: {
          status: 'SHIPPED',
          autoReceiveAt: new Date(Date.now() + days * 86400000),
        },
      });
    });
    return this.orderView(row);
  }

  /** 买家确认收货。 */
  async orderReceive(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), buyerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (order.status !== 'SHIPPED') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '当前订单不能确认收货',
      );
    }
    return this.completeOrder(order.id);
  }

  private async completeOrder(orderId: number) {
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.serviceMarketShipment.updateMany({
        where: { orderId, status: 'SHIPPED' },
        data: { status: 'RECEIVED', receivedAt: new Date() },
      });
      await tx.serviceMarketOrderItem.updateMany({
        where: { orderId },
        data: { fulfillmentStatus: 'COMPLETED' },
      });
      return tx.serviceMarketOrder.update({
        where: { id: orderId },
        data: { status: 'COMPLETED' },
      });
    });
    return this.orderView(row);
  }

  /** 定时批处理：实物发货超过 N 天自动收货。 */
  async autoReceiveSweep(now = new Date()) {
    const shipped = await this.prisma.serviceMarketOrder.findMany({
      where: { status: 'SHIPPED', autoReceiveAt: { lte: now } },
      select: { id: true },
      take: 500,
    });
    for (const row of shipped) {
      await this.completeOrder(row.id);
    }
    // 数字 / 服务（核销或人工交付后待确认）：超过平台配置天数自动确认
    const cfg = await this.settings();
    const table = cfg.autoReceiveDaysByType as Record<string, number>;
    const delivered = await this.prisma.serviceMarketOrder.findMany({
      where: { status: 'DELIVERED' },
      select: { id: true, updatedAt: true },
      take: 200,
      orderBy: { id: 'asc' },
    });
    const itemRows = delivered.length
      ? await this.prisma.serviceMarketOrderItem.findMany({
          where: { orderId: { in: delivered.map((row) => row.id) } },
          select: { orderId: true, type: true },
        })
      : [];
    const typeOf = new Map<number, string>();
    for (const item of itemRows) {
      if (!typeOf.has(item.orderId)) typeOf.set(item.orderId, item.type);
    }
    let autoConfirmed = 0;
    for (const row of delivered) {
      const type = typeOf.get(row.id) || 'SERVICE';
      const days = Number(table?.[type]) || 0;
      if (days <= 0) continue;
      if (row.updatedAt.getTime() + days * 86400000 > now.getTime()) continue;
      await this.completeOrder(row.id);
      autoConfirmed += 1;
    }
    return { completed: shipped.length + autoConfirmed };
  }

  async addresses(user: CurrentUser) {
    const rows = await this.prisma.serviceMarketBuyerAddress.findMany({
      where: { userId: user.userId },
      orderBy: [{ isDefault: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.addressView(row));
  }

  private addressView(row: {
    id: number;
    receiverName: string;
    phone: string;
    province: string;
    city: string;
    district: string;
    detail: string;
    isDefault: boolean;
  }) {
    return {
      id: row.id,
      receiverName: row.receiverName,
      phone: row.phone,
      province: row.province,
      city: row.city,
      district: row.district,
      detail: row.detail,
      isDefault: row.isDefault,
    };
  }

  async addressSave(user: CurrentUser, body: Record<string, unknown>) {
    const id = Number(body.id) || 0;
    const data = {
      receiverName: str(body.receiverName, 64),
      phone: str(body.phone, 32),
      province: str(body.province, 48),
      city: str(body.city, 48),
      district: str(body.district, 48),
      detail: str(body.detail, 300),
      isDefault: body.isDefault === true,
    };
    if (!data.receiverName || !data.phone || !data.detail) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请填写收件人、电话与详细地址',
      );
    }
    const row = await this.prisma.$transaction(async (tx) => {
      if (data.isDefault) {
        await tx.serviceMarketBuyerAddress.updateMany({
          where: { userId: user.userId },
          data: { isDefault: false },
        });
      }
      if (id) {
        const hit = await tx.serviceMarketBuyerAddress.findFirst({
          where: { id, userId: user.userId },
        });
        if (!hit)
          throw new BusinessException(ErrorCode.NOT_FOUND, '地址不存在');
        return tx.serviceMarketBuyerAddress.update({ where: { id }, data });
      }
      const count = await tx.serviceMarketBuyerAddress.count({
        where: { userId: user.userId },
      });
      return tx.serviceMarketBuyerAddress.create({
        data: {
          userId: user.userId,
          ...data,
          isDefault: data.isDefault || count === 0,
        },
      });
    });
    return this.addressView(row);
  }

  async addressRemove(user: CurrentUser, body: Record<string, unknown>) {
    const id = Number(body.id);
    const hit = await this.prisma.serviceMarketBuyerAddress.findFirst({
      where: { id, userId: user.userId },
    });
    if (!hit) throw new BusinessException(ErrorCode.NOT_FOUND, '地址不存在');
    await this.prisma.serviceMarketBuyerAddress.delete({ where: { id } });
    return { removed: true };
  }

  async mallCategories() {
    const rows = await this.prisma.serviceMarketCategory.findMany({
      where: { enabled: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.mallCategoryView(row));
  }

  async adminMallCategories() {
    const rows = await this.prisma.serviceMarketCategory.findMany({
      orderBy: [{ parentId: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.mallCategoryView(row));
  }

  private mallCategoryView(row: {
    id: number;
    parentId: number;
    name: string;
    icon: string;
    sortOrder: number;
    enabled: boolean;
  }) {
    return {
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      icon: row.icon,
      sortOrder: row.sortOrder,
      enabled: row.enabled,
    };
  }

  async saveMallCategory(_user: CurrentUser, body: Record<string, unknown>) {
    const id = Number(body.id) || 0;
    const data = {
      parentId: Number(body.parentId) || 0,
      name: str(body.name, 64),
      icon: str(body.icon, 200),
      sortOrder: Number(body.sortOrder) || 0,
      enabled: body.enabled !== false,
    };
    if (!data.name)
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请填写分类名称');
    const row = id
      ? await this.prisma.serviceMarketCategory.update({ where: { id }, data })
      : await this.prisma.serviceMarketCategory.create({ data });
    return this.mallCategoryView(row);
  }

  async removeMallCategory(_user: CurrentUser, body: Record<string, unknown>) {
    const id = Number(body.id);
    const used = await this.prisma.serviceMarketProductCategory.count({
      where: { categoryId: id },
    });
    if (used > 0) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        `仍有 ${used} 个商品使用该分类`,
      );
    }
    await this.prisma.serviceMarketCategory.delete({ where: { id } });
    return { removed: true };
  }

  /** 平台官方店：唯一、免审核、免保证金、不抽佣。 */
  async adminOfficialStore(_user: CurrentUser, body: Record<string, unknown>) {
    const providerUserId = str(body.providerUserId, 64);
    if (!providerUserId) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请指定官方店归属账号',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.serviceMarketStore.updateMany({
        where: { isOfficial: true, providerUserId: { not: providerUserId } },
        data: { isOfficial: false },
      });
      const row = await tx.serviceMarketStore.upsert({
        where: { providerUserId },
        create: {
          providerUserId,
          name: str(body.name, 120) || '平台官方店',
          logo: str(body.logo, 500),
          intro: str(body.intro, 20000),
          isOfficial: true,
          status: 'ACTIVE',
        },
        update: {
          name: str(body.name, 120) || '平台官方店',
          logo: str(body.logo, 500),
          intro: str(body.intro, 20000),
          isOfficial: true,
          status: 'ACTIVE',
        },
      });
      return this.storeView(row);
    });
  }

  /** 买家提交退货回寄物流。 */
  async afterSaleReturnShip(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketAfterSale.findFirst({
      where: { id: Number(body.id), buyerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '售后单不存在');
    if (row.type !== 'RETURN_REFUND' || row.returnStatus !== 'WAITING') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前售后无需回寄');
    }
    const updated = await this.prisma.serviceMarketAfterSale.update({
      where: { id: row.id },
      data: {
        returnCompany: str(body.returnCompany, 64),
        returnTrackingNo: str(body.returnTrackingNo, 64),
        returnStatus: 'SHIPPED',
      },
    });
    return this.afterSaleView(updated);
  }

  /** 商家确认收到退货。 */
  async afterSaleReceive(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketAfterSale.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '售后单不存在');
    if (row.type !== 'RETURN_REFUND' || row.returnStatus !== 'SHIPPED') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '当前售后没有待验收的退货',
      );
    }
    const updated = await this.prisma.serviceMarketAfterSale.update({
      where: { id: row.id },
      data: { returnStatus: 'RECEIVED', returnReceivedAt: new Date() },
    });
    return this.afterSaleView(updated);
  }

  /** 商家换货补发。 */
  async afterSaleExchange(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketAfterSale.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '售后单不存在');
    if (row.type !== 'EXCHANGE' || row.status !== 'PROVIDER_AGREED') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '当前售后不能换货发货',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.serviceMarketShipment.create({
        data: {
          orderId: row.orderId,
          providerUserId: user.userId,
          kind: 'EXCHANGE',
          expressCompany: str(body.expressCompany, 64),
          trackingNo: str(body.trackingNo, 64),
          note: str(body.note, 300),
          createdBy: user.userId,
        },
      });
      await tx.serviceMarketAfterSale.update({
        where: { id: row.id },
        data: {
          status: 'RESOLVED',
          resolvedAt: new Date(),
          providerNote: str(body.note, 500),
        },
      });
    });
    const updated = await this.prisma.serviceMarketAfterSale.findUnique({
      where: { id: row.id },
    });
    return this.afterSaleView(updated!);
  }

  private async assertProvider(user: CurrentUser) {
    if (user.isAdmin()) return;
    const app = await this.prisma.providerApplication.findFirst({
      where: { userId: user.userId, status: 'APPROVED' },
      select: { id: true },
    });
    if (!app) {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '只有审核通过的服务商可以经营服务商城',
      );
    }
  }

  /** 服务商品必须由对应板块已备案的服务商发布；数字商品不受此限。 */
  private async assertProviderDomain(user: CurrentUser, domain: string) {
    if (user.isAdmin()) return;
    const apps = await this.prisma.providerApplication.findMany({
      where: { userId: user.userId, status: 'APPROVED' },
      select: { providerType: true },
    });
    if (!apps.length) {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '只有审核通过的服务商可以发布服务商品',
      );
    }
    const allowed: Record<string, string[]> = {
      MARKETING: ['MARKETING'],
      SUPPLY: ['SUPPLY_NETWORK'],
      TAX: ['TAX_FINANCE'],
      OVERSEAS: ['EXPORT_REFUND'],
      FLEX: ['FLEX_WORK'],
      LOGISTICS: ['LOGISTICS', 'MICRO'],
      SMART: ['SMART_SERVICE'],
      IP: ['IP_SERVICE'],
      LEGAL: ['LEGAL_SERVICE'],
      THINK_TANK: ['THINK_TANK_SERVICE'],
      ASSET: ['ASSET_TRADE'],
    };
    const types = allowed[domain] || [];
    if (!apps.some((app) => types.includes(app.providerType))) {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        '当前服务商未备案该板块类目，不能发布该板块服务商品',
      );
    }
  }

  private async storeOf(providerUserId: string) {
    return this.prisma.serviceMarketStore.findUnique({
      where: { providerUserId },
    });
  }

  async storeMine(user: CurrentUser) {
    const row = await this.storeOf(user.userId);
    return row ? this.storeView(row) : null;
  }

  async storeDetail(
    _user: CurrentUser,
    query: { id?: number; providerUserId?: string },
  ) {
    const row = query.id
      ? await this.prisma.serviceMarketStore.findUnique({
          where: { id: Number(query.id) },
        })
      : await this.storeOf(str(query.providerUserId, 64));
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '店铺不存在');
    return this.storeView(row);
  }

  /**
   * 提交入驻申请：所有商家（服务 / 数字 / 实物）都先入驻、经平台审核通过，
   * 缴纳完类目保证金（积分）后才成为「营业中」并可以发布商品。
   * 待审核/已驳回/已关闭的店铺可修改资料后重新提交。
   */
  async storeSave(user: CurrentUser, body: Record<string, unknown>) {
    const settings = await this.settings();
    if (!settings.onboardingOpen) {
      throw new BusinessException(ErrorCode.FORBIDDEN, '积分商城暂未开放入驻');
    }
    const categoryIds = Array.isArray(body.categoryIds)
      ? [
          ...new Set(
            body.categoryIds
              .map((item) => str(item, 64))
              .filter((item) => Boolean(item)),
          ),
        ]
      : [];
    for (const categoryId of categoryIds) {
      if (!CATEGORY_INFO.has(categoryId)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '未知经营类目');
      }
    }
    if (categoryIds.length) {
      const rows = await this.prisma.serviceMarketCategorySetting.findMany({
        where: { categoryId: { in: categoryIds } },
      });
      for (const row of rows) {
        if (!row.enabled) {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '类目未开放或已停用',
          );
        }
      }
    }
    const existing = await this.storeOf(user.userId);
    if (existing?.isOfficial) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '平台官方店由平台后台维护',
      );
    }
    const resubmit =
      !existing || ['PENDING', 'REJECTED', 'CLOSED'].includes(existing.status);
    if (resubmit && !categoryIds.length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请选择经营类目');
    }
    const excludedRegions = Array.isArray(body.shippingExcludedRegions)
      ? (body.shippingExcludedRegions as unknown[])
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === 'object',
          )
          .map((item) => ({
            province: str(item.province, 48),
            city: str(item.city, 48),
          }))
          .filter((item) => item.province)
          .slice(0, 200)
      : [];
    const data = {
      name: str(body.name, 120) || '我的服务商城',
      logo: str(body.logo, 500),
      intro: str(body.intro, 20000),
      serviceDeskSiteId: str(body.serviceDeskSiteId, 64),
      serviceDeskAiAgentId: str(body.serviceDeskAiAgentId, 64),
      ...(Array.isArray(body.shippingExcludedRegions)
        ? { shippingExcludedRegions: excludedRegions }
        : {}),
      ...(categoryIds.length ? { appliedCategoryIds: categoryIds } : {}),
      ...(resubmit ? { status: 'PENDING', auditNote: '' } : {}),
    };
    const row = existing
      ? await this.prisma.serviceMarketStore.update({
          where: { providerUserId: user.userId },
          data,
        })
      : await this.prisma.serviceMarketStore.create({
          data: { providerUserId: user.userId, ...data },
        });
    return this.storeView(row);
  }

  async storeClose(user: CurrentUser) {
    const store = await this.storeOf(user.userId);
    if (!store) throw new BusinessException(ErrorCode.NOT_FOUND, '店铺不存在');
    const pending = await this.prisma.serviceMarketOrder.count({
      where: {
        providerUserId: user.userId,
        status: {
          in: ['PAID', 'ACCEPTED', 'DELIVERING', 'DELIVERED', 'REFUNDING'],
        },
      },
    });
    if (pending > 0) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '还有未完成订单或售后，处理完才能退店',
      );
    }
    const deposits = await this.prisma.serviceMarketDeposit.findMany({
      where: { providerUserId: user.userId, status: 'ACTIVE' },
    });
    const refundPoints = Number(
      deposits
        .reduce(
          (sum, row) => sum + (num(row.paidPoints) - num(row.deductedPoints)),
          0,
        )
        .toFixed(4),
    );
    const row = await this.prisma.$transaction(async (tx) => {
      if (refundPoints > 0) {
        await this.points.refundTx(tx, user.userId, refundPoints, {
          scene: 'service_market_deposit_refund',
          refType: 'service_market_store',
          refId: String(store.id),
          remark: '退店退回类目保证金',
        });
      }
      for (const deposit of deposits) {
        await tx.serviceMarketDeposit.update({
          where: { id: deposit.id },
          data: {
            status: 'REFUNDED',
            refundedPoints: deposit.paidPoints,
            refundedAt: new Date(),
          },
        });
      }
      await tx.serviceMarketProduct.updateMany({
        where: { providerUserId: user.userId },
        data: { status: 'OFFLINE' },
      });
      return tx.serviceMarketStore.update({
        where: { id: store.id },
        data: { status: 'CLOSED' },
      });
    });
    return this.storeView(row);
  }

  async saveSettlementAccount(
    user: CurrentUser,
    body: Record<string, unknown>,
  ) {
    const row = await this.prisma.serviceMarketSettlementAccount.upsert({
      where: { providerUserId: user.userId },
      create: {
        providerUserId: user.userId,
        method: str(body.method, 16) || 'BANK',
        holder: str(body.holder, 120),
        accountNo: str(body.accountNo, 120),
        bankName: str(body.bankName, 120),
      },
      update: {
        method: str(body.method, 16) || 'BANK',
        holder: str(body.holder, 120),
        accountNo: str(body.accountNo, 120),
        bankName: str(body.bankName, 120),
      },
    });
    return {
      providerUserId: row.providerUserId,
      method: row.method,
      holder: row.holder,
      accountNo: row.accountNo,
      bankName: row.bankName,
      verified: row.verified,
    };
  }

  async bindAi(user: CurrentUser, body: Record<string, unknown>) {
    const store = await this.storeOf(user.userId);
    if (!store)
      throw new BusinessException(ErrorCode.NOT_FOUND, '请先创建店铺');
    const row = await this.prisma.serviceMarketStore.update({
      where: { id: store.id },
      data: {
        serviceDeskSiteId: str(body.serviceDeskSiteId, 64),
        serviceDeskAiAgentId: str(body.serviceDeskAiAgentId, 64),
      },
    });
    return this.storeView(row);
  }

  async productSave(user: CurrentUser, body: Record<string, unknown>) {
    const categoryId = str(body.categoryId, 64);
    const info = CATEGORY_INFO.get(categoryId);
    if (!info) throw new BusinessException(ErrorCode.BAD_REQUEST, '未知类目');
    const domain = str(body.domain, 16).toUpperCase();
    if (domain && domain !== info.domain) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '类目与业务板块不匹配',
      );
    }
    const requestedType = str(body.type, 16).toUpperCase();
    const type =
      requestedType === 'DIGITAL'
        ? 'DIGITAL'
        : requestedType === 'PHYSICAL'
          ? 'PHYSICAL'
          : 'SERVICE';
    const isDigital = type === 'DIGITAL';
    const isPhysical = type === 'PHYSICAL';
    if (isDigital && info.domain !== 'DIGITAL') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '数字商品必须归入数字商城类目',
      );
    }
    if (isPhysical && info.domain !== 'PHYSICAL') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '实物商品必须归入实物商城类目',
      );
    }
    if (
      !isDigital &&
      !isPhysical &&
      ['DIGITAL', 'PHYSICAL'].includes(info.domain)
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '服务商品不能归入商城零售类目',
      );
    }
    // 入驻是统一闸门：所有商家先入驻并通过审核
    const store = await this.storeOf(user.userId);
    if (!store) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '请先入驻积分商城');
    }
    if (!['APPROVED', 'ACTIVE'].includes(store.status)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '入驻审核通过后才能发布商品',
      );
    }
    if (!store.isOfficial && type === 'SERVICE') {
      await this.assertProvider(user);
      await this.assertProviderDomain(user, info.domain);
    }
    const digitalScope = isDigital ? str(body.digitalScope, 16) : '';
    if (isDigital && !['FILE', 'FOLDER'].includes(digitalScope)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '数字商品必须选择单文件或文件夹',
      );
    }
    const specMode =
      str(body.specMode, 16) === 'SPECIAL' ? 'SPECIAL' : 'GENERIC';
    const priceGuideMode =
      specMode === 'SPECIAL' ? str(body.priceGuideMode, 16) || 'NONE' : 'NONE';
    const specs = Array.isArray(body.specs) ? body.specs : [];
    if (!specs.length)
      throw new BusinessException(ErrorCode.BAD_REQUEST, '至少一个规格');
    const publish = body.publish === true;
    const deliveryMode = isDigital
      ? 'DIGITAL'
      : isPhysical
        ? 'EXPRESS'
        : ['VERIFY', 'MANUAL'].includes(
              str(body.deliveryMode, 16).toUpperCase(),
            )
          ? str(body.deliveryMode, 16).toUpperCase()
          : 'VERIFY';
    if (publish && store.status !== 'ACTIVE') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '店铺审核通过后才能上架',
      );
    }
    if (publish && !store.isOfficial)
      await this.assertDeposit(user.userId, categoryId);

    const normalized: Array<Record<string, unknown>> = [];
    for (const raw of specs) {
      const row = (raw || {}) as Record<string, unknown>;
      const name = str(row.name, 120);
      if (!name)
        throw new BusinessException(ErrorCode.BAD_REQUEST, '规格名不能为空');
      let pricePoints = Number(row.pricePoints || 0);
      let standardPoints: number | null = null;
      let referencePoints: number | null = null;
      if (priceGuideMode === 'FIXED') {
        const existing = row.id
          ? await this.prisma.serviceMarketProductSpec.findUnique({
              where: { id: Number(row.id) },
            })
          : null;
        standardPoints = existing?.standardPoints
          ? num(existing.standardPoints)
          : null;
        if (standardPoints && standardPoints > 0) {
          pricePoints = standardPoints;
        } else if (publish) {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '平台标准价尚未配置，请先保存草稿再由平台设置标准价',
          );
        } else {
          pricePoints = 0;
        }
      } else if (priceGuideMode === 'REFERENCE') {
        referencePoints = Number(row.referencePoints || 0) || pricePoints;
        if (pricePoints <= 0) pricePoints = referencePoints || 0;
      }
      if (pricePoints <= 0 && !(priceGuideMode === 'FIXED' && !publish)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '规格价格必须大于 0',
        );
      }
      const assetId = str(row.assetId, 128);
      const folderId = row.folderId ? Number(row.folderId) : null;
      if (type === 'DIGITAL') {
        if (digitalScope === 'FILE') {
          const asset = await this.prisma.digitalAssetEntry.findFirst({
            where: { userId: user.userId, aipddAssetId: Number(assetId) },
            select: { id: true },
          });
          if (!asset) {
            throw new BusinessException(
              ErrorCode.BAD_REQUEST,
              '单文件不属于当前服务商',
            );
          }
        } else {
          const folder = folderId
            ? await this.prisma.contentAssetFolder.findFirst({
                where: { id: folderId, ownerUserId: user.userId },
                select: { id: true },
              })
            : null;
          if (!folder) {
            throw new BusinessException(
              ErrorCode.BAD_REQUEST,
              '文件夹不属于当前服务商',
            );
          }
        }
      }
      normalized.push({
        name,
        pricePoints,
        standardPoints,
        referencePoints,
        deliveryDays: Number(row.deliveryDays || 0),
        licenseCount: Number(row.licenseCount || 0),
        assetId: digitalScope === 'FILE' ? assetId : '',
        folderId: digitalScope === 'FOLDER' ? folderId : null,
        licenseMeta:
          row.licenseMeta && typeof row.licenseMeta === 'object'
            ? row.licenseMeta
            : {},
        enabled: row.enabled !== false,
        sortOrder: Number(row.sortOrder || 0),
      });
    }

    const productId = body.id ? Number(body.id) : 0;
    if (productId) {
      const exists = await this.prisma.serviceMarketProduct.findFirst({
        where: { id: productId, providerUserId: user.userId },
      });
      if (!exists)
        throw new BusinessException(ErrorCode.NOT_FOUND, '商品不存在');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const product = productId
        ? await tx.serviceMarketProduct.update({
            where: { id: productId },
            data: {
              domain: info.domain,
              categoryId,
              title: str(body.title, 200),
              subtitle: str(body.subtitle, 200),
              description: str(body.description, 20000),
              tags: str(body.tags, 300),
              type,
              digitalScope,
              specMode,
              priceGuideMode,
              deliveryMode,
              province: str(body.province, 48),
              city: str(body.city, 48),
              responseTime: str(body.responseTime, 64),
              status: 'DRAFT',
            },
          })
        : await tx.serviceMarketProduct.create({
            data: {
              productNo: await allocateNo(tx, 'SV'),
              storeId: store.id,
              providerUserId: user.userId,
              domain: info.domain,
              categoryId,
              title: str(body.title, 200),
              subtitle: str(body.subtitle, 200),
              description: str(body.description, 20000),
              tags: str(body.tags, 300),
              type,
              digitalScope,
              specMode,
              priceGuideMode,
              deliveryMode,
              province: str(body.province, 48),
              city: str(body.city, 48),
              responseTime: str(body.responseTime, 64),
              status: 'DRAFT',
            },
          });
      await tx.serviceMarketProductSpec.deleteMany({
        where: { productId: product.id },
      });
      for (const item of normalized) {
        await tx.serviceMarketProductSpec.create({
          data: {
            productId: product.id,
            name: String(item.name),
            pricePoints: decimal(Number(item.pricePoints)),
            guideMode: priceGuideMode,
            standardPoints:
              item.standardPoints === null
                ? null
                : decimal(Number(item.standardPoints)),
            referencePoints:
              item.referencePoints === null
                ? null
                : decimal(Number(item.referencePoints)),
            deliveryDays: Number(item.deliveryDays),
            licenseCount: Number(item.licenseCount),
            assetId: str(item.assetId, 128),
            folderId: item.folderId ? Number(item.folderId) : null,
            licenseMeta: item.licenseMeta as Prisma.InputJsonValue,
            enabled: item.enabled !== false,
            sortOrder: Number(item.sortOrder),
          },
        });
      }
      const mallIds = Array.isArray(body.mallCategoryIds)
        ? [
            ...new Set(
              body.mallCategoryIds
                .map((item) => Number(item))
                .filter((item) => Number.isFinite(item) && item > 0),
            ),
          ]
        : [];
      if (Array.isArray(body.mallCategoryIds)) {
        await tx.serviceMarketProductCategory.deleteMany({
          where: { productId: product.id },
        });
        for (const categoryId of mallIds) {
          await tx.serviceMarketProductCategory.create({
            data: { productId: product.id, categoryId },
          });
        }
      }
      if (publish) {
        return tx.serviceMarketProduct.update({
          where: { id: product.id },
          data: { status: 'ONLINE' },
        });
      }
      return product;
    });
    return this.productView(row);
  }

  async productStatus(user: CurrentUser, body: Record<string, unknown>) {
    const id = Number(body.id);
    const row = await this.prisma.serviceMarketProduct.findFirst({
      where: { id, providerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '商品不存在');
    const status = str(body.status, 16);
    if (status === 'ONLINE') {
      const store = await this.storeOf(user.userId);
      if (!store || store.status !== 'ACTIVE') {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '店铺审核通过后才能上架',
        );
      }
      await this.assertDeposit(user.userId, row.categoryId);
      const specs = await this.prisma.serviceMarketProductSpec.findMany({
        where: { productId: row.id, enabled: true },
      });
      if (!specs.length || specs.some((spec) => num(spec.pricePoints) <= 0)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '商品规格价格未配置完成，不能上架',
        );
      }
    }
    const updated = await this.prisma.serviceMarketProduct.update({
      where: { id },
      data: { status },
    });
    return this.productView(updated);
  }

  async providerProducts(
    user: CurrentUser,
    query: {
      status?: string;
      page?: number;
      pageSize?: number;
      domain?: string;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketProductWhereInput = {
      providerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.domain ? { domain: String(query.domain).toUpperCase() } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketProduct.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketProduct.count({ where }),
    ]);
    return {
      list: await Promise.all(rows.map((row) => this.productView(row))),
      total,
      page,
      pageSize,
    };
  }

  async providerProductDetail(user: CurrentUser, query: { id: number }) {
    const row = await this.prisma.serviceMarketProduct.findFirst({
      where: { id: Number(query.id), providerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '商品不存在');
    return this.productView(row);
  }

  async products(
    _user: CurrentUser,
    query: {
      domain?: string;
      categoryId?: string;
      mallCategoryId?: number | string;
      type?: string;
      keyword?: string;
      minPoints?: number | string;
      maxPoints?: number | string;
      sort?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const mallCategoryId = Number(query.mallCategoryId) || 0;
    const minPoints =
      query.minPoints === undefined ? null : Number(query.minPoints);
    const maxPoints =
      query.maxPoints === undefined ? null : Number(query.maxPoints);
    const where: Prisma.ServiceMarketProductWhereInput = {
      status: 'ONLINE',
      ...(query.domain ? { domain: String(query.domain).toUpperCase() } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.type ? { type: String(query.type).toUpperCase() } : {}),
      ...(query.keyword ? { title: { contains: String(query.keyword) } } : {}),
      ...(mallCategoryId
        ? { productCategories: { some: { categoryId: mallCategoryId } } }
        : {}),
      ...(minPoints !== null || maxPoints !== null
        ? {
            specs: {
              some: {
                enabled: true,
                ...(minPoints !== null
                  ? { pricePoints: { gte: minPoints } }
                  : {}),
                ...(maxPoints !== null
                  ? { pricePoints: { lte: maxPoints } }
                  : {}),
              },
            },
          }
        : {}),
    };
    const sort = String(query.sort || 'sales');
    const orderBy: Prisma.ServiceMarketProductOrderByWithRelationInput[] =
      sort === 'newest'
        ? [{ id: 'desc' }]
        : [{ salesCount: 'desc' }, { id: 'desc' }];
    const priceSort = sort === 'price_asc' || sort === 'price_desc';
    const [fetched, total] = await Promise.all([
      priceSort
        ? this.prisma.serviceMarketProduct.findMany({
            where,
            orderBy,
            take: 500,
          })
        : this.prisma.serviceMarketProduct.findMany({
            where,
            orderBy,
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
      this.prisma.serviceMarketProduct.count({ where }),
    ]);
    const rows = fetched;
    if (sort === 'price_asc' || sort === 'price_desc') {
      const views = await Promise.all(
        fetched.map((row) => this.productView(row)),
      );
      views.sort((a, b) =>
        sort === 'price_asc'
          ? (a.minPoints ?? 0) - (b.minPoints ?? 0)
          : (b.minPoints ?? 0) - (a.minPoints ?? 0),
      );
      const sliced = views.slice((page - 1) * pageSize, page * pageSize);
      return { list: sliced, total, page, pageSize };
    }
    return {
      list: await Promise.all(rows.map((row) => this.productView(row))),
      total,
      page,
      pageSize,
    };
  }

  async productDetail(user: CurrentUser, query: { id: number }) {
    const row = await this.prisma.serviceMarketProduct.findUnique({
      where: { id: Number(query.id) },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '商品不存在');
    if (
      row.status !== 'ONLINE' &&
      row.providerUserId !== user.userId &&
      !user.isAdmin()
    ) {
      throw new BusinessException(ErrorCode.NOT_FOUND, '商品不存在');
    }
    return this.productView(row);
  }

  private async assertDeposit(providerUserId: string, categoryId: string) {
    const setting = await this.categorySetting(categoryId);
    const required = num(setting?.depositPoints);
    if (!required) return;
    const deposit = await this.prisma.serviceMarketDeposit.findUnique({
      where: { providerUserId_categoryId: { providerUserId, categoryId } },
    });
    const paid = num(deposit?.paidPoints) - num(deposit?.deductedPoints);
    if (!deposit || deposit.status !== 'ACTIVE' || paid < required) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `请先缴纳类目保证金 ${required} 积分`,
      );
    }
  }

  private async buyerSubject(userId: string) {
    const enterprise = await this.prisma.enterpriseProfile.findFirst({
      where: { userId, status: 'APPROVED' },
      select: { id: true, subjectType: true },
    });
    if (!enterprise) return { subject: 'PERSONAL', enterpriseId: null };
    const subject =
      enterprise.subjectType === 'COMPANY' ||
      enterprise.subjectType === 'INDIVIDUAL'
        ? enterprise.subjectType
        : 'PERSONAL';
    return { subject, enterpriseId: enterprise.id };
  }

  async orderCreate(user: CurrentUser, body: Record<string, unknown>) {
    const productId = Number(body.productId);
    const specId = Number(body.specId);
    const quantity = Math.max(1, Number(body.quantity || 1));
    const product = await this.prisma.serviceMarketProduct.findUnique({
      where: { id: productId },
    });
    if (!product || product.status !== 'ONLINE') {
      throw new BusinessException(ErrorCode.NOT_FOUND, '商品未上架');
    }
    const spec = await this.prisma.serviceMarketProductSpec.findFirst({
      where: { id: specId, productId, enabled: true },
    });
    if (!spec) throw new BusinessException(ErrorCode.NOT_FOUND, '规格不可购买');
    if (product.providerUserId === user.userId) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '不能购买自己发布的商品',
      );
    }
    const unitPoints = num(spec.pricePoints);
    if (!unitPoints)
      throw new BusinessException(ErrorCode.BAD_REQUEST, '规格价格无效');
    const totalPoints = Number((unitPoints * quantity).toFixed(4));
    const storeRow = await this.prisma.serviceMarketStore.findUnique({
      where: { id: product.storeId },
      select: { isOfficial: true },
    });
    const rateBps = storeRow?.isOfficial
      ? 0
      : await this.commissionRateBps(product.categoryId);
    const commissionPoints = Number(
      ((totalPoints * rateBps) / 10000).toFixed(4),
    );
    const incomePoints = Number((totalPoints - commissionPoints).toFixed(4));
    const buyer = await this.buyerSubject(user.userId);
    await this.points.summary(user.userId);
    await this.points.summary(product.providerUserId);

    let accessSeed: {
      scopeType: string;
      assetId: string;
      folderId: number | null;
      snapshot: Array<Record<string, unknown>>;
      deliveryType: string;
      assetKey: string;
    } | null = null;
    if (product.type === 'DIGITAL') {
      if (product.digitalScope === 'FILE') {
        const asset = await this.prisma.digitalAssetEntry.findFirst({
          where: {
            userId: product.providerUserId,
            aipddAssetId: Number(spec.assetId),
          },
        });
        if (!asset) {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '数字文件已不存在',
          );
        }
        accessSeed = {
          scopeType: 'FILE',
          assetId: spec.assetId,
          folderId: null,
          snapshot: [],
          deliveryType: 'FILE',
          assetKey: asset.ossKey || asset.url,
        };
      } else {
        const folder = spec.folderId
          ? await this.prisma.contentAssetFolder.findFirst({
              where: {
                id: spec.folderId,
                ownerUserId: product.providerUserId,
              },
            })
          : null;
        if (!folder) {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '数字文件夹已不存在',
          );
        }
        const items = await this.prisma.contentAssetFolderItem.findMany({
          where: { folderId: folder.id },
          select: { assetId: true },
        });
        accessSeed = {
          scopeType: 'FOLDER',
          assetId: '',
          folderId: folder.id,
          snapshot: items.map((item) => ({ assetId: item.assetId })),
          deliveryType: 'FOLDER',
          assetKey: '',
        };
      }
    }

    let receiver: {
      receiverName: string;
      receiverPhone: string;
      receiverProvince: string;
      receiverCity: string;
      receiverDistrict: string;
      receiverAddress: string;
    } | null = null;
    if (product.type === 'PHYSICAL') {
      const addressId = Number(body.addressId) || 0;
      const address = addressId
        ? await this.prisma.serviceMarketBuyerAddress.findFirst({
            where: { id: addressId, userId: user.userId },
          })
        : null;
      if (!address) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '实物商品请选择收货地址',
        );
      }
      const storeForShip = await this.prisma.serviceMarketStore.findUnique({
        where: { id: product.storeId },
        select: { shippingExcludedRegions: true },
      });
      const excluded = Array.isArray(storeForShip?.shippingExcludedRegions)
        ? (storeForShip.shippingExcludedRegions as unknown[])
        : [];
      const blocked = excluded.some((item) => {
        const row = (item || {}) as Record<string, unknown>;
        const province = str(row.province, 48);
        const city = str(row.city, 48);
        if (!province) return false;
        if (province !== address.province) return false;
        return !city || city === address.city;
      });
      if (blocked) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '该地区暂不发货');
      }
      receiver = {
        receiverName: address.receiverName,
        receiverPhone: address.phone,
        receiverProvince: address.province,
        receiverCity: address.city,
        receiverDistrict: address.district,
        receiverAddress: address.detail,
      };
    }
    const order = await this.prisma.$transaction(async (tx) => {
      const orderNo = await allocateNo(tx, 'SM');
      const created = await tx.serviceMarketOrder.create({
        data: {
          orderNo,
          buyerUserId: user.userId,
          buyerSubject: buyer.subject,
          enterpriseId: buyer.enterpriseId,
          storeId: product.storeId,
          providerUserId: product.providerUserId,
          totalPoints: decimal(totalPoints),
          commissionPoints: decimal(commissionPoints),
          incomePoints: decimal(incomePoints),
          status: 'PAID',
          remark: str(body.remark, 500),
          ...(receiver || {}),
        },
      });
      const item = await tx.serviceMarketOrderItem.create({
        data: {
          orderId: created.id,
          productId: product.id,
          specId: spec.id,
          title: product.title,
          specName: spec.name,
          type: product.type,
          unitPoints: decimal(unitPoints),
          quantity,
          categoryId: product.categoryId,
          commissionRateBps: rateBps,
          commissionPoints: decimal(commissionPoints),
          incomePoints: decimal(incomePoints),
          fulfillmentStatus:
            product.type === 'DIGITAL' ? 'DELIVERED' : 'PENDING',
        },
      });
      const debit = await this.points.debitTx(
        tx,
        user.userId,
        'SPEND',
        totalPoints,
        {
          scene: 'service_market_order',
          refType: 'service_market_order',
          refId: String(created.id),
          remark: `服务市集下单 ${orderNo}`,
          idempotencyKey: `sm-order-pay:${orderNo}`,
        },
      );
      await tx.serviceMarketOrder.update({
        where: { id: created.id },
        data: { payTxId: debit.txId },
      });
      const incomeAccount = await tx.serviceMarketIncomeAccount.upsert({
        where: { providerUserId: product.providerUserId },
        create: {
          providerUserId: product.providerUserId,
          availablePoints: decimal(incomePoints),
          totalIncomePoints: decimal(incomePoints),
          totalCommissionPoints: decimal(commissionPoints),
        },
        update: {
          availablePoints: { increment: decimal(incomePoints) },
          totalIncomePoints: { increment: decimal(incomePoints) },
          totalCommissionPoints: { increment: decimal(commissionPoints) },
        },
      });
      await tx.serviceMarketIncomeTx.create({
        data: {
          accountId: incomeAccount.id,
          providerUserId: product.providerUserId,
          type: 'ORDER_INCOME',
          amount: decimal(incomePoints),
          balancePoints: incomeAccount.availablePoints,
          refType: 'order',
          refId: String(created.id),
          remark: orderNo,
          idempotencyKey: `sm-income:${orderNo}`,
        },
      });
      await this.points.creditTx(
        tx,
        product.providerUserId,
        'EARN',
        incomePoints,
        {
          scene: 'service_market_income',
          refType: 'service_market_order',
          refId: String(created.id),
          remark: `服务市集收益 ${orderNo}`,
          idempotencyKey: `sm-income-points:${orderNo}`,
        },
      );
      await tx.serviceMarketSettlement.create({
        data: {
          settlementNo: await allocateNo(tx, 'SD'),
          providerUserId: product.providerUserId,
          orderId: created.id,
          grossPoints: decimal(totalPoints),
          commissionPoints: decimal(commissionPoints),
          netPoints: decimal(incomePoints),
          status: 'SETTLED',
        },
      });
      if (accessSeed) {
        const access = await tx.serviceMarketDigitalAccess.create({
          data: {
            orderItemId: item.id,
            buyerUserId: user.userId,
            ownerUserId: product.providerUserId,
            scopeType: accessSeed.scopeType,
            assetId: accessSeed.assetId,
            folderId: accessSeed.folderId,
            folderSnapshot: accessSeed.snapshot as Prisma.InputJsonValue,
            status: 'ACTIVE',
          },
        });
        await tx.serviceMarketDelivery.create({
          data: {
            orderItemId: item.id,
            type: accessSeed.deliveryType,
            accessId: access.id,
            assetKey: accessSeed.assetKey,
            licenseMeta: {},
            note: '数字商品授权已开通',
            deliveredAt: new Date(),
          },
        });
        await tx.serviceMarketOrder.update({
          where: { id: created.id },
          data: { status: 'DELIVERED' },
        });
      }
      // 服务类「到店核销」：支付即生成平台统一核销码，核销后才算交付
      if (product.type === 'SERVICE' && product.deliveryMode === 'VERIFY') {
        const cfg = await this.settings();
        const code = await this.newVerifyCode(tx);
        await tx.serviceMarketVerificationCode.create({
          data: {
            orderId: created.id,
            orderItemId: item.id,
            buyerUserId: user.userId,
            providerUserId: product.providerUserId,
            codeHash: createHash('sha256').update(code).digest('hex'),
            codeMasked: code,
            expiresAt: new Date(
              Date.now() +
                Math.max(1, Number(cfg.verifyCodeTtlHours || 24)) * 3600_000,
            ),
          },
        });
      }
      return created;
    });
    return this.orderView(order);
  }

  private async orderForUser(user: CurrentUser, id: number) {
    const order = await this.prisma.serviceMarketOrder.findUnique({
      where: { id },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (
      order.buyerUserId !== user.userId &&
      order.providerUserId !== user.userId &&
      !user.isAdmin()
    ) {
      throw new BusinessException(ErrorCode.FORBIDDEN, '无权查看此订单');
    }
    return order;
  }

  async orders(
    user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketOrderWhereInput = {
      buyerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketOrder.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketOrder.count({ where }),
    ]);
    return {
      list: await Promise.all(rows.map((row) => this.orderView(row))),
      total,
      page,
      pageSize,
    };
  }

  async orderDetail(user: CurrentUser, query: { id: number }) {
    const order = await this.orderForUser(user, Number(query.id));
    return this.orderView(order);
  }

  async providerOrders(
    user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketOrderWhereInput = {
      providerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketOrder.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketOrder.count({ where }),
    ]);
    return {
      list: await Promise.all(rows.map((row) => this.orderView(row))),
      total,
      page,
      pageSize,
    };
  }

  async orderAccept(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (order.status !== 'PAID') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前订单不能接单');
    }
    const updated = await this.prisma.serviceMarketOrder.update({
      where: { id: order.id },
      data: { status: 'ACCEPTED' },
    });
    await this.prisma.serviceMarketOrderItem.updateMany({
      where: { orderId: order.id },
      data: { fulfillmentStatus: 'PENDING' },
    });
    return this.orderView(updated);
  }

  async orderDeliver(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (!['PAID', 'ACCEPTED', 'DELIVERING'].includes(order.status)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前订单不能交付');
    }
    const items = await this.prisma.serviceMarketOrderItem.findMany({
      where: { orderId: order.id },
    });
    await this.prisma.$transaction(async (tx) => {
      for (const item of items) {
        await tx.serviceMarketDelivery.upsert({
          where: { orderItemId: item.id },
          create: {
            orderItemId: item.id,
            type: 'MANUAL',
            assetKey: str(body.assetKey, 500),
            cardBatch: str(body.cardBatch, 64),
            licenseFile: str(body.licenseFile, 500),
            licenseMeta:
              body.licenseMeta && typeof body.licenseMeta === 'object'
                ? (body.licenseMeta as Prisma.InputJsonValue)
                : {},
            note: str(body.note, 20000),
            deliveredAt: new Date(),
          },
          update: {
            assetKey: str(body.assetKey, 500),
            cardBatch: str(body.cardBatch, 64),
            licenseFile: str(body.licenseFile, 500),
            licenseMeta:
              body.licenseMeta && typeof body.licenseMeta === 'object'
                ? (body.licenseMeta as Prisma.InputJsonValue)
                : {},
            note: str(body.note, 20000),
            deliveredAt: new Date(),
          },
        });
        await tx.serviceMarketOrderItem.update({
          where: { id: item.id },
          data: { fulfillmentStatus: 'DELIVERED' },
        });
      }
      await tx.serviceMarketOrder.update({
        where: { id: order.id },
        data: { status: 'DELIVERED' },
      });
    });
    const updated = await this.prisma.serviceMarketOrder.findUnique({
      where: { id: order.id },
    });
    return this.orderView(updated!);
  }

  async orderConfirm(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), buyerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (!['DELIVERED', 'ACCEPTED'].includes(order.status)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前订单不能确认');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.serviceMarketOrderItem.updateMany({
        where: { orderId: order.id },
        data: { fulfillmentStatus: 'COMPLETED' },
      });
      await tx.serviceMarketDelivery.updateMany({
        where: {
          orderItemId: {
            in: (
              await tx.serviceMarketOrderItem.findMany({
                where: { orderId: order.id },
                select: { id: true },
              })
            ).map((item) => item.id),
          },
        },
        data: { confirmedAt: new Date() },
      });
      await tx.serviceMarketOrder.update({
        where: { id: order.id },
        data: { status: 'COMPLETED' },
      });
    });
    const updated = await this.prisma.serviceMarketOrder.findUnique({
      where: { id: order.id },
    });
    return this.orderView(updated!);
  }

  private async clawback(
    tx: Prisma.TransactionClient,
    providerUserId: string,
    orderId: number,
    amount: number,
  ) {
    if (amount <= 0) return;
    const pointAccount = await tx.pointAccount.findUnique({
      where: { userId: providerUserId },
    });
    const balance = num(pointAccount?.balanceAmount);
    const claw = Math.min(balance, amount);
    if (claw > 0) {
      await this.points.debitTx(tx, providerUserId, 'ADMIN_ADJUST', claw, {
        scene: 'service_market_refund_clawback',
        refType: 'service_market_order',
        refId: String(orderId),
        remark: '服务市集退款冲回',
      });
    }
    const account = await tx.serviceMarketIncomeAccount.upsert({
      where: { providerUserId },
      create: { providerUserId },
      update: {},
    });
    const available = num(account.availablePoints);
    const fromAvailable = Math.min(available, amount);
    const negative = Math.max(0, amount - balance);
    const updated = await tx.serviceMarketIncomeAccount.update({
      where: { providerUserId },
      data: {
        availablePoints: { decrement: decimal(fromAvailable) },
        negativePoints: { increment: decimal(negative) },
      },
    });
    await tx.serviceMarketIncomeTx.create({
      data: {
        accountId: updated.id,
        providerUserId,
        type: 'REFUND_CLAWBACK',
        amount: decimal(-amount),
        balancePoints: updated.availablePoints,
        refType: 'order',
        refId: String(orderId),
        remark: '退款冲回',
      },
    });
  }

  private async executeRefund(
    orderId: number,
    refundPoints: number,
    note: string,
  ) {
    const order = await this.prisma.serviceMarketOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    const amount = Math.min(
      Number(refundPoints.toFixed(4)),
      num(order.totalPoints) - num(order.refundedPoints),
    );
    if (amount <= 0)
      throw new BusinessException(ErrorCode.BAD_REQUEST, '退款积分为 0');
    await this.prisma.$transaction(async (tx) => {
      await this.points.refundTx(tx, order.buyerUserId, amount, {
        scene: 'service_market_refund',
        refType: 'service_market_order',
        refId: String(order.id),
        remark: note || '服务市集退款',
        idempotencyKey: `sm-refund:${order.id}:${amount}`,
      });
      await this.clawback(tx, order.providerUserId, order.id, amount);
      const refunded = num(order.refundedPoints) + amount;
      const full = refunded >= num(order.totalPoints);
      await tx.serviceMarketOrder.update({
        where: { id: order.id },
        data: {
          refundedPoints: decimal(refunded),
          status: full ? 'REFUNDED' : 'COMPLETED',
        },
      });
      await tx.serviceMarketOrderItem.updateMany({
        where: { orderId: order.id },
        data: {
          refundedPoints: decimal(amount),
          fulfillmentStatus: full ? 'REFUNDED' : 'COMPLETED',
        },
      });
      await tx.serviceMarketSettlement.updateMany({
        where: { orderId: order.id },
        data: { status: full ? 'REFUNDED' : 'PARTIAL_REFUNDED' },
      });
      if (full) {
        await tx.serviceMarketDigitalAccess.updateMany({
          where: {
            orderItemId: {
              in: (
                await tx.serviceMarketOrderItem.findMany({
                  where: { orderId: order.id },
                  select: { id: true },
                })
              ).map((item) => item.id),
            },
          },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
      }
    });
  }

  async orderCancel(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.id), buyerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    if (order.status !== 'PAID') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '已接单订单请走售后');
    }
    await this.executeRefund(
      order.id,
      num(order.totalPoints),
      str(body.reason, 500) || '买家取消',
    );
    const updated = await this.prisma.serviceMarketOrder.update({
      where: { id: order.id },
      data: { status: 'CANCELLED' },
    });
    return this.orderView(updated);
  }

  async afterSaleApply(user: CurrentUser, body: Record<string, unknown>) {
    const order = await this.prisma.serviceMarketOrder.findFirst({
      where: { id: Number(body.orderId), buyerUserId: user.userId },
    });
    if (!order) throw new BusinessException(ErrorCode.NOT_FOUND, '订单不存在');
    const items = await this.prisma.serviceMarketOrderItem.findMany({
      where: { orderId: order.id },
    });
    const item = body.orderItemId
      ? items.find((row) => row.id === Number(body.orderItemId))
      : items[0];
    if (!item) throw new BusinessException(ErrorCode.NOT_FOUND, '订单项不存在');
    const settings = await this.settings();
    const deliveries = await this.prisma.serviceMarketDelivery.findMany({
      where: { orderItemId: item.id },
    });
    const start = deliveries[0]?.deliveredAt || order.createdAt;
    const windowTable = settings.refundWindowDaysByType as Record<
      string,
      number
    >;
    const windowDays =
      Number(windowTable?.[item.type]) ||
      Number(settings.refundWindowDays || 7);
    const deadline = new Date(start.getTime() + windowDays * 86400000);
    if (new Date() > deadline) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '已超过可退款期限');
    }
    const remaining = num(order.totalPoints) - num(order.refundedPoints);
    const apply = Number(body.applyPoints || 0);
    const isExchange = str(body.type, 24).toUpperCase() === 'EXCHANGE';
    if ((!isExchange && !(apply > 0)) || apply < 0 || apply > remaining) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '退款金额不合法');
    }
    const pending = await this.prisma.serviceMarketAfterSale.findFirst({
      where: {
        orderId: order.id,
        status: { in: ['PENDING', 'PLATFORM_PENDING'] },
      },
    });
    if (pending) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '已有处理中售后');
    }
    const requestedType = str(body.type, 24).toUpperCase();
    const type = SERVICE_AFTER_SALE_TYPES.includes(requestedType)
      ? requestedType
      : 'ONLY_REFUND';
    if (
      ['RETURN_REFUND', 'EXCHANGE'].includes(type) &&
      item.type !== 'PHYSICAL'
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '退货退款/换货仅适用于实物商品',
      );
    }
    const refundQuantity = Math.min(
      Math.max(0, Number(body.refundQuantity) || 0),
      item.quantity,
    );
    const row = await this.prisma.serviceMarketAfterSale.create({
      data: {
        afterSaleNo: await allocateNo(this.prisma, 'SF'),
        orderId: order.id,
        orderItemId: item.id,
        buyerUserId: user.userId,
        providerUserId: order.providerUserId,
        type,
        refundQuantity,
        returnStatus: type === 'RETURN_REFUND' ? 'WAITING' : 'NONE',
        applyPoints: decimal(apply),
        reason: str(body.reason, 500),
        evidence: Array.isArray(body.evidence)
          ? (body.evidence as Prisma.InputJsonValue)
          : [],
        status: 'PENDING',
        deadlineAt: deadline,
      },
    });
    await this.prisma.serviceMarketOrder.update({
      where: { id: order.id },
      data: { status: 'REFUNDING' },
    });
    return this.afterSaleView(row);
  }

  private afterSaleView(row: {
    id: number;
    afterSaleNo: string;
    orderId: number;
    orderItemId: number;
    buyerUserId: string;
    providerUserId: string;
    type: string;
    applyPoints: Prisma.Decimal;
    reason: string;
    evidence: Prisma.JsonValue;
    status: string;
    providerDecision: string;
    providerNote: string;
    platformDecision: string;
    platformNote: string;
    refundPoints: Prisma.Decimal;
    deadlineAt: Date | null;
    resolvedAt: Date | null;
    createdAt: Date;
  }) {
    return {
      id: row.id,
      afterSaleNo: row.afterSaleNo,
      orderId: row.orderId,
      orderItemId: row.orderItemId,
      buyerUserId: row.buyerUserId,
      providerUserId: row.providerUserId,
      type: row.type,
      applyPoints: num(row.applyPoints),
      reason: row.reason,
      evidence: Array.isArray(row.evidence) ? row.evidence : [],
      status: row.status,
      providerDecision: row.providerDecision,
      providerNote: row.providerNote,
      platformDecision: row.platformDecision,
      platformNote: row.platformNote,
      refundPoints: num(row.refundPoints),
      deadlineAt: iso(row.deadlineAt),
      resolvedAt: iso(row.resolvedAt),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async afterSales(
    user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketAfterSaleWhereInput = {
      buyerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketAfterSale.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketAfterSale.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.afterSaleView(row)),
      total,
      page,
      pageSize,
    };
  }

  async providerAfterSales(
    user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketAfterSaleWhereInput = {
      providerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketAfterSale.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketAfterSale.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.afterSaleView(row)),
      total,
      page,
      pageSize,
    };
  }

  async afterSaleHandle(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketAfterSale.findFirst({
      where: { id: Number(body.id), providerUserId: user.userId },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '售后单不存在');
    if (!['PENDING', 'PROVIDER_REJECTED'].includes(row.status)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '当前售后不能处理');
    }
    const decision = str(body.decision, 16);
    if (decision === 'AGREE' && row.type === 'EXCHANGE') {
      const updated = await this.prisma.serviceMarketAfterSale.update({
        where: { id: row.id },
        data: {
          status: 'PROVIDER_AGREED',
          providerDecision: 'AGREE',
          providerNote: str(body.note, 500),
        },
      });
      return this.afterSaleView(updated);
    }
    if (
      decision === 'AGREE' &&
      row.type === 'RETURN_REFUND' &&
      row.returnStatus !== 'RECEIVED'
    ) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请先确认收到退货');
    }
    if (decision === 'AGREE') {
      const amount = Number(body.refundPoints || 0) || num(row.applyPoints);
      await this.executeRefund(
        row.orderId,
        amount,
        str(body.note, 500) || '商家同意退款',
      );
      const updated = await this.prisma.serviceMarketAfterSale.update({
        where: { id: row.id },
        data: {
          status: 'RESOLVED',
          providerDecision: 'AGREE',
          providerNote: str(body.note, 500),
          refundPoints: decimal(amount),
          resolvedAt: new Date(),
        },
      });
      return this.afterSaleView(updated);
    }
    const updated = await this.prisma.serviceMarketAfterSale.update({
      where: { id: row.id },
      data: {
        status: 'PROVIDER_REJECTED',
        providerDecision: 'REJECT',
        providerNote: str(body.note, 500),
      },
    });
    return this.afterSaleView(updated);
  }

  async income(user: CurrentUser) {
    const row = await this.prisma.serviceMarketIncomeAccount.findUnique({
      where: { providerUserId: user.userId },
    });
    return {
      providerUserId: user.userId,
      availablePoints: num(row?.availablePoints),
      frozenPoints: num(row?.frozenPoints),
      negativePoints: num(row?.negativePoints),
      totalIncomePoints: num(row?.totalIncomePoints),
      totalCommissionPoints: num(row?.totalCommissionPoints),
      totalWithdrawnPoints: num(row?.totalWithdrawnPoints),
    };
  }

  async incomeTx(
    user: CurrentUser,
    query: { page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where = { providerUserId: user.userId };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketIncomeTx.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketIncomeTx.count({ where }),
    ]);
    return {
      list: rows.map((row) => ({
        id: row.id,
        type: row.type,
        amount: num(row.amount),
        balancePoints: num(row.balancePoints),
        refType: row.refType,
        refId: row.refId,
        remark: row.remark,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
    };
  }

  private depositView(row: {
    id: number;
    categoryId: string;
    requiredPoints: Prisma.Decimal;
    paidPoints: Prisma.Decimal;
    deductedPoints: Prisma.Decimal;
    status: string;
    refundedPoints: Prisma.Decimal;
    createdAt?: Date;
  }) {
    return {
      id: row.id,
      categoryId: row.categoryId,
      categoryName: CATEGORY_INFO.get(row.categoryId)?.name || row.categoryId,
      requiredPoints: num(row.requiredPoints),
      paidPoints: num(row.paidPoints),
      deductedPoints: num(row.deductedPoints),
      status: row.status,
      refundedPoints: num(row.refundedPoints),
      createdAt: row.createdAt?.toISOString(),
    };
  }

  async deposits(user: CurrentUser) {
    await this.assertProvider(user);
    const rows = await this.prisma.serviceMarketDeposit.findMany({
      where: { providerUserId: user.userId },
      orderBy: { id: 'desc' },
    });
    return rows.map((row) => this.depositView(row));
  }

  /**
   * 审核通过后缴纳类目保证金（积分）；全部应缴类目缴清后店铺转为「营业中」。
   * 已营业的店铺新增类目时也可补缴。
   */
  async depositPay(user: CurrentUser, body: Record<string, unknown>) {
    const store = await this.storeOf(user.userId);
    if (!store) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请先提交入驻申请');
    }
    if (!['APPROVED', 'ACTIVE'].includes(store.status)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '入驻审核通过后才能缴纳保证金',
      );
    }
    const requested = Array.isArray(body.categoryIds)
      ? body.categoryIds.map((item) => str(item, 64)).filter(Boolean)
      : [str(body.categoryId, 64)].filter(Boolean);
    const applied = Array.isArray(store.appliedCategoryIds)
      ? store.appliedCategoryIds.map((item) => str(item, 64)).filter(Boolean)
      : [];
    const targets = [...new Set([...applied, ...requested])];
    if (!targets.length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请选择经营类目');
    }
    const plans: Array<{ categoryId: string; required: number; add: number }> =
      [];
    for (const categoryId of targets) {
      const setting = await this.categorySetting(categoryId);
      const required = num(setting?.depositPoints);
      const existing = await this.prisma.serviceMarketDeposit.findUnique({
        where: {
          providerUserId_categoryId: {
            providerUserId: user.userId,
            categoryId,
          },
        },
      });
      const paid = num(existing?.paidPoints) - num(existing?.deductedPoints);
      const add = Number(Math.max(0, required - paid).toFixed(4));
      if (add > 0) plans.push({ categoryId, required, add });
    }
    const need = Number(
      plans.reduce((sum, item) => sum + item.add, 0).toFixed(4),
    );
    if (need > 0) {
      await this.points.summary(user.userId);
      const balance = await this.points.balance(user.userId);
      if (balance < need) {
        throw new BusinessException(
          ErrorCode.POINTS_INSUFFICIENT,
          `开店需缴纳类目保证金 ${need} 积分`,
        );
      }
    }
    if (need > 0) {
      await this.prisma.$transaction(async (tx) => {
        await this.points.debitTx(tx, user.userId, 'SPEND', need, {
          scene: 'service_market_deposit',
          refType: 'service_market_store',
          refId: String(store.id),
          remark: '缴纳类目保证金',
        });
        for (const plan of plans) {
          const deposit = await tx.serviceMarketDeposit.upsert({
            where: {
              providerUserId_categoryId: {
                providerUserId: user.userId,
                categoryId: plan.categoryId,
              },
            },
            create: {
              providerUserId: user.userId,
              categoryId: plan.categoryId,
              requiredPoints: decimal(plan.required),
              paidPoints: decimal(plan.add),
              status: 'ACTIVE',
            },
            update: {
              requiredPoints: decimal(plan.required),
              paidPoints: { increment: decimal(plan.add) },
              status: 'ACTIVE',
            },
          });
          await tx.serviceMarketDepositTx.create({
            data: {
              depositId: deposit.id,
              providerUserId: user.userId,
              type: 'PAY',
              amount: decimal(plan.add),
              balancePoints: deposit.paidPoints,
              refType: 'store',
              refId: String(store.id),
              remark: '缴纳类目保证金',
            },
          });
        }
      });
    }
    // 应缴类目全部缴清后开店
    if (store.status === 'APPROVED') {
      let satisfied = true;
      for (const categoryId of applied) {
        const setting = await this.categorySetting(categoryId);
        const required = num(setting?.depositPoints);
        if (!required) continue;
        const deposit = await this.prisma.serviceMarketDeposit.findUnique({
          where: {
            providerUserId_categoryId: {
              providerUserId: user.userId,
              categoryId,
            },
          },
        });
        const paid = num(deposit?.paidPoints) - num(deposit?.deductedPoints);
        if (paid < required) {
          satisfied = false;
          break;
        }
      }
      if (satisfied) {
        await this.prisma.serviceMarketStore.update({
          where: { id: store.id },
          data: { status: 'ACTIVE' },
        });
      }
    }
    const first = await this.prisma.serviceMarketDeposit.findUnique({
      where: {
        providerUserId_categoryId: {
          providerUserId: user.userId,
          categoryId: targets[0],
        },
      },
    });
    return this.depositView(
      first || {
        id: 0,
        categoryId: targets[0],
        requiredPoints: decimal(0),
        paidPoints: decimal(0),
        deductedPoints: decimal(0),
        status: 'ACTIVE',
        refundedPoints: decimal(0),
      },
    );
  }

  private withdrawalView(row: {
    id: number;
    withdrawalNo: string;
    providerUserId: string;
    applyPoints: Prisma.Decimal;
    feePoints: Prisma.Decimal;
    netPoints: Prisma.Decimal;
    currency: string;
    rate: Prisma.Decimal;
    netAmountCents: number;
    method: string;
    status: string;
    auditNote: string;
    voucher: string;
    voucherNo: string;
    createdAt: Date;
    paidAt: Date | null;
  }) {
    return {
      id: row.id,
      withdrawalNo: row.withdrawalNo,
      providerUserId: row.providerUserId,
      applyPoints: num(row.applyPoints),
      feePoints: num(row.feePoints),
      netPoints: num(row.netPoints),
      currency: row.currency,
      rate: num(row.rate),
      netAmountCents: row.netAmountCents,
      method: row.method,
      status: row.status,
      auditNote: row.auditNote,
      voucher: row.voucher,
      voucherNo: row.voucherNo,
      createdAt: row.createdAt.toISOString(),
      paidAt: iso(row.paidAt),
    };
  }

  async withdrawals(
    user: CurrentUser,
    query: { page?: number; pageSize?: number; status?: string },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketWithdrawalWhereInput = {
      providerUserId: user.userId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketWithdrawal.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketWithdrawal.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.withdrawalView(row)),
      total,
      page,
      pageSize,
    };
  }

  async withdrawApply(user: CurrentUser, body: Record<string, unknown>) {
    const settings = await this.settings();
    const currency =
      str(body.currency, 8).toUpperCase() === 'USD' ? 'USD' : 'CNY';
    const applyPoints = Number(body.points || 0);
    if (!(applyPoints > 0)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '提现积分必须大于 0');
    }
    if (
      settings.withdrawMinPoints &&
      applyPoints < settings.withdrawMinPoints
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `最低提现 ${settings.withdrawMinPoints} 积分`,
      );
    }
    if (
      settings.withdrawMaxPoints &&
      applyPoints > settings.withdrawMaxPoints
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `单笔最多提现 ${settings.withdrawMaxPoints} 积分`,
      );
    }
    const account = await this.prisma.serviceMarketIncomeAccount.findUnique({
      where: { providerUserId: user.userId },
    });
    const available = num(account?.availablePoints);
    if (!account || available < applyPoints) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '可提现收益积分不足');
    }
    const balance = await this.points.balance(user.userId);
    if (balance < applyPoints) {
      throw new BusinessException(ErrorCode.POINTS_INSUFFICIENT);
    }
    let fee = (applyPoints * settings.withdrawFeeRateBps) / 10000;
    fee += settings.withdrawFeeFixedPoints || 0;
    if (settings.withdrawMinFeePoints)
      fee = Math.max(fee, settings.withdrawMinFeePoints);
    if (settings.withdrawMaxFeePoints)
      fee = Math.min(fee, settings.withdrawMaxFeePoints);
    fee = Number(fee.toFixed(4));
    const netPoints = Number((applyPoints - fee).toFixed(4));
    if (!(netPoints > 0)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '提现金额不足以覆盖手续费',
      );
    }
    const rates = await this.pointSettings.view();
    const rate = currency === 'USD' ? rates.rateUsd : rates.rate;
    if (!rate || rate <= 0) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '对应币种积分汇率未配置',
      );
    }
    const netAmountCents = Math.round((netPoints / rate) * 100);
    const method = await this.prisma.serviceMarketSettlementAccount.findUnique({
      where: { providerUserId: user.userId },
    });
    if (!method) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请先绑定收款账户');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await this.points.debitTx(tx, user.userId, 'TRANSFER_OUT', applyPoints, {
        scene: 'service_market_withdraw',
        refType: 'service_market_withdrawal',
        remark: '服务市集提现',
      });
      const updated = await tx.serviceMarketIncomeAccount.update({
        where: { providerUserId: user.userId },
        data: {
          availablePoints: { decrement: decimal(applyPoints) },
          frozenPoints: { increment: decimal(applyPoints) },
        },
      });
      await tx.serviceMarketIncomeTx.create({
        data: {
          accountId: updated.id,
          providerUserId: user.userId,
          type: 'WITHDRAW_FREEZE',
          amount: decimal(-applyPoints),
          balancePoints: updated.availablePoints,
          refType: 'withdrawal',
          remark: '提现冻结',
        },
      });
      return tx.serviceMarketWithdrawal.create({
        data: {
          withdrawalNo: await allocateNo(tx, 'SW'),
          providerUserId: user.userId,
          applyPoints: decimal(applyPoints),
          feePoints: decimal(fee),
          netPoints: decimal(netPoints),
          currency,
          rate: decimal(rate),
          netAmountCents,
          method: 'OFFLINE',
          accountSnapshot: {
            method: method.method,
            holder: method.holder,
            accountNo: method.accountNo,
            bankName: method.bankName,
          },
          status: 'PENDING',
        },
      });
    });
    return this.withdrawalView(row);
  }

  async digitalAccess(user: CurrentUser) {
    const rows = await this.prisma.serviceMarketDigitalAccess.findMany({
      where: { buyerUserId: user.userId },
      orderBy: { id: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      scopeType: row.scopeType,
      assetId: row.assetId,
      folderId: row.folderId,
      status: row.status,
      grantedAt: row.grantedAt.toISOString(),
      revokedAt: iso(row.revokedAt),
      downloadCount: row.downloadCount,
    }));
  }

  async adminStores(
    _user: CurrentUser,
    query: {
      status?: string;
      keyword?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketStoreWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.keyword
        ? { OR: [{ name: { contains: String(query.keyword) } }] }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketStore.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketStore.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.storeView(row)),
      total,
      page,
      pageSize,
    };
  }

  async storeAudit(_user: CurrentUser, body: Record<string, unknown>) {
    const providerUserId = str(body.providerUserId, 64);
    const store = await this.prisma.serviceMarketStore.findUnique({
      where: { providerUserId },
    });
    if (!store) throw new BusinessException(ErrorCode.NOT_FOUND, '店铺不存在');
    let status = str(body.status, 16) || 'APPROVED';
    if (
      !['APPROVED', 'REJECTED', 'ACTIVE', 'SUSPENDED', 'CLOSED'].includes(
        status,
      )
    ) {
      status = 'APPROVED';
    }
    if (store.isOfficial) status = 'ACTIVE';
    const row = await this.prisma.serviceMarketStore.update({
      where: { providerUserId },
      data: { status, auditNote: str(body.note, 500) },
    });
    return this.storeView(row);
  }

  async adminProducts(
    _user: CurrentUser,
    query: {
      status?: string;
      keyword?: string;
      domain?: string;
      official?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const officialStoreIds =
      query.official === 'true'
        ? (
            await this.prisma.serviceMarketStore.findMany({
              where: { isOfficial: true },
              select: { id: true },
            })
          ).map((row) => row.id)
        : [];
    const where: Prisma.ServiceMarketProductWhereInput = {
      ...(query.official === 'true'
        ? { storeId: { in: officialStoreIds } }
        : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.domain ? { domain: String(query.domain).toUpperCase() } : {}),
      ...(query.keyword ? { title: { contains: String(query.keyword) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketProduct.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketProduct.count({ where }),
    ]);
    return {
      list: await Promise.all(rows.map((row) => this.productView(row))),
      total,
      page,
      pageSize,
    };
  }

  async productAudit(_user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketProduct.update({
      where: { id: Number(body.id) },
      data: {
        status: str(body.status, 16),
        auditNote: str(body.note, 500),
      },
    });
    return this.productView(row);
  }

  async priceGuide(_user: CurrentUser, body: Record<string, unknown>) {
    const specId = Number(body.specId);
    const guideMode = str(body.guideMode, 16) || 'NONE';
    const standard =
      body.standardPoints === null || body.standardPoints === undefined
        ? null
        : Number(body.standardPoints);
    const reference =
      body.referencePoints === null || body.referencePoints === undefined
        ? null
        : Number(body.referencePoints);
    const row = await this.prisma.serviceMarketProductSpec.update({
      where: { id: specId },
      data: {
        guideMode,
        standardPoints: standard === null ? null : decimal(standard),
        referencePoints: reference === null ? null : decimal(reference),
        ...(guideMode === 'FIXED' && standard !== null
          ? { pricePoints: decimal(standard) }
          : {}),
      },
    });
    await this.prisma.serviceMarketAuditLog.create({
      data: {
        targetType: 'spec',
        targetId: String(specId),
        action: 'price_guide',
        operator: _user.userId,
        before: {},
        after: { guideMode, standard, reference },
      },
    });
    return this.specView(row);
  }

  async adminOrders(
    _user: CurrentUser,
    query: {
      status?: string;
      keyword?: string;
      official?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const officialStoreIds =
      query.official === 'true'
        ? (
            await this.prisma.serviceMarketStore.findMany({
              where: { isOfficial: true },
              select: { id: true },
            })
          ).map((row) => row.id)
        : [];
    const where: Prisma.ServiceMarketOrderWhereInput = {
      ...(query.official === 'true'
        ? { storeId: { in: officialStoreIds } }
        : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.keyword
        ? { orderNo: { contains: String(query.keyword) } }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketOrder.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketOrder.count({ where }),
    ]);
    return {
      list: await Promise.all(rows.map((row) => this.orderView(row))),
      total,
      page,
      pageSize,
    };
  }

  async adminAfterSales(
    _user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketAfterSaleWhereInput = {
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketAfterSale.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketAfterSale.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.afterSaleView(row)),
      total,
      page,
      pageSize,
    };
  }

  async afterSaleResolve(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketAfterSale.findUnique({
      where: { id: Number(body.id) },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '售后单不存在');
    const decision = str(body.decision, 24);
    if (decision === 'REJECT') {
      const updated = await this.prisma.serviceMarketAfterSale.update({
        where: { id: row.id },
        data: {
          status: 'REJECTED',
          platformDecision: 'REJECT',
          platformNote: str(body.note, 500),
          resolvedAt: new Date(),
        },
      });
      await this.prisma.serviceMarketOrder.update({
        where: { id: row.orderId },
        data: { status: 'COMPLETED' },
      });
      return this.afterSaleView(updated);
    }
    const amount =
      decision === 'PARTIAL_REFUND'
        ? Number(body.refundPoints || 0)
        : Number(body.refundPoints || 0) || num(row.applyPoints);
    await this.executeRefund(
      row.orderId,
      amount,
      str(body.note, 500) || '平台判定退款',
    );
    const updated = await this.prisma.serviceMarketAfterSale.update({
      where: { id: row.id },
      data: {
        status: 'RESOLVED',
        platformDecision: decision,
        platformNote: str(body.note, 500),
        refundPoints: decimal(amount),
        resolvedAt: new Date(),
      },
    });
    await this.prisma.serviceMarketAuditLog.create({
      data: {
        targetType: 'after_sale',
        targetId: String(row.id),
        action: 'platform_resolve',
        operator: user.userId,
        before: {},
        after: { decision, amount },
      },
    });
    return this.afterSaleView(updated);
  }

  async adminWithdrawals(
    _user: CurrentUser,
    query: { status?: string; page?: number; pageSize?: number },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketWithdrawalWhereInput = {
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketWithdrawal.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketWithdrawal.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.withdrawalView(row)),
      total,
      page,
      pageSize,
    };
  }

  async withdrawAudit(user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketWithdrawal.findUnique({
      where: { id: Number(body.id) },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '提现单不存在');
    const decision = str(body.decision, 16);
    if (decision === 'APPROVE') {
      const updated = await this.prisma.serviceMarketWithdrawal.update({
        where: { id: row.id },
        data: { status: 'APPROVED', auditNote: str(body.note, 500) },
      });
      return this.withdrawalView(updated);
    }
    if (decision === 'PAID') {
      const updated = await this.prisma.$transaction(async (tx) => {
        const withdrawal = await tx.serviceMarketWithdrawal.update({
          where: { id: row.id },
          data: {
            status: 'PAID',
            paidAt: new Date(),
            auditNote: str(body.note, 500),
            voucher: str(body.voucher, 500),
            voucherNo: str(body.voucherNo, 120),
          },
        });
        const account = await tx.serviceMarketIncomeAccount.update({
          where: { providerUserId: row.providerUserId },
          data: {
            frozenPoints: { decrement: row.applyPoints },
            totalWithdrawnPoints: { increment: row.netPoints },
          },
        });
        await tx.serviceMarketIncomeTx.create({
          data: {
            accountId: account.id,
            providerUserId: row.providerUserId,
            type: 'WITHDRAW_PAID',
            amount: decimal(-num(row.netPoints)),
            balancePoints: account.availablePoints,
            refType: 'withdrawal',
            refId: String(row.id),
            remark: `线下打款 ${row.currency}`,
          },
        });
        return withdrawal;
      });
      await this.prisma.serviceMarketAuditLog.create({
        data: {
          targetType: 'withdrawal',
          targetId: String(row.id),
          action: 'paid',
          operator: user.userId,
          before: {},
          after: {
            voucher: str(body.voucher, 500),
            voucherNo: str(body.voucherNo, 120),
          },
        },
      });
      return this.withdrawalView(updated);
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.points.refundTx(tx, row.providerUserId, num(row.applyPoints), {
        scene: 'service_market_withdraw_reject',
        refType: 'service_market_withdrawal',
        refId: String(row.id),
        remark: '提现驳回退回',
        idempotencyKey: `sm-withdraw-refund:${row.id}`,
      });
      const account = await tx.serviceMarketIncomeAccount.update({
        where: { providerUserId: row.providerUserId },
        data: {
          availablePoints: { increment: row.applyPoints },
          frozenPoints: { decrement: row.applyPoints },
        },
      });
      await tx.serviceMarketIncomeTx.create({
        data: {
          accountId: account.id,
          providerUserId: row.providerUserId,
          type: 'WITHDRAW_UNFREEZE',
          amount: row.applyPoints,
          balancePoints: account.availablePoints,
          refType: 'withdrawal',
          refId: String(row.id),
          remark: '提现退回',
        },
      });
      return tx.serviceMarketWithdrawal.update({
        where: { id: row.id },
        data: {
          status: decision === 'FAILED' ? 'FAILED' : 'REJECTED',
          auditNote: str(body.note, 500),
        },
      });
    });
    return this.withdrawalView(updated);
  }

  async adminDeposits(
    _user: CurrentUser,
    query: {
      providerUserId?: string;
      page?: number;
      pageSize?: number;
      status?: string;
    },
  ) {
    const page = Number(query.page || 1);
    const pageSize = Number(query.pageSize || 20);
    const where: Prisma.ServiceMarketDepositWhereInput = {
      ...(query.providerUserId ? { providerUserId: query.providerUserId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceMarketDeposit.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.serviceMarketDeposit.count({ where }),
    ]);
    return {
      list: rows.map((row) => this.depositView(row)),
      total,
      page,
      pageSize,
    };
  }

  async depositRefund(_user: CurrentUser, body: Record<string, unknown>) {
    const row = await this.prisma.serviceMarketDeposit.findUnique({
      where: { id: Number(body.id) },
    });
    if (!row) throw new BusinessException(ErrorCode.NOT_FOUND, '保证金不存在');
    const amount = num(row.paidPoints) - num(row.deductedPoints);
    const updated = await this.prisma.$transaction(async (tx) => {
      if (amount > 0) {
        await this.points.refundTx(tx, row.providerUserId, amount, {
          scene: 'service_market_deposit_refund',
          refType: 'service_market_deposit',
          refId: String(row.id),
          remark: '保证金退回',
          idempotencyKey: `sm-deposit-refund:${row.id}`,
        });
      }
      const deposit = await tx.serviceMarketDeposit.update({
        where: { id: row.id },
        data: {
          status: 'REFUNDED',
          refundedPoints: decimal(amount),
          refundedAt: new Date(),
        },
      });
      await tx.serviceMarketDepositTx.create({
        data: {
          depositId: deposit.id,
          providerUserId: row.providerUserId,
          type: 'REFUND',
          amount: decimal(amount),
          balancePoints: decimal(0),
          refType: 'deposit',
          refId: String(row.id),
          remark: str(body.note, 500) || '保证金退回',
        },
      });
      return deposit;
    });
    return this.depositView(updated);
  }

  async adminSettings() {
    return this.settings();
  }

  async saveAdminSettings(user: CurrentUser, body: Record<string, unknown>) {
    return this.saveSettings(user, body);
  }
}
