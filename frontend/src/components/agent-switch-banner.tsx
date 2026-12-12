"use client";

import { Alert, Button } from "antd";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";

/**
 * 代理会话横幅：代理商切换进入企业管理员账号时，在全局常驻提示
 * 「正以谁的身份操作、由哪个代理商接入、何时到期」，并提供「退出代理」。
 * 普通会话不渲染。代理商的所有操作仍归属目标账号，并留代理商审计。
 */
export function AgentSwitchBanner() {
  const { me } = useSession();
  const router = useRouter();
  const ctx = me?.agentContext;
  if (!ctx) return null;
  const expires = ctx.expiresAt
    ? new Date(ctx.expiresAt).toLocaleString("zh-CN", { hour12: false })
    : "";
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 8 }}
      message={`您正以「${me?.username || ctx.targetUserId}」的身份操作`}
      description={`由平台代理商「${ctx.agentUsername}」切换接入${
        expires ? `，会话将于 ${expires} 到期` : ""
      }。所有操作记入该账号并保留代理商审计；管理员可在设置中随时关闭代理商切换。`}
      action={
        <Button
          size="small"
          onClick={async () => {
            const { agentApi } = await import("@/api/agent");
            await agentApi.leave({ body: {} }).catch(() => null);
            router.push("/login");
            router.refresh();
          }}
        >
          退出代理
        </Button>
      }
    />
  );
}
