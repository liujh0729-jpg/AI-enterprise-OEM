import { redirect } from "next/navigation";

/**
 * 旧页签 → 新落点。原「Agent群控」页签已并入各执行位的「派单记录」子页签，
 * 旧地址统一落到 AWBotDSH 主机的派单记录（不含全部三类时仍可再切换）。
 */
const LEGACY_TABS: Record<string, { tab: string; sub?: string }> = {
  chat: { tab: "chat" },
  schedules: { tab: "schedules" },
  assistant: { tab: "assistant" },
  dispatch: { tab: "bots", sub: "dispatch" },
  connectors: { tab: "connectors" },
  workflow: { tab: "workflow" },
  bots: { tab: "bots" },
  awbot: { tab: "awbot" },
  cloud: { tab: "cloud" },
  "ai-call": { tab: "ai-call" },
  // 数字分身 / 技能 / 专家已下线，旧深链一律回落到对话
  personas: { tab: "chat" },
  skills: { tab: "chat" },
  experts: { tab: "chat" },
};

/** 旧地址「Agent」已并入 Agent-Bot：/agent-bot?tab=…，未带页签时落到对话。 */
export default async function LegacyAgentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const wanted = typeof params.tab === "string" ? params.tab : "";
  const target = LEGACY_TABS[wanted] || { tab: "chat" };
  const sub = target.sub ? `&sub=${target.sub}` : "";
  redirect(`/agent-bot?tab=${target.tab}${sub}`);
}