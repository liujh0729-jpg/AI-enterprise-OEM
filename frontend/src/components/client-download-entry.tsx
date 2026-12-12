"use client";

import { ChromeOutlined, DesktopOutlined, MobileOutlined } from "@ant-design/icons";
import { Button, Tooltip } from "antd";
import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n/i18n";

/**
 * 顶栏下载入口：手机端（AWBot）、PC 端（AWBotDSH）与 Chrome 插件各一个图标，点击进入站内下载页。
 * 下载页里的实际下载地址由「站点设置 → 桌面端 / 手机端 / Chrome 插件下载地址」维护，未配置时下载页提示暂未提供。
 */
export function ClientDownloadEntries() {
  const { t } = useI18n();
  const router = useRouter();
  const entries = [
    {
      key: "download-mobile",
      label: t("下载 AWBot 手机端"),
      href: "/downloads/mobile",
      icon: <MobileOutlined />,
    },
    {
      key: "download-pc",
      label: t("下载 AWBotDSH PC 端"),
      href: "/downloads/desktop",
      icon: <DesktopOutlined />,
    },
    {
      key: "download-chrome",
      label: t("下载 Chrome 插件"),
      href: "/downloads/chrome",
      icon: <ChromeOutlined />,
    },
  ];

  return (
    <>
      {entries.map((entry) => (
        <Tooltip title={entry.label} key={entry.key}>
          <Button
            type="text"
            size="small"
            icon={entry.icon}
            style={{ opacity: 0.65 }}
            aria-label={entry.label}
            onClick={() => router.push(entry.href)}
          />
        </Tooltip>
      ))}
    </>
  );
}
