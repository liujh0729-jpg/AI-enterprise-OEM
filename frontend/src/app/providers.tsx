"use client";

import { AntdRegistry } from "@ant-design/nextjs-registry";
import { App, ConfigProvider, theme as antdTheme, type ThemeConfig } from "antd";
import type { ReactNode } from "react";
import { QueryProvider } from "@/query/client";
import { SessionProvider } from "@/lib/session";
import { PersonalizationProvider } from "@/lib/personalization";
import { SiteBrandProvider } from "@/lib/site-brand";
import { I18nProvider, useI18n } from "@/lib/i18n/i18n";
import { usePrefersDark } from "@/lib/theme-mode";

const sharedToken = {
  colorPrimary: "#1677ff",
  colorInfo: "#1677ff",
  colorSuccess: "#52c41a",
  colorWarning: "#faad14",
  colorError: "#ff4d4f",
  borderRadius: 6,
  fontFamily:
    "AlibabaSans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif",
};

const lightTheme: ThemeConfig = {
  algorithm: antdTheme.defaultAlgorithm,
  token: {
    ...sharedToken,
    colorBgLayout: "#f5f5f5",
  },
};

/** 与 globals.css 的暗色设计令牌同色值，保证 antd 组件与页面自定义样式观感一致。 */
const darkTheme: ThemeConfig = {
  algorithm: antdTheme.darkAlgorithm,
  token: {
    ...sharedToken,
    colorBgLayout: "#0b0f19",
    colorBgContainer: "#151d2e",
    colorBgElevated: "#1b2436",
    colorBgSpotlight: "#2a3549",
    colorText: "#e6edf7",
    colorTextSecondary: "#c5cfdd",
    colorTextTertiary: "#94a3b8",
    colorTextQuaternary: "#7c8aa3",
    colorBorder: "#2b3649",
    colorBorderSecondary: "#222c3e",
    colorFillAlter: "#101726",
    colorFillSecondary: "rgba(255, 255, 255, 0.08)",
    colorFillTertiary: "rgba(255, 255, 255, 0.06)",
    colorFillQuaternary: "rgba(255, 255, 255, 0.04)",
  },
};

/** ConfigProvider 需要读当前语言，而语言又在 I18nProvider 里——中间层桥接一下。 */
function LocaleBridge({ children }: { children: ReactNode }) {
  const { antdLocale, dir } = useI18n();
  const dark = usePrefersDark();
  return (
    <ConfigProvider
      locale={antdLocale}
      direction={dir}
      theme={dark ? darkTheme : lightTheme}
    >
      <App>
        <QueryProvider>
          <SessionProvider>
            <PersonalizationProvider>{children}</PersonalizationProvider>
          </SessionProvider>
        </QueryProvider>
      </App>
    </ConfigProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AntdRegistry>
      {/* 层级：站点配置 → 多语言 → antd locale/主题 → 会话；SiteBrand/I18n 不依赖 antd 上下文，放在 ConfigProvider 之上。 */}
      <SiteBrandProvider>
        <I18nProvider>
          <LocaleBridge>{children}</LocaleBridge>
        </I18nProvider>
      </SiteBrandProvider>
    </AntdRegistry>
  );
}
