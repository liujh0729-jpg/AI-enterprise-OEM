import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppIssuesTab } from "./app-issues-tab";

const mocks = vi.hoisted(() => ({
  report: vi.fn(),
  page: vi.fn(),
}));

vi.mock("@/api/app-issues", () => ({
  appIssuesApi: {
    report: (...args: unknown[]) => mocks.report(...args),
    page: (...args: unknown[]) => mocks.page(...args),
  },
}));

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    me: { userId: "1", currentIdentity: "PLATFORM_ADMIN" },
    loading: false,
    switchingIdentity: false,
  }),
}));

const suggestionRow = {
  id: 11,
  category: "suggestion",
  module: "消息中心",
  content: "希望消息可以批量已读",
  username: "alice",
  userId: "u-1",
  createdAt: "2026-12-01T10:00:00.000Z",
  deskConversationId: 5,
  syncStatus: "SYNCED",
  syncError: "",
};

const errorRow = {
  id: 21,
  category: "error",
  module: "文件下载",
  content: "下载失败：连接超时",
  username: "bob",
  userId: "u-2",
  createdAt: "2026-12-01T11:00:00.000Z",
  clientRequestId: "req-21",
  clientVersion: "1.8.5",
  platform: "win32",
  stack: "Error: timeout\n  at download (file.ts:1:1)",
  detail: '{"step":"download"}',
};

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <AppIssuesTab />
      </App>
    </QueryClientProvider>,
  );
}

describe("AppIssuesTab 问题反馈", () => {
  beforeEach(() => {
    mocks.report.mockReset();
    mocks.page.mockReset();
  });

  it("默认展示建议页签，并按 category=suggestion 请求分页数据", async () => {
    mocks.page.mockResolvedValue({
      items: [suggestionRow],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    renderTab();

    await waitFor(() =>
      expect(screen.getByText("希望消息可以批量已读")).toBeTruthy(),
    );
    expect(screen.getByText("消息中心")).toBeTruthy();
    expect(screen.getByText("alice")).toBeTruthy();
    expect(mocks.page).toHaveBeenCalled();
    const [input] = mocks.page.mock.calls[0] as [
      { query: { category: string; page: number; pageSize: number } },
    ];
    expect(input.query).toMatchObject({
      category: "suggestion",
      page: 1,
      pageSize: 20,
    });
  });

  it("切到报错页签后按 category=error 请求，并展示模块 / 内容 / 提交人 / 时间 / 版本 / 平台", async () => {
    mocks.page.mockImplementation(
      async (input: { query: { category: string } }) =>
        input.query.category === "error"
          ? { items: [errorRow], total: 1, page: 1, pageSize: 20 }
          : { items: [], total: 0, page: 1, pageSize: 20 },
    );
    renderTab();

    fireEvent.click(screen.getByRole("tab", { name: "报错" }));
    await waitFor(() =>
      expect(screen.getByText("下载失败：连接超时")).toBeTruthy(),
    );
    expect(screen.getByText("文件下载")).toBeTruthy();
    expect(screen.getByText("bob")).toBeTruthy();
    expect(screen.getByText("1.8.5")).toBeTruthy();
    expect(screen.getByText("win32")).toBeTruthy();
    const lastCall = mocks.page.mock.calls.at(-1) as [
      { query: { category: string } },
    ];
    expect(lastCall[0].query.category).toBe("error");
  });

  it("关键词搜索把 keyword 传给后端，并回到第 1 页", async () => {
    mocks.page.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    renderTab();
    await waitFor(() => expect(mocks.page).toHaveBeenCalledTimes(1));

    const input = screen.getByPlaceholderText("搜索模块 / 内容 / 提交人");
    fireEvent.change(input, { target: { value: "模型" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });

    await waitFor(() => {
      const lastCall = mocks.page.mock.calls.at(-1) as [
        { query: { keyword?: string; page: number } },
      ];
      expect(lastCall[0].query).toMatchObject({ keyword: "模型", page: 1 });
    });
  });

  it("空列表展示空态文案", async () => {
    mocks.page.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    renderTab();
    await waitFor(() =>
      expect(screen.getByText("暂无用户建议")).toBeTruthy(),
    );
  });

  it("接口报错时展示错误提示与失败空态", async () => {
    mocks.page.mockRejectedValue(new Error("需要平台管理员"));
    renderTab();
    await waitFor(() =>
      expect(screen.getAllByText("需要平台管理员").length).toBeGreaterThan(0),
    );
    // 403 只展示 PermissionNotice，不再重复展示列表内错误提示
    expect(screen.getAllByText("需要平台管理员")).toHaveLength(1);
    expect(screen.queryByText("加载失败，请点「刷新」重试")).toBeNull();
    expect(screen.getByText("刷新")).toBeTruthy();
  });
});
