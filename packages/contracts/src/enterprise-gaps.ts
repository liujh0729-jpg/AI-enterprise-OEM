import { z } from "zod";
import { pageQuerySchema, pageSchema } from "./pagination";

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ code: z.number(), message: z.string(), data: data.nullable() });
const emptyQuery = z.object({});
const passthroughBody = z.object({}).passthrough();
const jsonObject = z.record(z.string(), z.unknown());
const idBody = z.object({ id: z.number().int().positive() });

/**
 * 附录 B 剩余项契约（2026-11-07）：
 * 权益配额 / 预约忙闲 / 邮件模板 / 页面助手 / 语音转写 / 报价单 PDF /
 * 工时审计 / 促销码 / 售后状态机 / 服务评价 / 三方任务同步 / 条款留痕 /
 * 入职引导 / 产品更新日志 / 主体切换 / 使用埋点。
 * 所有页面文案由前端按 `*_LABELS` 映射，界面不出现裸枚举。
 */

// ---------------------------------------------------------------------------
// B1#2 权益配额目录
// ---------------------------------------------------------------------------

export const ENTITLEMENT_AUDIENCES = ["USER", "ENTERPRISE", "PROVIDER"] as const;
export const ENTITLEMENT_AUDIENCE_LABELS: Record<string, string> = {
  USER: "个人版",
  ENTERPRISE: "企业版",
  PROVIDER: "服务商版",
};

export const entitlementQuotaSchema = z.object({
  featureCode: z.string(),
  access: z.enum(["allowed", "denied"]),
  limitCount: z.number().int(),
  unit: z.string(),
  note: z.string(),
});
export type EntitlementQuota = z.infer<typeof entitlementQuotaSchema>;

export const PLAN_BILLING_CYCLES = ["MONTH", "YEAR"] as const;
export const PLAN_BILLING_CYCLE_LABELS: Record<string, string> = {
  MONTH: "按月",
  YEAR: "按年",
};
export const PLAN_REWARD_KINDS = ["FIXED", "PERCENT"] as const;
export const PLAN_REWARD_KIND_LABELS: Record<string, string> = {
  FIXED: "固定积分",
  PERCENT: "按实付积分百分比",
};

/** 多席折扣阶梯：买够 minSeats 个席位即按 discountPercent 打折，取满足条件的最高档。 */
export const planSeatTierSchema = z.object({
  minSeats: z.number().int().min(1).max(10000),
  discountPercent: z.number().int().min(0).max(100),
});

export const entitlementPlanSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  audience: z.string(),
  audienceLabel: z.string(),
  description: z.string(),
  priceMonthly: z.number(),
  priceYearly: z.number(),
  yearlyDiscountPercent: z.number().int(),
  billingCycles: z.array(z.enum(PLAN_BILLING_CYCLES)),
  seatEnabled: z.boolean(),
  minSeats: z.number().int(),
  maxSeats: z.number().int(),
  seatTiers: z.array(planSeatTierSchema),
  userRewardKind: z.enum(PLAN_REWARD_KINDS),
  userRewardValue: z.number(),
  agentRewardKind: z.enum(PLAN_REWARD_KINDS),
  agentRewardValue: z.number(),
  status: z.string(),
  quotas: z.array(entitlementQuotaSchema),
  updatedAt: z.string(),
});
export type EntitlementPlan = z.infer<typeof entitlementPlanSchema>;

export const saveEntitlementPlanBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(1).max(64),
  audience: z.enum(ENTITLEMENT_AUDIENCES).default("ENTERPRISE"),
  description: z.string().max(500).default(""),
  priceMonthly: z.number().min(0).default(0),
  priceYearly: z.number().min(0).default(0),
  yearlyDiscountPercent: z.number().int().min(0).max(100).default(0),
  billingCycles: z.array(z.enum(PLAN_BILLING_CYCLES)).min(1).default(["MONTH"]),
  seatEnabled: z.boolean().default(false),
  minSeats: z.number().int().min(1).max(10000).default(1),
  maxSeats: z.number().int().min(1).max(10000).default(100),
  seatTiers: z.array(planSeatTierSchema).max(12).default([]),
  userRewardKind: z.enum(PLAN_REWARD_KINDS).default("FIXED"),
  userRewardValue: z.number().min(0).default(0),
  agentRewardKind: z.enum(PLAN_REWARD_KINDS).default("PERCENT"),
  agentRewardValue: z.number().min(0).default(0),
  status: z.enum(["ACTIVE", "ARCHIVED"]).default("ACTIVE"),
  quotas: z
    .array(
      z.object({
        featureCode: z.string().trim().min(1).max(64),
        access: z.enum(["allowed", "denied"]).default("allowed"),
        limitCount: z.number().int().min(-1).default(-1),
        unit: z.string().max(16).default(""),
        note: z.string().max(200).default(""),
      }),
    )
    .max(300)
    .default([]),
});

export const orgEntitlementSchema = z.object({
  orgType: z.string(),
  orgUserId: z.string(),
  planCode: z.string(),
  planName: z.string(),
  audience: z.string(),
  source: z.string(),
  status: z.string(),
  startedAt: z.string(),
  expiresAt: z.string(),
  quotas: z.array(
    entitlementQuotaSchema.extend({
      usedCount: z.number().int(),
      period: z.string(),
    }),
  ),
});
export type OrgEntitlement = z.infer<typeof orgEntitlementSchema>;

export const assignEntitlementBodySchema = z.object({
  orgUserId: z.string().trim().max(64).default(""),
  planCode: z.string().trim().min(1).max(32),
  expiresAt: z.string().max(32).default(""),
});

// ---------------------------------------------------------------------------
// 账号套餐订阅（月/年 + 席位包）
// ---------------------------------------------------------------------------

export const SUBSCRIPTION_PAY_METHODS = ["POINTS", "WECHAT", "STRIPE"] as const;
export const SUBSCRIPTION_PAY_METHOD_LABELS: Record<string, string> = {
  POINTS: "积分钱包",
  WECHAT: "微信支付",
  STRIPE: "Stripe",
};
export const SUBSCRIPTION_STATUSES = [
  "CREATED",
  "PAID",
  "ACTIVATED",
  "CLOSED",
  "REFUNDED",
] as const;
export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  CREATED: "待支付",
  PAID: "已支付",
  ACTIVATED: "已开通",
  CLOSED: "已关闭",
  REFUNDED: "已退款",
};
export const SUBSCRIPTION_PERIOD_STATUSES = [
  "ACTIVE",
  "GRACE",
  "EXPIRED",
] as const;
export const SUBSCRIPTION_PERIOD_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "生效中",
  GRACE: "宽限期（只读）",
  EXPIRED: "已到期",
};

export const subscriptionSeatSchema = z.object({
  id: z.number(),
  seatNo: z.number().int(),
  planCode: z.string(),
  memberUserId: z.string(),
  memberUsername: z.string(),
  status: z.enum(["OPEN", "BOUND", "REVOKED"]),
  boundAt: z.string(),
  expiresAt: z.string(),
});
export type SubscriptionSeat = z.infer<typeof subscriptionSeatSchema>;

export const subscriptionOrderSchema = z.object({
  id: z.number(),
  orderNo: z.string(),
  userId: z.string(),
  planCode: z.string(),
  planName: z.string(),
  cycle: z.enum(PLAN_BILLING_CYCLES),
  seats: z.number().int(),
  unitPriceCents: z.number().int(),
  discountPercent: z.number().int(),
  totalCents: z.number().int(),
  currency: z.string(),
  payMethod: z.enum(SUBSCRIPTION_PAY_METHODS),
  pointsAmount: z.number(),
  channel: z.string(),
  agentUserId: z.string(),
  status: z.enum(SUBSCRIPTION_STATUSES),
  periodStart: z.string(),
  periodEnd: z.string(),
  paidAt: z.string(),
  activatedAt: z.string(),
  remark: z.string(),
  createdAt: z.string(),
  seatsDetail: z.array(subscriptionSeatSchema),
});
export type SubscriptionOrder = z.infer<typeof subscriptionOrderSchema>;

/** 下单试算：给前端实时显示单价 × 席位 × 折扣。 */
export const quoteSubscriptionBodySchema = z.object({
  planCode: z.string().trim().min(1).max(32),
  cycle: z.enum(PLAN_BILLING_CYCLES),
  seats: z.number().int().min(1).max(10000).default(1),
});
export const subscriptionQuoteSchema = z.object({
  planCode: z.string(),
  planName: z.string(),
  cycle: z.enum(PLAN_BILLING_CYCLES),
  seats: z.number().int(),
  unitPriceCents: z.number().int(),
  discountPercent: z.number().int(),
  totalCents: z.number().int(),
  currency: z.string(),
  /** 按当前汇率折算的积分价（积分钱包支付时展示） */
  pointsAmount: z.number(),
});
export type SubscriptionQuote = z.infer<typeof subscriptionQuoteSchema>;

/** 现金支付下单回执：微信返回扫码 / H5 链接；积分钱包支付时为空。 */
export const subscriptionCashPaySchema = z.object({
  channel: z.enum(["WECHAT"]),
  codeUrl: z.string(),
  h5Url: z.string(),
});

export const createSubscriptionOrderBodySchema = z.object({
  planCode: z.string().trim().min(1).max(32),
  cycle: z.enum(PLAN_BILLING_CYCLES),
  seats: z.number().int().min(1).max(10000).default(1),
  payMethod: z.enum(SUBSCRIPTION_PAY_METHODS).default("POINTS"),
});

/** 席位绑定：把订单里的一个席位绑到一个独立账号（独立登录、独立数据；不绑子账号）。 */
export const bindSubscriptionSeatBodySchema = z.object({
  orderId: z.number().int().positive(),
  seatNo: z.number().int().positive(),
  memberUserId: z.string().trim().min(1).max(64),
});

export const mySubscriptionPeriodSchema = z.object({
  id: z.number(),
  planCode: z.string(),
  planName: z.string(),
  cycle: z.enum(PLAN_BILLING_CYCLES),
  startAt: z.string(),
  endAt: z.string(),
  graceEndAt: z.string(),
  status: z.enum(SUBSCRIPTION_PERIOD_STATUSES),
  /** 宽限期剩余天数（非宽限期为 0） */
  graceDaysLeft: z.number().int(),
});
export type MySubscriptionPeriod = z.infer<typeof mySubscriptionPeriodSchema>;

// ---------------------------------------------------------------------------
// 平台代理商
// ---------------------------------------------------------------------------

export const AGENT_STATUSES = ["ACTIVE", "SUSPENDED"] as const;
export const AGENT_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "正常",
  SUSPENDED: "已暂停",
};
export const AGENT_RELATIONS = ["REGISTERED", "AUTHORIZED"] as const;
export const AGENT_RELATION_LABELS: Record<string, string> = {
  REGISTERED: "代理商注册",
  AUTHORIZED: "管理员授权",
};

/** 代理商档案（平台后台维护 + 代理商本人查看）。 */
export const agentProfileSchema = z.object({
  id: z.number(),
  userId: z.string(),
  agentNo: z.string(),
  username: z.string(),
  orgName: z.string(),
  province: z.string(),
  city: z.string(),
  serviceRegions: z.array(z.object({ province: z.string(), city: z.string() })),
  commissionPercent: z.number(),
  openBonusPoints: z.number(),
  status: z.enum(AGENT_STATUSES),
  remark: z.string(),
  enterpriseCount: z.number().int(),
  createdAt: z.string(),
});
export type AgentProfile = z.infer<typeof agentProfileSchema>;

export const saveAgentProfileBodySchema = z.object({
  userId: z.string().trim().min(1).max(64),
  province: z.string().max(48).default(""),
  city: z.string().max(48).default(""),
  serviceRegions: z
    .array(z.object({ province: z.string().max(48), city: z.string().max(48) }))
    .max(200)
    .default([]),
  /** -1＝跟随全局配置 */
  commissionPercent: z.number().min(-1).max(100).default(-1),
  openBonusPoints: z.number().min(-1).default(-1),
  status: z.enum(AGENT_STATUSES).default("ACTIVE"),
  remark: z.string().max(300).default(""),
});

/** 代理商关联的企业（含切换许可状态）。 */
export const agentEnterpriseLinkSchema = z.object({
  id: z.number(),
  agentUserId: z.string(),
  enterpriseUserId: z.string(),
  enterpriseUsername: z.string(),
  enterpriseName: z.string(),
  relation: z.enum(AGENT_RELATIONS),
  switchAllowed: z.boolean(),
  status: z.string(),
  switchDisabledBy: z.string(),
  switchDisabledAt: z.string(),
  createdAt: z.string(),
});
export type AgentEnterpriseLink = z.infer<typeof agentEnterpriseLinkSchema>;

/** 代理商注册企业管理员：建号 + 企业档案 + 关联（relation=REGISTERED），invitedBy=代理商。 */
export const agentProvisionBodySchema = z.object({
  username: z.string().trim().min(3).max(32),
  email: z.string().trim().email().optional().or(z.literal("")),
  phone: z.string().trim().max(32).optional().or(z.literal("")),
  password: z.string().min(6).max(64),
  enterpriseName: z.string().trim().min(1).max(200),
  uscc: z.string().trim().min(1).max(32),
  subjectType: z.enum(["COMPANY", "INDIVIDUAL", "PERSONAL"]).default("COMPANY"),
  province: z.string().max(48).default(""),
  city: z.string().max(48).default(""),
  industry: z.string().max(100).default(""),
});

/** 代理商切换进入某企业管理员账号：返回新会话（代理身份 + 目标账号）。 */
export const agentSwitchBodySchema = z.object({
  enterpriseUserId: z.string().trim().min(1).max(64),
});
export const agentSwitchResultSchema = z.object({
  switched: z.boolean(),
  targetUserId: z.string(),
  targetUsername: z.string(),
  expiresAt: z.string(),
});
export type AgentSwitchResult = z.infer<typeof agentSwitchResultSchema>;

/** 管理员控制某代理商对本账号的切换许可。 */
export const setAgentSwitchBodySchema = z.object({
  agentUserId: z.string().trim().min(1).max(64),
  allowed: z.boolean(),
});

export const consumeEntitlementBodySchema = z.object({
  featureCode: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).default(1),
});

// ---------------------------------------------------------------------------
// B1#7 预约 / 忙闲
// ---------------------------------------------------------------------------

export const APPOINTMENT_PURPOSES = ["INTERVIEW", "SERVICE", "MEETING"] as const;
export const APPOINTMENT_PURPOSE_LABELS: Record<string, string> = {
  INTERVIEW: "面试",
  SERVICE: "客户会面",
  MEETING: "项目会议",
};
export const APPOINTMENT_STATUS_LABELS: Record<string, string> = {
  BOOKED: "已预约",
  DONE: "已完成",
  CANCELED: "已取消",
};

export const appointmentEventSchema = z.object({
  id: z.number(),
  slug: z.string(),
  title: z.string(),
  purpose: z.string(),
  purposeLabel: z.string(),
  durationMin: z.number(),
  bufferMin: z.number(),
  location: z.string(),
  description: z.string(),
  horizonDays: z.number(),
  active: z.boolean(),
  publicUrl: z.string(),
  upcomingSlots: z.number(),
  upcomingBookings: z.number(),
  createdAt: z.string(),
});
export type AppointmentEvent = z.infer<typeof appointmentEventSchema>;

export const appointmentSlotSchema = z.object({
  id: z.number(),
  eventId: z.number(),
  startAt: z.string(),
  endAt: z.string(),
  booked: z.boolean(),
});
export type AppointmentSlot = z.infer<typeof appointmentSlotSchema>;

export const appointmentBookingSchema = z.object({
  id: z.number(),
  eventId: z.number(),
  slotId: z.number(),
  name: z.string(),
  phone: z.string(),
  email: z.string(),
  company: z.string(),
  note: z.string(),
  refType: z.string(),
  refId: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  eventTitle: z.string(),
  createdAt: z.string(),
});
export type AppointmentBooking = z.infer<typeof appointmentBookingSchema>;

export const saveAppointmentEventBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  slug: z
    .string()
    .trim()
    .min(3)
    .max(48)
    .regex(/^[a-z0-9-]+$/)
    .default(""),
  title: z.string().trim().min(1).max(120),
  purpose: z.enum(APPOINTMENT_PURPOSES).default("MEETING"),
  durationMin: z.number().int().min(10).max(480).default(30),
  bufferMin: z.number().int().min(0).max(120).default(10),
  location: z.string().max(200).default(""),
  description: z.string().max(1000).default(""),
  horizonDays: z.number().int().min(1).max(180).default(30),
  active: z.boolean().default(true),
});

export const generateAppointmentSlotsBodySchema = z.object({
  eventId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  stepMin: z.number().int().min(5).max(240).default(30),
});

export const bookAppointmentBodySchema = z.object({
  slotId: z.number().int().positive(),
  name: z.string().trim().min(1).max(64),
  phone: z.string().max(32).default(""),
  email: z.string().max(120).default(""),
  company: z.string().max(120).default(""),
  note: z.string().max(1000).default(""),
  refType: z.string().max(24).default(""),
  refId: z.string().max(64).default(""),
});

// ---------------------------------------------------------------------------
// B1#10 邮件模板体系
// ---------------------------------------------------------------------------

export const emailTemplateVariableSchema = z.object({
  key: z.string().max(48),
  label: z.string().max(64),
  required: z.boolean().default(false),
});

export const emailTemplateSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  locale: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  variables: z.array(emailTemplateVariableSchema),
  enabled: z.boolean(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const saveEmailTemplateBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  code: z.string().trim().min(2).max(48),
  name: z.string().trim().min(1).max(80),
  locale: z.string().trim().min(2).max(16).default("zh-CN"),
  subject: z.string().trim().min(1).max(200),
  html: z.string().max(200000).default(""),
  text: z.string().max(20000).default(""),
  variables: z.array(emailTemplateVariableSchema).max(50).default([]),
  enabled: z.boolean().default(true),
});

export const previewEmailTemplateBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  subject: z.string().max(200).default(""),
  html: z.string().max(200000).default(""),
  text: z.string().max(20000).default(""),
  variables: jsonObject.default({}),
});
export const emailTemplatePreviewSchema = z.object({
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  missing: z.array(z.string()),
});

export const sendEmailTemplateBodySchema = z.object({
  id: z.number().int().positive(),
  mailboxId: z.number().int().positive(),
  to: z.string().trim().min(3).max(200),
  variables: jsonObject.default({}),
});

// ---------------------------------------------------------------------------
// B2#15 页面感知助手
// ---------------------------------------------------------------------------

export const assistantAskBodySchema = z.object({
  route: z.string().trim().min(1).max(200),
  entityType: z.string().max(32).default(""),
  entityId: z.string().max(64).default(""),
  question: z.string().trim().min(1).max(1000),
  model: z.string().max(128).default(""),
  channelId: z.number().int().min(0).default(0),
});

export const assistantAnswerSchema = z.object({
  answer: z.string(),
  model: z.string(),
  source: z.string(),
  context: z.array(z.object({ label: z.string(), value: z.string() })),
  /** 命中的场景助手（docs §11.2）；未登记页面为空串。 */
  scenarioKey: z.string(),
  scenarioTitle: z.string(),
  capabilities: z.array(z.string()),
  boundaries: z.array(z.string()),
});

export const assistantHistoryRowSchema = z.object({
  id: z.number(),
  route: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  question: z.string(),
  answer: z.string(),
  model: z.string(),
  createdAt: z.string(),
});

export const assistantRegistryRowSchema = z.object({
  route: z.string(),
  title: z.string(),
  domain: z.string(),
  entityType: z.string(),
  scenarioKey: z.string(),
  scenarioTitle: z.string(),
  capabilities: z.array(z.string()),
  boundaries: z.array(z.string()),
  /** 是否支持从会议记录/邮件提取行动项 */
  extract: z.boolean(),
});

/** 会议/邮件行动项提取：只处理用户粘贴/选定的文本，产出待确认任务。 */
export const assistantExtractActionsBodySchema = z.object({
  sourceType: z.enum(["MEETING", "MAIL"]).default("MEETING"),
  sourceRef: z.string().max(64).default(""),
  text: z.string().trim().min(1).max(20000),
  assigneeUserId: z.string().max(64).default(""),
  model: z.string().max(128).default(""),
  channelId: z.number().int().min(0).default(0),
});

export const assistantExtractResultSchema = z.object({
  source: z.string(),
  total: z.number(),
  items: z.array(
    z.object({ id: z.number(), title: z.string(), dueAt: z.string() }),
  ),
});

// ---------------------------------------------------------------------------
// B2#16 会话语音转写
// ---------------------------------------------------------------------------

export const AI_TRANSCRIPT_TARGETS = ["INTERVIEW", "MEETING", "SERVICE", "OTHER"] as const;
export const AI_TRANSCRIPT_TARGET_LABELS: Record<string, string> = {
  INTERVIEW: "面试",
  MEETING: "会议",
  SERVICE: "客服会话",
  OTHER: "其他",
};

export const aiTranscriptSchema = z.object({
  id: z.number(),
  targetType: z.string(),
  targetTypeLabel: z.string(),
  targetId: z.number(),
  title: z.string(),
  audioName: z.string(),
  durationSec: z.number(),
  language: z.string(),
  transcript: z.string(),
  summary: z.string(),
  insights: jsonObject,
  model: z.string(),
  status: z.string(),
  createdAt: z.string(),
});
export type AiTranscript = z.infer<typeof aiTranscriptSchema>;

export const createTranscriptBodySchema = z.object({
  title: z.string().trim().min(1).max(120),
  targetType: z.enum(AI_TRANSCRIPT_TARGETS).default("OTHER"),
  targetId: z.number().int().min(0).default(0),
  mediaUrl: z.string().trim().min(1).max(2000),
  audioName: z.string().max(200).default(""),
  durationSec: z.number().int().min(0).default(0),
  language: z.string().max(16).default("zh"),
});

export const summarizeTranscriptBodySchema = z.object({
  prompt: z.string().max(2000).default(""),
});

export const applyTranscriptBodySchema = z.object({
  interviewId: z.number().int().positive(),
  interviewerUserId: z.string().max(64).default(""),
});

// ---------------------------------------------------------------------------
// B3#18 报价单 PDF 与发送跟踪
// ---------------------------------------------------------------------------

export const quotationDocumentSchema = z.object({
  fileName: z.string(),
  contentType: z.string(),
  base64: z.string(),
});

export const sendQuotationBodySchema = z.object({
  customerName: z.string().max(120).default(""),
  note: z.string().max(1000).default(""),
  templateCode: z.enum(["CLASSIC", "MODERN", "MINIMAL"]).default("CLASSIC"),
});

export const sendQuotationResultSchema = z.object({
  publicToken: z.string(),
  publicUrl: z.string(),
  sentAt: z.string(),
});

export const quotationTrackingRowSchema = z.object({
  id: z.number(),
  name: z.string(),
  customerName: z.string(),
  amount: z.number(),
  sentAt: z.string(),
  readAt: z.string(),
  viewCount: z.number(),
  publicUrl: z.string(),
  opportunityId: z.number(),
});

// ---------------------------------------------------------------------------
// B3#21 工时修改审计
// ---------------------------------------------------------------------------

export const timeAuditRowSchema = z.object({
  id: z.number(),
  timeLogId: z.number(),
  action: z.string(),
  actionLabel: z.string(),
  editorId: z.string(),
  before: jsonObject,
  after: jsonObject,
  reason: z.string(),
  createdAt: z.string(),
});
export type TimeAuditRow = z.infer<typeof timeAuditRowSchema>;

export const timeAuditSummaryRowSchema = z.object({
  editorId: z.string(),
  edits: z.number(),
  deletes: z.number(),
  minutesDelta: z.number(),
});

// ---------------------------------------------------------------------------
// B3#22① 促销码
// ---------------------------------------------------------------------------

export const PROMO_KIND_LABELS: Record<string, string> = {
  FIXED: "固定积分",
  PERCENT: "按比例返积分",
};

export const promoCodeSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  kind: z.string(),
  kindLabel: z.string(),
  value: z.number(),
  minAmount: z.number(),
  maxRedemptions: z.number(),
  redeemedCount: z.number(),
  perUserLimit: z.number(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  /** POINTS 兑积分 | CARD 兑时长卡 */
  assetType: z.string().default("POINTS"),
  /** assetType=CARD 时绑定的卡规格 code */
  cardCode: z.string().default(""),
  /** 卡名快照，管理表格直接显示「兑的是哪张卡」 */
  cardName: z.string().default(""),
  createdAt: z.string(),
});
export type PromoCode = z.infer<typeof promoCodeSchema>;

export const savePromoCodeBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  code: z.string().trim().min(3).max(32),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["FIXED", "PERCENT"]).default("FIXED"),
  value: z.number().min(0),
  minAmount: z.number().min(0).default(0),
  maxRedemptions: z.number().int().min(0).default(0),
  perUserLimit: z.number().int().min(1).max(100).default(1),
  startsAt: z.string().max(32).default(""),
  endsAt: z.string().max(32).default(""),
  status: z.enum(["ACTIVE", "DISABLED"]).default("ACTIVE"),
  assetType: z.enum(["POINTS", "CARD"]).default("POINTS"),
  cardCode: z.string().trim().max(32).default(""),
});

export const redeemPromoBodySchema = z.object({
  code: z.string().trim().min(1).max(32),
  amount: z.number().min(0).default(0),
});
export const redeemPromoResultSchema = z.object({
  points: z.number(),
  balance: z.number(),
  promoCode: z.string(),
  promoName: z.string(),
  /** POINTS 兑积分（存量码默认）| CARD 兑时长卡；旧客户端忽略此字段仍读得到积分文案。 */
  assetType: z.string().default("POINTS"),
  /** assetType=CARD 时的发卡结果；积分码为 null。 */
  card: z
    .object({
      cardId: z.number(),
      name: z.string(),
      modelKey: z.string(),
      modelName: z.string(),
      unit: z.string(),
      quota: z.number(),
      quotaLabel: z.string(),
      validDays: z.number().int(),
      expiresAt: z.string(),
    })
    .nullable(),
});

// ---------------------------------------------------------------------------
// 时长卡（日卡 / 30 天卡）：卡规格目录、用户卡、兑换订单与消耗进度
// ---------------------------------------------------------------------------

/** 卡的量纲只能来自模型目录的 billingUnit；`call` 无「量」可表达，不允许建卡。 */
export const CARD_BILLING_UNITS = ["token", "image", "second"] as const;
export const CARD_BILLING_UNIT_LABELS: Record<string, string> = {
  token: "tokens",
  image: "张",
  second: "秒",
};
export const CARD_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "生效中",
  EXHAUSTED: "已用尽",
  EXPIRED: "已过期",
  REVOKED: "已撤销",
};
export const CARD_SOURCE_LABELS: Record<string, string> = {
  REDEEM: "兑换码",
  POINTS: "积分兑换",
  CASH: "现金购买",
  ADMIN: "平台发放",
};
export const CARD_ORDER_KIND_LABELS: Record<string, string> = {
  CARD_CASH: "日卡购买",
  CARD_CODE: "日卡兑换",
  CARD_POINTS: "积分兑换",
};
export const CARD_ORDER_STATUS_LABELS: Record<string, string> = {
  CREATED: "待支付",
  PAID: "已支付",
  ISSUED: "已发卡",
  CLOSED: "已关闭",
  FAILED: "失败",
  REFUNDED: "已退款",
};

/** 规格倍率行：match 写法与模型目录分档一致（如 { video_resolution: "720p" }）。 */
export const cardSpecMultiplierSchema = z.object({
  match: z.record(z.string(), z.string()),
  multiplier: z.number().min(0.001).max(1000),
});
export type CardSpecMultiplier = z.infer<typeof cardSpecMultiplierSchema>;

export const cardTemplateSchema = z.object({
  id: z.number(),
  code: z.string(),
  name: z.string(),
  catalogId: z.number(),
  provider: z.string(),
  modelKey: z.string(),
  modelName: z.string(),
  billingUnit: z.string(),
  billingUnitLabel: z.string(),
  quotaTotal: z.number(),
  /** 面向用户的额度读法：token 折算成「X 万 tokens」，其余按单位原样。 */
  quotaLabel: z.string(),
  validDays: z.number().int(),
  specMultipliers: z.array(cardSpecMultiplierSchema),
  pointsPrice: z.number(),
  cashCents: z.number(),
  /** 同一用户在该规格下最多持有几张（三入口合计）；0=不限 */
  perUserLimit: z.number().int(),
  status: z.string(),
  statusLabel: z.string(),
  sortOrder: z.number().int(),
  remark: z.string(),
  createdAt: z.string(),
});
export type CardTemplate = z.infer<typeof cardTemplateSchema>;

export const saveCardTemplateBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(1).max(80),
  catalogId: z.number().int().positive(),
  quotaTotal: z.number().positive(),
  validDays: z.number().int().min(1).max(3650).default(1),
  specMultipliers: z.array(cardSpecMultiplierSchema).max(20).default([]),
  pointsPrice: z.number().min(0).default(0),
  cashCents: z.number().int().min(0).default(0),
  /** 同一用户最多持有几张（0=不限）；兑换码/积分/现金三入口合计计数 */
  perUserLimit: z.number().int().min(0).max(100).default(0),
  status: z.enum(["ACTIVE", "DISABLED"]).default("ACTIVE"),
  sortOrder: z.number().int().min(0).default(0),
  remark: z.string().max(200).default(""),
});
export type SaveCardTemplateBody = z.infer<typeof saveCardTemplateBodySchema>;

export const myCardSchema = z.object({
  id: z.number(),
  templateCode: z.string(),
  name: z.string(),
  provider: z.string(),
  modelKey: z.string(),
  modelName: z.string(),
  billingUnit: z.string(),
  billingUnitLabel: z.string(),
  quotaTotal: z.number(),
  quotaUsed: z.number(),
  quotaRemaining: z.number(),
  /** 已用百分比（0-100，一位小数），进度条直接用。 */
  usedPercent: z.number(),
  quotaLabel: z.string(),
  usedLabel: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  source: z.string(),
  sourceLabel: z.string(),
  activatedAt: z.string(),
  expiresAt: z.string(),
  /** 距到期剩余（秒）；已过期/撤销为 0。 */
  secondsLeft: z.number(),
  createdAt: z.string(),
});
export type MyCard = z.infer<typeof myCardSchema>;

export const cardOrderSchema = z.object({
  orderNo: z.string(),
  kind: z.string(),
  kindLabel: z.string(),
  templateCode: z.string(),
  name: z.string(),
  billingUnit: z.string(),
  billingUnitLabel: z.string(),
  quotaTotal: z.number(),
  quotaLabel: z.string(),
  amountCents: z.number(),
  pointsAmount: z.number(),
  status: z.string(),
  statusLabel: z.string(),
  promoCode: z.string(),
  paidAt: z.string(),
  issuedAt: z.string(),
  failReason: z.string(),
  createdAt: z.string(),
  /** 关联卡的实时进度；未发卡（待支付/失败）为 null。 */
  card: myCardSchema.nullable(),
});
export type CardOrder = z.infer<typeof cardOrderSchema>;

/** 卡的逐次扣量明细：与 AI 用量同源（model_usage_logs.user_card_id）。 */
export const cardUsageSchema = z.object({
  id: z.number(),
  modelKey: z.string(),
  displayName: z.string(),
  source: z.string(),
  billingUnit: z.string(),
  cardDeduct: z.number(),
  deductLabel: z.string(),
  pointsCost: z.number(),
  elapsedMs: z.number(),
  message: z.string(),
  createdAt: z.string(),
});
export type CardUsageRow = z.infer<typeof cardUsageSchema>;

export const exchangeCardByPointsBodySchema = z.object({
  templateCode: z.string().trim().min(2).max(32),
});
export const exchangeCardByPointsResultSchema = z.object({
  orderNo: z.string(),
  pointsAmount: z.number(),
  balance: z.number(),
  card: myCardSchema,
});

export const createCardCashOrderBodySchema = z.object({
  templateCode: z.string().trim().min(2).max(32),
  channel: z.enum(["NATIVE", "H5"]).default("NATIVE"),
});
export const createCardCashOrderResultSchema = z.object({
  orderNo: z.string(),
  amountCents: z.number(),
  channel: z.string(),
  codeUrl: z.string(),
  h5Url: z.string(),
});

export const cardOrderQueryResultSchema = z.object({
  orderNo: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  amountCents: z.number(),
  issuedAt: z.string(),
  card: myCardSchema.nullable(),
});

export const revokeCardBodySchema = z.object({
  /** 敏感操作：沿用既有「管理员密码确认」口径。 */
  password: z.string().min(1).max(200),
  /** 是否按剩余比例补偿积分。 */
  compensate: z.boolean().default(false),
});
export const revokeCardResultSchema = z.object({
  card: myCardSchema,
  compensatedPoints: z.number(),
  balance: z.number(),
});

/** 零余额也能用的可用卡（临期优先），模型广场据此决定试用按钮是否灰掉。 */
export const usableCardSchema = z.object({
  cardId: z.number(),
  provider: z.string(),
  modelKey: z.string(),
  modelName: z.string(),
  name: z.string(),
  billingUnit: z.string(),
  billingUnitLabel: z.string(),
  quotaRemaining: z.number(),
  quotaLabel: z.string(),
  expiresAt: z.string(),
  secondsLeft: z.number(),
});
export type UsableCard = z.infer<typeof usableCardSchema>;


// ---------------------------------------------------------------------------
// B3#22② 售后状态机
// ---------------------------------------------------------------------------

export const AFTER_SALES_KIND_LABELS: Record<string, string> = {
  RETURN: "退货",
  REPAIR: "维修",
  REFUND: "退款",
  EXCHANGE: "换货",
};
export const AFTER_SALES_STATUS_LABELS: Record<string, string> = {
  PENDING: "待受理",
  REVIEWING: "处理中",
  APPROVED: "已同意",
  REJECTED: "已拒绝",
  RECEIVED: "已收货",
  SHIPPED: "已寄回",
  COMPLETED: "已完成",
  CANCELED: "已取消",
};

export const afterSalesEventSchema = z.object({
  id: z.number(),
  fromStatus: z.string(),
  toStatus: z.string(),
  note: z.string(),
  operatorId: z.string(),
  createdAt: z.string(),
});

export const afterSalesTicketSchema = z.object({
  id: z.number(),
  conversationId: z.number(),
  orderNo: z.string(),
  kind: z.string(),
  kindLabel: z.string(),
  reason: z.string(),
  amount: z.number(),
  contact: z.string(),
  note: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  assigneeUserId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  events: z.array(afterSalesEventSchema),
});
export type AfterSalesTicket = z.infer<typeof afterSalesTicketSchema>;

export const saveAfterSalesTicketBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  conversationId: z.number().int().min(0).default(0),
  orderNo: z.string().max(64).default(""),
  kind: z.enum(["RETURN", "REPAIR", "REFUND", "EXCHANGE"]).default("RETURN"),
  reason: z.string().max(500).default(""),
  amount: z.number().min(0).default(0),
  contact: z.string().max(80).default(""),
  note: z.string().max(1000).default(""),
  assigneeUserId: z.string().max(64).default(""),
});

export const advanceAfterSalesBodySchema = z.object({
  toStatus: z.enum([
    "PENDING",
    "REVIEWING",
    "APPROVED",
    "REJECTED",
    "RECEIVED",
    "SHIPPED",
    "COMPLETED",
    "CANCELED",
  ]),
  note: z.string().max(500).default(""),
});

// ---------------------------------------------------------------------------
// B3#22③ 服务评价
// ---------------------------------------------------------------------------

export const marketReviewSchema = z.object({
  id: z.number(),
  listingId: z.string(),
  listingType: z.string(),
  rating: z.number(),
  content: z.string(),
  reviewerName: z.string(),
  reviewerUserId: z.string(),
  orderRef: z.string(),
  status: z.string(),
  createdAt: z.string(),
});
export type MarketReview = z.infer<typeof marketReviewSchema>;

export const saveMarketReviewBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  listingId: z.string().trim().min(1).max(64),
  listingType: z.enum(["DEMAND", "SUPPLY"]).default("SUPPLY"),
  rating: z.number().int().min(1).max(5),
  content: z.string().max(1000).default(""),
  reviewerName: z.string().max(64).default(""),
  orderRef: z.string().max(64).default(""),
});

export const marketReviewSummarySchema = z.object({
  listingId: z.string(),
  listingType: z.string(),
  average: z.number(),
  count: z.number(),
  distribution: z.array(z.object({ rating: z.number(), count: z.number() })),
});

// ---------------------------------------------------------------------------
// B3#23 三方任务双向同步
// ---------------------------------------------------------------------------

export const TASK_SYNC_PROVIDERS = ["JIRA", "TEAMBITION", "TAPD"] as const;
export const TASK_SYNC_PROVIDER_LABELS: Record<string, string> = {
  JIRA: "Jira",
  TEAMBITION: "Teambition",
  TAPD: "TAPD",
};

export const taskSyncBindingSchema = z.object({
  id: z.number(),
  projectId: z.number(),
  projectName: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  baseUrl: z.string(),
  projectKey: z.string(),
  username: z.string(),
  hasToken: z.boolean(),
  enabled: z.boolean(),
  lastRunAt: z.string(),
  lastResult: z.string(),
  links: z.number(),
  updatedAt: z.string(),
});
export type TaskSyncBinding = z.infer<typeof taskSyncBindingSchema>;

export const saveTaskSyncBindingBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  projectId: z.number().int().positive(),
  provider: z.enum(TASK_SYNC_PROVIDERS),
  baseUrl: z.string().trim().min(1).max(300),
  projectKey: z.string().max(80).default(""),
  username: z.string().max(120).default(""),
  token: z.string().max(500).default(""),
  enabled: z.boolean().default(true),
});

export const runTaskSyncBodySchema = z.object({
  direction: z.enum(["PUSH", "PULL", "BOTH"]).default("BOTH"),
});

export const taskSyncRunSchema = z.object({
  id: z.number(),
  direction: z.string(),
  pushed: z.number(),
  pulled: z.number(),
  failed: z.number(),
  message: z.string(),
  createdAt: z.string(),
});

export const taskSyncLinkSchema = z.object({
  id: z.number(),
  taskId: z.number(),
  taskTitle: z.string(),
  remoteId: z.string(),
  remoteKey: z.string(),
  remoteStatus: z.string(),
  lastSyncedAt: z.string(),
});

// ---------------------------------------------------------------------------
// B3#26 条款接受留痕
// ---------------------------------------------------------------------------

export const TERMS_CATEGORIES = ["SERVICE", "PRIVACY", "REGISTRATION", "OTHER"] as const;
export const TERMS_CATEGORY_LABELS: Record<string, string> = {
  SERVICE: "服务协议",
  PRIVACY: "隐私政策",
  REGISTRATION: "注册协议",
  OTHER: "其他条款",
};

export const termsDocumentSchema = z.object({
  id: z.number(),
  code: z.string(),
  version: z.string(),
  title: z.string(),
  category: z.string(),
  categoryLabel: z.string(),
  content: z.string(),
  requireReaccept: z.boolean(),
  effectiveAt: z.string(),
  status: z.string(),
  acceptedCount: z.number(),
  myAccepted: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TermsDocument = z.infer<typeof termsDocumentSchema>;

export const saveTermsDocumentBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  code: z.string().trim().min(2).max(32),
  version: z.string().trim().min(1).max(24),
  title: z.string().trim().min(1).max(160),
  category: z.enum(TERMS_CATEGORIES).default("SERVICE"),
  content: z.string().min(1).max(200000),
  requireReaccept: z.boolean().default(true),
  effectiveAt: z.string().max(32).default(""),
  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).default("DRAFT"),
});

export const acceptTermsBodySchema = z.object({
  code: z.string().trim().min(1).max(32),
  version: z.string().trim().min(1).max(24),
});

export const termsAcceptanceSchema = z.object({
  id: z.number(),
  code: z.string(),
  version: z.string(),
  title: z.string(),
  acceptedAt: z.string(),
  ip: z.string(),
});

// ---------------------------------------------------------------------------
// B3#27 入职引导清单
// ---------------------------------------------------------------------------

export const ONBOARD_OWNER_ROLE_LABELS: Record<string, string> = {
  HR: "HR",
  IT: "IT",
  FINANCE: "财务",
  MANAGER: "直属主管",
  STAFF: "新员工",
};

export const onboardingTemplateItemSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  ownerRole: z.string(),
  ownerRoleLabel: z.string(),
  dueDays: z.number(),
  sort: z.number(),
});

export const onboardingTemplateSchema = z.object({
  id: z.number(),
  name: z.string(),
  kind: z.string(),
  kindLabel: z.string(),
  description: z.string(),
  active: z.boolean(),
  items: z.array(onboardingTemplateItemSchema),
  updatedAt: z.string(),
});
export type OnboardingTemplate = z.infer<typeof onboardingTemplateSchema>;

export const saveOnboardingTemplateBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["HIRE", "ADMIN", "OFFBOARD"]).default("HIRE"),
  description: z.string().max(500).default(""),
  active: z.boolean().default(true),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        description: z.string().max(500).default(""),
        ownerRole: z.enum(["HR", "IT", "FINANCE", "MANAGER", "STAFF"]).default("STAFF"),
        dueDays: z.number().int().min(0).max(365).default(3),
        sort: z.number().int().min(0).default(0),
      }),
    )
    .max(100)
    .default([]),
});

export const onboardingTaskSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  ownerRole: z.string(),
  ownerRoleLabel: z.string(),
  assigneeUserId: z.string(),
  dueAt: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  doneAt: z.string(),
  note: z.string(),
  sort: z.number(),
});

export const onboardingRunSchema = z.object({
  id: z.number(),
  templateId: z.number(),
  templateName: z.string(),
  staffUserId: z.string(),
  memberUserId: z.string(),
  offerId: z.number(),
  /** 入职后应开通的岗位（Offer 岗位快照），全部事项完成后按职能目录授权。 */
  positionName: z.string(),
  status: z.string(),
  statusLabel: z.string(),
  done: z.number(),
  total: z.number(),
  startedAt: z.string(),
  completedAt: z.string(),
  tasks: z.array(onboardingTaskSchema),
});
export type OnboardingRun = z.infer<typeof onboardingRunSchema>;

export const startOnboardingBodySchema = z.object({
  templateId: z.number().int().positive(),
  staffUserId: z.string().trim().min(1).max(64),
  memberUserId: z.string().max(64).default(""),
  offerId: z.number().int().min(0).default(0),
  /** 入职后应开通的岗位名称（需在本组织职能目录里才授权）。 */
  positionName: z.string().max(64).default(""),
});

export const completeOnboardingTaskBodySchema = z.object({
  status: z.enum(["TODO", "DONE", "SKIPPED"]).default("DONE"),
  note: z.string().max(500).default(""),
});

// ---------------------------------------------------------------------------
// B3#28 产品更新日志
// ---------------------------------------------------------------------------

export const CHANGELOG_CATEGORY_LABELS: Record<string, string> = {
  PRODUCT: "产品功能",
  MODULE: "模块更新",
  FIX: "问题修复",
  SECURITY: "安全更新",
};

export const changelogEntrySchema = z.object({
  id: z.number(),
  version: z.string(),
  title: z.string(),
  summary: z.string(),
  body: z.string(),
  category: z.string(),
  categoryLabel: z.string(),
  releasedAt: z.string(),
  status: z.string(),
  createdAt: z.string(),
});
export type ChangelogEntry = z.infer<typeof changelogEntrySchema>;

export const saveChangelogBodySchema = z.object({
  id: z.number().int().min(0).default(0),
  version: z.string().trim().min(1).max(32),
  title: z.string().trim().min(1).max(160),
  summary: z.string().max(5000).default(""),
  body: z.string().max(100000).default(""),
  category: z.enum(["PRODUCT", "MODULE", "FIX", "SECURITY"]).default("PRODUCT"),
  releasedAt: z.string().max(32).default(""),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("PUBLISHED"),
});

// ---------------------------------------------------------------------------
// B3#29 主体切换器
// ---------------------------------------------------------------------------

export const orgContextSchema = z.object({
  orgType: z.string(),
  orgUserId: z.string(),
  name: z.string(),
  roleLabel: z.string(),
  current: z.boolean(),
});
export type OrgContext = z.infer<typeof orgContextSchema>;

export const switchOrgContextBodySchema = z.object({
  orgType: z.enum(["ENTERPRISE", "PROVIDER"]),
  orgUserId: z.string().trim().min(1).max(64),
});

// ---------------------------------------------------------------------------
// B3#30 使用埋点
// ---------------------------------------------------------------------------

export const trackUsageBodySchema = z.object({
  event: z.string().trim().min(1).max(64),
  route: z.string().max(200).default(""),
  targetType: z.string().max(32).default(""),
  targetId: z.string().max(64).default(""),
  metadata: jsonObject.default({}),
});

export const usageEventSchema = z.object({
  id: z.number(),
  userId: z.string(),
  orgType: z.string(),
  orgUserId: z.string(),
  event: z.string(),
  route: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  metadata: jsonObject,
  createdAt: z.string(),
});

export const usageSummaryRowSchema = z.object({
  event: z.string(),
  count: z.number(),
  users: z.number(),
});

export const usageSettingsSchema = z.object({
  enabled: z.boolean(),
  retentionDays: z.number(),
});

export const saveUsageSettingsBodySchema = z.object({
  enabled: z.boolean().default(false),
  retentionDays: z.number().int().min(7).max(730).default(90),
});

// ---------------------------------------------------------------------------
// 端点注册
// ---------------------------------------------------------------------------

export const enterpriseGapEndpoints = {
  // B1#2 权益配额目录
  Plan_plans: {
    method: "get" as const,
    path: "/enterprise/entitlements/plans",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(entitlementPlanSchema)),
  },
  Plan_savePlan: {
    method: "post" as const,
    path: "/enterprise/entitlements/plans",
    params: z.object({}),
    query: emptyQuery,
    body: saveEntitlementPlanBodySchema,
    response: envelope(entitlementPlanSchema),
  },
  Plan_removePlan: {
    method: "post" as const,
    path: "/enterprise/entitlements/plans/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Plan_orgPlan: {
    method: "get" as const,
    path: "/enterprise/entitlements/org",
    params: z.object({}),
    query: z.object({ orgType: z.string().optional(), orgUserId: z.string().optional() }),
    body: z.undefined(),
    response: envelope(orgEntitlementSchema),
  },
  Plan_assign: {
    method: "post" as const,
    path: "/enterprise/entitlements/assign",
    params: z.object({}),
    query: emptyQuery,
    body: assignEntitlementBodySchema,
    response: envelope(orgEntitlementSchema),
  },
  Plan_consume: {
    method: "post" as const,
    path: "/enterprise/entitlements/consume",
    params: z.object({}),
    query: emptyQuery,
    body: consumeEntitlementBodySchema,
    response: envelope(
      z.object({ allowed: z.boolean(), used: z.number(), limit: z.number() }),
    ),
  },

  // 账号套餐订阅：月/年 + 席位包
  Plan_quote: {
    method: "post" as const,
    path: "/enterprise/subscriptions/quote",
    params: z.object({}),
    query: emptyQuery,
    body: quoteSubscriptionBodySchema,
    response: envelope(subscriptionQuoteSchema),
  },
  Plan_createOrder: {
    method: "post" as const,
    path: "/enterprise/subscriptions/orders",
    params: z.object({}),
    query: emptyQuery,
    body: createSubscriptionOrderBodySchema,
    response: envelope(
      subscriptionOrderSchema.extend({
        pay: subscriptionCashPaySchema.optional(),
      }),
    ),
  },
  Plan_myOrders: {
    method: "get" as const,
    path: "/enterprise/subscriptions/orders",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(subscriptionOrderSchema)),
  },
  Plan_queryOrder: {
    method: "post" as const,
    path: "/enterprise/subscriptions/orders/query",
    params: z.object({}),
    query: emptyQuery,
    body: z.object({ orderNo: z.string().trim().min(1).max(32) }),
    response: envelope(subscriptionOrderSchema),
  },
  Plan_myPeriods: {
    method: "get" as const,
    path: "/enterprise/subscriptions/periods",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(mySubscriptionPeriodSchema)),
  },
  Plan_bindSeat: {
    method: "post" as const,
    path: "/enterprise/subscriptions/seats/bind",
    params: z.object({}),
    query: emptyQuery,
    body: bindSubscriptionSeatBodySchema,
    response: envelope(subscriptionOrderSchema),
  },

  // 平台代理商
  Agent_directory: {
    method: "get" as const,
    path: "/enterprise/agents/directory",
    params: z.object({}),
    query: z.object({ province: z.string().optional(), city: z.string().optional(), keyword: z.string().optional() }),
    body: z.undefined(),
    response: envelope(z.array(agentProfileSchema)),
  },
  Agent_myProfile: {
    method: "get" as const,
    path: "/enterprise/agents/me",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(agentProfileSchema.nullable()),
  },
  Agent_myEnterprises: {
    method: "get" as const,
    path: "/enterprise/agents/enterprises",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(agentEnterpriseLinkSchema)),
  },
  Agent_linksForMe: {
    method: "get" as const,
    path: "/enterprise/agents/my-links",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(agentEnterpriseLinkSchema)),
  },
  Agent_provision: {
    method: "post" as const,
    path: "/enterprise/agents/provision",
    params: z.object({}),
    query: emptyQuery,
    body: agentProvisionBodySchema,
    response: envelope(agentEnterpriseLinkSchema),
  },
  Agent_switch: {
    method: "post" as const,
    path: "/enterprise/agents/switch",
    params: z.object({}),
    query: emptyQuery,
    body: agentSwitchBodySchema,
    response: envelope(agentSwitchResultSchema),
  },
  Agent_leave: {
    method: "post" as const,
    path: "/enterprise/agents/leave",
    params: z.object({}),
    query: emptyQuery,
    body: z.object({}),
    response: envelope(z.object({ left: z.boolean() })),
  },
  Agent_setSwitch: {
    method: "post" as const,
    path: "/enterprise/agents/switch-permission",
    params: z.object({}),
    query: emptyQuery,
    body: setAgentSwitchBodySchema,
    response: envelope(agentEnterpriseLinkSchema),
  },
  Agent_adminList: {
    method: "get" as const,
    path: "/enterprise/agents/admin/list",
    params: z.object({}),
    query: z.object({ province: z.string().optional(), city: z.string().optional(), keyword: z.string().optional() }),
    body: z.undefined(),
    response: envelope(z.array(agentProfileSchema)),
  },
  Agent_adminSave: {
    method: "post" as const,
    path: "/enterprise/agents/admin/save",
    params: z.object({}),
    query: emptyQuery,
    body: saveAgentProfileBodySchema,
    response: envelope(agentProfileSchema),
  },

  // B1#7 预约 / 忙闲
  Apt_events: {
    method: "get" as const,
    path: "/enterprise/appointments/events",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(appointmentEventSchema)),
  },
  Apt_saveEvent: {
    method: "post" as const,
    path: "/enterprise/appointments/events",
    params: z.object({}),
    query: emptyQuery,
    body: saveAppointmentEventBodySchema,
    response: envelope(appointmentEventSchema),
  },
  Apt_removeEvent: {
    method: "post" as const,
    path: "/enterprise/appointments/events/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Apt_slots: {
    method: "get" as const,
    path: "/enterprise/appointments/slots",
    params: z.object({}),
    query: z.object({
      eventId: z.coerce.number().int().positive(),
      from: z.string().optional(),
      to: z.string().optional(),
    }),
    body: z.undefined(),
    response: envelope(z.array(appointmentSlotSchema)),
  },
  Apt_generateSlots: {
    method: "post" as const,
    path: "/enterprise/appointments/slots/generate",
    params: z.object({}),
    query: emptyQuery,
    body: generateAppointmentSlotsBodySchema,
    response: envelope(z.array(appointmentSlotSchema)),
  },
  Apt_bookings: {
    method: "get" as const,
    path: "/enterprise/appointments/bookings",
    params: z.object({}),
    query: pageQuerySchema.extend({
      eventId: z.coerce.number().int().min(0).optional(),
      status: z.string().optional(),
    }),
    body: z.undefined(),
    response: envelope(pageSchema(appointmentBookingSchema)),
  },
  Apt_book: {
    method: "post" as const,
    path: "/enterprise/appointments/bookings",
    params: z.object({}),
    query: emptyQuery,
    body: bookAppointmentBodySchema,
    response: envelope(appointmentBookingSchema),
  },
  Apt_cancelBooking: {
    method: "post" as const,
    path: "/enterprise/appointments/bookings/cancel",
    params: z.object({}),
    query: emptyQuery,
    body: z.object({ id: z.number().int().positive(), note: z.string().max(500).default("") }),
    response: envelope(appointmentBookingSchema),
  },

  // B1#10 邮件模板体系
  MailTpl_templates: {
    method: "get" as const,
    path: "/enterprise/mail/templates",
    params: z.object({}),
    query: z.object({ q: z.string().optional() }),
    body: z.undefined(),
    response: envelope(z.array(emailTemplateSchema)),
  },
  MailTpl_template: {
    method: "get" as const,
    path: "/enterprise/mail/templates/:id",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(emailTemplateSchema),
  },
  MailTpl_saveTemplate: {
    method: "post" as const,
    path: "/enterprise/mail/templates",
    params: z.object({}),
    query: emptyQuery,
    body: saveEmailTemplateBodySchema,
    response: envelope(emailTemplateSchema),
  },
  MailTpl_removeTemplate: {
    method: "post" as const,
    path: "/enterprise/mail/templates/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  MailTpl_previewTemplate: {
    method: "post" as const,
    path: "/enterprise/mail/templates/preview",
    params: z.object({}),
    query: emptyQuery,
    body: previewEmailTemplateBodySchema,
    response: envelope(emailTemplatePreviewSchema),
  },
  MailTpl_sendTest: {
    method: "post" as const,
    path: "/enterprise/mail/templates/send",
    params: z.object({}),
    query: emptyQuery,
    body: sendEmailTemplateBodySchema,
    response: envelope(z.object({ sent: z.boolean(), savedTo: z.string() })),
  },

  // B2#15 页面感知助手
  Assistant_ask: {
    method: "post" as const,
    path: "/enterprise/assistant/ask",
    params: z.object({}),
    query: emptyQuery,
    body: assistantAskBodySchema,
    response: envelope(assistantAnswerSchema),
  },
  Assistant_history: {
    method: "get" as const,
    path: "/enterprise/assistant/history",
    params: z.object({}),
    query: pageQuerySchema,
    body: z.undefined(),
    response: envelope(pageSchema(assistantHistoryRowSchema)),
  },
  Assistant_registry: {
    method: "get" as const,
    path: "/enterprise/assistant/registry",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(assistantRegistryRowSchema)),
  },
  Assistant_extractActions: {
    method: "post" as const,
    path: "/enterprise/assistant/extract-actions",
    params: z.object({}),
    query: emptyQuery,
    body: assistantExtractActionsBodySchema,
    response: envelope(assistantExtractResultSchema),
  },

  // B2#16 会话语音转写
  Transcribe_transcripts: {
    method: "get" as const,
    path: "/enterprise/ai/transcripts",
    params: z.object({}),
    query: pageQuerySchema.extend({
      targetType: z.string().optional(),
      targetId: z.coerce.number().int().min(0).optional(),
    }),
    body: z.undefined(),
    response: envelope(pageSchema(aiTranscriptSchema)),
  },
  Transcribe_create: {
    method: "post" as const,
    path: "/enterprise/ai/transcripts",
    params: z.object({}),
    query: emptyQuery,
    body: createTranscriptBodySchema,
    response: envelope(aiTranscriptSchema),
  },
  Transcribe_transcript: {
    method: "get" as const,
    path: "/enterprise/ai/transcripts/:id",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(aiTranscriptSchema),
  },
  Transcribe_summarize: {
    method: "post" as const,
    path: "/enterprise/ai/transcripts/:id/summarize",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: summarizeTranscriptBodySchema,
    response: envelope(aiTranscriptSchema),
  },
  Transcribe_applyInterviewDraft: {
    method: "post" as const,
    path: "/enterprise/ai/transcripts/:id/apply-interview",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: applyTranscriptBodySchema,
    response: envelope(
      z.object({
        ratings: z.array(
          z.object({ dimension: z.string(), score: z.number(), note: z.string() }),
        ),
      }),
    ),
  },
  Transcribe_remove: {
    method: "post" as const,
    path: "/enterprise/ai/transcripts/:id/remove",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.object({}),
    response: envelope(z.object({ removed: z.boolean() })),
  },

  // B3#18 报价单 PDF 与发送跟踪
  Quote_document: {
    method: "get" as const,
    path: "/enterprise/crm/quotations/:id/document",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(quotationDocumentSchema),
  },
  Quote_send: {
    method: "post" as const,
    path: "/enterprise/crm/quotations/:id/send",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: sendQuotationBodySchema,
    response: envelope(sendQuotationResultSchema),
  },
  Quote_tracking: {
    method: "get" as const,
    path: "/enterprise/crm/quotations/tracking",
    params: z.object({}),
    query: pageQuerySchema,
    body: z.undefined(),
    response: envelope(pageSchema(quotationTrackingRowSchema)),
  },

  // B3#21 工时修改审计
  TimeAudit_edits: {
    method: "get" as const,
    path: "/enterprise/project/time-audit/edits",
    params: z.object({}),
    query: pageQuerySchema.extend({
      action: z.string().optional(),
      timeLogId: z.coerce.number().int().min(0).optional(),
    }),
    body: z.undefined(),
    response: envelope(pageSchema(timeAuditRowSchema)),
  },
  TimeAudit_summary: {
    method: "get" as const,
    path: "/enterprise/project/time-audit/summary",
    params: z.object({}),
    query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
    body: z.undefined(),
    response: envelope(z.array(timeAuditSummaryRowSchema)),
  },

  // B3#22① 促销码
  Promo_promoCodes: {
    method: "get" as const,
    path: "/enterprise/points/promos",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(promoCodeSchema)),
  },
  Promo_savePromoCode: {
    method: "post" as const,
    path: "/enterprise/points/promos",
    params: z.object({}),
    query: emptyQuery,
    body: savePromoCodeBodySchema,
    response: envelope(promoCodeSchema),
  },
  Promo_removePromoCode: {
    method: "post" as const,
    path: "/enterprise/points/promos/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Promo_redeem: {
    method: "post" as const,
    path: "/enterprise/points/promos/redeem",
    params: z.object({}),
    query: emptyQuery,
    body: redeemPromoBodySchema,
    response: envelope(redeemPromoResultSchema),
  },

  // 时长卡（日卡 / 30 天卡）：规格目录、我的卡、兑换订单与扣量明细
  Card_templates: {
    method: "get" as const,
    path: "/enterprise/points/cards",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(cardTemplateSchema)),
  },
  Card_myCards: {
    method: "get" as const,
    path: "/enterprise/points/my-cards",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(myCardSchema)),
  },
  /** 当前仍可扣的卡（临期优先），模型广场据此放行零余额用户。 */
  Card_usableCards: {
    method: "get" as const,
    path: "/enterprise/points/usable-cards",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(usableCardSchema)),
  },
  Card_orders: {
    method: "get" as const,
    path: "/enterprise/points/card-orders",
    params: z.object({}),
    query: pageQuerySchema.extend({ kind: z.string().optional() }),
    body: z.undefined(),
    response: envelope(pageSchema(cardOrderSchema)),
  },
  Card_orderUsage: {
    method: "get" as const,
    path: "/enterprise/points/card-orders/:orderNo/usage",
    params: z.object({ orderNo: z.string().min(1) }),
    query: pageQuerySchema,
    body: z.undefined(),
    response: envelope(pageSchema(cardUsageSchema)),
  },
  Card_exchangeByPoints: {
    method: "post" as const,
    path: "/enterprise/points/card-orders/points",
    params: z.object({}),
    query: emptyQuery,
    body: exchangeCardByPointsBodySchema,
    response: envelope(exchangeCardByPointsResultSchema),
  },
  Card_createCashOrder: {
    method: "post" as const,
    path: "/enterprise/points/card-orders/cash",
    params: z.object({}),
    query: emptyQuery,
    body: createCardCashOrderBodySchema,
    response: envelope(createCardCashOrderResultSchema),
  },
  Card_queryOrder: {
    method: "get" as const,
    path: "/enterprise/points/card-orders/:orderNo/query",
    params: z.object({ orderNo: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(cardOrderQueryResultSchema),
  },
  AdminCard_templates: {
    method: "get" as const,
    path: "/enterprise/admin/points/cards",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(cardTemplateSchema)),
  },
  AdminCard_saveTemplate: {
    method: "post" as const,
    path: "/enterprise/admin/points/cards",
    params: z.object({}),
    query: emptyQuery,
    body: saveCardTemplateBodySchema,
    response: envelope(cardTemplateSchema),
  },
  AdminCard_removeTemplate: {
    method: "delete" as const,
    path: "/enterprise/admin/points/cards/:code",
    params: z.object({ code: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.object({ removed: z.boolean() })),
  },
  AdminCard_revokeCard: {
    method: "post" as const,
    path: "/enterprise/admin/points/cards/:cardId/revoke",
    params: z.object({ cardId: z.string().min(1) }),
    query: emptyQuery,
    body: revokeCardBodySchema,
    response: envelope(revokeCardResultSchema),
  },

  // B3#22② 售后状态机
  AfterSales_tickets: {
    method: "get" as const,
    path: "/enterprise/service-desk/after-sales",
    params: z.object({}),
    query: pageQuerySchema.extend({ status: z.string().optional() }),
    body: z.undefined(),
    response: envelope(pageSchema(afterSalesTicketSchema)),
  },
  AfterSales_ticket: {
    method: "get" as const,
    path: "/enterprise/service-desk/after-sales/:id",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(afterSalesTicketSchema),
  },
  AfterSales_saveTicket: {
    method: "post" as const,
    path: "/enterprise/service-desk/after-sales",
    params: z.object({}),
    query: emptyQuery,
    body: saveAfterSalesTicketBodySchema,
    response: envelope(afterSalesTicketSchema),
  },
  AfterSales_advance: {
    method: "post" as const,
    path: "/enterprise/service-desk/after-sales/:id/advance",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: advanceAfterSalesBodySchema,
    response: envelope(afterSalesTicketSchema),
  },

  // B3#22③ 服务评价
  Review_reviews: {
    method: "get" as const,
    path: "/enterprise/market/reviews",
    params: z.object({}),
    query: pageQuerySchema.extend({
      listingId: z.string().optional(),
      listingType: z.string().optional(),
    }),
    body: z.undefined(),
    response: envelope(pageSchema(marketReviewSchema)),
  },
  Review_saveReview: {
    method: "post" as const,
    path: "/enterprise/market/reviews",
    params: z.object({}),
    query: emptyQuery,
    body: saveMarketReviewBodySchema,
    response: envelope(marketReviewSchema),
  },
  Review_removeReview: {
    method: "post" as const,
    path: "/enterprise/market/reviews/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Review_summary: {
    method: "get" as const,
    path: "/enterprise/market/reviews/summary",
    params: z.object({}),
    query: z.object({
      listingId: z.string().min(1),
      listingType: z.string().default("SUPPLY"),
    }),
    body: z.undefined(),
    response: envelope(marketReviewSummarySchema),
  },

  // B3#23 三方任务双向同步
  TaskSync_bindings: {
    method: "get" as const,
    path: "/enterprise/project/task-sync",
    params: z.object({}),
    query: z.object({ projectId: z.coerce.number().int().min(0).optional() }),
    body: z.undefined(),
    response: envelope(z.array(taskSyncBindingSchema)),
  },
  TaskSync_saveBinding: {
    method: "post" as const,
    path: "/enterprise/project/task-sync",
    params: z.object({}),
    query: emptyQuery,
    body: saveTaskSyncBindingBodySchema,
    response: envelope(taskSyncBindingSchema),
  },
  TaskSync_removeBinding: {
    method: "post" as const,
    path: "/enterprise/project/task-sync/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  TaskSync_run: {
    method: "post" as const,
    path: "/enterprise/project/task-sync/:id/run",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: runTaskSyncBodySchema,
    response: envelope(taskSyncRunSchema),
  },
  TaskSync_runs: {
    method: "get" as const,
    path: "/enterprise/project/task-sync/:id/runs",
    params: z.object({ id: z.string().min(1) }),
    query: pageQuerySchema,
    body: z.undefined(),
    response: envelope(pageSchema(taskSyncRunSchema)),
  },
  TaskSync_links: {
    method: "get" as const,
    path: "/enterprise/project/task-sync/:id/links",
    params: z.object({ id: z.string().min(1) }),
    query: pageQuerySchema,
    body: z.undefined(),
    response: envelope(pageSchema(taskSyncLinkSchema)),
  },

  // B3#26 条款接受留痕
  Terms_documents: {
    method: "get" as const,
    path: "/enterprise/terms/documents",
    params: z.object({}),
    query: z.object({ status: z.string().optional(), category: z.string().optional() }),
    body: z.undefined(),
    response: envelope(z.array(termsDocumentSchema)),
  },
  Terms_saveDocument: {
    method: "post" as const,
    path: "/enterprise/terms/documents",
    params: z.object({}),
    query: emptyQuery,
    body: saveTermsDocumentBodySchema,
    response: envelope(termsDocumentSchema),
  },
  Terms_removeDocument: {
    method: "post" as const,
    path: "/enterprise/terms/documents/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Terms_accept: {
    method: "post" as const,
    path: "/enterprise/terms/accept",
    params: z.object({}),
    query: emptyQuery,
    body: acceptTermsBodySchema,
    response: envelope(termsAcceptanceSchema),
  },
  Terms_my: {
    method: "get" as const,
    path: "/enterprise/terms/my",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(termsAcceptanceSchema)),
  },
  Terms_pending: {
    method: "get" as const,
    path: "/enterprise/terms/pending",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(termsDocumentSchema)),
  },

  // B3#27 入职引导清单
  Onboard_templates: {
    method: "get" as const,
    path: "/enterprise/hrm/onboarding/templates",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(onboardingTemplateSchema)),
  },
  Onboard_saveTemplate: {
    method: "post" as const,
    path: "/enterprise/hrm/onboarding/templates",
    params: z.object({}),
    query: emptyQuery,
    body: saveOnboardingTemplateBodySchema,
    response: envelope(onboardingTemplateSchema),
  },
  Onboard_removeTemplate: {
    method: "post" as const,
    path: "/enterprise/hrm/onboarding/templates/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },
  Onboard_runs: {
    method: "get" as const,
    path: "/enterprise/hrm/onboarding/runs",
    params: z.object({}),
    query: pageQuerySchema.extend({ status: z.string().optional() }),
    body: z.undefined(),
    response: envelope(pageSchema(onboardingRunSchema)),
  },
  Onboard_run: {
    method: "get" as const,
    path: "/enterprise/hrm/onboarding/runs/:id",
    params: z.object({ id: z.string().min(1) }),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(onboardingRunSchema),
  },
  Onboard_startRun: {
    method: "post" as const,
    path: "/enterprise/hrm/onboarding/runs",
    params: z.object({}),
    query: emptyQuery,
    body: startOnboardingBodySchema,
    response: envelope(onboardingRunSchema),
  },
  Onboard_completeTask: {
    method: "post" as const,
    path: "/enterprise/hrm/onboarding/tasks/:taskId/complete",
    params: z.object({ taskId: z.string().min(1) }),
    query: emptyQuery,
    body: completeOnboardingTaskBodySchema,
    response: envelope(onboardingRunSchema),
  },

  // B3#28 产品更新日志
  Changelog_entries: {
    method: "get" as const,
    path: "/enterprise/help/changelog",
    params: z.object({}),
    query: pageQuerySchema.extend({ status: z.string().optional() }),
    body: z.undefined(),
    response: envelope(pageSchema(changelogEntrySchema)),
  },
  Changelog_save: {
    method: "post" as const,
    path: "/enterprise/help/changelog",
    params: z.object({}),
    query: emptyQuery,
    body: saveChangelogBodySchema,
    response: envelope(changelogEntrySchema),
  },
  Changelog_remove: {
    method: "post" as const,
    path: "/enterprise/help/changelog/remove",
    params: z.object({}),
    query: emptyQuery,
    body: idBody,
    response: envelope(z.object({ removed: z.boolean() })),
  },

  // B3#29 主体切换器
  OrgCtx_contexts: {
    method: "get" as const,
    path: "/enterprise/org/contexts",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(z.array(orgContextSchema)),
  },
  OrgCtx_switch: {
    method: "post" as const,
    path: "/enterprise/org/contexts/switch",
    params: z.object({}),
    query: emptyQuery,
    body: switchOrgContextBodySchema,
    response: envelope(orgContextSchema),
  },

  // B3#30 使用埋点
  Usage_track: {
    method: "post" as const,
    path: "/enterprise/usage/track",
    params: z.object({}),
    query: emptyQuery,
    body: trackUsageBodySchema,
    response: envelope(z.object({ recorded: z.boolean() })),
  },
  Usage_events: {
    method: "get" as const,
    path: "/enterprise/usage/events",
    params: z.object({}),
    query: pageQuerySchema.extend({ event: z.string().optional(), userId: z.string().optional() }),
    body: z.undefined(),
    response: envelope(pageSchema(usageEventSchema)),
  },
  Usage_summary: {
    method: "get" as const,
    path: "/enterprise/usage/summary",
    params: z.object({}),
    query: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
    body: z.undefined(),
    response: envelope(
      z.object({
        total: z.number(),
        rows: z.array(usageSummaryRowSchema),
      }),
    ),
  },
  Usage_settings: {
    method: "get" as const,
    path: "/enterprise/usage/settings",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(usageSettingsSchema),
  },
  Usage_saveSettings: {
    method: "post" as const,
    path: "/enterprise/usage/settings",
    params: z.object({}),
    query: emptyQuery,
    body: saveUsageSettingsBodySchema,
    response: envelope(usageSettingsSchema),
  },
} as const;

export type EnterpriseGapEndpoints = typeof enterpriseGapEndpoints;
