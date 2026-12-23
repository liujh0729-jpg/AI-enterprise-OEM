"use client";

import {
  ApiOutlined,
  CommentOutlined,
  DesktopOutlined,
  DownloadOutlined,
  MobileOutlined,
  RiseOutlined,
} from "@ant-design/icons";
import { Button, ConfigProvider, Modal, Steps, Typography } from "antd";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import { AgentAssistantTab } from "@/app/agent/_components/assistant-tab";
import { AgentChatPanel } from "@/app/agent/_components/chat-panel";
import { AgentConnectorsTab } from "@/app/agent/_components/connectors-tab";
import { AgentSchedulesTab } from "@/app/agent/_components/schedules-tab";
import { AgentWorkflowTab } from "@/app/agent/_components/workflow-tab";
import { PageHero } from "@/components/ui/panel";
import { useI18n } from "@/lib/i18n/i18n";
import { AiCallGuideButton } from "./_components/ai-call/usage-guide";
import { AiCallSection } from "./_components/ai-call-section";
import { BotHostGuideButton } from "./_components/bot-host/usage-guide";
import { CloudSection } from "./_components/cloud-section";
import { DeviceSection } from "./_components/device-section";
import { WorkbuddyGuideButton } from "./_components/workbuddy/usage-guide";

/**
 * Agent-Bot（「工作台」栏目 · 按账号归属）：四个页签把「跑活的 Agent」收在一处——
 * AWBotDSH 主机 / AWBot 手机 / WorkBuddy 企业云是三类执行通道，AI 调用账号是它们共用的第三方平台凭据库。
 *
 * 三类通道的共性：客户端或企业密钥与本人账号配对后成为一条执行通道，平台只下发「做什么」
 * 与「落到哪个工作区」，本机怎么配模型、装了什么技能都不上报、不展示；令牌库内只存 sha256，
 * 明文只在配对那一次回显，账号离职即刻作废。
 *
 * 凭据的授权边界是「哪台 Agent 在用」：各通道内的「Agent 绑定账号」页签按设备/账号勾选可用凭据，
 * 客户端凭主机令牌（x-bot-token）或任务侧凭平台 API Key（x-api-key + kind/agentId）取用，
 * 未绑定的一律查不到、也解不了密。
 */
const { Text, Title } = Typography;

const TAB_KEYS = [
  "bots",
  "awbot",
  "cloud",
  "ai-call",
  "chat",
  "schedules",
  "assistant",
  "connectors",
  "workflow",
] as const;

const BASE_DESC = "适用于使用Agent发布Bot的任务，让AWBotDSH主机等进行接单。";

const TAB_DESC: Record<string, string> = {
  bots:
    "「主机」页签点「生成设备绑定码」，填进 AWBotDSH「设置 → 账号与余额 → 设备绑定」，电脑即登录为本账号在线设备 · 选主机与工作区对话，平台排队、客户端本机执行并流式回传 · 可把每天要做的事排成定时任务 · 「派单记录」子页签看本机派单与定时任务 · 平台只传「做什么」与「落到哪个目录」，本机配置与本地文件不上报 · 本期支持 Windows 与 macOS，指令串行、离线照常排队",
  awbot:
    "「设备」页签点「生成手机登录码」，手机 AWBot 扫码或手输站点地址与 8 位码即登录平台，不必输密码 · 登录后手机以出站 HTTPS 心跳领取 Prompt，由手机内的本地 Agent 执行并流式回传 · 账号模型渠道与模型（含 AIPDD Key 兜底）随心跳同步到手机 · 「派单记录」子页签看手机派单与定时任务 · 离线照常排队，上线即领取 · 手机与电脑配对是另一件独立的事",
  cloud:
    "WorkBuddy 企业账号（腾讯云 SecretId / SecretKey）即一条执行通道 · 选账号与云端 Agent 直接对话，或排定时任务到点自动下发 · 「派单记录」子页签看企云派单与定时任务 · Agent、版本与会话都在你的腾讯云 WorkBuddy 企业版下 · 平台只保存凭据、指令与运行记录，各用户密钥互不相通",
  "ai-call":
    "集中加密保存各平台的口令 / API Key / Cookie（AES-256-GCM，界面永不回显）· 按设备授权：AWBotDSH 主机、AWBot 手机、WorkBuddy 企业账号各自的「Agent 绑定账号」页签勾选可用凭据 · 一台 Agent 只取到被绑定的凭据，取用即刻审计 · 任务侧用平台 API Key（x-api-key + kind/agentId），已登录客户端用主机令牌（x-bot-token）",
};

const AWBOT_STEPS = [
  {
    title: "生成手机登录码",
    content:
      "在「设备」页签点「生成手机登录码」。二维码与 8 位登录码同源；重新生成不会作废上一张，用后即废，等旧码自然过期即可。",
  },
  {
    title: "手机扫码登录",
    content:
      "手机打开 AWBot → 登录平台 → 扫码；扫不了码时手输弹窗里的站点地址和 8 位码。主机名由手机自报，不用手填；不必在手机上输密码。",
  },
  {
    title: "心跳领取指令",
    content:
      "登录后手机以出站 HTTPS 心跳领取平台下发的 Prompt，由手机内的本地 Agent 执行并流式回传。账号当前的模型渠道与模型（含该账号的 AIPDD Key 兜底）会随心跳同步到手机现有模型配置；手机离线时指令照常排队，上线心跳即领取。",
  },
  {
    title: "与电脑配对（可选）",
    content:
      "手机与电脑之间的配对在客户端「账户与余额 → 手机与主机」里完成，与「手机登录平台」是两件独立的事，不需要先配电脑。手机已登录平台、电脑也登录同一账号时两者会自动衔接；反过来，手机先与电脑配对时会按手机上的提示一并登录平台。",
  },
  {
    title: "页签分工",
    content:
      "设备：手机登录平台台账，可重置登录与删除；对话：一台手机一个对话框，离线时指令先排队；定时任务：每轮要做的事写成自包含指令，按排期到点自动下发，附运行记录；Agent 绑定账号：把加密保存的第三方口令 / API Key / Cookie 按设备授权。",
  },
];

/** AWBot 手机使用说明：复用页签内既有文案，讲清登录平台 → 扫码 → 心跳领取 → 可选配对。 */
function AwbotGuideButton() {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("使用说明")}</Button>
      <Modal
        open={open}
        title={t("AWBot 手机使用说明")}
        onCancel={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>{t("知道了")}</Button>}
        width={760}
        destroyOnHidden
      >
        <Title level={5} style={{ marginTop: 0 }}>
          {t("手机登录平台")}
        </Title>
        <Text type="secondary">
          {t("「手机登录平台」让手机登录到你的平台账号：平台出二维码和 8 位登录码，手机 AWBot 扫一次或手输站点地址与码即可，不必在手机上输密码。登录后手机以出站 HTTPS 心跳领取平台下发的 Prompt，由手机内的本地 Agent 执行并流式回传；平台只传「做什么」与「做到哪了」，不下发手机工作区，也看不到手机里的模型、技能与本地文件。")}
        </Text>

        <Title level={5} style={{ marginTop: 20 }}>
          {t("接入步骤")}
        </Title>
        <Steps
          orientation="vertical"
          size="small"
          current={-1}
          items={AWBOT_STEPS.map((item, index) => ({
            title: `${index + 1}. ${t(item.title)}`,
            content: <Text style={{ whiteSpace: "pre-wrap" }}>{t(item.content)}</Text>,
          }))}
        />
      </Modal>
    </>
  );
}

const GUIDE: Record<string, ComponentType> = {
  bots: BotHostGuideButton,
  awbot: AwbotGuideButton,
  cloud: WorkbuddyGuideButton,
  "ai-call": AiCallGuideButton,
};

export default function AgentBotPage() {
  const { t } = useI18n();
  const router = useRouter();
  // 深链：/agent-bot?tab=cloud&sub=accounts；旧地址与各页签内定位都靠这两个参数 + hostId。
  const params = useSearchParams();
  const wantedTab = params.get("tab") || "";
  // 旧深链：原「Agent群控」页签已并入各执行位页签，?tab=dispatch 落到 AWBotDSH 主机的「派单记录」。
  const legacyDispatch = wantedTab === "dispatch";
  const initialTab =
    legacyDispatch || !(TAB_KEYS as readonly string[]).includes(wantedTab)
      ? "bots"
      : wantedTab;
  const [tab, setTab] = useState<string>(initialTab);
  const sub = legacyDispatch ? "dispatch" : params.get("sub") || "";
  const hostId = Number(params.get("hostId") || 0);
  /** 定时任务执行记录里「查看会话」：切到对话页签并打开那条结果会话。 */
  const [conversationToOpen, setConversationToOpen] = useState<number | null>(null);
  useEffect(() => {
    if (legacyDispatch) {
      setTab("bots");
      return;
    }
    if ((TAB_KEYS as readonly string[]).includes(wantedTab)) setTab(wantedTab);
  }, [wantedTab, legacyDispatch]);

  const Guide = GUIDE[tab];
  const desc = TAB_DESC[tab] ? `${BASE_DESC} ${TAB_DESC[tab]}` : BASE_DESC;

  return (
    <ConfigProvider button={{ autoInsertSpace: false }}>
      <PageHero
        title="Agent-Bot"
        desc={desc}
        tabs={[
          {
            key: "bots",
            label: (
              <>
                <DesktopOutlined aria-hidden /> {t("AWBotDSH 主机")}
              </>
            ),
          },
          {
            key: "awbot",
            label: (
              <>
                <MobileOutlined aria-hidden /> {t("AWBot 手机")}
              </>
            ),
          },
          {
            key: "cloud",
            label: (
              <>
                <RiseOutlined aria-hidden /> {t("WorkBuddy 企业云")}
              </>
            ),
          },
          {
            key: "ai-call",
            label: (
              <>
                <ApiOutlined aria-hidden /> {t("AI 调用账号")}
              </>
            ),
          },
          {
            key: "chat",
            label: (
              <>
                <CommentOutlined aria-hidden /> {t("对话")}
              </>
            ),
          },
          { key: "schedules", label: t("定时任务") },
          { key: "assistant", label: t("助理") },
          { key: "connectors", label: t("MCP连接器") },
          { key: "workflow", label: t("工作流") },
        ]}
        activeTab={tab}
        onTabChange={setTab}
        titleExtra={
          <>
            <Button
              type="primary"
              icon={<DownloadOutlined aria-hidden />}
              onClick={() => router.push("/downloads/desktop")}
            >
              {t("下载 AWBotDSH")}
            </Button>
            {Guide ? <Guide /> : null}
          </>
        }
      />

      {tab === "bots" ? (
        <DeviceSection key="bots" kind="DESKTOP" defaultSub={sub} defaultHostId={hostId} />
      ) : tab === "awbot" ? (
        <DeviceSection key="awbot" kind="AWBOT" defaultSub={sub} defaultHostId={hostId} />
      ) : tab === "cloud" ? (
        <CloudSection key="cloud" defaultSub={sub} />
      ) : tab === "ai-call" ? (
        <AiCallSection key="ai-call" />
      ) : tab === "chat" ? (
        <AgentChatPanel
          conversationToOpen={conversationToOpen}
          onConversationOpened={() => setConversationToOpen(null)}
        />
      ) : tab === "schedules" ? (
        <AgentSchedulesTab
          onOpenConversation={(id) => {
            setConversationToOpen(id);
            setTab("chat");
          }}
        />
      ) : tab === "assistant" ? (
        <AgentAssistantTab />
      ) : tab === "connectors" ? (
        <AgentConnectorsTab />
      ) : (
        <AgentWorkflowTab />
      )}
    </ConfigProvider>
  );
}
