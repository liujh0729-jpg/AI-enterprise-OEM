"use client";

import { DesktopOutlined, MobileOutlined, ReloadOutlined } from "@ant-design/icons";
import type {
  RemoteBindCodeView,
  RemoteBindDeviceView,
} from "@enterprise/contracts";
import { App, Button, Popconfirm, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { remoteBindApi } from "@/api/remote-bind";
import { Notice, PageHero, Panel } from "@/components/ui/panel";

const ROLE_LABEL: Record<string, string> = {
  host: "主机（被控）",
  client: "控制端",
};

function remainingText(seconds: number): string {
  const safe = Math.max(0, seconds);
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

/** 我的设备（/account/devices）：旧方式的 Remote 配对码入口 + 已绑定设备台账；新流程见「Agent-Bot → 设备绑定」。 */
export default function AccountDevicesPage() {
  const { message } = App.useApp();
  const [devices, setDevices] = useState<RemoteBindDeviceView[]>([]);
  const [bind, setBind] = useState<RemoteBindCodeView | null>(null);
  const [busy, setBusy] = useState<"DESKTOP" | "MOBILE" | "">("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState(0);

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const value = await remoteBindApi.devices();
      setDevices(value?.list ?? []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "设备列表加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!bind) {
      setRemaining(0);
      return;
    }
    const expiresAt = new Date(bind.expiresAt).getTime();
    const tick = () =>
      setRemaining(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [bind]);

  const create = async (kind: "DESKTOP" | "MOBILE") => {
    setBusy(kind);
    setError("");
    try {
      const value = await remoteBindApi.createCode({
        body: { kind, siteUrl: window.location.origin },
      });
      if (!value) throw new Error("生成绑定码失败");
      setBind(value.code);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "生成绑定码失败");
    } finally {
      setBusy("");
    }
  };

  const copy = async () => {
    if (!bind) return;
    const text = `${bind.serverUrl}\n${bind.code}`;
    try {
      await navigator.clipboard.writeText(text);
      message.success("已复制服务器地址和配对码");
    } catch {
      message.warning("复制失败，请手动选择文本复制");
    }
  };

  const revoke = useCallback(
    async (deviceId: string) => {
      try {
        await remoteBindApi.revokeDevice({ params: { deviceId } });
        message.success("已解绑");
        await reload();
      } catch (reason) {
        message.error(reason instanceof Error ? reason.message : "解绑失败");
      }
    },
    [message, reload],
  );

  const columns = useMemo<ColumnsType<RemoteBindDeviceView>>(
    () => [
      {
        title: "设备",
        dataIndex: "name",
        render: (_: unknown, row) => (
          <div>
            <div>{row.name}</div>
            <div style={{ fontSize: 12, opacity: 0.55 }}>
              {row.deviceId.slice(0, 8)} · {row.platform}
            </div>
          </div>
        ),
      },
      {
        title: "角色",
        dataIndex: "role",
        width: 130,
        render: (role: string) => ROLE_LABEL[role] ?? role,
      },
      {
        title: "版本",
        width: 180,
        render: (_: unknown, row) => row.clientVersion || "-",
      },
      {
        title: "状态",
        dataIndex: "online",
        width: 90,
        render: (online: boolean | undefined) =>
          online ? <Tag color="green">在线</Tag> : <Tag>离线</Tag>,
      },
      {
        title: "操作",
        width: 100,
        render: (_: unknown, row) => (
          <Popconfirm
            title="解绑这台设备？"
            description="解绑后它将无法再连接本平台的 Remote 服务。"
            okText="解绑"
            cancelText="取消"
            onConfirm={() => void revoke(row.deviceId)}
          >
            <Button type="link" danger size="small">
              解绑
            </Button>
          </Popconfirm>
        ),
      },
    ],
    [revoke],
  );

  return (
    <>
      <PageHero
        title="我的设备"
        desc="旧方式的配对入口：用服务器地址 + 配对码把 AWBotDSH 或 DSH Go 绑定到本平台，一码一设备，10 分钟内有效。新流程走「Agent-Bot」里的设备绑定与手机登录平台。"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void reload()}>
            刷新
          </Button>
        }
      />
      {error ? <Notice variant="error">{error}</Notice> : null}

      <Notice variant="warn">
        旧方式（兼容旧客户端）：这页的「服务器地址 + 8 位配对码」只留给还没升级的 AWBotDSH / DSH Go。
        统一配对在「Agent-Bot」：「设备绑定」是电脑⇄平台（AWBotDSH 主机页签 · 生成设备绑定码），
        「手机登录平台」是手机⇄平台（AWBot 手机页签 · 生成手机登录码）；
        手机与电脑配对在客户端「账户与余额 → 手机与主机」里完成，本页不生成那份码。
      </Notice>

      <Panel
        title="生成配对码"
        titleBadge="旧方式"
        titleExtra="桌面端会同时注册主机与控制端；手机端只注册控制端。服务器地址取当前访问地址，没配置站点域名也可用 IP。"
      >
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button
            type="primary"
            icon={<DesktopOutlined />}
            loading={busy === "DESKTOP"}
            onClick={() => void create("DESKTOP")}
          >
            生成桌面配对码
          </Button>
          <Button
            icon={<MobileOutlined />}
            loading={busy === "MOBILE"}
            onClick={() => void create("MOBILE")}
          >
            生成手机配对码
          </Button>
        </div>
        {bind ? (
          <div
            style={{
              marginTop: 16,
              padding: 16,
              border: "1px solid var(--ant-color-border, #e5e7eb)",
              borderRadius: 8,
            }}
          >
            <div style={{ fontSize: 12, opacity: 0.6 }}>服务器地址</div>
            <div style={{ fontSize: 16, marginBottom: 8 }}>{bind.serverUrl}</div>
            <div style={{ fontSize: 12, opacity: 0.6 }}>配对码</div>
            <div
              style={{
                fontSize: 28,
                letterSpacing: 4,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              }}
            >
              {bind.code}
            </div>
            <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
              <Tag color={remaining > 0 ? "blue" : "red"}>
                {remaining > 0 ? `剩余 ${remainingText(remaining)}` : "已过期，请重新生成"}
              </Tag>
              <Button size="small" onClick={() => void copy()}>
                复制地址和码
              </Button>
            </div>
            <div style={{ marginTop: 10, fontSize: 13, opacity: 0.7 }}>
              在旧版客户端「设置 → 设备绑定」输入上面的服务器地址和配对码；绑定成功后会自动注册到本平台。
              新装的客户端请走「Agent-Bot → 设备绑定」。
            </div>
          </div>
        ) : null}
      </Panel>

      <Panel title="已绑定设备" extra={<span style={{ opacity: 0.6 }}>共 {devices.length} 台</span>}>
        <Table
          rowKey="deviceId"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={devices}
          pagination={false}
          locale={{ emptyText: "还没有绑定设备" }}
        />
      </Panel>
    </>
  );
}
