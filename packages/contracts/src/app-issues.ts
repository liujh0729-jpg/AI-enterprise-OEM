import { z } from "zod";

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ code: z.number(), message: z.string(), data: data.nullable() });
const emptyQuery = z.object({});

/**
 * AWBotDSH 问题反馈：两类记录合并到同一个后台板块查看。
 * - error（报错）：客户端出错时自动上报，落 app_error_reports；
 * - suggestion（建议）：用户手动提交，落 app_suggestions（见 feedback.ts）。
 */
export const APP_ISSUE_CATEGORIES = ["error", "suggestion"] as const;
/** 后台列表筛选：全部 / 报错 / 建议。 */
export const APP_ISSUE_FILTERS = ["all", ...APP_ISSUE_CATEGORIES] as const;
export type AppIssueCategory = (typeof APP_ISSUE_CATEGORIES)[number];
export type AppIssueFilter = (typeof APP_ISSUE_FILTERS)[number];

/**
 * AWBotDSH 客户端报错上报：模块 + 错误正文，其余均为客户端运行环境元数据（可选）。
 * 与提建议共用同一套 Bearer 登录态；同一 (userId, clientRequestId) 重试只落一条。
 */
export const clientErrorReportSchema = z.object({
  /** 出错功能模块（如「模型设置」「文件下载」）。 */
  module: z.string().trim().min(1).max(80),
  /** 错误正文（摘要或错误消息）。 */
  content: z.string().trim().min(1).max(4000),
  /** 客户端幂等键：同一次上报重试只落一条记录。 */
  clientRequestId: z.string().trim().max(64).optional(),
  /** 客户端版本号。 */
  clientVersion: z.string().trim().max(64).optional(),
  /** 运行平台（如 win32 / darwin / linux）。 */
  platform: z.string().trim().max(64).optional(),
  /** 错误堆栈。 */
  stack: z.string().trim().max(8000).optional(),
  /** 附加上下文详情（JSON 文本）。 */
  detail: z.string().trim().max(16000).optional(),
});

export type ClientErrorReportInput = z.infer<typeof clientErrorReportSchema>;

export const clientErrorReportResultSchema = z.object({
  id: z.number(),
  /** 记录是否已成功落库。 */
  stored: z.boolean(),
  /** 面向用户的结果说明。 */
  message: z.string(),
});

export type ClientErrorReportResult = z.infer<
  typeof clientErrorReportResultSchema
>;

/** 后台问题列表公共字段：报错与建议同形，报错额外带运行环境元数据。 */
const appIssueBaseSchema = z.object({
  id: z.number(),
  category: z.enum(APP_ISSUE_CATEGORIES),
  module: z.string(),
  content: z.string(),
  username: z.string(),
  userId: z.string(),
  createdAt: z.string(),
});

/** 后台「建议」行：来自 app_suggestions，带上 AI 客服投递状态。 */
export const appIssueSuggestionSchema = appIssueBaseSchema.extend({
  category: z.literal("suggestion"),
  /** AI 客服会话编号；未投递时为 0。 */
  deskConversationId: z.number(),
  /** SYNCED | PENDING | FAILED */
  syncStatus: z.string(),
  syncError: z.string(),
});

/** 后台「报错」行：来自 app_error_reports，带客户端运行环境元数据。 */
export const appIssueErrorSchema = appIssueBaseSchema.extend({
  category: z.literal("error"),
  clientRequestId: z.string(),
  clientVersion: z.string(),
  platform: z.string(),
  stack: z.string(),
  detail: z.string(),
});

/** 后台问题列表行：同一页可能混两类（category=all），用 category 区分。 */
export const appIssueRowSchema = z.union([
  appIssueSuggestionSchema,
  appIssueErrorSchema,
]);
export type AppIssueRow = z.infer<typeof appIssueRowSchema>;

export type AppIssueErrorRow = z.infer<typeof appIssueErrorSchema>;
export type AppIssueSuggestionRow = z.infer<typeof appIssueSuggestionSchema>;

export const appIssuePageSchema = z.object({
  items: z.array(appIssueRowSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});
export type AppIssuePage = z.infer<typeof appIssuePageSchema>;

export const appIssueEndpoints = {
  /**
   * AWBotDSH 客户端报错上报（任意登录账号，与 Feedback_suggest 同一 Bearer 登录态）。
   * 按 (userId, clientRequestId) 幂等，重试返回已有记录。
   */
  ClientError_report: {
    method: "post" as const,
    path: "/enterprise/client-errors",
    params: z.object({}),
    query: emptyQuery,
    body: clientErrorReportSchema,
    response: envelope(clientErrorReportResultSchema),
  },
  /**
   * 平台管理后台「问题反馈」列表：合并「建议」（app_suggestions）与「报错」（app_error_reports），
   * 仅平台管理员可读（requireAdmin）。category 默认 all，keyword 匹配模块 / 内容 / 提交人。
   */
  AdminAppIssue_page: {
    method: "get" as const,
    path: "/enterprise/admin/app-issues",
    params: z.object({}),
    query: z.object({
      category: z.enum(APP_ISSUE_FILTERS).default("all"),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().positive().max(200).default(20),
      keyword: z.string().trim().max(200).optional(),
    }),
    body: z.undefined(),
    response: envelope(appIssuePageSchema),
  },
};
