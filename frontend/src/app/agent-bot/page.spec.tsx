import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { push, replace, searchParams, seen } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: { current: new URLSearchParams() },
  seen: {
    device: [] as Array<{ kind: string; defaultSub: string }>,
    cloud: [] as Array<{ defaultSub: string }>,
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  useSearchParams: () => searchParams.current,
}));

vi.mock("@/app/agent/_components/assistant-tab", () => ({
  AgentAssistantTab: () => <div>assistant-tab</div>,
}));
vi.mock("@/app/agent/_components/chat-panel", () => ({
  AgentChatPanel: () => <div>chat-panel</div>,
}));
vi.mock("@/app/agent/_components/connectors-tab", () => ({
  AgentConnectorsTab: () => <div>connectors-tab</div>,
}));
vi.mock("@/app/agent/_components/schedules-tab", () => ({
  AgentSchedulesTab: () => <div>schedules-tab</div>,
}));
vi.mock("@/app/agent/_components/workflow-tab", () => ({
  AgentWorkflowTab: () => <div>workflow-tab</div>,
}));
vi.mock("./_components/ai-call-section", () => ({
  AiCallSection: () => <div>ai-call-section</div>,
}));
vi.mock("./_components/ai-call/usage-guide", () => ({
  AiCallGuideButton: () => <button>ai-call-guide</button>,
}));
vi.mock("./_components/bot-host/usage-guide", () => ({
  BotHostGuideButton: () => <button>bot-host-guide</button>,
}));
vi.mock("./_components/workbuddy/usage-guide", () => ({
  WorkbuddyGuideButton: () => <button>workbuddy-guide</button>,
}));
vi.mock("./_components/device-section", () => ({
  DeviceSection: (props: { kind: string; defaultSub: string }) => {
    seen.device.push(props);
    return <div>{`device:${props.kind}:${props.defaultSub}`}</div>;
  },
}));
vi.mock("./_components/cloud-section", () => ({
  CloudSection: (props: { defaultSub: string }) => {
    seen.cloud.push(props);
    return <div>{`cloud:${props.defaultSub}`}</div>;
  },
}));

import AgentBotPage from "./page";

describe("AgentBotPage 页签整合", () => {
  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    seen.device.length = 0;
    seen.cloud.length = 0;
    searchParams.current = new URLSearchParams();
  });

  it("顶部不再有「Agent群控」页签", () => {
    const { container } = render(<AgentBotPage />);
    const labels = Array.from(
      container.querySelectorAll(".tabs .tab-item"),
    ).map((node) => node.textContent || "");
    expect(labels.some((item) => item.includes("Agent群控"))).toBe(false);
    expect(labels.some((item) => item.includes("AWBotDSH 主机"))).toBe(true);
    expect(labels.some((item) => item.includes("AWBot 手机"))).toBe(true);
    expect(labels.some((item) => item.includes("WorkBuddy 企业云"))).toBe(
      true,
    );
  });

  it("默认落到 AWBotDSH 主机页签", () => {
    render(<AgentBotPage />);
    expect(screen.getByText("device:DESKTOP:")).not.toBeNull();
    expect(seen.device.at(-1)).toMatchObject({
      kind: "DESKTOP",
      defaultSub: "",
    });
  });

  it("旧深链 ?tab=dispatch 落到 AWBotDSH 主机的派单记录", () => {
    searchParams.current = new URLSearchParams("tab=dispatch");
    render(<AgentBotPage />);
    expect(screen.getByText("device:DESKTOP:dispatch")).not.toBeNull();
  });

  it("主机 / 手机 / 企云的 ?sub=dispatch 原样透传", () => {
    searchParams.current = new URLSearchParams("tab=awbot&sub=dispatch");
    render(<AgentBotPage />);
    expect(screen.getByText("device:AWBOT:dispatch")).not.toBeNull();

    searchParams.current = new URLSearchParams("tab=cloud&sub=dispatch");
    render(<AgentBotPage />);
    expect(screen.getByText("cloud:dispatch")).not.toBeNull();
  });
});
