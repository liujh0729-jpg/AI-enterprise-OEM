"use client";

import { useCallback, useEffect, useState } from "react";
import {
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { AGENT_STATUS_LABELS } from "@enterprise/contracts";
import { agentApi, type AgentProfile } from "@/api/agent";
import { Notice, Panel } from "@/components/ui/panel";
import { LocationFields } from "@/components/location-fields";

/**
 * 平台代理商管理（/admin/platform-agents）：按省市筛选、维护档案。
 * 只有已完成「平台代理商」服务商备案的用户才能被设为代理商（后端校验）。
 */
export function PlatformAgentsTab() {
  const { message } = App.useApp();
  const [rows, setRows] = useState<AgentProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [province, setProvince] = useState("");
  const [city, setCity] = useState("");
  const [keyword, setKeyword] = useState("");
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(
        (await agentApi.adminList({
          query: {
            ...(province ? { province } : {}),
            ...(city ? { city } : {}),
            ...(keyword ? { keyword } : {}),
          },
        })) ?? [],
      );
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [province, city, keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = (row?: AgentProfile) => {
    form.setFieldsValue(
      row
        ? {
            userId: row.userId,
            province: row.province,
            city: row.city,
            commissionPercent: row.commissionPercent,
            openBonusPoints: row.openBonusPoints,
            status: row.status,
            remark: row.remark,
          }
        : {
            userId: "",
            commissionPercent: -1,
            openBonusPoints: -1,
            status: "ACTIVE",
          },
    );
    setFormKey((k) => k + 1);
    setOpen(true);
  };

  const save = async () => {
    try {
      const values = await form.validateFields();
      await agentApi.adminSave({ body: { ...values, serviceRegions: [] } });
      message.success("代理商档案已保存");
      setOpen(false);
      await load();
    } catch (err) {
      if (err && typeof err === "object" && "errorFields" in err) return;
      message.error(err instanceof Error ? err.message : "保存失败");
    }
  };

  const columns: ColumnsType<AgentProfile> = [
    { title: "代理商编号", dataIndex: "agentNo", width: 120 },
    { title: "账号", dataIndex: "username", width: 150 },
    { title: "机构", dataIndex: "orgName", ellipsis: true },
    {
      title: "所在省市",
      width: 180,
      render: (_, row) => `${row.province || "—"} ${row.city || ""}`,
    },
    {
      title: "返奖比例",
      width: 110,
      render: (_, row) =>
        row.commissionPercent >= 0 ? `${row.commissionPercent}%` : "默认",
    },
    {
      title: "开户奖励",
      width: 110,
      render: (_, row) =>
        row.openBonusPoints >= 0 ? row.openBonusPoints : "默认",
    },
    { title: "名下企业", dataIndex: "enterpriseCount", width: 90 },
    {
      title: "状态",
      width: 90,
      render: (_, row) => (
        <Tag color={row.status === "ACTIVE" ? "green" : "default"}>
          {AGENT_STATUS_LABELS[row.status] || row.status}
        </Tag>
      ),
    },
    {
      title: "操作",
      width: 90,
      render: (_, row) => (
        <Button size="small" type="link" onClick={() => openEditor(row)}>
          编辑
        </Button>
      ),
    },
  ];

  return (
    <>
      <Panel
        title="平台代理商"
        titleExtra="名录按省市筛选；档案只在「平台代理商」备案通过后可建"
        extra={
          <Button type="primary" onClick={() => openEditor()}>
            新增代理商
          </Button>
        }
      >
        {error ? <Notice variant="error">{error}</Notice> : null}
        <Space wrap style={{ marginBottom: 12 }}>
          <Input
            value={province}
            onChange={(e) => setProvince(e.target.value)}
            placeholder="省份（精确匹配）"
            style={{ width: 180 }}
          />
          <Input
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder="城市"
            style={{ width: 180 }}
          />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="账号 / 机构 / 编号"
            style={{ width: 220 }}
          />
          <Button onClick={() => void load()}>查询</Button>
        </Space>
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 1100 }}
        />
      </Panel>

      <Modal
        open={open}
        title="代理商档案"
        onCancel={() => setOpen(false)}
        onOk={() => void save()}
        width={620}
        destroyOnHidden
      >
        <Form key={formKey} form={form} layout="vertical">
          <Form.Item
            name="userId"
            label="代理商账号 ID（须已有「平台代理商」备案并通过）"
            rules={[{ required: true, message: "请填写账号 ID" }]}
          >
            <Input maxLength={64} placeholder="如 123" disabled={open ? undefined : false} />
          </Form.Item>
          <LocationFields />
          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="commissionPercent" label="返奖比例 %（-1 跟随平台）" style={{ width: 220 }}>
              <InputNumber min={-1} max={100} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="openBonusPoints" label="开户奖励积分（-1 跟随平台）" style={{ width: 220 }}>
              <InputNumber min={-1} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="status" label="状态" style={{ width: 140 }}>
              <Select
                options={[
                  { value: "ACTIVE", label: "正常" },
                  { value: "SUSPENDED", label: "已暂停" },
                ]}
              />
            </Form.Item>
          </Space>
          <Form.Item name="remark" label="备注">
            <Input.TextArea rows={2} maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
