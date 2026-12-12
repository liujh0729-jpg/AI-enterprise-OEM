import { z } from "zod";
import { mpAipddViewSchema } from "./model-plaza";
import { pageQuerySchema, pageSchema } from "./pagination";

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ code: z.number(), message: z.string(), data: data.nullable() });
const emptyQuery = z.object({});
const idParams = z.object({ id: z.coerce.number().int().positive() });

/**
 * API 广场：平台统一上架的**按次计费接口**目录 + 背靠背计量 + 对外同名网关。
 *
 * 口径（2026-12-06 确认）：
 * - 一期只上架上游「新媒体接口」12 个：4 操作（搜索/详情/账号内容列表/评论）× 3 平台（小红书/抖音/公众号）；
 *   结构按可扩展形态建（`platform`、`billingUnit` 不写死），后续加平台只增目录行。
 * - **背靠背**：一次调用同时记「上游成本」与「用户售价」，单位与次数与上游完全对齐——
 *   上游每次成功查询计一次，空结果与游标续页各算一次，平台照抄同一口径。
 * - 售价由平台管理员自设（`priceRmb`，元/次）；上游实际按 AWcoin 扣且价格数字未登录不可取，
 *   所以成本价（`costAwcoin`/`costRmb`）同样由管理员手填，再由对账任务用上游真实 `fee` 回填校准。
 * - 积分一律按系统汇率换算（1 元 = rate 积分），与模型广场同一口径，用户不可单独定价。
 * - 转发一律使用平台级 AIPDD Key，用户自带的 `sk-` Key 仍留在「API Key 管理」，不进广场、不扣积分。
 */

export const apPlatformSchema = z.enum(["xhs", "dy", "wx", "google"]);
export type ApPlatform = z.infer<typeof apPlatformSchema>;

/** 平台筛选：ALL + 全部平台，枚举值只从 apPlatformSchema 派生，不在各处另抄清单。 */
const apPlatformFilterSchema = z
  .union([z.literal("ALL"), apPlatformSchema])
  .default("ALL");

export const apOperationSchema = z.enum([
  "search",
  "detail",
  "account_list",
  "comments",
]);
export type ApOperation = z.infer<typeof apOperationSchema>;

/** 一期恒为 call（上游新媒体接口就是按次）；预留其余单位以便后续上架图片/音频类接口。 */
export const apBillingUnitSchema = z.enum(["call", "image", "second", "token"]);
export type ApBillingUnit = z.infer<typeof apBillingUnitSchema>;

/** 调用来源：站内试用 / 对外 API（含 DSH 积分通道）。 */
export const apSourceSchema = z.enum(["IN_APP", "API", "DSH"]);
export type ApSource = z.infer<typeof apSourceSchema>;

/** 定位方式，决定前端试用表单与 DSH 工具参数该收关键词、ID 还是链接。 */
export const apLocatorSchema = z.enum([
  "keyword",
  "id",
  "url",
  "id_or_url",
]);
export type ApLocator = z.infer<typeof apLocatorSchema>;

/**
 * 结算状态机：
 * FREE 命中每日免费额度；SETTLED 已按售价扣分；PENDING 上游结果待核实（保留扣分）；
 * REFUNDED 明确失败已冲回；UNKNOWN 对账多次仍不确定，需人工核对。
 */
export const apSettleStateSchema = z.enum([
  "FREE",
  "SETTLED",
  "PENDING",
  "REFUNDED",
  "UNKNOWN",
]);
export type ApSettleState = z.infer<typeof apSettleStateSchema>;

export const apPlatformLabels: Record<ApPlatform, string> = {
  xhs: "小红书",
  dy: "抖音",
  wx: "微信公众号",
  google: "Google 搜索",
};

export const apOperationLabels: Record<ApOperation, string> = {
  search: "关键词搜索",
  detail: "内容详情",
  account_list: "账号内容列表",
  comments: "评论",
};

/** 一组价格视图：售价（扣分依据）+ 上游成本（毛利与对账依据）+ 免费额度。 */
export const apPriceSchema = z.object({
  billingUnit: apBillingUnitSchema,
  /** 对外售价：元 / 次（管理员自设，唯一扣分依据） */
  unitRmb: z.number(),
  /** 按系统汇率换算出的积分价：unitRmb × rate */
  unitPoints: z.number(),
  /** 单次最低收费（元）；一期一般为 0，字段先行 */
  minimumRmb: z.number(),
  /** 上游成本参考：AWcoin / 次（管理员录入，不参与扣分公式） */
  costAwcoin: z.number(),
  /** 上游成本：元 / 次（可由 AWcoin × 提现汇率换算，或直接填） */
  costRmb: z.number(),
  /** 预估毛利 = unitRmb − costRmb，可为负（如实展示，不藏） */
  marginRmb: z.number(),
  /** 每用户每接口每日免费次数；0＝关闭 */
  freeCallsDaily: z.number().int().nonnegative(),
});
export type ApPrice = z.infer<typeof apPriceSchema>;

export const apUsageStatSchema = z.object({
  calls: z.number().int().nonnegative(),
  pointsCost: z.number(),
  rmbCost: z.number(),
});
export type ApUsageStat = z.infer<typeof apUsageStatSchema>;

export const apInterfaceSchema = z.object({
  id: z.number().int(),
  provider: z.string(),
  /** 模板键（如 xhs:search、google:search）：目录里每个接口唯一一次，价格唯一 */
  templateKey: z.string(),
  /** 对外网关上该接口接受的 HTTP 方法：POST 走 JSON 体，GET 走查询串 */
  method: z.enum(["GET", "POST"]),
  platform: apPlatformSchema,
  platformLabel: z.string(),
  operation: apOperationSchema,
  operationLabel: z.string(),
  name: z.string(),
  summary: z.string(),
  docUrl: z.string(),
  tags: z.array(z.string()),
  locator: apLocatorSchema,
  /** 上游真实 ID 字段名：note_id / aweme_id / sec_user_id / username */
  idField: z.string(),
  /** 上游列表数据键：items / notes / aweme_list / articles */
  listKey: z.string(),
  /** 本站对外路径（与上游同名同构） */
  path: z.string(),
  billingUnit: apBillingUnitSchema,
  price: apPriceSchema,
  /** 该接口支持的请求参数（上游字段名），驱动试用表单与示例 */
  params: z.array(z.string()),
  /** 是否支持游标续页（续页每次单独计费） */
  paging: z.boolean(),
  upstreamName: z.string(),
  /** 目录已上架且上游凭据齐备才为 true */
  available: z.boolean(),
  unavailableReason: z.string(),
  myUsage7d: apUsageStatSchema,
  /** 我今日已用的免费次数（freeCallsDaily 命中进度） */
  myFreeToday: z.number().int().nonnegative(),
});
export type ApInterface = z.infer<typeof apInterfaceSchema>;

export const apCatalogSchema = z.object({
  /** 1 元人民币 = rate 积分 */
  rate: z.number(),
  balance: z.number(),
  list: z.array(apInterfaceSchema),
  total: z.number().int().nonnegative(),
  platforms: z.array(z.object({ name: apPlatformSchema, count: z.number().int().nonnegative() })),
  operations: z.array(z.object({ name: apOperationSchema, count: z.number().int().nonnegative() })),
  /** 平台对接总开关与平台 Key 状态：关闭时目录照常展示但不可调用 */
  aipdd: mpAipddViewSchema,
  enabled: z.boolean(),
});
export type ApCatalog = z.infer<typeof apCatalogSchema>;

export const apInterfaceDetailSchema = apInterfaceSchema.extend({
  upstreamId: z.number().int().nonnegative(),
  remark: z.string(),
  myUsageTotal: apUsageStatSchema,
  /** 平台合规口径说明（如「公众号评论仅返回精选」），直接展示给用户 */
  notices: z.array(z.string()),
});
export type ApInterfaceDetail = z.infer<typeof apInterfaceDetailSchema>;

export const apTrialInputSchema = z.object({
  interfaceId: z.number().int().positive(),
  /** 搜索关键词（search 必填） */
  keyword: z.string().trim().max(500).default(""),
  /** 内容 ID：note_id / aweme_id，或账号 ID：user_id / sec_user_id / username */
  id: z.string().trim().max(300).default(""),
  /** 平台内容链接 */
  url: z.string().trim().max(1000).default(""),
  /** 楼中楼父评论 ID（comments 可选） */
  parentId: z.string().trim().max(120).default(""),
  /** 公众号评论定位（comments 可选，省一次文章读取） */
  commentId: z.string().trim().max(64).default(""),
  /** 微信公众号搜索类型 */
  type: z.enum(["", "article", "account"]).default(""),
  /** 上一页返回的 next_cursor 原样回传 */
  cursor: z.string().trim().max(500).default(""),
  /** 视频类详情是否附带播放地址 */
  includeVideoUrl: z.boolean().default(false),
});
export type ApTrialInput = z.infer<typeof apTrialInputSchema>;

export const apTrialResultSchema = z.object({
  /** 上游 data 原样回传，不做删改 */
  data: z.unknown(),
  requestId: z.string(),
  /** 上游调用记录 ID（X-Task-ID），可用于对账回查 */
  taskId: z.string(),
  nextCursor: z.string(),
  itemCount: z.number().int().nonnegative(),
  emptyResult: z.boolean(),
  pointsCost: z.number(),
  rmbCost: z.number(),
  settleState: apSettleStateSchema,
  elapsedMs: z.number().int().nonnegative(),
  balance: z.number(),
  message: z.string(),
});
export type ApTrialResult = z.infer<typeof apTrialResultSchema>;

export const apUsageLogSchema = z.object({
  id: z.number().int(),
  platform: apPlatformSchema,
  platformLabel: z.string(),
  operation: apOperationSchema,
  operationLabel: z.string(),
  name: z.string(),
  provider: z.string(),
  source: apSourceSchema,
  path: z.string(),
  requestId: z.string(),
  taskId: z.string(),
  isPaging: z.boolean(),
  emptyResult: z.boolean(),
  itemCount: z.number().int().nonnegative(),
  pointsCost: z.number(),
  /** 本次售价快照（元/次 × 1），与扣分开票口径一致 */
  priceRmb: z.number(),
  /** 上游成本快照（元），0＝未填成本 */
  costRmb: z.number(),
  settleState: apSettleStateSchema,
  status: z.enum(["SUCCESS", "FAILED"]),
  message: z.string(),
  elapsedMs: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type ApUsageLog = z.infer<typeof apUsageLogSchema>;

export const apUsageSummarySchema = z.object({
  calls: z.number().int().nonnegative(),
  successCalls: z.number().int().nonnegative(),
  pagingCalls: z.number().int().nonnegative(),
  emptyCalls: z.number().int().nonnegative(),
  pointsCost: z.number(),
  rmbCost: z.number(),
  costRmb: z.number(),
  grossRmb: z.number(),
  pendingCalls: z.number().int().nonnegative(),
  byInterface: z.array(
    z.object({
      key: z.string(),
      platform: apPlatformSchema,
      operation: apOperationSchema,
      calls: z.number().int().nonnegative(),
      pointsCost: z.number(),
      rmbCost: z.number(),
      costRmb: z.number(),
    }),
  ),
  bySource: z.array(
    z.object({
      source: z.string(),
      calls: z.number().int().nonnegative(),
      pointsCost: z.number(),
    }),
  ),
  daily: z.array(
    z.object({
      date: z.string(),
      calls: z.number().int().nonnegative(),
      pointsCost: z.number(),
      rmbCost: z.number(),
    }),
  ),
});
export type ApUsageSummary = z.infer<typeof apUsageSummarySchema>;

export const apApiKeySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  masked: z.string(),
  rateLimitDay: z.number().int().nonnegative(),
  callCount: z.number().int().nonnegative(),
  todayCalls: z.number().int().nonnegative(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ApApiKey = z.infer<typeof apApiKeySchema>;

export const apConnectionSchema = z.object({
  /** 站点域名 + /v1：与上游同路径同契约，客户端只改 base 与 Key 即可平迁 */
  baseUrl: z.string(),
  /** 新媒体接口前缀：{baseUrl}/media/{platform}/{op} */
  mediaPath: z.string(),
  /** 上游同名 MCP 入口（本站版），Streamable HTTP + 同一把 Key */
  mcpPath: z.string(),
  rate: z.number(),
  dailyLimit: z.number().int().nonnegative(),
  keys: z.array(apApiKeySchema),
  /** AIPDD 直连通道说明（客户端可改用用户自己的 sk- Key 直连上游） */
  awcoinNote: z.string(),
});
export type ApConnection = z.infer<typeof apConnectionSchema>;

export const apAdminInterfaceSchema = apInterfaceSchema.extend({
  upstreamId: z.number().int().nonnegative(),
  upstreamPath: z.string(),
  idField: z.string(),
  listKey: z.string(),
  enabled: z.boolean(),
  sort: z.number().int(),
  remark: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  usage7d: apUsageStatSchema,
});
export type ApAdminInterface = z.infer<typeof apAdminInterfaceSchema>;

const rmbAmount = z.coerce.number().nonnegative().max(1000000);
const awcoinAmount = z.coerce.number().nonnegative().max(10000000);

export const apCatalogSaveSchema = z.object({
  id: z.coerce.number().int().nonnegative().default(0),
  /** 模板键：非空时表示从已知模板添加，platform/operation/路径等取模板值，不再自由编辑 */
  templateKey: z.string().trim().max(64).default(""),
  /** 0＝AIPDD 平台 Key（与模型广场同一口径）；>0＝model_upstreams 里的渠道 */
  upstreamId: z.coerce.number().int().nonnegative().default(0),
  provider: z.string().trim().min(1).max(24).default("AIPDD"),
  platform: apPlatformSchema,
  operation: apOperationSchema,
  name: z.string().trim().max(128).default(""),
  summary: z.string().trim().max(500).default(""),
  docUrl: z.string().trim().max(300).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).max(16).default([]),
  locator: apLocatorSchema.default("id_or_url"),
  idField: z.string().trim().max(64).default(""),
  listKey: z.string().trim().max(64).default(""),
  upstreamPath: z.string().trim().max(200).default(""),
  billingUnit: apBillingUnitSchema.default("call"),
  /** 对外售价：元 / 次 */
  priceRmb: rmbAmount.default(0),
  /** 上游成本：AWcoin / 次（仅对账与毛利展示） */
  costAwcoin: awcoinAmount.default(0),
  /** 上游成本：元 / 次（仅对账与毛利展示） */
  costRmb: rmbAmount.default(0),
  minimumRmb: rmbAmount.default(0),
  freeCallsDaily: z.coerce.number().int().nonnegative().max(10000).default(0),
  enabled: z.boolean().default(false),
  sort: z.coerce.number().int().min(-10000).max(10000).default(0),
  remark: z.string().trim().max(200).default(""),
});
export type ApCatalogSave = z.infer<typeof apCatalogSaveSchema>;

export const apBatchPriceSchema = z.object({
  /** 按平台批量设价（推荐一次把 12 行铺好）；缺省不动 */
  priceRmb: rmbAmount.optional(),
  costAwcoin: awcoinAmount.optional(),
  costRmb: rmbAmount.optional(),
  freeCallsDaily: z.coerce.number().int().nonnegative().max(10000).optional(),
  /** 只影响这些平台；空＝全部已上架接口 */
  platforms: z.array(apPlatformSchema).max(10).default([]),
  /** 只影响这些操作；空＝全部 */
  operations: z.array(apOperationSchema).max(10).default([]),
  enabled: z.boolean().optional(),
});
export type ApBatchPrice = z.infer<typeof apBatchPriceSchema>;

export const apPolicySchema = z.object({
  /** 单用户每日接口消费上限（元）；0＝不限 */
  dailyBudgetRmb: z.number().nonnegative(),
  /** 单用户每日调用次数上限；0＝不限（Key 上的 rateLimitDay 另有约束，取更严者） */
  perUserDailyCalls: z.number().int().nonnegative(),
  /** 是否允许 AWBotDSH 走平台积分通道 */
  allowDshPointsChannel: z.boolean(),
  /** 对账窗口天数：只核这段时间内的 PENDING */
  reconcileDays: z.number().int().positive().max(90),
  /** 对账单轮最多处理条数 */
  reconcileBatch: z.number().int().positive().max(500),
});
export type ApPolicy = z.infer<typeof apPolicySchema>;

export const apPolicySaveSchema = z.object({
  dailyBudgetRmb: z.coerce.number().nonnegative().max(10000000).default(0),
  perUserDailyCalls: z.coerce.number().int().nonnegative().max(1000000).default(0),
  allowDshPointsChannel: z.boolean().default(true),
  reconcileDays: z.coerce.number().int().positive().max(90).default(7),
  reconcileBatch: z.coerce.number().int().positive().max(500).default(100),
});
export type ApPolicySave = z.infer<typeof apPolicySaveSchema>;

export const apReconcileResultSchema = z.object({
  scanned: z.number().int().nonnegative(),
  settled: z.number().int().nonnegative(),
  refunded: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
  /** 真实 fee 与管理员填的成本价偏差 > 20% 的接口，供台账提示一键套用 */
  drift: z.array(
    z.object({
      platform: apPlatformSchema,
      operation: apOperationSchema,
      /** 近 N 次真实成本中位数（元） */
      medianCostRmb: z.number(),
      /** 目录里当前填的成本价（元） */
      configuredCostRmb: z.number(),
      samples: z.number().int().nonnegative(),
    }),
  ),
});
export type ApReconcileResult = z.infer<typeof apReconcileResultSchema>;

export const apUpstreamSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  provider: z.string(),
  baseUrl: z.string(),
  enabled: z.boolean(),
  remark: z.string(),
  keyMasked: z.string(),
  interfaceCount: z.number().int().nonnegative(),
});
export type ApUpstream = z.infer<typeof apUpstreamSchema>;

const usageFilter = {
  source: z.enum(["ALL", "IN_APP", "API", "DSH"]).default("ALL"),
  platform: apPlatformFilterSchema,
  operation: z.enum(["ALL", "search", "detail", "account_list", "comments"]).default("ALL"),
  settleState: z.enum(["ALL", "FREE", "SETTLED", "PENDING", "REFUNDED", "UNKNOWN"]).default("ALL"),
  from: z.string().trim().max(32).default(""),
  to: z.string().trim().max(32).default(""),
};

export const apiPlazaEndpoints = {
  Ap_catalog: {
    method: "get" as const,
    path: "/enterprise/api-plaza/catalog",
    params: z.object({}),
    query: z.object({
      platform: apPlatformFilterSchema,
      operation: z
        .enum(["ALL", "search", "detail", "account_list", "comments"])
        .default("ALL"),
      keyword: z.string().trim().max(128).default(""),
    }),
    body: z.undefined(),
    response: envelope(apCatalogSchema),
  },
  Ap_detail: {
    method: "get" as const,
    path: "/enterprise/api-plaza/interfaces/:id",
    params: idParams,
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(apInterfaceDetailSchema),
  },
  Ap_trial: {
    method: "post" as const,
    path: "/enterprise/api-plaza/trial",
    params: z.object({}),
    query: emptyQuery,
    body: apTrialInputSchema,
    response: envelope(apTrialResultSchema),
  },
  Ap_usage: {
    method: "get" as const,
    path: "/enterprise/api-plaza/usage",
    params: z.object({}),
    query: pageQuerySchema.extend(usageFilter),
    body: z.undefined(),
    response: envelope(pageSchema(apUsageLogSchema).extend({ summary: apUsageSummarySchema })),
  },
  Ap_usageSummary: {
    method: "get" as const,
    path: "/enterprise/api-plaza/usage/summary",
    params: z.object({}),
    query: z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
    body: z.undefined(),
    response: envelope(apUsageSummarySchema),
  },
  Ap_connection: {
    method: "get" as const,
    path: "/enterprise/api-plaza/connection",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(apConnectionSchema),
  },
};

export const apiPlazaAdminEndpoints = {
  AdminAp_overview: {
    method: "get" as const,
    path: "/enterprise/admin/api-plaza/overview",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(
      z.object({
        rate: z.number(),
        catalogTotal: z.number().int().nonnegative(),
        catalogEnabled: z.number().int().nonnegative(),
        aipdd: mpAipddViewSchema,
        policy: apPolicySchema,
        calls7d: z.number().int().nonnegative(),
        points7d: z.number(),
        revenue7d: z.number(),
        cost7d: z.number(),
        gross7d: z.number(),
        pending7d: z.number().int().nonnegative(),
        activeUsers7d: z.number().int().nonnegative(),
      }),
    ),
  },
  AdminAp_listCatalog: {
    method: "get" as const,
    path: "/enterprise/admin/api-plaza/catalog",
    params: z.object({}),
    query: pageQuerySchema.extend({
      keyword: z.string().trim().max(128).default(""),
      platform: apPlatformFilterSchema,
      operation: z
        .enum(["ALL", "search", "detail", "account_list", "comments"])
        .default("ALL"),
      enabled: z.enum(["ALL", "ON", "OFF"]).default("ALL"),
    }),
    body: z.undefined(),
    response: envelope(
      pageSchema(apAdminInterfaceSchema).extend({
        rate: z.number(),
        upstreams: z.array(z.object({ id: z.number().int(), name: z.string(), provider: z.string() })),
        aipdd: mpAipddViewSchema,
      }),
    ),
  },
  AdminAp_saveCatalog: {
    method: "post" as const,
    path: "/enterprise/admin/api-plaza/catalog",
    params: z.object({}),
    query: emptyQuery,
    body: apCatalogSaveSchema,
    response: envelope(apAdminInterfaceSchema),
  },
  AdminAp_batchPrice: {
    method: "post" as const,
    path: "/enterprise/admin/api-plaza/catalog/batch-price",
    params: z.object({}),
    query: emptyQuery,
    body: apBatchPriceSchema,
    response: envelope(z.object({ updated: z.number().int().nonnegative() })),
  },
  AdminAp_toggleCatalog: {
    method: "post" as const,
    path: "/enterprise/admin/api-plaza/catalog/:id/toggle",
    params: idParams,
    query: emptyQuery,
    body: z.object({ enabled: z.boolean() }),
    response: envelope(z.object({ id: z.number().int(), enabled: z.boolean() })),
  },
  AdminAp_removeCatalog: {
    method: "delete" as const,
    path: "/enterprise/admin/api-plaza/catalog/:id",
    params: idParams,
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.object({ id: z.number().int() })),
  },
  AdminAp_seed: {
    method: "post" as const,
    path: "/enterprise/admin/api-plaza/seed",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(
      z.object({ created: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }),
    ),
  },
  AdminAp_upstreams: {
    method: "get" as const,
    path: "/enterprise/admin/api-plaza/upstreams",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.object({ list: z.array(apUpstreamSchema), aipdd: mpAipddViewSchema })),
  },
  AdminAp_policy: {
    method: "get" as const,
    path: "/enterprise/admin/api-plaza/policy",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(apPolicySchema),
  },
  AdminAp_savePolicy: {
    method: "put" as const,
    path: "/enterprise/admin/api-plaza/policy",
    params: z.object({}),
    query: emptyQuery,
    body: apPolicySaveSchema,
    response: envelope(apPolicySchema),
  },
  AdminAp_usageList: {
    method: "get" as const,
    path: "/enterprise/admin/api-plaza/usage",
    params: z.object({}),
    query: pageQuerySchema.extend({ ...usageFilter, userId: z.string().trim().max(64).default("") }),
    body: z.undefined(),
    response: envelope(
      pageSchema(apUsageLogSchema.extend({ userId: z.string(), userName: z.string() })).extend({
        summary: apUsageSummarySchema,
      }),
    ),
  },
  AdminAp_reconcile: {
    method: "post" as const,
    path: "/enterprise/admin/api-plaza/reconcile",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(apReconcileResultSchema),
  },
};
