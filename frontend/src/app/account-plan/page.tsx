"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  App,
  Button,
  Card,
  Descriptions,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import { CrownOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import {
  PLAN_BILLING_CYCLE_LABELS,
  SUBSCRIPTION_PAY_METHOD_LABELS,
  SUBSCRIPTION_PERIOD_STATUS_LABELS,
  SUBSCRIPTION_STATUS_LABELS,
} from "@enterprise/contracts";
import QRCode from "qrcode";
import { QrcodeOutlined } from "@ant-design/icons";
import {
  gapsApi,
  type EntitlementPlan,
  type MySubscriptionPeriod,
  type SubscriptionOrder,
  type SubscriptionQuote,
} from "@/api/gaps";
import { EmptyState, Notice, PageHero, Panel } from "@/components/ui/panel";
import { RawImg } from "@/components/ui/raw-img";
import { useBusinessQuery } from "@/query/business";
import { fmtTime } from "@/lib/datetime";

/** 微信支付弹窗的本地状态：二维码 dataURL 与 H5 链接。 */
type CashPayState = {
  orderNo: string;
  status: string;
  channel: "WECHAT";
  codeUrl: string;
  h5Url: string;
  qr: string;
};

const fmtPoints = (value: number) =>
  Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 4 });
const fmtYuan = (cents: number) => `¥${(Number(cents || 0) / 100).toFixed(2)}`;

const periodColor: Record<string, string> = {
  ACTIVE: "green",
  GRACE: "orange",
  EXPIRED: "default",
};

/**
 * 账号套餐（/account-plan）：按月/年开通，支持批量购买 N 个席位。
 * 一个席位＝一个独立账号（独立登录、独立数据）；子账号共享主账号数据，不占席位。
 * 到期后有 14 天只读宽限期，宽限结束才回收席位。
 */
export default function AccountPlanPage() {
  const { message } = App.useApp();
  const plansQuery = useBusinessQuery("account-plan", "plans", {}, () =>
    gapsApi.plans(),
  );
  const plans = useMemo(
    () => (plansQuery.data ?? []).filter((plan) => plan.status === "ACTIVE"),
    [plansQuery.data],
  );

  const [selectedCode, setSelectedCode] = useState("");
  const [cycle, setCycle] = useState<"MONTH" | "YEAR">("MONTH");
  const [seats, setSeats] = useState(1);
  const [payMethod, setPayMethod] = useState<"POINTS" | "WECHAT" | "STRIPE">(
    "POINTS",
  );
  const [quote, setQuote] = useState<SubscriptionQuote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [orders, setOrders] = useState<SubscriptionOrder[]>([]);
  const [periods, setPeriods] = useState<MySubscriptionPeriod[]>([]);
  const [busy, setBusy] = useState(false);
  const [cashPay, setCashPay] = useState<CashPayState | null>(null);
  const [bindTarget, setBindTarget] = useState<SubscriptionOrder | null>(null);
  const [bindSeatNo, setBindSeatNo] = useState(1);
  const [bindUser, setBindUser] = useState("");

  const selected = plans.find((plan) => plan.code === selectedCode) || null;

  const reloadMine = useCallback(async () => {
    try {
      const [orderRows, periodRows] = await Promise.all([
        gapsApi.mySubscriptionOrders(),
        gapsApi.mySubscriptionPeriods(),
      ]);
      setOrders(orderRows ?? []);
      setPeriods(periodRows ?? []);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "加载订阅失败");
    }
  }, [message]);

  useEffect(() => {
    void reloadMine();
  }, [reloadMine]);

  // 首次拿到套餐时默认选中第一个
  useEffect(() => {
    if (!selectedCode && plans.length) setSelectedCode(plans[0].code);
  }, [plans, selectedCode]);

  const refreshQuote = useCallback(async () => {
    if (!selectedCode) return;
    setQuoteError("");
    try {
      setQuote(
        await gapsApi.quoteSubscription({
          body: { planCode: selectedCode, cycle, seats },
        }),
      );
    } catch (err) {
      setQuote(null);
      setQuoteError(err instanceof Error ? err.message : "试算失败");
    }
  }, [selectedCode, cycle, seats]);

  useEffect(() => {
    void refreshQuote();
  }, [refreshQuote]);

  const buy = async () => {
    if (!quote) return;
    setBusy(true);
    try {
      const order = await gapsApi.createSubscriptionOrder({
        body: { planCode: quote.planCode, cycle, seats, payMethod },
      });
      if (order?.pay) {
        const qr = order.pay.codeUrl
          ? await QRCode.toDataURL(order.pay.codeUrl, { width: 320, margin: 1 })
          : "";
        setCashPay({
          orderNo: order.orderNo,
          status: order.status,
          channel: "WECHAT",
          codeUrl: order.pay.codeUrl,
          h5Url: order.pay.h5Url,
          qr,
        });
      } else {
        message.success("已开通（积分钱包支付）");
      }
      await reloadMine();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "下单失败");
    } finally {
      setBusy(false);
    }
  };

  // 微信支付弹窗：每 4 秒查单一次，支付成功后自动关闭并刷新。
  useEffect(() => {
    if (!cashPay || cashPay.status !== "CREATED") return;
    const timer = setInterval(async () => {
      try {
        const fresh = await gapsApi.querySubscriptionOrder({
          body: { orderNo: cashPay.orderNo },
        });
        if (fresh && ["PAID", "ACTIVATED"].includes(fresh.status)) {
          setCashPay((prev) => (prev ? { ...prev, status: fresh.status } : prev));
          message.success("支付成功，套餐已开通");
          await reloadMine();
        }
      } catch {
        // 查单失败静默，下一轮再试
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [cashPay, message, reloadMine]);

  const bindSeat = async () => {
    if (!bindTarget) return;
    setBusy(true);
    try {
      await gapsApi.bindSubscriptionSeat({
        body: {
          orderId: bindTarget.id,
          seatNo: bindSeatNo,
          memberUserId: bindUser.trim(),
        },
      });
      message.success("席位已绑定");
      setBindTarget(null);
      setBindUser("");
      await reloadMine();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "绑定失败");
    } finally {
      setBusy(false);
    }
  };

  const periodColumns: ColumnsType<MySubscriptionPeriod> = [
    { title: "套餐", dataIndex: "planName" },
    {
      title: "周期",
      width: 90,
      render: (_, row) => PLAN_BILLING_CYCLE_LABELS[row.cycle] || row.cycle,
    },
    { title: "生效", width: 170, render: (_, row) => fmtTime(row.startAt) },
    { title: "到期", width: 170, render: (_, row) => fmtTime(row.endAt) },
    {
      title: "状态",
      width: 170,
      render: (_, row) => (
        <Space>
          <Tag color={periodColor[row.status]}>{SUBSCRIPTION_PERIOD_STATUS_LABELS[row.status] || row.status}</Tag>
          {row.status === "GRACE" ? <span>剩 {row.graceDaysLeft} 天</span> : null}
        </Space>
      ),
    },
  ];

  const orderColumns: ColumnsType<SubscriptionOrder> = [
    { title: "订单号", dataIndex: "orderNo", width: 190 },
    { title: "套餐", dataIndex: "planName" },
    {
      title: "周期 / 席位",
      width: 130,
      render: (_, row) =>
        `${PLAN_BILLING_CYCLE_LABELS[row.cycle] || row.cycle} · ${row.seats} 席`,
    },
    {
      title: "金额",
      width: 140,
      render: (_, row) =>
        row.payMethod === "POINTS"
          ? `${fmtPoints(row.pointsAmount)} 积分`
          : fmtYuan(row.totalCents),
    },
    {
      title: "支付方式",
      width: 100,
      render: (_, row) => SUBSCRIPTION_PAY_METHOD_LABELS[row.payMethod] || row.payMethod,
    },
    {
      title: "状态",
      width: 90,
      render: (_, row) => <Tag>{SUBSCRIPTION_STATUS_LABELS[row.status] || row.status}</Tag>,
    },
    {
      title: "席位",
      width: 110,
      render: (_, row) =>
        `${row.seatsDetail.filter((seat) => seat.status === "BOUND").length}/${row.seats}`,
    },
    {
      title: "操作",
      width: 110,
      render: (_, row) =>
        row.status === "PAID" || row.status === "ACTIVATED" ? (
          <Button
            size="small"
            type="link"
            onClick={() => {
              setBindTarget(row);
              const open = row.seatsDetail.find((seat) => seat.status === "OPEN");
              setBindSeatNo(open?.seatNo ?? 1);
            }}
          >
            绑定席位
          </Button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHero
        title="账号套餐"
        desc="按月或按年开通，支持批量购买多个席位：每个席位＝一个独立账号（独立登录、独立数据），子账号共享主账号数据，不占席位。到期后享 14 天只读宽限期。"
      />

      <Panel title={<><CrownOutlined aria-hidden /> 选择套餐</>}>
        {plansQuery.isError ? (
          <Notice variant="error">
            {plansQuery.error instanceof Error ? plansQuery.error.message : "套餐目录加载失败"}
          </Notice>
        ) : null}
        {plans.length === 0 ? (
          <EmptyState icon={<CrownOutlined aria-hidden />} text="暂无可购买的套餐，请稍后再试。" />
        ) : (
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
            {plans.map((plan: EntitlementPlan) => (
              <Card
                key={plan.code}
                hoverable
                size="small"
                style={{
                  borderColor: plan.code === selectedCode ? "#1677ff" : undefined,
                  borderWidth: plan.code === selectedCode ? 2 : 1,
                }}
                onClick={() => {
                  setSelectedCode(plan.code);
                  if (!plan.billingCycles.includes(cycle)) setCycle(plan.billingCycles[0] || "MONTH");
                  setSeats(plan.seatEnabled ? Math.max(1, plan.minSeats) : 1);
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 16 }}>{plan.name}</div>
                <div style={{ color: "rgba(0,0,0,0.55)", minHeight: 36, margin: "6px 0" }}>
                  {plan.description || plan.audienceLabel}
                </div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>
                  ¥{Number(plan.priceMonthly).toFixed(2)}
                  <span style={{ fontSize: 13, fontWeight: 400, color: "rgba(0,0,0,0.45)" }}> / 月</span>
                </div>
                {plan.priceYearly > 0 ? (
                  <div style={{ color: "rgba(0,0,0,0.55)" }}>
                    年付 ¥{Number(plan.priceYearly).toFixed(2)}
                    {plan.yearlyDiscountPercent ? `（省 ${plan.yearlyDiscountPercent}%）` : ""}
                  </div>
                ) : null}
                <Space wrap style={{ marginTop: 8 }}>
                  {plan.billingCycles.map((c) => (
                    <Tag key={c}>{PLAN_BILLING_CYCLE_LABELS[c] || c}</Tag>
                  ))}
                  {plan.seatEnabled ? <Tag color="blue">可购多席位</Tag> : null}
                </Space>
              </Card>
            ))}
          </div>
        )}
      </Panel>

      {selected ? (
        <Panel title="购买配置" titleExtra="价格实时试算：单价 × 席位 × 折扣">
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            <Space wrap>
              <span>计费周期：</span>
              <Radio.Group
                value={cycle}
                onChange={(e) => setCycle(e.target.value)}
                options={selected.billingCycles.map((c) => ({
                  value: c,
                  label: PLAN_BILLING_CYCLE_LABELS[c] || c,
                  disabled: false,
                }))}
              />
              {selected.seatEnabled ? (
                <>
                  <span style={{ marginLeft: 16 }}>席位数量：</span>
                  <InputNumber
                    min={selected.minSeats}
                    max={selected.maxSeats}
                    value={seats}
                    onChange={(v) => setSeats(Math.max(1, Number(v) || 1))}
                  />
                  <span style={{ color: "rgba(0,0,0,0.45)" }}>
                    {selected.minSeats}–{selected.maxSeats} 席
                  </span>
                </>
              ) : null}
              <span style={{ marginLeft: 16 }}>支付方式：</span>
              <Select
                value={payMethod}
                style={{ width: 140 }}
                onChange={(v) => setPayMethod(v)}
                options={(["POINTS", "WECHAT", "STRIPE"] as const).map((v) => ({
                  value: v,
                  label: SUBSCRIPTION_PAY_METHOD_LABELS[v],
                }))}
              />
            </Space>
            {quoteError ? <Notice variant="error">{quoteError}</Notice> : null}
            {quote ? (
              <Descriptions
                size="small"
                bordered
                column={4}
                items={[
                  { key: "u", label: "单席单价", children: fmtYuan(quote.unitPriceCents) },
                  { key: "s", label: "席位", children: quote.seats },
                  { key: "d", label: "折扣", children: quote.discountPercent ? `${quote.discountPercent}%` : "无" },
                  { key: "t", label: "合计", children: <b>{fmtYuan(quote.totalCents)}（{fmtPoints(quote.pointsAmount)} 积分）</b> },
                ]}
              />
            ) : null}
            <Button type="primary" loading={busy} disabled={!quote} onClick={() => void buy()}>
              立即开通
            </Button>
          </Space>
        </Panel>
      ) : null}

      <Panel title="我的生效套餐">
        <Table<MySubscriptionPeriod>
          rowKey="id"
          size="small"
          dataSource={periods}
          columns={periodColumns}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无生效套餐" /> }}
        />
      </Panel>

      <Panel title="我的订阅订单" titleExtra="已开通订单可把席位分配到具体账号">
        <Table<SubscriptionOrder>
          rowKey="id"
          size="small"
          dataSource={orders}
          columns={orderColumns}
          pagination={{ pageSize: 10 }}
          expandable={{
            expandedRowRender: (row) => (
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={row.seatsDetail}
                columns={[
                  { title: "席位", dataIndex: "seatNo", width: 70 },
                  { title: "绑定账号", render: (_, seat) => seat.memberUsername || seat.memberUserId || "未绑定" },
                  { title: "状态", dataIndex: "status", width: 90 },
                  { title: "到期", width: 170, render: (_, seat) => fmtTime(seat.expiresAt) },
                ]}
              />
            ),
          }}
        />
      </Panel>

      <Modal
        open={Boolean(cashPay)}
        title="微信支付"
        footer={null}
        onCancel={() => setCashPay(null)}
        destroyOnHidden
        centered
      >
        {cashPay ? (
          <div style={{ textAlign: "center" }}>
            <div className="text-12 muted">订单号：{cashPay.orderNo}</div>
            {["PAID", "ACTIVATED"].includes(cashPay.status) ? (
              <Notice variant="success">支付成功，套餐已开通。</Notice>
            ) : cashPay.h5Url ? (
              <Space direction="vertical" size={12} style={{ marginTop: 12 }}>
                <Button
                  type="primary"
                  href={cashPay.h5Url}
                  target="_blank"
                  icon={<QrcodeOutlined aria-hidden />}
                >
                  打开微信 H5 支付
                </Button>
                <div className="text-12 muted">支付成功后自动开通（正在查询…）</div>
              </Space>
            ) : cashPay.qr ? (
              <Space direction="vertical" size={10} style={{ marginTop: 8 }}>
                <RawImg src={cashPay.qr} alt="微信支付二维码" width={260} height={260} />
                <div className="text-12 muted">请使用微信扫码完成支付</div>
                <div className="text-12 muted">支付成功后自动开通（正在查询…）</div>
              </Space>
            ) : (
              <Notice variant="warn">未获取到支付二维码，请关闭后重试。</Notice>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(bindTarget)}
        title={`绑定席位 · ${bindTarget?.orderNo || ""}`}
        onCancel={() => setBindTarget(null)}
        onOk={() => void bindSeat()}
        confirmLoading={busy}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: "100%" }} size="middle">
          <div>选择席位：</div>
          <Select
            value={bindSeatNo}
            style={{ width: "100%" }}
            onChange={(v) => setBindSeatNo(v)}
            options={(bindTarget?.seatsDetail || [])
              .filter((seat) => seat.status !== "REVOKED")
              .map((seat) => ({
                value: seat.seatNo,
                label: `席位 ${seat.seatNo}${seat.status === "BOUND" ? `（已绑 ${seat.memberUsername || seat.memberUserId}）` : "（未绑定）"}`,
              }))}
          />
          <div>绑定到账号（用户名或账号 ID，须为本企业成员，且不是子账号）：</div>
          <Input
            value={bindUser}
            onChange={(e) => setBindUser(e.target.value)}
            placeholder="如 member01"
          />
        </Space>
      </Modal>
    </>
  );
}
