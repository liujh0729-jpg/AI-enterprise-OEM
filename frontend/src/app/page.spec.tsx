import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HOMEPAGE, type HomepageSettings } from "@enterprise/contracts";
import { HomeLanding } from "./_components/home-landing";
import HomePage from "./page";

const mocks = vi.hoisted(() => ({
  view: vi.fn(),
  submitLead: vi.fn(),
  fetchHomepageSettings: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/api/homepage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/homepage")>();
  return {
    ...actual,
    homepageApi: {
      view: (...args: unknown[]) => mocks.view(...args),
      submitLead: (...args: unknown[]) => mocks.submitLead(...args),
    },
  };
});

vi.mock("@/lib/homepage-server", () => ({
  fetchHomepageSettings: (...args: unknown[]) =>
    mocks.fetchHomepageSettings(...args),
}));

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return {
    ...actual,
    // 与 Next 运行时一致：redirect() 通过抛出 NEXT_REDIRECT 错误中断当前渲染。
    redirect: (...args: unknown[]) => {
      mocks.redirect(...args);
      throw new Error("NEXT_REDIRECT");
    },
  };
});

function viewOf(overrides: Partial<HomepageSettings> = {}): HomepageSettings {
  return { ...DEFAULT_HOMEPAGE, ...overrides };
}

const customView = (uploaded: boolean) =>
  viewOf({
    mode: "custom",
    customSite: {
      uploaded,
      fileName: uploaded ? "site.zip" : "",
      uploadedAt: uploaded ? "2026-12-25T00:00:00.000Z" : "",
      fileCount: uploaded ? 3 : 0,
      entry: "index.html",
    },
  });

describe("官网首页 HomePage（服务端组件）", () => {
  beforeEach(() => {
    mocks.fetchHomepageSettings.mockReset();
    mocks.redirect.mockReset();
  });

  it("自定义html官网（custom 且已上传 zip）：服务端直接重定向到自定义官网入口文件，不渲染内置首页", async () => {
    mocks.fetchHomepageSettings.mockResolvedValue(customView(true));
    await expect(HomePage()).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.redirect).toHaveBeenCalledWith(
      "/api/public/homepage-site/index.html",
    );
  });

  it("自定义官网入口在子目录时按子路径重定向", async () => {
    mocks.fetchHomepageSettings.mockResolvedValue(
      viewOf({
        mode: "custom",
        customSite: {
          uploaded: true,
          fileName: "site.zip",
          uploadedAt: "2026-12-25T00:00:00.000Z",
          fileCount: 3,
          entry: "pages/home.html",
        },
      }),
    );
    await expect(HomePage()).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.redirect).toHaveBeenCalledWith(
      "/api/public/homepage-site/pages/home.html",
    );
  });

  it("本站动态生成首页（builtin）：服务端不重定向，直接把首屏配置交给内置落地页", async () => {
    const config = viewOf({
      hero: { ...DEFAULT_HOMEPAGE.hero, title: "服务端直出标题" },
    });
    mocks.fetchHomepageSettings.mockResolvedValue(config);
    const element = await HomePage();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(element).toBeTruthy();
  });

  it("自定义html官网（custom 但尚未上传 zip）：不重定向，回落到内置首页", async () => {
    mocks.fetchHomepageSettings.mockResolvedValue(customView(false));
    await HomePage();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

describe("内置首页 HomeLanding（客户端组件）", () => {
  beforeEach(() => {
    mocks.view.mockReset();
    mocks.submitLead.mockReset();
  });

  it("直接使用服务端传入的首屏配置渲染，不再额外请求 /api/homepage", async () => {
    render(
      <HomeLanding
        initialConfig={viewOf({
          hero: { ...DEFAULT_HOMEPAGE.hero, title: "服务端直出标题" },
        })}
      />,
    );
    expect(
      await screen.findByRole("heading", { level: 1 }),
    ).toBeTruthy();
    expect(screen.getByText("服务端直出标题")).toBeTruthy();
    expect(screen.getAllByText("免费注册").length).toBeGreaterThan(0);
    expect(mocks.view).not.toHaveBeenCalled();
  });

  it("默认展示留线索板块；未配置 CRM API Key 时提示先配置，提交时校验必填", async () => {
    render(<HomeLanding initialConfig={viewOf()} />);
    expect(await screen.findByText("留下联系方式，顾问 1 个工作日内回电")).toBeTruthy();
    expect(screen.getByText(/尚未配置 CRM API Key/)).toBeTruthy();
    const submit = screen.getByRole("button", {
      name: "提交，顾问 1 个工作日内联系我",
    });
    fireEvent.click(submit);
    expect(await screen.findByText("请填写姓名（至少 2 个字）。")).toBeTruthy();
    expect(mocks.submitLead).not.toHaveBeenCalled();
  });

  it("填写合法信息后调用留线索接口，成功后清空表单并提示成功文案", async () => {
    mocks.submitLead.mockResolvedValue({ received: true, id: 9 });
    render(
      <HomeLanding
        initialConfig={viewOf({
          lead: {
            ...DEFAULT_HOMEPAGE.lead,
            apiKeyReady: true,
            apiKeyMasked: "ek_26a****0997",
          },
        })}
      />,
    );
    await screen.findByText("留下联系方式，顾问 1 个工作日内回电");
    expect(screen.queryByText(/尚未配置 CRM API Key/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("怎么称呼您"), {
      target: { value: "李总" },
    });
    fireEvent.change(screen.getByPlaceholderText("11 位手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.change(screen.getByPlaceholderText("用于匹配同行业案例"), {
      target: { value: "云茶商贸" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "提交，顾问 1 个工作日内联系我" }),
    );
    await waitFor(() => expect(mocks.submitLead).toHaveBeenCalledTimes(1));
    expect(mocks.submitLead.mock.calls[0][0]).toMatchObject({
      name: "李总",
      phone: "13800138000",
      company: "云茶商贸",
    });
    expect(
      await screen.findByText(DEFAULT_HOMEPAGE.lead.successText),
    ).toBeTruthy();
    expect(
      (screen.getByPlaceholderText("怎么称呼您") as HTMLInputElement).value,
    ).toBe("");
  });

  it("留线索接口报错时显示后端返回的错误提示", async () => {
    mocks.submitLead.mockRejectedValue(new Error("尚未配置 CRM API Key"));
    render(
      <HomeLanding
        initialConfig={viewOf({
          lead: {
            ...DEFAULT_HOMEPAGE.lead,
            apiKeyReady: true,
            apiKeyMasked: "ek_26a****0997",
          },
        })}
      />,
    );
    await screen.findByText("留下联系方式，顾问 1 个工作日内回电");
    fireEvent.change(screen.getByPlaceholderText("怎么称呼您"), {
      target: { value: "李总" },
    });
    fireEvent.change(screen.getByPlaceholderText("11 位手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "提交，顾问 1 个工作日内联系我" }),
    );
    expect(await screen.findByText("尚未配置 CRM API Key")).toBeTruthy();
  });
});
