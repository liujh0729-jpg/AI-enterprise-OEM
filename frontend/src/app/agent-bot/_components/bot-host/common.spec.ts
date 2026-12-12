import type { BotHostView } from "@enterprise/contracts";
import { describe, expect, it } from "vitest";
import { hostTransportBadge, commandOutcomeText } from "./common";

/**
 * 设备行的连接状态徽标：直连族（lan/p2p/turn）/ 中继（relay）/ 平台 HTTP / 未知 / 离线。
 * 离线优先——心跳超时后不能再把上次的传输方式当作现在的连接。
 */
function view(overrides: Partial<BotHostView>): BotHostView {
  return {
    id: 1,
    name: "工位机",
    platform: "win",
    status: "ONLINE",
    statusLabel: "在线",
    online: true,
    transport: null,
    lastSeenAt: "2026-12-12T03:00:00.000Z",
    lastIp: "10.0.0.8",
    clientVersion: "1.8.2",
    tokenPrefix: "bot_abc",
    pendingCount: 0,
    channelCount: 0,
    clientKind: "DESKTOP",
    awbot: null,
    workspace: { defaultPath: "/workspace", count: 0 },
    fingerprint: { count: 0 },
    modelGrant: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("commandOutcomeText", () => {
  it("执行中显示最近进度，终态优先显示结果或错误", () => {
    expect(commandOutcomeText({ status: "DISPATCHED", resultText: "", error: "", progressText: "正在打开小红书" }))
      .toBe("正在打开小红书");
    expect(commandOutcomeText({ status: "DONE", resultText: "已打开", error: "", progressText: "旧进度" }))
      .toBe("已打开");
    expect(commandOutcomeText({ status: "FAILED", resultText: "", error: "找不到应用", progressText: "旧进度" }))
      .toBe("找不到应用");
  });

  it("没有进度也没有终态时为空", () => {
    expect(commandOutcomeText({ status: "PENDING", resultText: "", error: "" })).toBe("");
  });
});

describe("hostTransportBadge", () => {
  it("直连族 lan/p2p/turn 一律显示「直连」，细分留在 tooltip", () => {
    for (const transport of ["lan", "p2p", "turn"] as const) {
      const badge = hostTransportBadge(view({ transport }));
      expect(badge.text).toBe("直连");
      expect(badge.color).toBe("blue");
      expect(badge.tip.length).toBeGreaterThan(0);
    }
  });

  it("relay 显示「中继」，http 按直连显示", () => {
    expect(hostTransportBadge(view({ transport: "relay" })).text).toBe("中继");
    expect(hostTransportBadge(view({ transport: "relay" })).color).toBe("orange");
    expect(hostTransportBadge(view({ transport: "http" })).text).toBe("直连");
  });

  it("在线但没上报（旧客户端 / 本轮没带）显示「未知」", () => {
    expect(hostTransportBadge(view({ transport: null })).text).toBe("未知");
    expect(hostTransportBadge(view({ transport: undefined })).text).toBe("未知");
  });

  it("离线优先：心跳超时的行显示「离线」，不宣称上次的传输方式", () => {
    const offline = hostTransportBadge(
      view({ online: false, status: "OFFLINE", transport: "lan" }),
    );
    expect(offline.text).toBe("离线");
    expect(offline.tip).toContain("局域网直连");
  });
});