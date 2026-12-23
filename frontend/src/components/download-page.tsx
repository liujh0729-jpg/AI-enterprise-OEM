"use client";

import {
  ChromeOutlined,
  DesktopOutlined,
  DownloadOutlined,
  MobileOutlined,
} from "@ant-design/icons";
import { Button, Card, Space, Typography } from "antd";
import Link from "next/link";
import type { ReactNode } from "react";
import { PRODUCT_NAME } from "@/lib/brand";
import { useSiteBrand } from "@/lib/site-brand";

export type DownloadKind = "desktop" | "mobile" | "chrome";

const META: Record<
  DownloadKind,
  {
    title: string;
    summary: string;
    icon: ReactNode;
    steps: string[];
    notes: string[];
  }
> = {
  desktop: {
    title: "AWBotDSH 桌面端",
    summary:
      "桌面工作台客户端：连接你的工作区，运行智能体与本机工具，离线时指令排队、上线即执行。",
    icon: <DesktopOutlined />,
    steps: [
      "下载安装包并完成安装。",
      "首次启动用本系统账号登录，选择要连接的工作区。",
      "桌面端与网页端共用同一账号与数据，有新版本时可在客户端内更新。",
    ],
    notes: [
      "安装包由平台统一发布，请只从本站或管理员指定的地址下载。",
      "如安装时被系统拦截，请确认来源后放行。",
    ],
  },
  mobile: {
    title: "AWBot 手机端",
    summary:
      "移动办公延伸：在手机上处理待办、订单、消息与审批，随时跟进业务进度。",
    icon: <MobileOutlined />,
    steps: [
      "下载安装包并在手机上完成安装（Android 安装包需要允许「安装未知来源应用」）。",
      "打开应用，用本系统账号登录。",
      "登录后即可查看待办、消息与业务台账，与网页端数据同步。",
    ],
    notes: [
      "iOS 版本如需通过 App Store 安装，请以管理员公布的地址为准。",
      "请勿从陌生链接下载，避免账号与数据风险。",
    ],
  },
  chrome: {
    title: "Chrome 插件",
    summary:
      "浏览器扩展：让智能体在你已登录的网页上执行采集、分发与获客等任务，账号凭据不出本机。",
    icon: <ChromeOutlined />,
    steps: [
      "下载插件包（zip）并解压。",
      "在 Chrome / Edge 地址栏打开 chrome://extensions/，开启右上角「开发者模式」。",
      "点击「加载已解压的扩展程序」，选择解压出的文件夹。",
      "登录本系统后，可在顶栏插件入口查看版本与使用说明。",
    ],
    notes: [
      "支持 Chrome 109+ 与 Edge 109+（Chromium 内核），手机浏览器不支持安装。",
      "插件只复用你已登录的会话，不读取 Cookie，也不回传登录凭据。",
    ],
  },
};

const ORDER: DownloadKind[] = ["desktop", "mobile", "chrome"];
const SHORT_LABEL: Record<DownloadKind, string> = {
  desktop: "桌面端",
  mobile: "手机端",
  chrome: "Chrome 插件",
};

/** 公开下载页（免登录可读）：桌面端 / 手机端 / Chrome 插件，下载地址由平台管理员在后台配置。 */
export function DownloadPage({ kind }: { kind: DownloadKind }) {
  const brand = useSiteBrand();
  const meta = META[kind];
  const rawUrl =
    kind === "desktop"
      ? brand.pcDownloadUrl
      : kind === "mobile"
        ? brand.mobileDownloadUrl
        : brand.chromeDownloadUrl;
  const url = (rawUrl || "").trim();

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", padding: "48px 16px" }}>
      <div style={{ maxWidth: 820, margin: "0 auto" }}>
        <div style={{ textAlign: "center", marginBottom: 20, fontSize: 13, color: "var(--text-3)" }}>
          <Link href="/">{brand.siteName || PRODUCT_NAME}</Link>
          {" · "}
          <Link href={`/downloads/${kind}`}>{meta.title}</Link>
        </div>

        <Card>
          <Typography.Title level={3} style={{ marginTop: 0 }}>
            {meta.icon} {meta.title}
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ fontSize: 14 }}>
            {meta.summary}
          </Typography.Paragraph>

          <Space orientation="vertical" size={12} style={{ width: "100%", marginTop: 8 }}>
            {url ? (
              <>
                <Button
                  type="primary"
                  size="large"
                  icon={<DownloadOutlined />}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  立即下载
                </Button>
                <span className="mono text-12 muted" style={{ wordBreak: "break-all" }}>
                  下载地址：{url}
                </span>
              </>
            ) : (
              <>
                <Button type="primary" size="large" icon={<DownloadOutlined />} disabled>
                  立即下载
                </Button>
                <Typography.Text type="warning">
                  平台暂未提供该客户端的下载地址，请联系管理员。
                </Typography.Text>
              </>
            )}
          </Space>

          <div style={{ marginTop: 20 }}>
            <Typography.Text strong>安装步骤</Typography.Text>
            <ol style={{ margin: "8px 0 0", paddingInlineStart: 20, lineHeight: 1.9 }}>
              {meta.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>

          <div style={{ marginTop: 16 }}>
            <Typography.Text strong>注意事项</Typography.Text>
            <ul style={{ margin: "8px 0 0", paddingInlineStart: 20, lineHeight: 1.9 }}>
              {meta.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>

          <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid #f0f0f0" }}>
            <Space size={12} wrap>
              {ORDER.filter((item) => item !== kind).map((item) => (
                <Link key={item} href={`/downloads/${item}`}>
                  {SHORT_LABEL[item]}下载
                </Link>
              ))}
              <Link href="/">返回官网</Link>
            </Space>
          </div>
        </Card>
      </div>
    </div>
  );
}
