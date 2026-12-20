"use client";

import { Button, Input, InputNumber, Space, Switch, Table, message } from "antd";
import { useEffect, useState } from "react";
import { serviceMarketApi } from "@/api/service-market";
import { Panel, TabStrip } from "@/components/ui/panel";
import {
  SERVICE_MARKET_AFTER_SALE_STATUS_LABELS,
  SERVICE_MARKET_ORDER_STATUS_LABELS,
  SERVICE_MARKET_PRODUCT_STATUS_LABELS,
  SERVICE_MARKET_STORE_STATUS_LABELS,
  SERVICE_MARKET_WITHDRAWAL_STATUS_LABELS,
  type ServiceMarketCategory,
  type ServiceMarketMallCategory,
  type ServiceMarketAfterSale,
  type ServiceMarketDeposit,
  type ServiceMarketOrder,
  type ServiceMarketProduct,
  type ServiceMarketSettings,
  type ServiceMarketStore,
  type ServiceMarketWithdrawal,
} from "@enterprise/contracts";

const TABS = [
  { key: "categories", label: "类目与费率" },
  { key: "stores", label: "入驻审核" },
  { key: "mall", label: "商城分类" },
  { key: "official", label: "平台官方店" },
  { key: "products", label: "商品审核" },
  { key: "orders", label: "订单" },
  { key: "afterSales", label: "纠纷判定" },
  { key: "withdrawals", label: "提现审核" },
  { key: "deposits", label: "保证金" },
  { key: "settings", label: "参数" },
];

export function ServiceMarketAdminTab() {
  const [tab, setTab] = useState("categories");
  const [, setLoading] = useState(false);
  const [categories, setCategories] = useState<ServiceMarketCategory[]>([]);
  const [stores, setStores] = useState<ServiceMarketStore[]>([]);
  const [products, setProducts] = useState<ServiceMarketProduct[]>([]);
  const [orders, setOrders] = useState<ServiceMarketOrder[]>([]);
  const [afterSales, setAfterSales] = useState<ServiceMarketAfterSale[]>([]);
  const [withdrawals, setWithdrawals] = useState<ServiceMarketWithdrawal[]>([]);
  const [deposits, setDeposits] = useState<ServiceMarketDeposit[]>([]);
  const [settings, setSettings] = useState<ServiceMarketSettings | null>(null);
  const [mallCategories, setMallCategories] = useState<ServiceMarketMallCategory[]>([]);
  const [mallForm, setMallForm] = useState({ name: "", sortOrder: 0 });
  const [officialProducts, setOfficialProducts] = useState(false);
  const [officialOrders, setOfficialOrders] = useState(false);
  const [officialForm, setOfficialForm] = useState({ providerUserId: "", name: "平台官方店" });
  const [categoryForm, setCategoryForm] = useState({
    categoryId: "",
    commissionRateBps: 0,
    depositPoints: 0,
    enabled: true,
  });
  const [guideForm, setGuideForm] = useState({ specId: 0, standardPoints: 0 });

  const load = () => {
    setLoading(true);
    const task =
      tab === "categories"
        ? serviceMarketApi.adminCategories({ query: {} }).then((rows) => setCategories(rows ?? []))
        : tab === "stores"
          ? serviceMarketApi.adminStores({ query: { page: 1, pageSize: 100 } }).then((page) => setStores(page?.list ?? []))
          : tab === "mall"
            ? serviceMarketApi.adminMallCategories().then((rows) => setMallCategories(rows ?? []))
          : tab === "products"
            ? serviceMarketApi
                .adminProducts({
                  query: { page: 1, pageSize: 100, ...(officialProducts ? { official: "true" } : {}) },
                })
                .then((page) => setProducts(page?.list ?? []))
            : tab === "orders"
              ? serviceMarketApi
                  .adminOrders({
                    query: { page: 1, pageSize: 100, ...(officialOrders ? { official: "true" } : {}) },
                  })
                  .then((page) => setOrders(page?.list ?? []))
              : tab === "afterSales"
                ? serviceMarketApi.adminAfterSales({ query: { page: 1, pageSize: 100 } }).then((page) => setAfterSales(page?.list ?? []))
                : tab === "withdrawals"
                  ? serviceMarketApi.adminWithdrawals({ query: { page: 1, pageSize: 100 } }).then((page) => setWithdrawals(page?.list ?? []))
                  : tab === "deposits"
                    ? serviceMarketApi.adminDeposits({ query: { page: 1, pageSize: 100 } }).then((page) => setDeposits(page?.list ?? []))
                    : serviceMarketApi.adminSettings().then((row) => setSettings(row ?? null));
    Promise.resolve(task).catch(() => undefined).finally(() => setLoading(false));
  };

  useEffect(load, [tab, officialProducts, officialOrders]);

  const saveCategory = async () => {
    try {
      await serviceMarketApi.adminCategorySave({
        body: {
          categoryId: categoryForm.categoryId,
          domain: categories.find((row) => row.categoryId === categoryForm.categoryId)?.domain || "",
          commissionRateBps: categoryForm.commissionRateBps,
          depositPoints: categoryForm.depositPoints,
          enabled: categoryForm.enabled,
        },
      });
      message.success("类目配置已保存");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    }
  };

  const saveSettings = async () => {
    if (!settings) return;
    try {
      const row = await serviceMarketApi.adminSaveSettings({ body: settings });
      setSettings(row);
      message.success("参数已保存");
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    }
  };

  return (
    <Panel
      title="服务商城"
      extra={
        <TabStrip
          items={TABS}
          value={tab}
          onChange={setTab}
        />
      }
    >
      {tab === "categories" ? (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <select
              value={categoryForm.categoryId}
              onChange={(event) => setCategoryForm({ ...categoryForm, categoryId: event.target.value })}
              style={{ padding: "6px 8px", minWidth: 240 }}
            >
              <option value="">选择二级类目</option>
              {categories.map((row) => (
                <option key={row.categoryId} value={row.categoryId}>
                  {row.parentName} / {row.name}
                </option>
              ))}
            </select>
            <Space.Compact>
              <span style={{ padding: "0 8px", display: "inline-flex", alignItems: "center", border: "1px solid #d9d9d9", borderRight: 0, borderRadius: "6px 0 0 6px", background: "rgba(0,0,0,0.02)" }}>佣金 bps</span>
              <InputNumber
                min={0}
                max={10000}
                style={{ width: 120, borderRadius: "0 6px 6px 0" }}
                value={categoryForm.commissionRateBps}
                onChange={(value) => setCategoryForm({ ...categoryForm, commissionRateBps: Number(value || 0) })}
              />
            </Space.Compact>
            <Space.Compact>
              <span style={{ padding: "0 8px", display: "inline-flex", alignItems: "center", border: "1px solid #d9d9d9", borderRight: 0, borderRadius: "6px 0 0 6px", background: "rgba(0,0,0,0.02)" }}>保证金</span>
              <InputNumber
                min={0}
                style={{ width: 120, borderRadius: 0 }}
                value={categoryForm.depositPoints}
                onChange={(value) => setCategoryForm({ ...categoryForm, depositPoints: Number(value || 0) })}
              />
              <span style={{ padding: "0 8px", display: "inline-flex", alignItems: "center", border: "1px solid #d9d9d9", borderLeft: 0, borderRadius: "0 6px 6px 0", background: "rgba(0,0,0,0.02)" }}>积分</span>
            </Space.Compact>
            <Button type="primary" onClick={saveCategory}>保存</Button>
          </Space>
          <Table
            rowKey="categoryId"
            size="small"
            pagination={false}
            dataSource={categories}
            columns={[
              { title: "板块", dataIndex: "parentName" },
              { title: "类目", dataIndex: "name" },
              { title: "佣金 bps", dataIndex: "commissionRateBps" },
              { title: "保证金", dataIndex: "depositPoints" },
              { title: "启用", dataIndex: "enabled", render: (value) => (value ? "是" : "否") },
            ]}
          />
        </>
      ) : null}
      {tab === "stores" ? (
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={stores}
          columns={[
            { title: "店铺", dataIndex: "name" },
            { title: "商家", dataIndex: "providerUserId" },
            {
              title: "申请类目",
              render: (_, row) => (row.appliedCategoryIds || []).join("、") || "—",
            },
            {
              title: "状态",
              dataIndex: "status",
              render: (value) => SERVICE_MARKET_STORE_STATUS_LABELS[value] || value,
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space wrap>
                  {["PENDING", "REJECTED"].includes(row.status) ? (
                    <>
                      <Button
                        size="small"
                        type="primary"
                        onClick={async () => {
                          await serviceMarketApi.adminStoreAudit({
                            body: { providerUserId: row.providerUserId, status: "APPROVED" },
                          });
                          load();
                        }}
                      >
                        通过
                      </Button>
                      <Button
                        size="small"
                        danger
                        onClick={async () => {
                          await serviceMarketApi.adminStoreAudit({
                            body: { providerUserId: row.providerUserId, status: "REJECTED" },
                          });
                          load();
                        }}
                      >
                        驳回
                      </Button>
                    </>
                  ) : null}
                  {row.status === "ACTIVE" ? (
                    <Button
                      size="small"
                      danger
                      onClick={async () => {
                        await serviceMarketApi.adminStoreAudit({
                          body: { providerUserId: row.providerUserId, status: "SUSPENDED" },
                        });
                        load();
                      }}
                    >
                      停用
                    </Button>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
      ) : null}
      {tab === "mall" ? (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <Input
              placeholder="分类名称"
              value={mallForm.name}
              onChange={(event) => setMallForm({ ...mallForm, name: event.target.value })}
            />
            <InputNumber
              addonBefore="排序"
              value={mallForm.sortOrder}
              onChange={(value) => setMallForm({ ...mallForm, sortOrder: Number(value || 0) })}
            />
            <Button
              type="primary"
              onClick={async () => {
                try {
                  await serviceMarketApi.adminMallCategorySave({
                    body: { name: mallForm.name, sortOrder: mallForm.sortOrder },
                  });
                  message.success("分类已新增");
                  setMallForm({ name: "", sortOrder: 0 });
                  load();
                } catch (error) {
                  message.error(error instanceof Error ? error.message : "保存失败");
                }
              }}
            >
              新增分类
            </Button>
          </Space>
          <Table<ServiceMarketMallCategory>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={mallCategories}
            columns={[
              { title: "分类", dataIndex: "name" },
              { title: "排序", dataIndex: "sortOrder", width: 90 },
              {
                title: "启用",
                dataIndex: "enabled",
                width: 90,
                render: (value, row) => (
                  <Switch
                    checked={value}
                    onChange={async (checked) => {
                      await serviceMarketApi.adminMallCategorySave({
                        body: {
                          id: row.id,
                          parentId: row.parentId,
                          name: row.name,
                          icon: row.icon,
                          sortOrder: row.sortOrder,
                          enabled: checked,
                        },
                      });
                      load();
                    }}
                  />
                ),
              },
              {
                title: "操作",
                width: 90,
                render: (_, row) => (
                  <Button
                    size="small"
                    danger
                    onClick={async () => {
                      try {
                        await serviceMarketApi.adminMallCategoryRemove({ body: { id: row.id } });
                        load();
                      } catch (error) {
                        message.error(error instanceof Error ? error.message : "删除失败");
                      }
                    }}
                  >
                    删除
                  </Button>
                ),
              },
            ]}
          />
        </>
      ) : null}
      {tab === "official" ? (
        <Space wrap>
          <Input
            placeholder="官方店归属账号 ID（平台管理员账号）"
            value={officialForm.providerUserId}
            style={{ width: 320 }}
            onChange={(event) => setOfficialForm({ ...officialForm, providerUserId: event.target.value })}
          />
          <Input
            placeholder="店铺名称"
            value={officialForm.name}
            style={{ width: 220 }}
            onChange={(event) => setOfficialForm({ ...officialForm, name: event.target.value })}
          />
          <Button
            type="primary"
            onClick={async () => {
              try {
                await serviceMarketApi.adminOfficialStoreSave({
                  body: { providerUserId: officialForm.providerUserId, name: officialForm.name },
                });
                message.success("官方店已设置（免保证金、不参与抽佣）");
              } catch (error) {
                message.error(error instanceof Error ? error.message : "设置失败");
              }
            }}
          >
            设为平台官方店
          </Button>
        </Space>
      ) : null}
      {tab === "products" ? (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <span>仅看平台官方店</span>
            <Switch checked={officialProducts} onChange={setOfficialProducts} />
            <InputNumber
              addonBefore="规格 ID"
              min={1}
              value={guideForm.specId || undefined}
              onChange={(value) => setGuideForm({ ...guideForm, specId: Number(value || 0) })}
            />
            <InputNumber
              addonBefore="平台标准价"
              min={0}
              addonAfter="积分"
              value={guideForm.standardPoints}
              onChange={(value) =>
                setGuideForm({ ...guideForm, standardPoints: Number(value || 0) })
              }
            />
            <Button
              onClick={async () => {
                await serviceMarketApi.adminPriceGuide({
                  body: {
                    specId: guideForm.specId,
                    guideMode: "FIXED",
                    standardPoints: guideForm.standardPoints,
                  },
                });
                message.success("标准价已设置");
                load();
              }}
            >
              设为平台标准价
            </Button>
          </Space>
          <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={products}
          columns={[
            { title: "商品", dataIndex: "title" },
            { title: "服务商", dataIndex: "providerUserId" },
            { title: "类型", dataIndex: "type" },
            {
              title: "状态",
              dataIndex: "status",
              render: (value) => SERVICE_MARKET_PRODUCT_STATUS_LABELS[value] || value,
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space>
                  <Button
                    size="small"
                    onClick={async () => {
                      await serviceMarketApi.adminProductAudit({ body: { id: row.id, status: "ONLINE" } });
                      load();
                    }}
                  >
                    上架
                  </Button>
                  <Button
                    size="small"
                    danger
                    onClick={async () => {
                      await serviceMarketApi.adminProductAudit({ body: { id: row.id, status: "REJECTED" } });
                      load();
                    }}
                  >
                    驳回
                  </Button>
                </Space>
              ),
            },
          ]}
        />
        </>
      ) : null}
      {tab === "orders" ? (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <span>仅看平台官方店订单</span>
            <Switch checked={officialOrders} onChange={setOfficialOrders} />
          </Space>
          <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={orders}
          columns={[
            { title: "订单号", dataIndex: "orderNo" },
            { title: "买家", dataIndex: "buyerUserId" },
            { title: "积分", dataIndex: "totalPoints" },
            {
              title: "状态",
              dataIndex: "status",
              render: (value) => SERVICE_MARKET_ORDER_STATUS_LABELS[value] || value,
            },
          ]}
          />
        </>
      ) : null}
      {tab === "afterSales" ? (
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={afterSales}
          columns={[
            { title: "售后单", dataIndex: "afterSaleNo" },
            { title: "订单", dataIndex: "orderId" },
            { title: "申请积分", dataIndex: "applyPoints" },
            {
              title: "状态",
              dataIndex: "status",
              render: (value) => SERVICE_MARKET_AFTER_SALE_STATUS_LABELS[value] || value,
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space>
                  <Button
                    size="small"
                    onClick={async () => {
                      await serviceMarketApi.adminAfterSaleResolve({
                        body: { id: row.id, decision: "REFUND", refundPoints: row.applyPoints },
                      });
                      load();
                    }}
                  >
                    判定退款
                  </Button>
                  <Button
                    size="small"
                    danger
                    onClick={async () => {
                      await serviceMarketApi.adminAfterSaleResolve({
                        body: { id: row.id, decision: "REJECT", refundPoints: 0 },
                      });
                      load();
                    }}
                  >
                    驳回
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      ) : null}
      {tab === "withdrawals" ? (
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={withdrawals}
          columns={[
            { title: "单号", dataIndex: "withdrawalNo" },
            { title: "服务商", dataIndex: "providerUserId" },
            { title: "申请", dataIndex: "applyPoints" },
            { title: "到账", render: (_, row) => `${row.netPoints} / ${row.currency}` },
            {
              title: "状态",
              dataIndex: "status",
              render: (value) => SERVICE_MARKET_WITHDRAWAL_STATUS_LABELS[value] || value,
            },
            {
              title: "操作",
              render: (_, row) => (
                <Space>
                  <Button
                    size="small"
                    onClick={async () => {
                      await serviceMarketApi.adminWithdrawAudit({
                        body: { id: row.id, decision: "PAID", note: "线下转账已打款" },
                      });
                      load();
                    }}
                  >
                    标记已打款
                  </Button>
                  <Button
                    size="small"
                    danger
                    onClick={async () => {
                      await serviceMarketApi.adminWithdrawAudit({
                        body: { id: row.id, decision: "REJECT", note: "审核驳回" },
                      });
                      load();
                    }}
                  >
                    驳回
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      ) : null}
      {tab === "deposits" ? (
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={deposits}
          columns={[
            { title: "服务商", dataIndex: "providerUserId" },
            { title: "类目", dataIndex: "categoryName" },
            { title: "应缴", dataIndex: "requiredPoints" },
            { title: "实缴", dataIndex: "paidPoints" },
            { title: "状态", dataIndex: "status" },
            {
              title: "操作",
              render: (_, row) => (
                <Button
                  size="small"
                  onClick={async () => {
                    await serviceMarketApi.adminDepositRefund({ body: { id: row.id } });
                    load();
                  }}
                >
                  退还
                </Button>
              ),
            },
          ]}
        />
      ) : null}
      {tab === "settings" && settings ? (
        <div style={{ display: "grid", gap: 10, maxWidth: 720 }}>
          {(
            [
              ["defaultCommissionRateBps", "默认佣金 bps"],
              ["withdrawFeeRateBps", "提现费率 bps"],
              ["withdrawFeeFixedPoints", "提现固定手续费"],
              ["withdrawMinPoints", "最低提现积分"],
              ["withdrawMaxPoints", "单笔最高提现"],
              ["autoConfirmDays", "自动确认天数"],
              ["acceptTimeoutHours", "接单时限（小时）"],
              ["refundWindowDays", "数字商品退款天数"],
            ] as const
          ).map(([key, label]) => (
            <div key={key} style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ width: 160 }}>{label}</span>
              <InputNumber
                min={0}
                value={Number(settings[key] || 0)}
                onChange={(value) =>
                  setSettings({ ...settings, [key]: Number(value || 0) } as ServiceMarketSettings)
                }
              />
            </div>
          ))}
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span>开放积分商城入驻</span>
            <Switch
              checked={settings.onboardingOpen !== false}
              onChange={(checked) =>
                setSettings({ ...settings, onboardingOpen: checked } as ServiceMarketSettings)
              }
            />
          </div>
          <InputNumber
            addonBefore="核销码有效期（小时）"
            min={1}
            max={720}
            value={settings.verifyCodeTtlHours || 24}
            onChange={(value) =>
              setSettings({ ...settings, verifyCodeTtlHours: Number(value || 24) } as ServiceMarketSettings)
            }
          />
          {(["SERVICE", "DIGITAL", "PHYSICAL"] as const).map((type) => (
            <Space key={type} wrap>
              <InputNumber
                addonBefore={`${type === "SERVICE" ? "服务" : type === "DIGITAL" ? "数字" : "实物"}售后窗口（天）`}
                min={0}
                value={
                  Number(
                    (settings.refundWindowDaysByType as Record<string, number>)?.[type] ?? 7,
                  )
                }
                onChange={(value) =>
                  setSettings({
                    ...settings,
                    refundWindowDaysByType: {
                      ...(settings.refundWindowDaysByType as Record<string, number>),
                      [type]: Number(value || 0),
                    },
                  } as ServiceMarketSettings)
                }
              />
              <InputNumber
                addonBefore={`${type === "SERVICE" ? "服务" : type === "DIGITAL" ? "数字" : "实物"}自动确认/收货（天）`}
                min={0}
                value={
                  Number(
                    (settings.autoReceiveDaysByType as Record<string, number>)?.[type] ?? 7,
                  )
                }
                onChange={(value) =>
                  setSettings({
                    ...settings,
                    autoReceiveDaysByType: {
                      ...(settings.autoReceiveDaysByType as Record<string, number>),
                      [type]: Number(value || 0),
                    },
                  } as ServiceMarketSettings)
                }
              />
            </Space>
          ))}
          <Input
            placeholder="platformServiceDeskSiteId"
            value={settings.platformServiceDeskSiteId}
            onChange={(event) =>
              setSettings({ ...settings, platformServiceDeskSiteId: event.target.value })
            }
          />
          <Button type="primary" onClick={saveSettings}>保存参数</Button>
        </div>
      ) : null}
    </Panel>
  );
}
