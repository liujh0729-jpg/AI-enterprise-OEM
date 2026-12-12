"use client";

import { useCallback, useEffect, useState } from "react";
import {
  App,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ShopOutlined, SwapOutlined } from "@ant-design/icons";
import {
  AGENT_RELATION_LABELS,
  AGENT_STATUS_LABELS,
} from "@enterprise/contracts";
import {
  agentApi,
  type AgentEnterpriseLink,
  type AgentProfile,
} from "@/api/agent";
import { EmptyState, Notice, PageHero, Panel } from "@/components/ui/panel";
import { LocationFields } from "@/components/location-fields";
import { useRouter } from "next/navigation";

/**
 * 代理商工作台（/agent/workbench）：代理商帮企业注册管理员、查看名下企业、
 * 切换进入账号做初始化，并管理自己的覆盖区域。
 * 切换进入后由代理会话横幅提示；管理员可在企业设置里关闭切换许可。
 */
export default function AgentWorkbenchPage() {
  const { message } = App.useApp();
  const router = useRouter();
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [links, setLinks] = useState<AgentEnterpriseLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [me, rows] = await Promise.all([
        agentApi.myProfile(),
        agentApi.myEnterprises(),
      ]);
      setProfile(me ?? null);
      setLinks(rows ?? []);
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

  const provision = async () => {
    try {
      const values = await form.validateFields();
      setBusy(true);
      await agentApi.provision({ body: values });
      message.success("企业管理员账号已开通");
      setProvisionOpen(false);
      form.resetFields();
      await load();
    } catch (err) {
      if (err && typeof err === "object" && "errorFields" in err) return;
      message.error(err instanceof Error ? err.message : "开户失败");
    } finally {
      setBusy(false);
    }
  };

  const switchTo = async (link: AgentEnterpriseLink) => {
    try {
      const result = await agentApi.switchTo({
        body: { enterpriseUserId: link.enterpriseUserId },
      });
      message.success(`已切换到「${result?.targetUsername || link.enterpriseUsername}」`);
      router.push("/dashboard");
      router.refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "切换失败");
    }
  };

  const columns: ColumnsType<AgentEnterpriseLink> = [
    { title: "企业管理员", dataIndex: "enterpriseUsername", width: 180 },
    { title: "企业", dataIndex: "enterpriseName", ellipsis: true },
    {
      title: "关系",
      width: 110,
      render: (_, row) => (
        <Tag color={row.relation === "REGISTERED" ? "blue" : "default"}>
          {AGENT_RELATION_LABELS[row.relation] || row.relation}
        </Tag>
      ),
    },
    {
      title: "切换许可",
      width: 120,
      render: (_, row) => (
        <Switch
          checked={row.switchAllowed}
          onChange={async (checked) => {
            try {
              await agentApi.setSwitch({
                body: { agentUserId: row.agentUserId, allowed: checked },
              });
              message.success(checked ? "已恢复切换许可" : "已关闭切换许可");
              await load();
            } catch (err) {
              message.error(err instanceof Error ? err.message : "操作失败");
            }
          }}
        />
      ),
    },
    {
      title: "操作",
      width: 130,
      render: (_, row) => (
        <Button
          size="small"
          type="link"
          icon={<SwapOutlined />}
          disabled={!row.switchAllowed}
          onClick={() => void switchTo(row)}
        >
          切换进入
        </Button>
      ),
    },
  ];

  if (loading && !profile) {
    return <Panel title="代理商工作台">加载中…</Panel>;
  }
  if (!profile) {
    return (
      <>
        <PageHero
          title="代理商工作台"
          desc="仅平台代理商可进入：需先完成「平台代理商」服务商备案并由平台开通代理商档案。"
        />
        <Panel title="尚未成为代理商">
          {error ? <Notice variant="error">{error}</Notice> : null}
          <EmptyState
            icon={<ShopOutlined aria-hidden />}
            text="你的账号还不是平台代理商。请先在「我的身份」提交平台代理商备案，通过后由平台开通。"
          />
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHero
        title="代理商工作台"
        desc="帮企业注册管理员、初始化业务，并按授权切换进入账号。每次切换都会记入审计；企业管理员可随时关闭切换。"
      />
      <Panel title="我的代理商信息">
        <Descriptions
          size="small"
          bordered
          column={4}
          items={[
            { key: "no", label: "代理商编号", children: profile.agentNo },
            { key: "st", label: "状态", children: AGENT_STATUS_LABELS[profile.status] || profile.status },
            { key: "reg", label: "所在省市", children: `${profile.province || "—"} ${profile.city || ""}` },
            {
              key: "ratio",
              label: "返奖比例",
              children: profile.commissionPercent >= 0 ? `${profile.commissionPercent}%` : "跟随平台默认",
            },
            {
              key: "bonus",
              label: "开户奖励",
              children: profile.openBonusPoints >= 0 ? `${profile.openBonusPoints} 积分` : "跟随平台默认",
            },
            { key: "cnt", label: "名下企业", children: `${profile.enterpriseCount} 家` },
          ]}
        />
      </Panel>

      <Panel
        title="名下企业"
        titleExtra="切换进入后可代管理员完成初始化；操作记录归属该管理员账号并留代理商审计"
        extra={
          <Button type="primary" onClick={() => setProvisionOpen(true)}>
            帮企业注册管理员
          </Button>
        }
      >
        {error ? <Notice variant="error">{error}</Notice> : null}
        <Table<AgentEnterpriseLink>
          rowKey="id"
          size="small"
          loading={loading}
          dataSource={links}
          columns={columns}
          pagination={false}
        />
      </Panel>

      <Modal
        open={provisionOpen}
        title="帮企业注册管理员"
        onCancel={() => setProvisionOpen(false)}
        onOk={() => void provision()}
        confirmLoading={busy}
        width={640}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" initialValues={{ subjectType: "COMPANY" }}>
          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="username" label="管理员用户名" rules={[{ required: true, message: "请填写用户名" }]} style={{ width: 280 }}>
              <Input maxLength={32} placeholder="3-32 位字母/数字/下划线" />
            </Form.Item>
            <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 6, message: "至少 6 位" }]} style={{ width: 280 }}>
              <Input.Password maxLength={64} />
            </Form.Item>
            <Form.Item name="email" label="邮箱（可选）" style={{ width: 280 }}>
              <Input maxLength={160} />
            </Form.Item>
            <Form.Item name="phone" label="手机号（可选）" style={{ width: 280 }}>
              <Input maxLength={32} />
            </Form.Item>
          </Space>
          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="enterpriseName" label="企业名称" rules={[{ required: true, message: "请填写企业名称" }]} style={{ width: 280 }}>
              <Input maxLength={200} />
            </Form.Item>
            <Form.Item name="uscc" label="统一社会信用代码" rules={[{ required: true, message: "请填写统一社会信用代码" }]} style={{ width: 280 }}>
              <Input maxLength={32} />
            </Form.Item>
            <Form.Item name="subjectType" label="主体类型" style={{ width: 160 }}>
              <Select
                options={[
                  { value: "COMPANY", label: "企业" },
                  { value: "INDIVIDUAL", label: "个体工商户" },
                  { value: "PERSONAL", label: "个人" },
                ]}
              />
            </Form.Item>
          </Space>
          <Form.Item name="industry" label="行业（可选）" style={{ maxWidth: 280 }}>
            <Input maxLength={100} />
          </Form.Item>
          <LocationFields />
        </Form>
      </Modal>
    </>
  );
}
