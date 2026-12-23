import { App } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BotDispatchTask } from "@enterprise/contracts";

const { push, tasks, taskDetail, setScheduleStatus } = vi.hoisted(() => ({
  push: vi.fn(),
  tasks: vi.fn(),
  taskDetail: vi.fn(),
  setScheduleStatus: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("./dispatch-common", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dispatch-common")>();
  return {
    ...actual,
    dispatchApi: {
      tasks,
      taskDetail,
      setScheduleStatus,
    },
  };
});

import { DispatchRecordsPanel } from "./dispatch-tab";

function taskRow(over: Partial<BotDispatchTask> = {}): BotDispatchTask {
  return {
    type: "command",
    id: 21,
    taskKey: "wb_21",
    hostId: 7,
    hostName: "办公主机",
    clientKind: "DESKTOP",
    title: "整理周报",
    instruction: "把周报整理好",
    status: "DONE",
    statusLabel: "已完成",
    source: "AGENT",
    agentConversationId: 42,
    resultSummary: "已发送",
    error: "",
    createdAt: "2026-11-17T02:00:00.000Z",
    finishedAt: "2026-11-17T02:01:00.000Z",
    scheduledAt: null,
    runCount: 0,
    ...over,
  };
}

function renderPanel(kind: "DESKTOP" | "AWBOT" | "WORKBUDDY") {
  return render(
    <App>
      <DispatchRecordsPanel kind={kind} />
    </App>,
  );
}

describe("DispatchRecordsPanel", () => {
  beforeEach(() => {
    push.mockClear();
    tasks.mockReset();
    taskDetail.mockReset();
    setScheduleStatus.mockReset();
  });

  it.each([
    ["DESKTOP", "Bot 主机"],
    ["AWBOT", "AWBot 手机"],
    ["WORKBUDDY", "WorkBuddy 企业云"],
  ] as const)("kind=%s 只按该通道取数并展示标题", async (kind, label) => {
    tasks.mockResolvedValue({
      data: { list: [taskRow({ clientKind: kind })], total: 1, page: 1, pageSize: 20 },
      message: "",
    });
    renderPanel(kind);
    await waitFor(() => expect(tasks).toHaveBeenCalled());
    expect(tasks).toHaveBeenCalledWith(
      expect.objectContaining({ kind, source: "AGENT", page: 1, pageSize: 20 }),
    );
    expect(screen.getByText(new RegExp(label))).not.toBeNull();
    expect(screen.getByText("整理周报")).not.toBeNull();
  });

  it("暂停/恢复与详情都带上该行的 clientKind", async () => {
    const schedule = taskRow({
      type: "schedule",
      id: 8,
      taskKey: "csch_8",
      hostId: 9,
      hostName: "主账号",
      clientKind: "WORKBUDDY",
      status: "enabled",
      statusLabel: "启用中",
      scheduledAt: "2026-11-18T01:00:00.000Z",
      runCount: 2,
    });
    tasks.mockResolvedValue({
      data: { list: [schedule], total: 1, page: 1, pageSize: 20 },
      message: "",
    });
    taskDetail.mockResolvedValue({
      data: { ...schedule, progressText: "", workspace: "" },
      message: "",
    });
    setScheduleStatus.mockResolvedValue(schedule);
    renderPanel("WORKBUDDY");
    await waitFor(() => expect(screen.getByText("整理周报")).not.toBeNull());

    screen.getByText("详情").click();
    await waitFor(() =>
      expect(taskDetail).toHaveBeenCalledWith(8, "schedule", "WORKBUDDY"),
    );

    screen.getByText("暂停").click();
    await waitFor(() =>
      expect(setScheduleStatus).toHaveBeenCalledWith(8, "paused", "WORKBUDDY"),
    );
  });
});
