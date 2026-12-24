import { App } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CONTENT_MEDIA_TYPES } from "@enterprise/contracts";
import ModelSettingsPage from "./page";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  saveSettings: vi.fn(),
  models: vi.fn(),
  saveChannel: vi.fn(),
  removeChannel: vi.fn(),
  testChannel: vi.fn(),
  capabilities: vi.fn(),
}));

vi.mock("@/api/content", () => ({
  contentApi: {
    settings: (...args: unknown[]) => mocks.settings(...args),
    saveSettings: (...args: unknown[]) => mocks.saveSettings(...args),
    models: (...args: unknown[]) => mocks.models(...args),
    saveChannel: (...args: unknown[]) => mocks.saveChannel(...args),
    removeChannel: (...args: unknown[]) => mocks.removeChannel(...args),
    testChannel: (...args: unknown[]) => mocks.testChannel(...args),
  },
}));

vi.mock("@/api/points-access", () => ({
  pointsAccessApi: {
    capabilities: (...args: unknown[]) => mocks.capabilities(...args),
  },
}));

// 真实的 useI18n 用 useCallback 稳定 t；全局测试替身每次返回新函数，
// 会让依赖 t 的 reload 回调在每次渲染后重新拉取设置并回滚未保存的草稿。
vi.mock("@/lib/i18n/i18n", () => {
  const t = (text: string) => text;
  return {
    useI18n: () => ({
      lang: "zh-CN",
      dir: "ltr",
      antdLocale: undefined,
      setLang: () => undefined,
      t,
    }),
  };
});

const aipddView = {
  baseUrl: "https://app.aipdd.work/v1",
  configured: true,
  keyMasked: "sk-****1234",
  localChannelId: 0,
};

/** 全部槽位都绑定 AIPDD，threeD 预先选了 hy3d-2.1。 */
function settingsOf() {
  return {
    channels: [
      {
        id: 0,
        provider: "aipdd" as const,
        name: "AIPDD",
        baseUrl: "https://app.aipdd.work/v1",
        keyMasked: "sk-****1234",
        asrKeyMasked: "",
        preset: "aipdd",
        enabled: true,
        verified: true,
        available: true,
        unavailableReason: "",
      },
    ],
    slots: CONTENT_MEDIA_TYPES.map((mediaType) => ({
      mediaType,
      channelId: 0,
      model: "",
    })),
    aipdd: aipddView,
    policy: {
      allowCustom: true,
      presetTypes: {},
      disabledProviders: [],
      platformComputeOnly: false,
    },
  };
}

describe("ModelSettingsPage 3D 模型槽位", () => {
  it("默认模型面板自动渲染「3D 模型」一行，threeD 只筛选 kind=threeD 的模型，保存时原样提交 threeD 槽位", async () => {
    mocks.capabilities.mockResolvedValue({
      aipdd: { enabled: true },
    });
    mocks.settings.mockResolvedValue(settingsOf());
    mocks.models.mockResolvedValue({
      channelId: 0,
      baseUrl: "https://app.aipdd.work/v1",
      models: [
        { id: "seedream-4.0", kind: "image", vision: false, endpoints: [] },
        { id: "hy3d-2.1", kind: "threeD", vision: false, endpoints: [] },
        { id: "tripo-v2", kind: "threeD", vision: false, endpoints: [] },
      ],
    });
    mocks.saveSettings.mockImplementation(
      async (input: { body: { slots: unknown[] } }) => ({
        ...settingsOf(),
        slots: input.body.slots,
      }),
    );

    const { getByRole } = render(
      <App>
        <ModelSettingsPage />
      </App>,
    );

    await waitFor(() => expect(screen.getByText("3D 模型")).toBeTruthy());

    // 每一行是「类型标签 + 渠道下拉 + 模型下拉」；按标签找到 3D 模型那一行
    const label = screen.getByText("3D 模型");
    const row = label.parentElement;
    if (!row) throw new Error("找不到 3D 模型行");
    const selects = row.querySelectorAll(".ant-select");
    expect(selects.length).toBe(2);
    const modelSelect = selects[1];
    fireEvent.mouseDown(
      modelSelect.querySelector(".ant-select-selector") || modelSelect,
    );

    await waitFor(() => {
      const options = [
        ...document.querySelectorAll(".ant-select-item-option"),
      ].map((node) => node.textContent?.trim() || "");
      expect(options).toEqual(expect.arrayContaining(["hy3d-2.1", "tripo-v2"]));
      expect(options).not.toContain("seedream-4.0");
    });

    // 选中 3D 模型后点保存：slots 里应带 threeD 且 model 为所选模型
    const option = [
      ...document.querySelectorAll(".ant-select-item-option"),
    ].find((node) => node.textContent?.trim() === "hy3d-2.1");
    if (!option) throw new Error("找不到 hy3d-2.1 选项");
    fireEvent.click(option);

    await waitFor(() =>
      expect(
        getByRole("button", { name: /保存设置/ }).hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(getByRole("button", { name: /保存设置/ }));

    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    const arg = mocks.saveSettings.mock.calls[0][0] as {
      body: {
        slots: { mediaType: string; channelId: number; model: string }[];
      };
    };
    const threeD = arg.body.slots.find((slot) => slot.mediaType === "threeD");
    expect(threeD).toEqual({
      mediaType: "threeD",
      channelId: 0,
      model: "hy3d-2.1",
    });
    expect(arg.body.slots.map((slot) => slot.mediaType)).toEqual([
      ...CONTENT_MEDIA_TYPES,
    ]);
  });
});
