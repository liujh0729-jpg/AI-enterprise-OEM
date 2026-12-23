import { App } from "antd";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { accounts, tasks } = vi.hoisted(() => ({
  accounts: vi.fn(),
  tasks: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("./workbuddy/common", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workbuddy/common")>();
  return {
    ...actual,
    workbuddyApi: {
      ...actual.workbuddyApi,
      accounts,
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

import { CloudSection } from "./cloud-section";

describe("CloudSection 派单记录子页签", () => {
  beforeEach(() => {
    accounts.mockReset();
    tasks.mockReset();
    accounts.mockResolvedValue({ data: [], message: "" });
    tasks.mockResolvedValue({
      data: { list: [], total: 0, page: 1, pageSize: 20 },
      message: "",
    });
  });

  it("defaultSub=dispatch 时显示「派单记录」并只取 WORKBUDDY 记录", async () => {
    const { container } = render(
      <App>
        <CloudSection defaultSub="dispatch" />
      </App>,
    );
    await waitFor(() => expect(tasks).toHaveBeenCalled());
    const subTabs = Array.from(container.querySelectorAll(".tabs .tab-item")).map(
      (node) => node.textContent || "",
    );
    expect(subTabs.some((item) => item.includes("派单记录"))).toBe(true);
    expect(
      container.querySelector(".panel-title-group h3")?.textContent || "",
    ).toBe("派单台账");
    expect(tasks).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "WORKBUDDY", source: "AGENT" }),
    );
  });
});
