"use client";

import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  ReloadOutlined,
  RobotOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import { Button, Card, Space, Spin, Tag } from "antd";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { AccessSetupStatus } from "@enterprise/contracts";
import { pointsAccessApi } from "@/api/points-access";
import { Notice, PageHero, Panel } from "@/components/ui/panel";
import { useI18n } from "@/lib/i18n/i18n";
import { useSession } from "@/lib/session";
import {
  aipddDisabled,
  modelConfigDisabled,
  useCapabilities,
} from "@/lib/capabilities";

export default function OnboardingPage() {
  const { t } = useI18n();
  const capabilities = useCapabilities();
  const aipddOff = aipddDisabled(capabilities);
  const modelConfigOff = modelConfigDisabled(capabilities);
  const { me } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const surface =
    searchParams.get("surface") === "ADMIN" ||
    me?.currentIdentity === "PLATFORM_ADMIN"
      ? "ADMIN"
      : "USER";
  const [status, setStatus] = useState<AccessSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setStatus(await pointsAccessApi.setupStatus({ query: { surface } }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("初始化状态读取失败"));
    } finally {
      setLoading(false);
    }
  }, [surface, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener("access-setup:changed", refresh);
    return () => {
      window.removeEventListener("access-setup:changed", refresh);
    };
  }, [load]);

  const enter = () => {
    if (me?.userId) {
      window.sessionStorage.removeItem(`access-onboarding-active:${me.userId}`);
    }
    router.replace(surface === "ADMIN" ? "/admin" : "/dashboard");
  };

  const admin = surface === "ADMIN";

  return (
    <>
      <PageHero
        title={admin ? "平台管理初始化引导" : "欢迎使用"}
        desc={t(
          admin
            ? "积分充值和模型配置均为可选项，不再作为进入平台管理的强制条件；使用功能时如积分不足，系统会提醒你充值积分。"
            : "积分充值和模型配置均为可选项，不再作为进入业务功能的强制条件；使用功能时如积分不足，系统会提醒你充值积分。",
        )}
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            {t("重新检查")}
          </Button>
        }
      />

      {error ? (
        <Notice variant="error">
          {error}
          <Button type="link" onClick={() => void load()}>{t("重试")}</Button>
        </Notice>
      ) : null}

      {loading && !status ? (
        <Panel title={t("正在检查使用准备")}>
          <Spin description={t("正在检查…")}><div /></Spin>
        </Panel>
      ) : null}

      {status ? (
        <>
          <Notice variant="info">
            {t(
              admin
                ? "不再强制校验积分充值与模型配置，你可以直接进入平台管理；以下准备项可按需完成。"
                : "不再强制校验积分充值与模型配置，你可以直接使用业务功能；积分不足时会提醒你充值积分。",
            )}
          </Notice>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16, marginTop: 16 }}>
            {!admin ? (
              <Card
                title={<Space><WalletOutlined /><span>{t("积分充值")}</span></Space>}
                extra={status.rechargeCompleted ? <Tag color="success">{t("已完成")}</Tag> : <Tag>{t("未完成")}</Tag>}
              >
                <p className="muted">
                  {t("通过微信或 Stripe 完成一次真实充值。只有支付成功的充值订单计入完成状态，赠送积分、后台调整和授权额度不算充值。")}
                </p>
                <Link href="/points">
                  <Button type={status.rechargeCompleted ? "default" : "primary"}>
                    {status.rechargeCompleted ? t("查看积分中心") : t("去充值")}
                  </Button>
                </Link>
              </Card>
            ) : null}

            {modelConfigOff ? (
              <Card title={<Space><RobotOutlined /><span>{t("模型配置")}</span></Space>}>
                <p className="muted">
                  平台管理员已关闭用户自行配置模型，当前统一使用平台默认模型；使用功能时如积分不足，系统会提醒你充值积分。
                </p>
              </Card>
            ) : (
              <Card
                title={<Space><RobotOutlined /><span>{t("模型配置")}</span></Space>}
                extra={status.modelConfigured ? <Tag color="success">{t("已完成")}</Tag> : <Tag>{t("未完成")}</Tag>}
              >
                <p className="muted">
                  {t(
                    aipddOff
                      ? "添加自定义 OpenAI 兼容渠道并测试通过，然后在「模型设置」中为文本类型选择一个可用模型。"
                      : "绑定 AIPDD API Key，或添加自定义 OpenAI 兼容渠道并测试通过，然后在「模型设置」中为文本类型选择一个可用模型。",
                  )}
                </p>
                <Space wrap>
                  {aipddOff ? null : (
                    <Link href="/developer/keys">
                      <Button>{t("绑定 API Key")}</Button>
                    </Link>
                  )}
                  <Link href="/model-settings">
                    <Button type={status.modelConfigured ? "default" : "primary"}>
                      {status.modelConfigured ? t("查看模型设置") : t("去配置模型")}
                    </Button>
                  </Link>
                </Space>
              </Card>
            )}
          </div>

          <Panel title={t("进入系统")}>
            <Space>
              <CheckCircleOutlined style={{ color: "#52c41a", fontSize: 22 }} />
              <span>{t(admin ? "现在可以进入平台管理。" : "现在可以进入业务功能。")}</span>
              <Button type="primary" icon={<ArrowRightOutlined />} onClick={enter}>
                {admin ? t("进入平台管理") : t("开始使用")}
              </Button>
            </Space>
          </Panel>
        </>
      ) : null}
    </>
  );
}
