"use client";

import { ApiError } from "@enterprise/contracts";
import { Alert, Button, Input, Rate, Space, Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import { publicDeskApi } from "@/api/collab";
import { RawImg } from "@/components/ui/raw-img";
import { useI18n } from "@/lib/i18n/i18n";

type Message = {
  id: number;
  senderType: string;
  senderName: string;
  content: string;
  createdAt: string;
};

/**
 * 访客窗口的错误分类：401 会话失效要能重新进入，网络错误与业务错误分开提示。
 * 业务错误只展示后端中文业务提示；英文内部默认文案（如 service unavailable）一律换成通用中文。
 */
type Failure = { kind: "expired" | "network" | "business"; text: string };

const GENERIC_FAILURE = "操作失败，请稍后重试";
const NETWORK_FAILURE = "网络异常，请稍后再试";
const EXPIRED_FAILURE = "会话已失效，请重新进入咨询";

const hasCjk = (text: string) => /[\u4e00-\u9fff]/.test(text);

function failureOf(reason: unknown): Failure {
  if (reason instanceof ApiError) {
    if (reason.status === 401 || reason.code === 401)
      return { kind: "expired", text: EXPIRED_FAILURE };
    if (reason.kind === "network" || reason.kind === "timeout")
      return { kind: "network", text: NETWORK_FAILURE };
    const message = (reason.message || "").trim();
    return {
      kind: "business",
      text: hasCjk(message) ? message : GENERIC_FAILURE,
    };
  }
  return { kind: "business", text: GENERIC_FAILURE };
}

type Session = {
  token: string;
  site: { name: string; appearance: Record<string, unknown> };
  conversationId: number;
  settings: {
    welcomeText: string;
    queueText: string;
    offlineText: string;
    ratingEnabled: boolean;
    requireContact: boolean;
  };
  messages: Message[];
};

export default function ServiceDeskEmbedPage() {
  const { t } = useI18n();
  const [siteKey, setSiteKey] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [contact, setContact] = useState("");
  const [nickname, setNickname] = useState("");
  const [needContact, setNeedContact] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const [rating, setRating] = useState(0);
  const [closed, setClosed] = useState(false);
  // 重进计数：会话失效或网络失败后由用户点按钮触发重建，effect 按它重跑
  const [attempt, setAttempt] = useState(0);
  const bottomRef = useRef<HTMLDivElement>(null);

  // 小程序客服页会把「店铺/订单」上下文塞进 ctx，随来源一起带给客服坐席
  const sourceUrl = () => {
    const ctx = new URLSearchParams(window.location.search).get("ctx") || "";
    return [document.referrer || "", ctx.trim()].filter(Boolean).join(" ");
  };

  useEffect(() => {
    const key = new URLSearchParams(window.location.search).get("key") || "";
    setSiteKey(key);
    if (!key) {
      setError({ kind: "business", text: "缺少站点标识" });
      return;
    }
    const token = window.localStorage.getItem(`sd_${key}`) || "";
    // 防中转：先取一次性票据再建会话；取票失败不阻断（STANDARD 档不要求票据）
    publicDeskApi
      .ticket(key)
      .catch(() => null)
      .then((ticket) =>
        publicDeskApi.session({
          siteKey: key,
          token: token || undefined,
          sourceUrl: sourceUrl(),
          ...(ticket?.ticket ? { ticket: ticket.ticket } : {}),
        }),
      )
      .then((value) => {
        const data = value as Session;
        window.localStorage.setItem(`sd_${key}`, data.token);
        setSession(data);
        setMessages(data.messages || []);
        setNeedContact(Boolean(data.settings.requireContact) && !data.token);
      })
      .catch((reason: unknown) => {
        if (reason instanceof Error && reason.message.includes("联系方式")) {
          setNeedContact(true);
          return;
        }
        const failure = failureOf(reason);
        // 会话令牌已不可用：丢掉本地令牌，否则「重新进入」还会带着失效令牌
        if (failure.kind === "expired")
          window.localStorage.removeItem(`sd_${key}`);
        setError(failure);
      });
  }, [attempt]);

  /**
   * 会话失效 / 网络失败后的可操作出口：重新建会话。
   * 失效令牌已在各失败分支里清掉；网络失败保留令牌，重试后仍回到原来的会话。
   */
  const restart = () => {
    setSession(null);
    setMessages([]);
    setNeedContact(false);
    setClosed(false);
    setError(null);
    setAttempt((value) => value + 1);
  };

  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => {
      publicDeskApi
        .messages(session.conversationId, session.token)
        .then((value) => {
          // 网络恢复后撤掉上一次的断网提示；业务错误保持到用户处理
          setError((prev) => (prev?.kind === "network" ? null : prev));
          const data = value as { messages: Message[] };
          if (data.messages?.length) {
            setMessages((prev) => {
              const seen = new Set(prev.map((item) => item.id));
              const next = [...prev];
              for (const item of data.messages) {
                if (!seen.has(item.id)) next.push(item);
              }
              return next;
            });
          }
        })
        .catch((reason: unknown) => {
          // 401 不能永久静默：丢掉失效令牌、停轮询并给出「重新进入」出口；网络抖动只提示，继续轮询
          const failure = failureOf(reason);
          if (failure.kind === "expired") {
            if (siteKey) window.localStorage.removeItem(`sd_${siteKey}`);
            setSession(null);
            setError(failure);
          } else if (failure.kind === "network") {
            setError(failure);
          }
        });
    }, 4000);
    return () => clearInterval(timer);
  }, [session, siteKey]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const start = async () => {
    try {
      const ticket = await publicDeskApi.ticket(siteKey).catch(() => null);
      const data = (await publicDeskApi.session({
        siteKey,
        nickname,
        contact,
        sourceUrl: sourceUrl(),
        ...(ticket?.ticket ? { ticket: ticket.ticket } : {}),
      })) as Session;
      window.localStorage.setItem(`sd_${siteKey}`, data.token);
      setSession(data);
      setMessages(data.messages || []);
      setNeedContact(false);
      setError(null);
    } catch (reason) {
      const failure = failureOf(reason);
      // 缺联系方式是表单可修复的错误：切到联系表单，不替换成错误页
      if (failure.kind === "business" && failure.text.includes("联系方式")) {
        setNeedContact(true);
        return;
      }
      setError(failure);
    }
  };

  const send = async () => {
    if (!session || !input.trim()) return;
    try {
      setSending(true);
      const message = (await publicDeskApi.send(session.conversationId, {
        token: session.token,
        content: input.trim(),
      })) as Message;
      setMessages((prev) => [...prev, message]);
      setInput("");
      setError(null);
    } catch (reason) {
      const failure = failureOf(reason);
      if (failure.kind === "expired") {
        window.localStorage.removeItem(`sd_${siteKey}`);
        setSession(null);
      }
      setError(failure);
    } finally {
      setSending(false);
    }
  };

  const submitRating = async () => {
    if (!session || !rating) return;
    try {
      await publicDeskApi.rate(session.conversationId, {
        token: session.token,
        rating,
      });
      setClosed(true);
    } catch (reason) {
      const failure = failureOf(reason);
      if (failure.kind === "expired") {
        window.localStorage.removeItem(`sd_${siteKey}`);
        setSession(null);
      }
      setError(failure);
    }
  };

  if (error && !session) {
    return (
      <div className="embed-tip">
        <div>{t(error.text)}</div>
        {error.kind === "business" ? null : (
          <Button size="small" style={{ marginTop: 12 }} onClick={restart}>
            {t("重新进入")}
          </Button>
        )}
      </div>
    );
  }
  if (needContact) {
    return (
      <div className="embed-intro">
        <h3>{session?.site.name || "在线咨询"}</h3>
        <p className="muted">请先留下称呼与联系方式，客服会尽快联系你。</p>
        <Space orientation="vertical" style={{ width: "100%" }}>
          <Input
            placeholder="怎么称呼你"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
          />
          <Input
            placeholder="手机号或邮箱"
            value={contact}
            onChange={(event) => setContact(event.target.value)}
          />
          <Button type="primary" block onClick={() => void start()}>
            开始咨询
          </Button>
        </Space>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="embed-tip">
        <Spin />
      </div>
    );
  }

  const appearance = session.site.appearance || {};
  const avatar =
    typeof appearance.avatar === "string" ? appearance.avatar : "";
  const title =
    (typeof appearance.title === "string" && appearance.title) ||
    session.site.name ||
    "在线咨询";

  return (
    <div className="embed-chat">
      <header>
        <div className="embed-brand">
          {avatar ? <RawImg className="embed-avatar" src={avatar} alt="" /> : null}
          <div className="embed-brand-text">
            <strong>{title}</strong>
            <span className="muted">
              {session.settings.welcomeText || "你好，请问有什么可以帮你？"}
            </span>
          </div>
        </div>
      </header>
      <div className="embed-messages">
        {error ? (
          <Alert
            type={error.kind === "business" ? "warning" : "error"}
            title={t(error.text)}
            showIcon
            closable={{ onClose: () => setError(null) }}
            action={
              error.kind === "expired" ? (
                <Button size="small" onClick={restart}>
                  {t("重新进入")}
                </Button>
              ) : undefined
            }
          />
        ) : null}
        {messages.map((item) => (
          <div key={item.id} className={`embed-msg embed-msg-${item.senderType}`}>
            <div>{item.content}</div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      {closed ? (
        <footer className="embed-closed">会话已结束，感谢你的咨询。</footer>
      ) : (
        <footer>
          <Input
            autoFocus
            value={input}
            placeholder="输入消息"
            onChange={(event) => setInput(event.target.value)}
            onPressEnter={() => void send()}
          />
          <Button type="primary" loading={sending} onClick={() => void send()}>
            发送
          </Button>
        </footer>
      )}
      {session.settings.ratingEnabled && messages.length > 3 && !closed ? (
        <div className="embed-rate">
          <span className="muted">对本次服务评分：</span>
          <Rate value={rating} onChange={setRating} />
          <Button size="small" onClick={() => void submitRating()}>
            提交评价
          </Button>
        </div>
      ) : null}
    </div>
  );
}