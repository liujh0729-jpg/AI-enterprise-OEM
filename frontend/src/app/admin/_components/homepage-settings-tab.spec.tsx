import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HOMEPAGE, type HomepageSettings } from "@enterprise/contracts";
import { HomepageSettingsTab } from "./homepage-settings-tab";

const mocks = vi.hoisted(() => ({
  adminGet: vi.fn(),
  adminSave: vi.fn(),
  adminUploadCustomSite: vi.fn(),
  adminRemoveCustomSite: vi.fn(),
  adminLeadKeyStatus: vi.fn(),
  adminSaveLeadKey: vi.fn(),
  adminClearLeadKey: vi.fn(),
}));

vi.mock("@/api/homepage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/homepage")>();
  return {
    ...actual,
    homepageApi: {
      adminGet: (...args: unknown[]) => mocks.adminGet(...args),
      adminSave: (...args: unknown[]) => mocks.adminSave(...args),
      adminUploadCustomSite: (...args: unknown[]) =>
        mocks.adminUploadCustomSite(...args),
      adminRemoveCustomSite: (...args: unknown[]) =>
        mocks.adminRemoveCustomSite(...args),
      adminLeadKeyStatus: (...args: unknown[]) =>
        mocks.adminLeadKeyStatus(...args),
      adminSaveLeadKey: (...args: unknown[]) =>
        mocks.adminSaveLeadKey(...args),
      adminClearLeadKey: (...args: unknown[]) =>
        mocks.adminClearLeadKey(...args),
    },
  };
});

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    me: { userId: "1", currentIdentity: "PLATFORM_ADMIN" },
    loading: false,
    switchingIdentity: false,
  }),
}));

function settingsOf(overrides: Partial<HomepageSettings> = {}): HomepageSettings {
  return {
    ...DEFAULT_HOMEPAGE,
    customSite: {
      uploaded: false,
      fileName: "",
      uploadedAt: "",
      fileCount: 0,
      entry: "index.html",
    },
    ...overrides,
  };
}

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <HomepageSettingsTab />
      </App>
    </QueryClientProvider>,
  );
}

describe("HomepageSettingsTab 首页模式", () => {
  beforeEach(() => {
    mocks.adminGet.mockReset();
    mocks.adminSave.mockReset();
    mocks.adminUploadCustomSite.mockReset();
    mocks.adminRemoveCustomSite.mockReset();
    mocks.adminLeadKeyStatus.mockReset();
    mocks.adminLeadKeyStatus.mockResolvedValue({
      configured: false,
      masked: "",
    });
    mocks.adminSaveLeadKey.mockReset();
    mocks.adminClearLeadKey.mockReset();
  });

  it("默认界面展示两种模式选项与内置配置区；选择自定义html官网后显示 zip 上传区并隐藏内置配置", async () => {
    mocks.adminGet.mockResolvedValue(settingsOf({ mode: "builtin" }));
    renderTab();
    await waitFor(() => expect(mocks.adminGet).toHaveBeenCalledTimes(1));
    // 等查询落定（loading 结束）后才可切换模式
    await waitFor(() =>
      expect(
        (screen.getByLabelText("自定义html官网") as HTMLInputElement).disabled,
      ).toBe(false),
    );

    expect(screen.getByText("本站动态生成首页")).toBeTruthy();
    expect(screen.getByText("自定义html官网")).toBeTruthy();
    expect(screen.getByText("首屏 Hero")).toBeTruthy();
    expect(screen.queryByText("上传官网 zip 包")).toBeNull();
    expect(screen.queryByText("下载样例 zip 包")).toBeNull();

    fireEvent.click(screen.getByLabelText("自定义html官网"));
    await waitFor(() => expect(screen.getByText("上传官网 zip 包")).toBeTruthy());
    expect(screen.queryByText("首屏 Hero")).toBeNull();
    // 自定义html官网模式下提供样例 zip 包下载
    const sample = screen.getByText("下载样例 zip 包").closest("a");
    expect(sample?.getAttribute("href")).toBe(
      "/api/public/homepage-site-sample.zip",
    );
  });

  it("已上传 zip 时显示文件信息、重新上传 / 删除 / 预览按钮，并调用上传接口", async () => {
    mocks.adminGet.mockResolvedValue(
      settingsOf({
        mode: "custom",
        customSite: {
          uploaded: true,
          fileName: "site.zip",
          uploadedAt: "2026-12-25T00:00:00.000Z",
          fileCount: 3,
          entry: "index.html",
        },
      }),
    );
    mocks.adminUploadCustomSite.mockResolvedValue({
      uploaded: true,
      fileName: "site2.zip",
      uploadedAt: "2026-12-25T01:00:00.000Z",
      fileCount: 5,
      entry: "index.html",
    });
    renderTab();
    await waitFor(() => expect(screen.getByText(/site\.zip/)).toBeTruthy());
    expect(screen.getByText("重新上传 zip 包")).toBeTruthy();
    expect(screen.getByText("删除已上传官网")).toBeTruthy();
    const preview = screen.getByText("预览自定义官网").closest("a");
    expect(preview?.getAttribute("href")).toBe(
      "/api/public/homepage-site/index.html",
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File(["zip-bytes"], "site2.zip", { type: "application/zip" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(mocks.adminUploadCustomSite).toHaveBeenCalledWith(file),
    );
  });

  it("保存时把当前模式提交给后端，并保留已保存的 customSite", async () => {
    const saved = settingsOf({
      mode: "custom",
      customSite: {
        uploaded: true,
        fileName: "site.zip",
        uploadedAt: "2026-12-25T00:00:00.000Z",
        fileCount: 3,
        entry: "index.html",
      },
    });
    mocks.adminGet.mockResolvedValue(
      settingsOf({
        mode: "builtin",
        customSite: saved.customSite,
      }),
    );
    mocks.adminSave.mockImplementation(async (body: HomepageSettings) => body);
    renderTab();
    await waitFor(() => expect(mocks.adminGet).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("自定义html官网") as HTMLInputElement).disabled,
      ).toBe(false),
    );

    fireEvent.click(screen.getByLabelText("自定义html官网"));
    await waitFor(() => expect(screen.getByText("重新上传 zip 包")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "保存首页设置" }));
    await waitFor(() => expect(mocks.adminSave).toHaveBeenCalledTimes(1));
    const body = mocks.adminSave.mock.calls[0][0] as HomepageSettings;
    expect(body.mode).toBe("custom");
    expect(body.hero.title).toBe(DEFAULT_HOMEPAGE.hero.title);
    expect(body.customSite).toEqual(saved.customSite);
  });

  it("选择自定义html官网并上传 zip 后自动保存为 custom，首页设置立即生效", async () => {
    const uploadedSite = {
      uploaded: true,
      fileName: "site.zip",
      uploadedAt: "2026-12-25T00:00:00.000Z",
      fileCount: 3,
      entry: "index.html",
    };
    mocks.adminGet
      .mockResolvedValueOnce(settingsOf({ mode: "builtin" }))
      .mockResolvedValue(
        settingsOf({ mode: "custom", customSite: uploadedSite }),
      );
    mocks.adminUploadCustomSite.mockResolvedValue(uploadedSite);
    mocks.adminSave.mockImplementation(async (body: HomepageSettings) => body);
    renderTab();
    await waitFor(() =>
      expect(
        (screen.getByLabelText("自定义html官网") as HTMLInputElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("自定义html官网"));
    await waitFor(() => expect(screen.getByText("上传官网 zip 包")).toBeTruthy());

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["zip-bytes"], "site.zip", { type: "application/zip" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(mocks.adminUploadCustomSite).toHaveBeenCalledTimes(1),
    );
    // 上传后自动把 mode=custom 保存下去，不需要再点保存
    await waitFor(() => expect(mocks.adminSave).toHaveBeenCalledTimes(1));
    expect(mocks.adminSave.mock.calls[0][0]).toMatchObject({
      mode: "custom",
      customSite: uploadedSite,
    });
    // reload 后模式仍是自定义html官网，并显示已上传状态
    await waitFor(() => expect(screen.getByText("重新上传 zip 包")).toBeTruthy());
    expect(
      (screen.getByLabelText("自定义html官网") as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("删除已上传官网调用删除接口", async () => {
    mocks.adminGet.mockResolvedValue(
      settingsOf({
        mode: "custom",
        customSite: {
          uploaded: true,
          fileName: "site.zip",
          uploadedAt: "2026-12-25T00:00:00.000Z",
          fileCount: 3,
          entry: "index.html",
        },
      }),
    );
    mocks.adminRemoveCustomSite.mockResolvedValue({
      uploaded: false,
      fileName: "",
      uploadedAt: "",
      fileCount: 0,
      entry: "index.html",
    });
    renderTab();
    await waitFor(() => expect(screen.getByText("删除已上传官网")).toBeTruthy());
    fireEvent.click(screen.getByText("删除已上传官网"));
    await waitFor(() =>
      expect(mocks.adminRemoveCustomSite).toHaveBeenCalledTimes(1),
    );
  });

  it("留线索折叠面板：未配置时提示先配置 API Key，保存 Key 调用接口并显示脱敏值", async () => {
    mocks.adminGet.mockResolvedValue(settingsOf());
    mocks.adminLeadKeyStatus
      .mockResolvedValueOnce({ configured: false, masked: "" })
      .mockResolvedValue({ configured: true, masked: "ek_26a****0997" });
    mocks.adminSaveLeadKey.mockResolvedValue({
      configured: true,
      masked: "ek_26a****0997",
    });
    renderTab();
    await waitFor(() => expect(mocks.adminGet).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(mocks.adminLeadKeyStatus).toHaveBeenCalledTimes(1),
    );

    fireEvent.click(screen.getAllByText("留线索（CRM 线索收集）")[0]);
    expect(
      await screen.findByText("CRM API Key 未配置"),
    ).toBeTruthy();
    expect(
      screen.getByText(/未配置 API Key 时，前台首页「留线索」会提示先配置/),
    ).toBeTruthy();

    const input = screen.getByPlaceholderText("填写 ek_ 开头的 CRM API Key");
    fireEvent.change(input, {
      target: { value: "ek_26a67dcca8ee3e9061f739c83262236a15bba49a648f0997" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存 CRM API Key" }));
    await waitFor(() => expect(mocks.adminSaveLeadKey).toHaveBeenCalledTimes(1));
    expect(mocks.adminSaveLeadKey).toHaveBeenCalledWith(
      "ek_26a67dcca8ee3e9061f739c83262236a15bba49a648f0997",
    );
    expect(await screen.findByText("CRM API Key 已配置")).toBeTruthy();
    expect(screen.getByText("ek_26a****0997")).toBeTruthy();
  });
});
