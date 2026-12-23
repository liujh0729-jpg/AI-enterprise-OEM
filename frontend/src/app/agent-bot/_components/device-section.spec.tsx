import { App } from "antd";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { hosts, schedules, tasks } = vi.hoisted(() => ({
  hosts: vi.fn(),
  schedules: vi.fn(),
  tasks: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("./bot-host/chat-panel", () => ({
  ChatPanel: ({ hostId }: { hostId: number }) => (
    <div>{`chat-panel:${hostId}`}</div>
  ),
}));

vi.mock("./bot-host/common", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./bot-host/common")>();
  return {
    ...actual,
    botHostApi: {
      ...actual.botHostApi,
      hosts,
      schedules,
    },
  };
});

vi.mock("@/app/agent/_components/dispatch-common", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/app/agent/_components/dispatch-common")>();
  return {
    ...actual,
    dispatchApi: {
      ...actual.dispatchApi,
      tasks,
    },
  };
});

import { DeviceSection } from "./device-section";

function renderSection(kind: "DESKTOP" | "AWBOT", defaultSub: string) {
  return render(
    <App>
      <DeviceSection kind={kind} defaultSub={defaultSub} defaultHostId={0} />
    </App>,
  );
}

describe("DeviceSection 派单记录子页签", () => {
  beforeEach(() => {
    hosts.mockReset();
    schedules.mockReset();
    tasks.mockReset();
    hosts.mockResolvedValue({ data: { list: [] }, message: "" });
    schedules.mockResolvedValue({ data: { list: [] }, message: "" });
    tasks.mockResolvedValue({
      data: { list: [], total: 0, page: 1, pageSize: 20 },
      message: "",
    });
  });

  it.each([
    ["DESKTOP", "Bot 主机"],
    ["AWBOT", "AWBot 手机"],
  ] as const)("kind=%s 时显示「派单记录」子页签并按 kind 取数", async (kind, label) => {
    const { container } = renderSection(kind, "dispatch");
    await waitFor(() => expect(tasks).toHaveBeenCalled());
    const subTabs = Array.from(container.querySelectorAll(".tabs .tab-item")).map(
      (node) => node.textContent || "",
    );
    expect(subTabs.some((item) => item.includes("派单记录"))).toBe(true);
    expect(tasks).toHaveBeenCalledWith(
      expect.objectContaining({ kind, source: "AGENT" }),
    );
    expect(container.querySelector(".panel-title-group h3")?.textContent || "").toBe(
      "派单台账",
    );
    expect(container.textContent || "").toContain(label);
  });

  it("同页深链改变 defaultSub / defaultHostId 时跟着切换并选中设备", async () => {
    const { container, rerender } = renderSection("DESKTOP", "dispatch");
    await waitFor(() => expect(tasks).toHaveBeenCalled());

    hosts.mockResolvedValue({
      data: { list: [{ id: 7, name: "办公主机", clientKind: "DESKTOP" }] },
      message: "",
    });
    rerender(
      <App>
        <DeviceSection kind="DESKTOP" defaultSub="chat" defaultHostId={7} />
      </App>,
    );
    await waitFor(() =>
      expect(container.textContent).toContain("chat-panel:7"),
    );
  });
});
