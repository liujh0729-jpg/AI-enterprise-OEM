"use client";

import { useCallback, useEffect, useState } from "react";
import { App, Button, Space, Switch, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { AGENT_RELATION_LABELS } from "@enterprise/contracts";
import { agentApi, type AgentEnterpriseLink } from "@/api/agent";
import { Notice, Panel } from "@/components/ui/panel";

/**
 * 代理商接入（企业管理员视角）：列出对本账号有授权关系的代理商，
 * 可一键关闭 / 恢复其「切换进入」许可。关闭后该代理商现存代理会话立即失效。
 */
export function AgentAccessPanel() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<AgentEnterpriseLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows((await agentApi.linksForMe()) ?? []);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: ColumnsType<AgentEnterpriseLink> = [
    { title: "代理商", dataIndex: "agentUserId", width: 160 },
    {
      title: "关系",
      width: 120,
      render: (_, row) => (
        <Tag color={row.relation === "REGISTERED" ? "blue" : "default"}>
          {AGENT_RELATION_LABELS[row.relation] || row.relation}
        </Tag>
      ),
    },
    {
      title: "允许切换进入",
      width: 140,
      render: (_, row) => (
        <Switch
          checked={row.switchAllowed}
          onChange={async (checked) => {
            try {
              const updated = await agentApi.setSwitch({
                body: { agentUserId: row.agentUserId, allowed: checked },
              });
              if (updated) {
                setRows((prev) =>
                  prev.map((item) => (item.id === updated.id ? updated : item)),
                );
              }
              message.success(
                checked ? "已恢复代理商切换" : "已关闭代理商切换（现存会话立即失效）",
              );
            } catch (err) {
              message.error(err instanceof Error ? err.message : "操作失败");
            }
          }}
        />
      ),
    },
  ];

  return (
    <Panel
      title="代理商接入"
      titleExtra="代理商可帮您做业务初始化；关闭后代理商不能切换进入本账号"
    >
      {error ? <Notice variant="error">{error}</Notice> : null}
      {rows.length === 0 ? (
        <Notice>
          暂无代理商接入记录。当代理商为您开通账号或经授权接入时，会出现在这里。
        </Notice>
      ) : (
        <Table<AgentEnterpriseLink>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={rows}
          columns={columns}
          pagination={false}
        />
      )}
      <Space style={{ marginTop: 12 }}>
        <Button onClick={() => void load()}>刷新</Button>
      </Space>
    </Panel>
  );
}
