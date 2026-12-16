"use client";

import { CloudUploadOutlined, ReloadOutlined, ShopOutlined } from "@ant-design/icons";
import { App, Button, Input, InputNumber, Modal, Select, Table, Tag } from "antd";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { ContentAssetFolder, ContentDigitalAsset } from "@enterprise/contracts";
import type { ServiceMarketProduct } from "@enterprise/contracts";
import { contentApi } from "@/api/content";
import { serviceMarketApi } from "@/api/service-market";
import { EmptyState, Panel } from "@/components/ui/panel";
import { useSession } from "@/lib/session";

/**
 * 数字商城：数字资产的售卖入口，所有登录用户都可发布单文件或文件夹权限。
 * 服务商城按板块独立，只有对应类目服务商可发布服务商品。
 */
export function DigitalMallPanel() {
  const { message } = App.useApp();
  const { me } = useSession();
  const [items, setItems] = useState<ServiceMarketProduct[]>([]);
  const [assets, setAssets] = useState<ContentDigitalAsset[]>([]);
  const [folders, setFolders] = useState<ContentAssetFolder[]>([]);
  const [, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [storeStatus, setStoreStatus] = useState<string>("");
  const [form, setForm] = useState({
    title: "",
    pricePoints: 0,
    digitalScope: "FILE" as "FILE" | "FOLDER",
    assetId: "",
    folderId: 0,
  });

  const load = () => {
    setLoading(true);
    serviceMarketApi
      .products({ query: { type: "DIGITAL", page: 1, pageSize: 48 } })
      .then((page) => setItems(page?.list ?? []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  // 入驻是统一闸门：未入驻/未通过审核不能发布任何商品（含数字商品）
  useEffect(() => {
    serviceMarketApi
      .storeMine()
      .then((row) => setStoreStatus(row?.status || ""))
      .catch(() => setStoreStatus(""));
  }, []);

  const openPublish = () => {
    if (storeStatus !== "ACTIVE") {
      message.warning("请先在积分商城入驻并通过审核、缴纳保证金");
      return;
    }
    setForm({ title: "", pricePoints: 0, digitalScope: "FILE", assetId: "", folderId: 0 });
    setOpen(true);
    contentApi
      .digitalAssets({ query: { page: 1, pageSize: 100 } })
      .then((page) => setAssets(page?.list ?? []))
      .catch(() => setAssets([]));
    contentApi
      .assetFolders({ query: {} })
      .then((rows) => setFolders(rows ?? []))
      .catch(() => setFolders([]));
  };

  const publish = async () => {
    try {
      await serviceMarketApi.productSave({
        body: {
          domain: "DIGITAL",
          categoryId: "digital_goods",
          title: form.title,
          type: "DIGITAL",
          digitalScope: form.digitalScope,
          specMode: "GENERIC",
          priceGuideMode: "NONE",
          publish: true,
          specs: [
            {
              name: "标准授权",
              pricePoints: form.pricePoints,
              assetId: form.digitalScope === "FILE" ? form.assetId : undefined,
              folderId: form.digitalScope === "FOLDER" ? form.folderId || null : null,
            },
          ],
        },
      });
      message.success("数字商品已发布");
      setOpen(false);
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "发布失败");
    }
  };

  return (
    <Panel
      title="数字商城"
      titleExtra={
        <span className="text-12 muted">
          发布数字商品需先入驻积分商城并通过审核；买家支付后开放查看/下载
        </span>
      }
      extra={
        <>
          <Button icon={<ReloadOutlined aria-hidden />} onClick={load}>
            刷新
          </Button>
          {storeStatus === "ACTIVE" ? (
            <Button
              type="primary"
              icon={<CloudUploadOutlined aria-hidden />}
              onClick={openPublish}
            >
              发布数字商品
            </Button>
          ) : (
            <Link href="/service-market/console">
              <Button type="primary" icon={<ShopOutlined aria-hidden />}>
                去入驻
              </Button>
            </Link>
          )}
        </>
      }
    >
      {items.length ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))",
            gap: 12,
          }}
        >
          {items.map((item) => (
            <Link key={item.id} href={`/service-market/product/${item.id}`}>
              <div className="panel" style={{ padding: 14, height: "100%" }}>
                <div style={{ fontWeight: 600 }}>{item.title}</div>
                <div className="text-12 muted" style={{ margin: "6px 0", minHeight: 32 }}>
                  {item.subtitle || item.description.slice(0, 50) || "—"}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                  <Tag color="purple">
                    {item.digitalScope === "FOLDER" ? "文件夹权限" : "单文件"}
                  </Tag>
                  <Tag color="blue">
                    {item.minPoints == null ? "询价" : `${item.minPoints} 积分起`}
                  </Tag>
                </div>
                <div className="text-12 muted">{item.storeName || "发布者"}</div>
                <Button type="primary" block style={{ marginTop: 8 }}>
                  查看并购买
                </Button>
              </div>
            </Link>
          ))}
        </div>
      ) : (
        <EmptyState text="数字商城还没有商品；点击右上角发布数字资产授权" />
      )}
      {me?.userId ? (
        <div style={{ marginTop: 18 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>我的数字商品</div>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={items.filter((item) => item.providerUserId === me.userId)}
            columns={[
              { title: "商品", dataIndex: "title" },
              {
                title: "价格",
                render: (_, row) =>
                  row.minPoints == null ? "—" : `${row.minPoints} 积分`,
              },
              { title: "状态", dataIndex: "status" },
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
        </div>
      ) : null}
      <Modal
        open={open}
        title="发布数字商品"
        onCancel={() => setOpen(false)}
        onOk={publish}
        okText="发布"
        okButtonProps={{ icon: <ShopOutlined /> }}
        width={620}
      >
        <div style={{ display: "grid", gap: 12 }}>
          <Input
            placeholder="商品标题，如：品牌 VI 源文件授权"
            value={form.title}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
          <div style={{ display: "flex", gap: 10 }}>
            <Select
              style={{ width: 140 }}
              value={form.digitalScope}
              onChange={(value) =>
                setForm({
                  ...form,
                  digitalScope: value as "FILE" | "FOLDER",
                  assetId: "",
                  folderId: 0,
                })
              }
              options={[
                { value: "FILE", label: "单文件" },
                { value: "FOLDER", label: "文件夹权限" },
              ]}
            />
            <InputNumber
              min={1}
              addonAfter="积分"
              style={{ width: 180 }}
              value={form.pricePoints}
              onChange={(value) => setForm({ ...form, pricePoints: Number(value || 0) })}
            />
          </div>
          {form.digitalScope === "FILE" ? (
            <Select
              showSearch
              placeholder="选择本账号的数字资产文件"
              value={form.assetId || undefined}
              onChange={(value) => setForm({ ...form, assetId: value })}
              options={assets.map((asset) => ({
                value: String(asset.id),
                label: `${asset.name}（${asset.type}）`,
              }))}
            />
          ) : (
            <Select
              placeholder="选择本账号的虚拟文件夹"
              value={form.folderId || undefined}
              onChange={(value) => setForm({ ...form, folderId: Number(value) })}
              options={folders.map((folder) => ({
                value: folder.id,
                label: `${folder.name}（${folder.itemCount} 个文件）`,
              }))}
            />
          )}
          <div className="text-12 muted">
            文件夹权限购买后会出现在买家「共享给我的文件夹」，后续新增文件自动可见；全额退款会收回权限。
          </div>
        </div>
      </Modal>
    </Panel>
  );
}