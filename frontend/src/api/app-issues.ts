import { endpoints } from "@enterprise/contracts";
import { endpoint } from "./endpoint";

/**
 * AWBotDSH 问题反馈 API：
 * - report：客户端上报报错（由客户端调用，管理后台只读）；
 * - page：平台管理后台合并列表（建议 + 报错）。
 */
export type AppIssueItem = NonNullable<
  import("@enterprise/contracts").EndpointResponse<"AdminAppIssue_page">["data"]
>["items"][number];

export type AppIssueErrorItem = Extract<AppIssueItem, { category: "error" }>;
export type AppIssueSuggestionItem = Extract<
  AppIssueItem,
  { category: "suggestion" }
>;

export const appIssuesApi = {
  report: endpoint(endpoints.ClientError_report),
  page: endpoint(endpoints.AdminAppIssue_page),
};
