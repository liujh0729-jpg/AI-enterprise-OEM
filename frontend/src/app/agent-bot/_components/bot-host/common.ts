import {
  BOT_COMMAND_STATUS_LABELS,
  BOT_HOST_STATUS_LABELS,
  BOT_SCHEDULE_LAST_STATUS_LABELS,
  BOT_SCHEDULE_STATUS_LABELS,
  endpoints,
  type BotChannelView,
  type BotCommandView,
  type BotHostView,
  type BotMessageView,
  type BotScheduleRunView,
  type BotScheduleView,
  type BotHostModelGrant,
  type BotWorkspaceDetail,
  type BotClientKind,
  type BotHostTransport,
} from "@enterprise/contracts";
import { endpoint } from "@/api/endpoint";

/**
 * Bot 设备界面层：一台主机＝本人机器上跑着的 AWBotDSH 客户端，一台手机＝装着 AWBot 的设备。
 * 平台账号（A）、主机电脑（B）、手机（C）三者两两独立绑定：设备绑定 A⇄B、手机登录平台 A⇄C、
 * 手机与电脑配对 B⇄C，任意两条成立即自动补上第三条；通道走直连还是中继在配对后按可达性自动算。
 * 平台只下发「做什么」与「落到哪个工作区」，客户端里怎么配模型、有哪些技能与数字分身都归它自己，平台不展示也不修改。
 * 后端 /enterprise/bot-hosts/*（登录态）；设备侧走 /api/public/bot-host/**（只认主机令牌）。
 */

export { fmtTime } from "@/lib/datetime";

export const HOST_STATUS_LABEL = BOT_HOST_STATUS_LABELS;
export const COMMAND_STATUS_LABEL = BOT_COMMAND_STATUS_LABELS;
export const SCHEDULE_STATUS_LABEL = BOT_SCHEDULE_STATUS_LABELS;
export const SCHEDULE_LAST_STATUS_LABEL = BOT_SCHEDULE_LAST_STATUS_LABELS;

/** 本期只接 Windows / macOS 主机（Linux 主机不在范围内）。 */
export const PLATFORM_LABEL: Record<string, string> = {
  win: "Windows",
  mac: "macOS",
  android: "Android",
  ios: "iOS",
};

export function platformLabel(value: string) {
  return PLATFORM_LABEL[value] || "未上报";
}

function hostColor(status: string) {
  if (status === "ONLINE") return "success";
  if (status === "OFFLINE") return "warning";
  if (status === "DISABLED") return "error";
  return "default";
}

function commandColor(status: string) {
  if (status === "DONE") return "success";
  if (status === "DISPATCHED") return "processing";
  if (status === "FAILED" || status === "TIMEOUT") return "error";
  return "default";
}

/**
 * 指令队列「结果」列：终态优先展示结果或错误，执行中展示最近一条进度。
 * @param row - 指令视图。
 * @returns 要展示的文本；没有可展示内容时为空串。
 */
export function commandOutcomeText(
  row: Pick<BotCommandView, "status" | "resultText" | "error" | "progressText">,
): string {
  const settled = row.resultText || row.error;
  if (settled) return settled;
  if (row.status === "PENDING" || row.status === "DISPATCHED") return row.progressText || "";
  return "";
}

export const hostStatusColor = hostColor;
export const commandStatusColor = commandColor;

const api = {
  list: endpoint(endpoints.BotHost_list),
  createPairQr: endpoint(endpoints.BotHost_createPairQr),
  setStatus: endpoint(endpoints.BotHost_setStatus),
  remove: endpoint(endpoints.BotHost_remove),
  rotateToken: endpoint(endpoints.BotHost_rotateToken),
  channels: endpoint(endpoints.BotHost_channels),
  workspaces: endpoint(endpoints.BotHost_workspaces),
  modelGrant: endpoint(endpoints.BotHost_modelGrant),
  saveModelGrant: endpoint(endpoints.BotHost_saveModelGrant),
  removeModelGrant: endpoint(endpoints.BotHost_removeModelGrant),
  conversation: endpoint(endpoints.BotHost_conversation),
  send: endpoint(endpoints.BotHost_send),
  cancel: endpoint(endpoints.BotHost_cancel),
  schedules: endpoint(endpoints.BotHost_schedules),
  createSchedule: endpoint(endpoints.BotHost_createSchedule),
  updateSchedule: endpoint(endpoints.BotHost_updateSchedule),
  removeSchedule: endpoint(endpoints.BotHost_removeSchedule),
  runSchedule: endpoint(endpoints.BotHost_runSchedule),
  scheduleRuns: endpoint(endpoints.BotHost_scheduleRuns),
};

/** 取数：失败不抛错，交页面提示（与 workbuddy/_components/common.ts 同口径）。 */
async function load<T>(work: Promise<unknown>): Promise<{
  data: T | null;
  message: string;
}> {
  try {
    return { data: (await work) as T, message: "" };
  } catch (error) {
    return { data: null, message: (error as Error).message || "加载失败" };
  }
}

/** 写操作：失败抛出后端文案，由调用方 message.error。 */
async function mutate<T>(work: Promise<unknown>): Promise<T> {
  return (await work) as T;
}

export type HostConversation = {
  host: BotHostView;
  messages: BotMessageView[];
  commands: BotCommandView[];
};

export const botHostApi = {
  hosts: (kind?: BotClientKind) =>
    load<{ list: BotHostView[] }>(api.list({ query: kind ? { kind } : {} })),
  /**
   * 手机登录平台（手机⇄平台）：站内生成一次性二维码，手机扫码后就用当前平台账号登录并取走设备令牌。
   * 与「设备绑定」（电脑⇄平台）和「手机与电脑配对」（B⇄C，客户端内完成）是三条独立关系。
   */
  createPairQr: (body: { name?: string; siteUrl?: string; hostId?: number }) =>
    mutate<{ code: string; expiresAt: string; payload: string; image: string }>(
      api.createPairQr({ body }),
    ),
  setStatus: (hostId: number, enabled: boolean) =>
    mutate<{ host: BotHostView }>(
      api.setStatus({ params: { hostId: String(hostId) }, body: { enabled } }),
    ),
  remove: (hostId: number) =>
    mutate<{ removed: boolean }>(
      api.remove({ params: { hostId: String(hostId) } }),
    ),
  rotateToken: (hostId: number) =>
    mutate<{ token: string; tokenPrefix: string }>(
      api.rotateToken({ params: { hostId: String(hostId) } }),
    ),
  channels: (hostId: number) =>
    load<{ list: BotChannelView[] }>(
      api.channels({ params: { hostId: String(hostId) } }),
    ),
  /** 工作区详情：带候选表，对话框/定时表单的工作区下拉直接吃这份。 */
  workspaces: (hostId: number) =>
    load<BotWorkspaceDetail>(
      api.workspaces({ params: { hostId: String(hostId) } }),
    ),
  modelGrant: (hostId: number) =>
    load<{ grant: BotHostModelGrant | null }>(
      api.modelGrant({ params: { hostId: String(hostId) } }),
    ),
  saveModelGrant: (hostId: number, body: { channelId: number; model: string }) =>
    mutate<{ grant: BotHostModelGrant | null }>(
      api.saveModelGrant({ params: { hostId: String(hostId) }, body }),
    ),
  removeModelGrant: (hostId: number) =>
    mutate<{ removed: boolean }>(
      api.removeModelGrant({ params: { hostId: String(hostId) } }),
    ),

  conversation: (hostId: number) =>
    load<HostConversation>(
      api.conversation({ params: { hostId: String(hostId) } }),
    ),
  send: (
    hostId: number,
    body: {
      text: string;
      workspace?: string;
      mode?: string;
      timeoutSec?: number;
    },
  ) => mutate<{ command: BotCommandView }>(api.send({ params: { hostId: String(hostId) }, body })),
  cancel: (commandCode: string) =>
    mutate<{ canceled: boolean }>(
      api.cancel({ params: { commandCode } }),
    ),

  schedules: () => load<{ list: BotScheduleView[] }>(api.schedules({})),
  createSchedule: (body: Record<string, unknown>) =>
    mutate<{ schedule: BotScheduleView }>(api.createSchedule({ body })),
  updateSchedule: (id: number, body: Record<string, unknown>) =>
    mutate<{ schedule: BotScheduleView }>(
      api.updateSchedule({ params: { id: String(id) }, body }),
    ),
  removeSchedule: (id: number) =>
    mutate<{ removed: boolean }>(
      api.removeSchedule({ params: { id: String(id) } }),
    ),
  runSchedule: (id: number) =>
    mutate<{ command: BotCommandView }>(
      api.runSchedule({ params: { id: String(id) } }),
    ),
  scheduleRuns: (id: number) =>
    load<{ list: BotScheduleRunView[] }>(
      api.scheduleRuns({ params: { id: String(id) } }),
    ),
};

/** 主机摘要：系统与客户端版本。 */
export function hostHint(row: BotHostView) {
  const parts = [platformLabel(row.platform)];
  if (row.clientVersion) parts.push(`客户端 ${row.clientVersion}`);
  if (row.awbot) {
    if (row.awbot.battery) {
      parts.push(`电量 ${row.awbot.battery}%${row.awbot.charging ? " · 充电中" : ""}`);
    }
    if (row.awbot.engine) parts.push(`引擎 ${row.awbot.engine}`);
  }
  return parts.join(" · ");
}

/** 客户端自报的传输方式怎么读：直连族细分进 tooltip，中继与平台 HTTP 各说各的路。 */
const TRANSPORT_HINT: Record<BotHostTransport, string> = {
  lan: "局域网直连",
  p2p: "P2P 直连（打洞成功）",
  turn: "TURN 转发直连",
  relay: "平台中继（直连不可达时经中继节点转发）",
  http: "平台 HTTP 直连（还没建起点对点链路）",
};

/** 设备行上的连接状态徽标：只说「这条连接现在怎么走到平台」。 */
export type HostTransportBadge = {
  text: string;
  /** Antd Tag 语义色，沿用设备页现有配色口径（不引入新色板）。 */
  color: string;
  /** 细分说明，悬停可见。 */
  tip: string;
};

/**
 * 连接状态：离线优先（心跳超时的行不再宣称上次的传输方式，免得把「上次直连」读成「现在直连」）；
 * 在线但没有 transport＝旧客户端没上报或这轮心跳没带，显示「未知」。
 * lan/p2p/turn 是直连族，relay 是中继，http 是只剩平台 HTTP 通道。
 */
export function hostTransportBadge(row: BotHostView): HostTransportBadge {
  if (!row.online) {
    return {
      text: "离线",
      color: "default",
      tip: row.transport
        ? `心跳超时；最近一次上报：${TRANSPORT_HINT[row.transport]}`
        : "心跳超时",
    };
  }
  if (!row.transport) {
    return {
      text: "未知",
      color: "default",
      tip: "客户端还没上报连接方式：旧版客户端，或这轮心跳没带上",
    };
  }
  return {
    text: row.transport === "relay" ? "中继" : "直连",
    color: row.transport === "relay" ? "orange" : "blue",
    tip: TRANSPORT_HINT[row.transport],
  };
}
