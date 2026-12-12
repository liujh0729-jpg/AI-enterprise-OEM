"use client";

import { adminApi } from "@/api/admin";
import { accountApi } from "@/api/account";
import { TeamOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
} from "antd";
import { useState } from "react";
import { demandPagination } from "@/components/demand-columns";
import { EmptyState, Panel } from "@/components/ui/panel";
import { LocationFields } from "@/components/location-fields";
import {
  PermissionNotice,
  fmtDate,
  fmtTime,
  useAdminData,
} from "./common";

type UserRow = NonNullable<
  import("@enterprise/contracts").EndpointResponse<"Admin_users">["data"]
>[number];

/**
 * 注册用户管理——平台管理员查看本系统已识别的全部账号。
 * 后端：GET /enterprise/admin/users。
 */
/** 后台可一键开通的身份类目（与后端 adminProvision 校验一致）。 */
const PROVISION_PROVIDER_TYPES: [string, string][] = [
  ["TAX_FINANCE", "企业财税服务"],
  ["EXPORT_REFUND", "跨境出海服务"],
  ["LOGISTICS", "物流服务"],
  ["SMART_SERVICE", "IT服务"],
  ["LEGAL_SERVICE", "法律服务"],
  ["IP_SERVICE", "知识产权服务"],
  ["THINK_TANK_SERVICE", "智库服务"],
  ["FLEX_WORK", "灵活用工服务"],
  ["SUPPLY_NETWORK", "供销服务"],
  ["MARKETING", "营销服务"],
  ["ASSET_TRADE", "资产交易"],
  ["MICRO", "小微服务商"],
  ["PLATFORM_AGENT", "平台代理商"],
];

export function UsersTab() {
  const { message } = App.useApp();
  const { data, loading, denied, reload } = useAdminData("users", (signal) =>
    adminApi.users({}, { signal }),
  );
  const rows = data ?? [];
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const providerTypes = Form.useWatch("providerTypes", form) as string[] | undefined;

  const submit = async () => {
    try {
      const values = await form.validateFields();
      setBusy(true);
      await accountApi.adminProvision({
        username: values.username,
        password: values.password,
        email: values.email || undefined,
        phone: values.phone || undefined,
        enterprise: values.enterpriseName
          ? {
              name: values.enterpriseName,
              uscc: values.uscc || "",
              subjectType: values.subjectType || "COMPANY",
              province: values.province || "",
              city: values.city || "",
            }
          : null,
        providerTypes: values.providerTypes || [],
        memberOfOrgUserId: values.memberOfOrgUserId || undefined,
        makePlatformAdmin: values.makePlatformAdmin === true,
      });
      message.success("账号已开通");
      setOpen(false);
      form.resetFields();
      await reload();
    } catch (err) {
      if (err && typeof err === "object" && "errorFields" in err) return;
      message.error(err instanceof Error ? err.message : "开通失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PermissionNotice denied={denied} />

      <Panel
        title="注册用户"
        titleBadge={
          <span className="text-12 muted">
            本系统已识别的全部账号，共 {rows.length} 条
          </span>
        }
        extra={
          <Space>
            <Button onClick={() => void reload()}>刷新</Button>
            <Button type="primary" onClick={() => setOpen(true)}>
              开通账号
            </Button>
          </Space>
        }
      >
        <div className="table-wrap">
          <Table<UserRow>
            rowKey="userId"
            loading={loading}
            dataSource={rows}
            pagination={demandPagination}
            size="middle"
            locale={{
              emptyText: (
                <EmptyState
                  icon={<TeamOutlined aria-hidden />}
                  text="暂无注册用户"
                />
              ),
            }}
            columns={[
              {
                title: "用户名",
                width: 160,
                render: (_, row) => (
                  <span className="mono text-12">{row.username || "—"}</span>
                ),
              },
              {
                title: "昵称",
                width: 160,
                render: (_, row) => (
                  <span style={{ fontWeight: 600 }}>
                    {row.displayName || "—"}
                  </span>
                ),
              },
              {
                title: "邮箱",
                width: 200,
                render: (_, row) => row.email || "—",
              },
              {
                title: "行业",
                width: 140,
                render: (_, row) => row.industry || "—",
              },
              {
                title: "邀请码",
                width: 110,
                render: (_, row) => (
                  <span className="mono text-12">{row.inviteCode || "—"}</span>
                ),
              },
              {
                title: "邀请人",
                width: 140,
                render: (_, row) => (
                  <span className="text-12">
                    {row.invitedByUsername || "—"}
                  </span>
                ),
              },
              {
                title: "角色",
                width: 120,
                render: (_, row) => row.role || "—",
              },
              {
                title: "状态",
                width: 100,
                render: (_, row) => (
                  <span
                    className={`badge ${row.enabled ? "badge-green" : "badge-gray"}`}
                  >
                    {row.enabled ? "启用" : "停用"}
                  </span>
                ),
              },
              {
                title: "注册时间",
                width: 160,
                render: (_, row) => (
                  <span className="text-12 muted">
                    {fmtTime(row.createdAt)}
                  </span>
                ),
              },
              {
                title: "最近同步",
                width: 140,
                render: (_, row) => (
                  <span className="text-12 muted">
                    {row.syncedAt ? fmtDate(row.syncedAt) : "—"}
                  </span>
                ),
              },
            ]}
          />
        </div>
      </Panel>

      <Modal
        open={open}
        title="开通账号并配置身份"
        onCancel={() => setOpen(false)}
        onOk={() => void submit()}
        confirmLoading={busy}
        width={720}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            subjectType: "COMPANY",
            providerTypes: [],
            makePlatformAdmin: false,
          }}
        >
          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="username" label="用户名" rules={[{ required: true, message: "请填写用户名" }]} style={{ width: 210 }}>
              <Input maxLength={32} />
            </Form.Item>
            <Form.Item name="password" label="初始密码（首登强制改密）" rules={[{ required: true, min: 6, message: "至少 6 位" }]} style={{ width: 210 }}>
              <Input.Password maxLength={64} />
            </Form.Item>
            <Form.Item name="email" label="邮箱（可选）" style={{ width: 210 }}>
              <Input maxLength={160} />
            </Form.Item>
            <Form.Item name="phone" label="手机号（可选）" style={{ width: 210 }}>
              <Input maxLength={32} />
            </Form.Item>
          </Space>

          <div className="field-label" style={{ marginBottom: 8 }}>企业档案（可选）</div>
          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="enterpriseName" label="企业名称" style={{ width: 240 }}>
              <Input maxLength={200} />
            </Form.Item>
            <Form.Item name="uscc" label="统一社会信用代码" style={{ width: 220 }}>
              <Input maxLength={32} />
            </Form.Item>
            <Form.Item name="subjectType" label="主体类型" style={{ width: 150 }}>
              <Select
                options={[
                  { value: "COMPANY", label: "企业" },
                  { value: "INDIVIDUAL", label: "个体工商户" },
                  { value: "PERSONAL", label: "个人" },
                ]}
              />
            </Form.Item>
          </Space>
          <LocationFields />

          <Form.Item name="providerTypes" label="服务商备案类目（可多选，直接通过）">
            <Select
              mode="multiple"
              options={PROVISION_PROVIDER_TYPES.map(([value, label]) => ({ value, label }))}
            />
          </Form.Item>
          {providerTypes?.includes("PLATFORM_AGENT") ? (
            <p className="text-12 muted">
              勾选「平台代理商」会同时建立代理商档案（编号自动生成），可在「平台代理商」板块继续配置返奖比例与覆盖省市。
            </p>
          ) : null}

          <Space style={{ display: "flex" }} wrap>
            <Form.Item name="memberOfOrgUserId" label="加入企业（企业主账号 ID，可选）" style={{ width: 260 }}>
              <Input maxLength={64} />
            </Form.Item>
            <Form.Item name="makePlatformAdmin" valuePropName="checked" label="设为平台管理员">
              <Checkbox />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </>
  );
}
