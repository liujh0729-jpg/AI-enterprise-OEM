"use client";

import { Button, Input, InputNumber, Modal, Select, Space, Table, Tag, message } from "antd";
import { useEffect, useMemo, useState } from "react";
import { serviceMarketApi } from "@/api/service-market";
import { EMPTY_REGIONS, useLocationDictionary } from "@/query/locations";
import { Panel, TabStrip, type HeroTab } from "@/components/ui/panel";
import {
  SERVICE_MARKET_DOMAINS,
  SERVICE_MARKET_ORDER_STATUS_LABELS,
  SERVICE_MARKET_PRICE_GUIDE_LABELS,
  SERVICE_MARKET_AFTER_SALE_TYPE_LABELS,
  SERVICE_MARKET_PRODUCT_STATUS_LABELS,
  SERVICE_MARKET_RETURN_STATUS_LABELS,
  SERVICE_MARKET_STORE_STATUS_LABELS,
  type ServiceMarketAfterSale,
  type ServiceMarketCategory,
  type ServiceMarketDeposit,
  type ServiceMarketMallCategory,
  type ServiceMarketOrder,
  type ServiceMarketProduct,
  type ServiceMarketStore,
} from "@enterprise/contracts";

type ProductForm = {
  title: string;
  type: "SERVICE" | "DIGITAL" | "PHYSICAL";
  domain: (typeof SERVICE_MARKET_DOMAINS)[number];
  categoryId: string;
  specMode: "GENERIC" | "SPECIAL";
  priceGuideMode: "NONE" | "REFERENCE" | "FIXED";
  specName: string;
  pricePoints: number;
  assetId: string;
  folderId: number;
};

const TABS: HeroTab[] = [
  { key: "store", label: "店铺" },
  { key: "products", label: "商品" },
  { key: "orders", label: "订单" },
];

export function ServiceMarketManagePanel() {
  const [tab, setTab] = useState("store");
  const [store, setStore] = useState<ServiceMarketStore | null>(null);
  const [categories, setCategories] = useState<ServiceMarketCategory[]>([]);
  const [deposits, setDeposits] = useState<ServiceMarketDeposit[]>([]);
  const [products, setProducts] = useState<ServiceMarketProduct[]>([]);
  const [orders, setOrders] = useState<ServiceMarketOrder[]>([]);
  const [afterSales, setAfterSales] = useState<ServiceMarketAfterSale[]>([]);
  const [mallCategories, setMallCategories] = useState<ServiceMarketMallCategory[]>([]);
  const [mallCategoryIds, setMallCategoryIds] = useState<number[]>([]);
  const [verifyInput, setVerifyInput] = useState("");
  const [shipModal, setShipModal] = useState<ServiceMarketOrder | null>(null);
  const [shipForm, setShipForm] = useState({ expressCompany: "", trackingNo: "" });
  const [exchangeModal, setExchangeModal] = useState<ServiceMarketAfterSale | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [excludedProvinces, setExcludedProvinces] = useState<string[]>([]);
  const regions = useLocationDictionary().data ?? EMPTY_REGIONS;
  const [storeForm, setStoreForm] = useState({
    name: "",
    intro: "",
    siteId: "",
    agentId: "",
  });
  const [productForm, setProductForm] = useState<ProductForm>({
    title: "",
    type: "SERVICE",
    domain: "TAX",
    categoryId: "",
    specMode: "GENERIC",
    priceGuideMode: "NONE",
    specName: "标准服务",
    pricePoints: 0,
    assetId: "",
    folderId: 0,
  });

  const load = () => {
    void Promise.all([
      serviceMarketApi.storeMine().catch(() => null),
      serviceMarketApi.categories({ query: {} }).catch(() => []),
      serviceMarketApi.providerProducts({ query: { page: 1, pageSize: 100 } }).catch(() => ({ list: [] })),
      serviceMarketApi.providerOrders({ query: { page: 1, pageSize: 100 } }).catch(() => ({ list: [] })),
      serviceMarketApi.deposits().catch(() => []),
      serviceMarketApi.providerAfterSales({ query: { page: 1, pageSize: 100 } }).catch(() => ({ list: [] })),
      serviceMarketApi.mallCategories().catch(() => []),
    ]).then(([mine, cats, productPage, orderPage, depositRows, afterSalePage, mallRows]) => {
      setAfterSales(afterSalePage?.list ?? []);
      setMallCategories(mallRows ?? []);
      setStore(mine);
      setCategories(
        (cats ?? []).filter((row) => row.enabled && row.domain !== "DIGITAL"),
      );
      setProducts(productPage?.list ?? []);
      setOrders(orderPage?.list ?? []);
      setDeposits(depositRows ?? []);
      setSelectedCategories(
        (depositRows ?? [])
          .filter((row) => row.status === "ACTIVE")
          .map((row) => row.categoryId),
      );
      if (mine) {
        setStoreForm({
          name: mine.name,
          intro: mine.intro,
          siteId: mine.serviceDeskSiteId,
          agentId: mine.serviceDeskAiAgentId,
        });
        setExcludedProvinces(
          [...new Set((mine.shippingExcludedRegions || []).map((row) => row.province))].filter(
            Boolean,
          ),
        );
      }
    });
  };

  useEffect(load, []);

  const leaves = useMemo(
    () => categories.filter((row) => row.domain === productForm.domain),
    [categories, productForm.domain],
  );
  const depositTotal = useMemo(
    () =>
      selectedCategories.reduce(
        (sum, id) =>
          sum + (categories.find((row) => row.categoryId === id)?.depositPoints || 0),
        0,
      ),
    [selectedCategories, categories],
  );

  const saveStore = async () => {
    try {
      const row = await serviceMarketApi.storeSave({
        body: {
          name: storeForm.name || "我的服务商城",
          intro: storeForm.intro,
          serviceDeskSiteId: storeForm.siteId,
          serviceDeskAiAgentId: storeForm.agentId,
          categoryIds: selectedCategories,
          shippingExcludedRegions: excludedProvinces.map((province) => ({ province, city: "" })),
        },
      });
      setStore(row);
      message.success("已提交入驻申请，等待平台审核");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    }
  };

  /** 审核通过后缴保证金开店（积分）。 */
  const payDeposit = async () => {
    try {
      await serviceMarketApi.depositPay({
        body: {
          categoryIds:
            (store?.appliedCategoryIds?.length
              ? store.appliedCategoryIds
              : selectedCategories) || [],
        },
      });
      message.success("保证金已缴纳，店铺已开店");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "缴纳失败");
    }
  };

  const closeStore = () => {
    Modal.confirm({
      title: "退店并退回保证金？",
      content: "退店后商品全部下架；未完成订单/售后处理完后才能退店，保证金退回积分账户。",
      okText: "退店",
      okButtonProps: { danger: true },
      onOk: async () => {
        await serviceMarketApi.storeClose({ body: {} });
        message.success("已退店，保证金已退回");
        load();
      },
    });
  };

  const saveProduct = async () => {
    try {
      await serviceMarketApi.productSave({
        body: {
          domain: productForm.domain,
          categoryId: productForm.categoryId,
          title: productForm.title,
          type: productForm.type,
          digitalScope: "",
          specMode: productForm.specMode,
          priceGuideMode: productForm.priceGuideMode,
          mallCategoryIds,
          publish:
            store?.status === "ACTIVE" && productForm.priceGuideMode !== "FIXED",
          specs: [
            {
              name: productForm.specName,
              pricePoints: productForm.pricePoints,
              assetId: productForm.assetId,
              folderId: productForm.folderId || null,
            },
          ],
        },
      });
      message.success(
        store?.status === "ACTIVE" ? "商品已保存并上架" : "商品已保存（开店后才能上架）",
      );
      setProductForm((prev) => ({ ...prev, title: "" }));
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    }
  };

  const deliver = async (row: ServiceMarketOrder) => {
    try {
      await serviceMarketApi.orderDeliver({
        body: { id: row.id, note: "服务商已交付，请确认。" },
      });
      message.success("已标记交付");
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "交付失败");
    }
  };

  return (
    <Panel
      title="商家中心"
      extra={<TabStrip items={TABS} value={tab} onChange={setTab} />}
    >
      {tab === "store" ? (
        <div style={{ display: "grid", gap: 10, maxWidth: 720 }}>
          <Input
            placeholder="店铺名称"
            value={storeForm.name}
            onChange={(event) => setStoreForm({ ...storeForm, name: event.target.value })}
          />
          <Input.TextArea
            rows={3}
            placeholder="店铺简介"
            value={storeForm.intro}
            onChange={(event) => setStoreForm({ ...storeForm, intro: event.target.value })}
          />
          <Select
            mode="multiple"
            placeholder="选择经营类目（入驻审核通过后按类目缴保证金）"
            value={selectedCategories}
            onChange={setSelectedCategories}
            options={categories.map((row) => ({
              value: row.categoryId,
              label: `${row.parentName ? `${row.parentName} / ` : ""}${row.name}（保证金 ${row.depositPoints} 积分）`,
            }))}
          />
          <div className="text-12 muted">
            应缴保证金：{depositTotal} 积分（审核通过后缴纳，缴清才开店）；退店且无未完成订单时退回。已缴：
            {deposits.reduce((sum, row) => sum + row.paidPoints - row.deductedPoints, 0)} 积分。
          </div>
          <Select
            mode="multiple"
            placeholder="不发货地区（选整省；实物商品下单时拦截）"
            value={excludedProvinces}
            onChange={setExcludedProvinces}
            options={regions.map((row) => ({ value: row.value, label: row.label }))}
          />
          <Input
            placeholder="AI 客服站点 ID（开店时设置一次，可选）"
            value={storeForm.siteId}
            onChange={(event) => setStoreForm({ ...storeForm, siteId: event.target.value })}
          />
          <Input
            placeholder="AI 员工 ID（可选）"
            value={storeForm.agentId}
            onChange={(event) => setStoreForm({ ...storeForm, agentId: event.target.value })}
          />
          <Space wrap>
            <Button type="primary" onClick={saveStore}>
              {!store
                ? "提交入驻申请"
                : ["PENDING", "REJECTED", "CLOSED"].includes(store.status)
                  ? "重新提交入驻申请"
                  : "保存店铺资料"}
            </Button>
            {store?.status === "APPROVED" ? (
              <Button type="primary" onClick={payDeposit}>
                缴纳保证金并开店
              </Button>
            ) : null}
            {store ? (
              <Tag>{SERVICE_MARKET_STORE_STATUS_LABELS[store.status] || store.status}</Tag>
            ) : (
              <Tag>未入驻</Tag>
            )}
            {store?.status === "REJECTED" && store.auditNote ? (
              <span className="text-12" style={{ color: "#cf1322" }}>
                驳回原因：{store.auditNote}
              </span>
            ) : null}
            {store && ["ACTIVE", "APPROVED"].includes(store.status) ? (
              <Button danger onClick={closeStore}>
                退店并退保证金
              </Button>
            ) : null}
          </Space>
        </div>
      ) : null}
      {tab === "products" ? (
        <>
          <div style={{ display: "grid", gap: 10, maxWidth: 760, marginBottom: 18 }}>
            <Input
              placeholder="商品标题"
              value={productForm.title}
              onChange={(event) => setProductForm({ ...productForm, title: event.target.value })}
            />
            <Space wrap>
              <Select
                style={{ width: 160 }}
                value={productForm.domain}
                onChange={(value) =>
                  setProductForm({
                    ...productForm,
                    domain: value as ProductForm["domain"],
                    categoryId: "",
                  })
                }
                options={SERVICE_MARKET_DOMAINS.filter((value) => value !== "DIGITAL").map(
                  (value) => ({ value, label: value }),
                )}
              />
              <Select
                style={{ width: 130 }}
                value={productForm.type}
                onChange={(value) => {
                  setProductForm({
                    ...productForm,
                    type: value,
                    domain:
                      value === "DIGITAL"
                        ? "DIGITAL"
                        : value === "PHYSICAL"
                          ? ("PHYSICAL" as ProductForm["domain"])
                          : productForm.domain,
                  });
                }}
                options={[
                  { value: "SERVICE", label: "服务商品" },
                  { value: "DIGITAL", label: "数字商品" },
                  { value: "PHYSICAL", label: "实物商品" },
                ]}
              />
              <Select
                mode="multiple"
                style={{ minWidth: 200 }}
                placeholder="商城分类（可多选）"
                value={mallCategoryIds}
                onChange={(values) => setMallCategoryIds(values)}
                options={mallCategories.map((row) => ({ value: row.id, label: row.name }))}
              />
              <Select
                style={{ width: 280 }}
                placeholder="选择二级类目"
                value={productForm.categoryId || undefined}
                onChange={(value) => setProductForm({ ...productForm, categoryId: value })}
                options={leaves.map((row) => ({
                  value: row.categoryId,
                  label: `${row.parentName ? `${row.parentName} / ` : ""}${row.name}`,
                }))}
              />
              <Select
                style={{ width: 130 }}
                value={productForm.specMode}
                onChange={(value) =>
                  setProductForm({ ...productForm, specMode: value as ProductForm["specMode"] })
                }
                options={[
                  { value: "GENERIC", label: "通用规格" },
                  { value: "SPECIAL", label: "特殊规格" },
                ]}
              />
              <Select
                style={{ width: 150 }}
                value={productForm.priceGuideMode}
                onChange={(value) =>
                  setProductForm({
                    ...productForm,
                    priceGuideMode: value as ProductForm["priceGuideMode"],
                  })
                }
                options={Object.entries(SERVICE_MARKET_PRICE_GUIDE_LABELS).map(
                  ([value, label]) => ({ value, label }),
                )}
              />
            </Space>
            <Space wrap>
              <Input
                style={{ width: 160 }}
                placeholder="规格名"
                value={productForm.specName}
                onChange={(event) => setProductForm({ ...productForm, specName: event.target.value })}
              />
              <InputNumber
                min={0}
                addonAfter="积分"
                value={productForm.pricePoints}
                onChange={(value) => setProductForm({ ...productForm, pricePoints: Number(value || 0) })}
              />
              <Button type="primary" onClick={saveProduct}>
                保存并上架
              </Button>
            </Space>
          </div>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={products}
            columns={[
              { title: "商品", dataIndex: "title" },
              { title: "类型", dataIndex: "type" },
              {
                title: "最低价",
                render: (_, row) => (row.minPoints == null ? "—" : `${row.minPoints} 积分`),
              },
              {
                title: "状态",
                dataIndex: "status",
                render: (value) => SERVICE_MARKET_PRODUCT_STATUS_LABELS[value] || value,
              },
              {
                title: "操作",
                render: (_, row) => (
                  <Button
                    size="small"
                    onClick={async () => {
                      await serviceMarketApi.productStatus({
                        body: {
                          id: row.id,
                          status: row.status === "ONLINE" ? "OFFLINE" : "ONLINE",
                        },
                      });
                      load();
                    }}
                  >
                    {row.status === "ONLINE" ? "下架" : "上架"}
                  </Button>
                ),
              },
            ]}
          />
        </>
      ) : null}
      {tab === "orders" ? (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <Input
              placeholder="输入买家出示的核销码"
              value={verifyInput}
              style={{ width: 240 }}
              onChange={(event) => setVerifyInput(event.target.value)}
            />
            <Button
              type="primary"
              onClick={async () => {
                try {
                  await serviceMarketApi.verify({ body: { code: verifyInput.trim() } });
                  message.success("核销成功");
                  setVerifyInput("");
                  load();
                } catch (error) {
                  message.error(error instanceof Error ? error.message : "核销失败");
                }
              }}
            >
              核销
            </Button>
          </Space>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={orders}
            columns={[
              { title: "订单号", dataIndex: "orderNo" },
              { title: "积分", dataIndex: "totalPoints" },
              {
                title: "类型",
                render: (_, row) =>
                  row.items.some((item) => item.type === "PHYSICAL")
                    ? "实物"
                    : row.items.some((item) => item.type === "DIGITAL")
                      ? "数字"
                      : "服务",
              },
              {
                title: "状态",
                dataIndex: "status",
                render: (value) => SERVICE_MARKET_ORDER_STATUS_LABELS[value] || value,
              },
              {
                title: "操作",
                render: (_, row) => (
                  <Space wrap>
                    {row.status === "PAID" ? (
                      <Button
                        size="small"
                        onClick={async () => {
                          await serviceMarketApi.orderAccept({ body: { id: row.id } });
                          load();
                        }}
                      >
                        接单
                      </Button>
                    ) : null}
                    {row.items.some((item) => item.type === "PHYSICAL") &&
                    ["PAID", "ACCEPTED"].includes(row.status) ? (
                      <Button size="small" type="primary" onClick={() => setShipModal(row)}>
                        发货
                      </Button>
                    ) : null}
                    {!row.items.some((item) => item.type === "PHYSICAL") &&
                    ["PAID", "ACCEPTED", "DELIVERING"].includes(row.status) ? (
                      <Button size="small" type="primary" onClick={() => deliver(row)}>
                        交付
                      </Button>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
          <div style={{ fontWeight: 600, margin: "18px 0 8px" }}>售后处理</div>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={afterSales}
            columns={[
              { title: "售后单号", dataIndex: "afterSaleNo" },
              {
                title: "类型",
                dataIndex: "type",
                render: (value) => SERVICE_MARKET_AFTER_SALE_TYPE_LABELS[value] || value,
              },
              { title: "申请积分", dataIndex: "applyPoints" },
              { title: "状态", dataIndex: "status" },
              {
                title: "退货",
                dataIndex: "returnStatus",
                render: (value) => SERVICE_MARKET_RETURN_STATUS_LABELS[value] || value,
              },
              {
                title: "操作",
                render: (_, row) => (
                  <Space wrap>
                    {["PENDING", "PROVIDER_REJECTED"].includes(row.status) ? (
                      <>
                        <Button
                          size="small"
                          type="primary"
                          onClick={async () => {
                            try {
                              await serviceMarketApi.afterSaleHandle({
                                body: { id: row.id, decision: "AGREE" },
                              });
                              message.success(
                                row.type === "EXCHANGE" ? "已同意，请换货发货" : "已同意退款",
                              );
                              load();
                            } catch (error) {
                              message.error(error instanceof Error ? error.message : "处理失败");
                            }
                          }}
                        >
                          同意
                        </Button>
                        <Button
                          size="small"
                          danger
                          onClick={async () => {
                            await serviceMarketApi.afterSaleHandle({
                              body: { id: row.id, decision: "REJECT" },
                            });
                            load();
                          }}
                        >
                          拒绝
                        </Button>
                      </>
                    ) : null}
                    {row.type === "RETURN_REFUND" && row.returnStatus === "SHIPPED" ? (
                      <Button
                        size="small"
                        onClick={async () => {
                          await serviceMarketApi.afterSaleReceive({ body: { id: row.id } });
                          message.success("已确认收到退货");
                          load();
                        }}
                      >
                        确认收货
                      </Button>
                    ) : null}
                    {row.type === "EXCHANGE" && row.status === "PROVIDER_AGREED" ? (
                      <Button size="small" type="primary" onClick={() => setExchangeModal(row)}>
                        换货发货
                      </Button>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        </>
      ) : null}

      <Modal
        open={Boolean(shipModal)}
        title={`实物发货 · ${shipModal?.orderNo || ""}`}
        onCancel={() => setShipModal(null)}
        onOk={async () => {
          if (!shipModal) return;
          try {
            await serviceMarketApi.ship({
              body: {
                id: shipModal.id,
                expressCompany: shipForm.expressCompany,
                trackingNo: shipForm.trackingNo,
              },
            });
            message.success("已发货，超期未确认将自动收货");
            setShipModal(null);
            setShipForm({ expressCompany: "", trackingNo: "" });
            load();
          } catch (error) {
            message.error(error instanceof Error ? error.message : "发货失败");
          }
        }}
        okText="确认发货"
      >
        <div style={{ display: "grid", gap: 10 }}>
          <Input
            placeholder="快递公司"
            value={shipForm.expressCompany}
            onChange={(event) => setShipForm({ ...shipForm, expressCompany: event.target.value })}
          />
          <Input
            placeholder="快递单号"
            value={shipForm.trackingNo}
            onChange={(event) => setShipForm({ ...shipForm, trackingNo: event.target.value })}
          />
        </div>
      </Modal>

      <Modal
        open={Boolean(exchangeModal)}
        title={`换货发货 · ${exchangeModal?.afterSaleNo || ""}`}
        onCancel={() => setExchangeModal(null)}
        onOk={async () => {
          if (!exchangeModal) return;
          try {
            await serviceMarketApi.afterSaleExchange({
              body: {
                id: exchangeModal.id,
                expressCompany: shipForm.expressCompany,
                trackingNo: shipForm.trackingNo,
              },
            });
            message.success("换货已发货");
            setExchangeModal(null);
            setShipForm({ expressCompany: "", trackingNo: "" });
            load();
          } catch (error) {
            message.error(error instanceof Error ? error.message : "发货失败");
          }
        }}
        okText="确认发货"
      >
        <div style={{ display: "grid", gap: 10 }}>
          <Input
            placeholder="快递公司"
            value={shipForm.expressCompany}
            onChange={(event) => setShipForm({ ...shipForm, expressCompany: event.target.value })}
          />
          <Input
            placeholder="快递单号"
            value={shipForm.trackingNo}
            onChange={(event) => setShipForm({ ...shipForm, trackingNo: event.target.value })}
          />
        </div>
      </Modal>
    </Panel>
  );
}