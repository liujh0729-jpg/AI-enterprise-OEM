import {
  apLocatorSchema,
  apOperationLabels,
  apOperationSchema,
  apPlatformLabels,
  apPlatformSchema,
  apSettleStateSchema,
  apSourceSchema,
  type ApBillingUnit,
  type ApInterface,
  type ApLocator,
  type ApOperation,
  type ApPlatform,
  type ApPrice,
  type ApSettleState,
  type ApSource,
} from "@enterprise/contracts";
import { UNIT_SUFFIX, cardMoney, money, points } from "./model-plaza-pricing";

/**
 * API 广场的展示口径：平台/操作/定位方式标签、价格单元格、结算态文案与色、调用示例。
 * 通用金额格式化复用模型广场（money / cardMoney / points）；积分一律 4 位小数。
 * 平台与操作中文标签直接复用契约导出的 apPlatformLabels / apOperationLabels，页面不再抄表。
 */

export const AP_PLATFORM_LABEL = apPlatformLabels;
export const AP_OPERATION_LABEL = apOperationLabels;

/** 定位方式：决定试用表单收 ID 还是 URL（枚举值以契约为准，这里只补中文）。 */
export const AP_LOCATOR_LABEL: Record<ApLocator, string> = {
  id: "按 ID",
  url: "按链接",
  keyword: "按关键词",
  id_or_url: "ID 或链接",
};

export const AP_SOURCE_LABEL: Record<ApSource, string> = {
  IN_APP: "站内试用",
  API: "对外 API",
  DSH: "AWBotDSH",
};

export const AP_PLATFORM_COLOR: Record<ApPlatform, string> = {
  xhs: "red",
  dy: "geekblue",
  wx: "green",
  google: "gold",
};

export const AP_OPERATION_COLOR: Record<ApOperation, string> = {
  search: "blue",
  detail: "purple",
  account_list: "cyan",
  comments: "orange",
};

/** 筛选器选项：枚举值一律取自契约 schema，不在前端另立清单。 */
export const AP_PLATFORM_OPTIONS = apPlatformSchema.options.map((value) => ({
  value,
  label: apPlatformLabels[value],
}));
export const AP_OPERATION_OPTIONS = apOperationSchema.options.map((value) => ({
  value,
  label: apOperationLabels[value],
}));
export const AP_LOCATOR_OPTIONS = apLocatorSchema.options.map((value) => ({
  value,
  label: AP_LOCATOR_LABEL[value],
}));
export const AP_SOURCE_OPTIONS = apSourceSchema.options.map((value) => ({
  value,
  label: AP_SOURCE_LABEL[value],
}));
export const AP_SETTLE_OPTIONS = apSettleStateSchema.options.map((value) => ({
  value,
  label: settleStateView(value).label,
}));

/**
 * 结算态视图：PENDING / UNKNOWN 必须带行内解释（用户投诉高发点，不藏）。
 * FREE 命中每日免费额度；SETTLED 已扣分；PENDING 上游结算中（保留扣分，不会重复扣）；
 * REFUNDED 明确失败已冲回；UNKNOWN 多次对账仍不确定，需人工核对。
 */
export function settleStateView(state: ApSettleState): {
  label: string;
  color: string;
  note: string;
} {
  switch (state) {
    case "FREE":
      return {
        label: "免费额度",
        color: "green",
        note: "本次命中每日免费额度，未扣积分。",
      };
    case "SETTLED":
      return { label: "已扣分", color: "blue", note: "已按目录价扣分结算。" };
    case "PENDING":
      return {
        label: "待核销",
        color: "orange",
        note: "上游正在结算，本次扣分已保留；核实成功后不会重复扣分。",
      };
    case "REFUNDED":
      return {
        label: "已冲回",
        color: "default",
        note: "上游明确失败，本次扣分已全额冲回。",
      };
    case "UNKNOWN":
      return {
        label: "待人工核对",
        color: "red",
        note: "多次对账仍无法确定结果，需人工核对；核对期间保留扣分、不会重复扣。",
      };
  }
}

/** 积分 4 位小数（API 广场口径）；非有限值显示「—」，不出现 NaN / undefined / 空串。 */
export function apPoints(value: number | null | undefined) {
  return Number.isFinite(Number(value)) ? points(Number(value), 4) : "—";
}

/** 人民币按全站 money 口径（¥ + 4 位小数）；缺失显示「—」。 */
export function apMoney(value: number | null | undefined) {
  return Number.isFinite(Number(value)) ? money(Number(value)) : "—";
}

/** 卡片价格对：积分价为主、元价为辅，都带「/次」等单位后缀。 */
export function apPricePair(price: ApPrice, billingUnit: ApBillingUnit) {
  const suffix = UNIT_SUFFIX[billingUnit] || `/${billingUnit}`;
  return {
    points: `${points(price.unitPoints, 4)} 积分${suffix}`,
    rmb: `${cardMoney(price.unitRmb)} 元${suffix}`,
    minimum:
      price.minimumRmb > 0
        ? `单次最低 ${cardMoney(price.minimumRmb)} 元`
        : "",
  };
}

/** 免费额度角标文案：freeCallsDaily>0 才有内容。 */
export function apFreeQuotaText(iface: ApInterface) {
  if (!iface.price.freeCallsDaily) return "";
  return `今日免费 ${iface.price.freeCallsDaily} 次，已用 ${iface.myFreeToday}`;
}

/** 近 7 天用量文案。 */
export function apUsage7dText(iface: ApInterface) {
  return iface.myUsage7d.calls
    ? `近 7 天 ${iface.myUsage7d.calls} 次 · ${points(iface.myUsage7d.pointsCost, 4)} 积分`
    : "近 7 天未调用";
}

/** 计费的三条硬口径，试用抽屉 / 详情抽屉 / 台账说明统一引用，措辞保持一致。 */
export const AP_BILLING_FACTS = [
  "按次背靠背计费：一次调用扣一次积分，空结果也算一次调用、照常计费。",
  "游标续页每页再算一次：点「加载下一页」会再次扣分，按钮上会先写明将扣多少。",
  "命中每日免费额度时显示为「免费额度」，不扣分；上游明确失败已冲回、结算中或待人工核对的状态在用量里逐条可查。",
] as const;

/** 试用/示例用的示例请求体：只按接口自身字段生成，不硬编码 12 接口清单。 */
export function apSampleBody(iface: ApInterface): Record<string, unknown> {
  if (iface.operation === "search") return { keyword: "周末徒步" };
  const body: Record<string, unknown> = {};
  if (iface.locator === "url") body.url = "把这里换成内容链接";
  else if (iface.locator === "id_or_url" && !iface.idField)
    body.url = "把这里换成内容链接";
  else body[iface.idField || "id"] = "把这里换成内容或账号 ID";
  if (iface.operation === "comments") body.parent_id = "楼中楼父评论 ID（可选）";
  return body;
}

function bodyJson(body: Record<string, unknown>) {
  return JSON.stringify(body, null, 2);
}

/**
 * cURL / Python / Node 三段可直接复制的示例：base URL 与路径都来自后端返回，
 * 鉴权用「API Key 管理」签发的 sk- Key（示例里以环境变量占位，不落明文）。
 */
export function buildApSnippets(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
): { curl: string; python: string; node: string } {
  const url = `${baseUrl}${path}`;
  return {
    curl: `curl -X POST ${url} \\
  -H "Authorization: Bearer $API_PLAZA_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${bodyJson(body)}'`,
    python: `import requests

resp = requests.post(
    "${url}",
    headers={"Authorization": "Bearer $API_PLAZA_KEY"},
    json=${bodyJson(body)},
)
print(resp.json())`,
    node: `const resp = await globalThis.fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.API_PLAZA_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${bodyJson(body)}),
});
console.log(await resp.json());`,
  };
}
