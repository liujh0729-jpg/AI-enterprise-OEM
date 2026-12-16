"use client";

import { Button, Input, InputNumber, Modal, Select, Space, Tag, message } from "antd";
import { useEffect, useMemo, useState } from "react";
import { serviceMarketApi } from "@/api/service-market";
import { EmptyState, Panel } from "@/components/ui/panel";
import {
  SERVICE_MARKET_AFTER_SALE_TYPE_LABELS,
  SERVICE_MARKET_ORDER_STATUS_LABELS,
  SERVICE_MARKET_RETURN_STATUS_LABELS,
  type ServiceMarketAfterSale,
  type ServiceMarketOrder,
} from "@enterprise/contracts";

const AFTER_SALE_TYPES = ["ONLY_REFUND", "RETURN_REFUND", "EXCHANGE"] as const;

export function ServiceMarketOrdersPanel() {
  const [orders, setOrders] = useState<ServiceMarketOrder[]>([]);
  const [afterSales, setAfterSales] = useState<ServiceMarketAfterSale[]>([]);
  const [refund, setRefund] = useState<ServiceMarketOrder | null>(null);
  const [refundPoints, setRefundPoints] = useState(0);
  const [refundType, setRefundType] =
    useState<(typeof AFTER_SALE_TYPES)[number]>("ONLY_REFUND");
  const [refundQuantity, setRefundQuantity] = useState(0);
  const [reason, setReason] = useState("");
  const [codeView, setCodeView] = useState<{ code: string; expiresAt: string } | null>(null);
  const [returnShip, setReturnShip] = useState<ServiceMarketAfterSale | null>(null);
  const [returnCompany, setReturnCompany] = useState("");
  const [returnNo, setReturnNo] = useState("");

  const load = () => {
    serviceMarketApi
      .orders({ query: { page: 1, pageSize: 50 } })
      .then((page) => setOrders(page?.list ?? []))
      .catch(() => setOrders([]));
    serviceMarketApi
      .afterSales({ query: { page: 1, pageSize: 50 } })
      .then((page) => setAfterSales(page?.list ?? []))
      .catch(() => setAfterSales([]));
  };

  useEffect(load, []);

  const afterSaleOf = useMemo(() => {
    const map = new Map<number, ServiceMarketAfterSale>();
    for (const row of afterSales) map.set(row.orderId, row);
    return map;
  }, [afterSales]);

  const confirm = async (row: ServiceMarketOrder) => {
    try {
      await serviceMarketApi.orderConfirm({ body: { id: row.id } });
      message.success("已确认完成");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "操作失败");
    }
  };

  const receive = async (row: ServiceMarketOrder) => {
    try {
      await serviceMarketApi.orderReceive({ body: { id: row.id } });
      message.success("已确认收货");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "确认收货失败");
    }
  };

  const cancel = async (row: ServiceMarketOrder) => {
    try {
      await serviceMarketApi.orderCancel({ body: { id: row.id, reason: "买家取消" } });
      message.success("已取消并退回积分");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "取消失败");
    }
  };

  const viewCode = async (row: ServiceMarketOrder) => {
    try {
      const data = await serviceMarketApi.orderCode({ query: { id: row.id } });
      setCodeView({ code: data?.code || "", expiresAt: data?.expiresAt || "" });
    } catch (error) {
      message.error(error instanceof Error ? error.message : "获取核销码失败");
    }
  };

  const submitRefund = async () => {
    if (!refund) return;
    const physical = refund.items.some((item) => item.type === "PHYSICAL");
    if (refundType !== "ONLY_REFUND" && !physical) {
      message.warning("退货退款/换货仅适用于实物商品");
      return;
    }
    try {
      await serviceMarketApi.afterSaleApply({
        body: {
          orderId: refund.id,
          orderItemId: refund.items[0]?.id,
          type: refundType,
          applyPoints: refundType === "EXCHANGE" ? 0 : refundPoints,
          refundQuantity: physical ? refundQuantity : 0,
          reason,
        },
      });
      message.success("售后申请已提交");
      setRefund(null);
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "申请失败");
    }
  };

  const submitReturn = async () => {
    if (!returnShip) return;
    try {
      await serviceMarketApi.afterSaleReturnShip({
        body: {
          id: returnShip.id,
          returnCompany,
          returnTrackingNo: returnNo,
        },
      });
      message.success("回寄物流已提交");
      setReturnShip(null);
      setReturnCompany("");
      setReturnNo("");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "提交失败");
    }
  };

  return (
    <Panel title="我的积分商城订单">
      {orders.length ? (
        <div style={{ display: "grid", gap: 12 }}>
          {orders.map((order) => {
            const afterSale = afterSaleOf.get(order.id);
            return (
              <div key={order.id} className="panel" style={{ padding: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{order.orderNo}</div>
                    <div className="text-12 muted">
                      {order.storeName || order.providerUserId} · {order.totalPoints} 积分
                    </div>
                    {order.receiverName ? (
                      <div className="text-12 muted">
                        收货：{order.receiverName} {order.receiverPhone} {order.receiverProvince}
                        {order.receiverCity}
                        {order.receiverDistrict} {order.receiverAddress}
                      </div>
                    ) : null}
                  </div>
                  <Tag color="blue">
                    {SERVICE_MARKET_ORDER_STATUS_LABELS[order.status] || order.status}
                  </Tag>
                </div>

                <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
                  {order.items.map((item) => (
                    <div key={item.id} className="text-12">
                      <span style={{ fontWeight: 600 }}>{item.title}</span>
                      <span className="muted">
                        {" "}
                        · {item.specName} · {item.unitPoints} 积分 × {item.quantity}
                      </span>
                      {item.delivery?.note ? (
                        <div className="muted" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>
                          {item.delivery.note}
                        </div>
                      ) : null}
                      {item.access ? (
                        <div className="muted" style={{ marginTop: 4 }}>
                          {item.access.scopeType === "FOLDER"
                            ? `文件夹权限已开通（#${item.access.folderId}），可在数字资产「共享给我的文件夹」查看`
                            : "单文件权限已开通，可在数字资产「收到的共享资料」查看"}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>

                {order.shipments?.length ? (
                  <div className="text-12 muted" style={{ marginTop: 8 }}>
                    物流：
                    {order.shipments
                      .map(
                        (ship) =>
                          `${ship.kind === "EXCHANGE" ? "换货" : ship.kind === "RETURN" ? "退货" : "发货"} ${ship.expressCompany} ${ship.trackingNo}`,
                      )
                      .join("；")}
                  </div>
                ) : null}

                {order.verificationCode ? (
                  <div className="text-12" style={{ marginTop: 8 }}>
                    核销码状态：{order.verificationCode.status === "VERIFIED" ? "已核销" : "待核销"}
                    {order.verificationCode.status !== "VERIFIED" ? (
                      <Button size="small" type="link" onClick={() => void viewCode(order)}>
                        查看核销码
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {afterSale && afterSale.type === "RETURN_REFUND" ? (
                  <div className="text-12" style={{ marginTop: 8 }}>
                    退货回寄：{SERVICE_MARKET_RETURN_STATUS_LABELS[afterSale.returnStatus] || afterSale.returnStatus}
                    {afterSale.returnStatus === "WAITING" ? (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => setReturnShip(afterSale)}
                      >
                        填写回寄物流
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <Space style={{ marginTop: 10 }} wrap>
                  {["DELIVERED", "ACCEPTED"].includes(order.status) ? (
                    <Button onClick={() => void confirm(order)}>确认完成</Button>
                  ) : null}
                  {order.status === "SHIPPED" ? (
                    <Button type="primary" onClick={() => void receive(order)}>
                      确认收货
                    </Button>
                  ) : null}
                  {order.status === "PAID" ? (
                    <Button danger onClick={() => void cancel(order)}>
                      取消并退款
                    </Button>
                  ) : null}
                  {["DELIVERED", "COMPLETED", "ACCEPTED", "SHIPPED"].includes(order.status) &&
                  order.refundedPoints < order.totalPoints &&
                  !afterSale ? (
                    <Button
                      onClick={() => {
                        setRefund(order);
                        setRefundPoints(order.totalPoints - order.refundedPoints);
                        setRefundType("ONLY_REFUND");
                        const physicalItem = order.items.find((item) => item.type === "PHYSICAL");
                        setRefundQuantity(physicalItem ? 1 : 0);
                        setReason("");
                      }}
                    >
                      申请售后
                    </Button>
                  ) : null}
                </Space>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState text="还没有积分商城订单" />
      )}

      <Modal
        open={Boolean(refund)}
        title={`申请售后 · ${refund?.orderNo || ""}`}
        onCancel={() => setRefund(null)}
        onOk={() => void submitRefund()}
        okText="提交申请"
      >
        <div style={{ display: "grid", gap: 10 }}>
          <Select
            value={refundType}
            onChange={(value) => setRefundType(value)}
            options={AFTER_SALE_TYPES.map((value) => ({
              value,
              label: SERVICE_MARKET_AFTER_SALE_TYPE_LABELS[value],
            }))}
          />
          <div className="text-12 muted">
            可退上限：{(refund?.totalPoints || 0) - (refund?.refundedPoints || 0)} 积分
          </div>
          {refundType !== "EXCHANGE" ? (
            <InputNumber
              min={1}
              max={(refund?.totalPoints || 0) - (refund?.refundedPoints || 0)}
              value={refundPoints}
              onChange={(value) => setRefundPoints(Number(value || 0))}
              style={{ width: "100%" }}
              addonAfter="积分"
            />
          ) : null}
          {refund?.items.some((item) => item.type === "PHYSICAL") ? (
            <InputNumber
              min={0}
              value={refundQuantity}
              onChange={(value) => setRefundQuantity(Number(value || 0))}
              style={{ width: "100%" }}
              addonAfter="退货数量（可选）"
            />
          ) : null}
          <Input.TextArea
            rows={3}
            placeholder="售后原因"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          {refundType === "RETURN_REFUND" ? (
            <div className="text-12 muted">提交后请等待商家同意，再填写退货回寄物流。</div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(codeView)}
        title="核销码"
        footer={null}
        onCancel={() => setCodeView(null)}
        centered
      >
        <div style={{ textAlign: "center", padding: 12 }}>
          <div style={{ fontSize: 32, letterSpacing: 6, fontWeight: 700 }}>
            {codeView?.code}
          </div>
          <div className="text-12 muted" style={{ marginTop: 8 }}>
            到店出示给商家核销；一码一次{codeView?.expiresAt ? `，有效期至 ${codeView.expiresAt}` : ""}。
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(returnShip)}
        title="填写退货回寄物流"
        onCancel={() => setReturnShip(null)}
        onOk={() => void submitReturn()}
        okText="提交"
      >
        <div style={{ display: "grid", gap: 10 }}>
          <Input
            placeholder="快递公司"
            value={returnCompany}
            onChange={(event) => setReturnCompany(event.target.value)}
          />
          <Input
            placeholder="快递单号"
            value={returnNo}
            onChange={(event) => setReturnNo(event.target.value)}
          />
        </div>
      </Modal>
    </Panel>
  );
}
