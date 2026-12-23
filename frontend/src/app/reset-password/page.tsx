"use client";

import {
  ArrowLeftOutlined,
  LockOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import { LoginForm, ProFormText } from "@ant-design/pro-components";
import { Alert, App, Button, Form, Result } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BrandLogo } from "@/components/brand-logo";
import { LanguageSwitcher } from "@/components/language-switcher";
import { PRODUCT_NAME } from "@/lib/brand";
import { useI18n } from "@/lib/i18n/i18n";
import { useSiteBrand } from "@/lib/site-brand";
import { authApi, type AccountConfig, type CodeChannel } from "@/api/auth";
import styles from "../login/login.module.css";

type ResetValues = {
  target?: string;
  code?: string;
  password?: string;
  confirm?: string;
  account?: string;
  oldPassword?: string;
  tokenPassword?: string;
  tokenConfirm?: string;
};

const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;
const PASSWORD_MESSAGE = "密码至少 8 位，且需同时包含字母和数字";

const FALLBACK_CONFIG: AccountConfig = {
  registerModes: ["USERNAME"],
  availability: { USERNAME: true, EMAIL: false, PHONE: false },
  loginMethods: ["PASSWORD"],
  loginAvailability: {
    PASSWORD: true,
    EMAIL_CODE: false,
    SMS_CODE: false,
    WECHAT: false,
  },
  loginMode: "PASSWORD",
  passwordRecovery: {
    enabled: true,
    PASSWORD: true,
    EMAIL: false,
    SMS: false,
    MODE: "OLD_PASSWORD",
    OLD_PASSWORD: true,
    EMAIL_LINK: false,
  },
  wechat: { enabled: false },
  captchaRequired: false,
  industries: [],
};

export default function ResetPasswordPage() {
  const { message } = App.useApp();
  const brand = useSiteBrand();
  const { t } = useI18n();
  const [form] = Form.useForm<ResetValues>();
  const [config, setConfig] = useState<AccountConfig | null>(null);
  const [mailSent, setMailSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [tips, setTips] = useState("");
  const [done, setDone] = useState(false);

  /** 邮件一次性链接：带 token 时只填新密码，不走验证码。 */
  const token = useMemo(() => {
    if (typeof window === "undefined") return "";
    return (
      new URLSearchParams(window.location.search).get("token") || ""
    ).trim();
  }, []);

  useEffect(() => {
    let alive = true;
    authApi
      .accountConfig()
      .then((value) => {
        if (!alive) return;
        setConfig(value);
      })
      .catch(() => {
        if (alive) setConfig(FALLBACK_CONFIG);
      });
    return () => {
      alive = false;
    };
  }, []);

  const channels = useMemo(() => {
    const source = config ?? FALLBACK_CONFIG;
    return (["EMAIL", "SMS"] as CodeChannel[]).filter(
      (item) => source.passwordRecovery[item],
    );
  }, [config]);

  /** 管理员选择的重置方式：EMAIL＝发送重置邮件；OLD_PASSWORD＝输入账号 + 旧密码 + 新密码。 */
  const resetMode = useMemo<"EMAIL" | "OLD_PASSWORD">(() => {
    const source = config ?? FALLBACK_CONFIG;
    return source.passwordRecovery.MODE === "EMAIL" ? "EMAIL" : "OLD_PASSWORD";
  }, [config]);

  const sendResetMail = useCallback(async () => {
    if (sending || busy) return;
    let target: string;
    try {
      const values = await form.validateFields(["target"]);
      target = String(values.target || "").trim();
    } catch {
      return;
    }
    setSending(true);
    setTips("");
    try {
      await authApi.forgotPassword("EMAIL", target);
      setMailSent(true);
      message.success(t("重置邮件已发送，请查收邮箱"));
    } catch (error) {
      setTips(
        error instanceof Error ? error.message : t("网络异常，请稍后再试"),
      );
    } finally {
      setSending(false);
    }
  }, [busy, form, message, sending, t]);

  const submit = async (values: ResetValues) => {
    setBusy(true);
    setTips("");
    try {
      if (token) {
        await authApi.resetPasswordByToken(
          token,
          String(values.tokenPassword || ""),
        );
      } else if (resetMode === "OLD_PASSWORD") {
        await authApi.resetPasswordByOldPassword({
          account: String(values.account || ""),
          oldPassword: String(values.oldPassword || ""),
          password: String(values.password || ""),
        });
      } else {
        await authApi.resetPassword({
          channel: "EMAIL",
          target: String(values.target || ""),
          code: String(values.code || ""),
          password: String(values.password || ""),
        });
      }
      setDone(true);
    } catch (error) {
      setTips(
        error instanceof Error ? error.message : t("网络异常，请稍后再试"),
      );
    } finally {
      setBusy(false);
    }
  };

  const disabledByPolicy =
    !token &&
    !!config &&
    (!config.passwordRecovery.enabled || channels.length === 0 && resetMode !== "OLD_PASSWORD");

  return (
    <div className={styles.page}>
      <div style={{ position: "absolute", top: 16, right: 16, zIndex: 2 }}>
        <LanguageSwitcher />
      </div>
      <main className={styles.main}>
        <section className={styles.authSection} aria-label={t("找回密码")}>
          <LoginForm<ResetValues>
            form={form}
            logo={
              <BrandLogo
                size={48}
                className={styles.logo}
                priority
                src={brand.siteLogo || undefined}
              />
            }
            title={
              <h1 className={styles.title}>{brand.siteName || PRODUCT_NAME}</h1>
            }
            subTitle={t("重置登录密码")}
            contentStyle={{ width: "100%", maxWidth: 368 }}
            onFinish={submit}
            disabled={busy}
            validateTrigger="onBlur"
            submitter={
              done || disabledByPolicy
                ? false
                : {
                    searchConfig: { submitText: t("重置密码") },
                    submitButtonProps: {
                      loading: busy,
                      className: styles.submit,
                    },
                  }
            }
            message={
              tips ? (
                <Alert
                  className={styles.alert}
                  title={tips}
                  type="error"
                  showIcon
                  closable
                  onClose={() => setTips("")}
                />
              ) : undefined
            }
          >
            {done ? (
              <Result
                status="success"
                title={t("密码已重置")}
                subTitle={t("请使用新密码重新登录")}
                extra={
                  <Button type="primary" href="/login">
                    {t("去登录")}
                  </Button>
                }
              />
            ) : disabledByPolicy ? (
              <>
                <Alert
                  className={styles.alert}
                  type="warning"
                  showIcon
                  title={t("密码找回未开启")}
                  description={t(
                    "请联系管理员在后台「账号与登录」里配置密码重置方式。",
                  )}
                />
                <Button block href="/login" icon={<ArrowLeftOutlined />}>
                  {t("返回登录")}
                </Button>
              </>
            ) : token ? (
              <>
                <Alert
                  className={styles.alert}
                  type="info"
                  showIcon
                  title={t("请设置新密码，链接 30 分钟内有效且只能使用一次。")}
                />
                <ProFormText.Password
                  name="tokenPassword"
                  fieldProps={{
                    size: "large",
                    prefix: <LockOutlined />,
                    autoComplete: "new-password",
                    "aria-label": t("新密码"),
                  }}
                  placeholder={t("新密码（至少 8 位，含字母和数字）")}
                  rules={[
                    {
                      required: true,
                      pattern: PASSWORD_PATTERN,
                      message: t(PASSWORD_MESSAGE),
                    },
                  ]}
                />
                <ProFormText.Password
                  name="tokenConfirm"
                  dependencies={["tokenPassword"]}
                  fieldProps={{
                    size: "large",
                    prefix: <LockOutlined />,
                    autoComplete: "new-password",
                    "aria-label": t("确认新密码"),
                  }}
                  placeholder={t("确认新密码")}
                  rules={[
                    { required: true, message: t("请再次输入新密码") },
                    ({ getFieldValue }) => ({
                      validator(_, value) {
                        return !value ||
                          getFieldValue("tokenPassword") === value
                          ? Promise.resolve()
                          : Promise.reject(
                              new Error(t("两次输入的密码不一致")),
                            );
                      },
                    }),
                  ]}
                />
                <Button
                  type="link"
                  block
                  href="/login"
                  icon={<ArrowLeftOutlined />}
                >
                  {t("返回登录")}
                </Button>
              </>
            ) : resetMode === "EMAIL" ? (
              <>
                <Alert
                  className={styles.alert}
                  type="info"
                  showIcon
                  title={t("请输入账号邮箱，我们会发送一封重置密码邮件。")}
                />
                <ProFormText
                  name="target"
                  fieldProps={{
                    size: "large",
                    prefix: <MailOutlined />,
                    autoComplete: "email",
                    inputMode: "email",
                    "aria-label": t("注册时使用的邮箱"),
                  }}
                  placeholder={t("注册时使用的邮箱")}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: t("请输入账号邮箱"),
                    },
                    {
                      type: "email" as const,
                      transform: (value: string) => value?.trim(),
                      message: t("请输入有效的邮箱地址"),
                    },
                  ]}
                />
                {mailSent ? (
                  <>
                    <Alert
                      className={styles.alert}
                      type="success"
                      showIcon
                      title={t("重置邮件已发送")}
                      description={t("请打开邮件里的链接设置新密码，链接 30 分钟内有效且只能使用一次。")}
                    />
                    <Button
                      block
                      loading={sending}
                      disabled={busy}
                      className={styles.submit}
                      onClick={() => void sendResetMail()}
                    >
                      {t("重新发送重置邮件")}
                    </Button>
                  </>
                ) : (
                  <Button
                    block
                    type="primary"
                    size="large"
                    loading={sending}
                    disabled={busy}
                    className={styles.submit}
                    onClick={() => void sendResetMail()}
                  >
                    {t("发送重置邮件")}
                  </Button>
                )}
                <Button
                  type="link"
                  block
                  href="/login"
                  icon={<ArrowLeftOutlined />}
                >
                  {t("返回登录")}
                </Button>
              </>
            ) : (
              <>
                <Alert
                  className={styles.alert}
                  type="info"
                  showIcon
                  title={t("请输入登录账号、旧密码并设置新密码。")}
                />
                <ProFormText
                  name="account"
                  fieldProps={{
                    size: "large",
                    prefix: <SafetyCertificateOutlined />,
                    autoComplete: "username",
                    "aria-label": t("用户名 / 邮箱 / 手机号"),
                  }}
                  placeholder={t("用户名 / 邮箱 / 手机号")}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: t("请输入账号"),
                    },
                  ]}
                />
                <ProFormText.Password
                  name="oldPassword"
                  fieldProps={{
                    size: "large",
                    prefix: <LockOutlined />,
                    autoComplete: "current-password",
                    "aria-label": t("旧密码"),
                  }}
                  placeholder={t("旧密码")}
                  rules={[{ required: true, message: t("请输入旧密码") }]}
                />
                <ProFormText.Password
                  name="password"
                  fieldProps={{
                    size: "large",
                    prefix: <LockOutlined />,
                    autoComplete: "new-password",
                    "aria-label": t("新密码"),
                  }}
                  placeholder={t("新密码（至少 8 位，含字母和数字）")}
                  rules={[
                    {
                      required: true,
                      pattern: PASSWORD_PATTERN,
                      message: t(PASSWORD_MESSAGE),
                    },
                  ]}
                />
                <ProFormText.Password
                  name="confirm"
                  dependencies={["password"]}
                  fieldProps={{
                    size: "large",
                    prefix: <LockOutlined />,
                    autoComplete: "new-password",
                    "aria-label": t("确认新密码"),
                  }}
                  placeholder={t("确认新密码")}
                  rules={[
                    { required: true, message: t("请再次输入新密码") },
                    ({ getFieldValue }) => ({
                      validator(_, value) {
                        return !value || getFieldValue("password") === value
                          ? Promise.resolve()
                          : Promise.reject(
                              new Error(t("两次输入的密码不一致")),
                            );
                      },
                    }),
                  ]}
                />
                <Button
                  type="link"
                  block
                  href="/login"
                  icon={<ArrowLeftOutlined />}
                >
                  {t("返回登录")}
                </Button>
              </>
            )}
          </LoginForm>
        </section>
      </main>
    </div>
  );
}
