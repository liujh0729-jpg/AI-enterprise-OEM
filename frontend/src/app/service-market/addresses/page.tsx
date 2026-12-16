"use client";

import { Button, Input, Modal, Select, Space, Switch, Table, message } from "antd";
import Link from "next/link";
import { useEffect, useState } from "react";
import { serviceMarketApi } from "@/api/service-market";
import { citiesOf } from "@/components/location-fields";
import { EmptyState, PageHero, Panel } from "@/components/ui/panel";
import { EMPTY_REGIONS, useLocationDictionary } from "@/query/locations";
import type { ServiceMarketAddress } from "@enterprise/contracts";

/** 积分商城收货地址（实物商品下单用）。 */
export default function ServiceMarketAddressesPage() {
  const [rows, setRows] = useState<ServiceMarketAddress[]>([]);
  const regions = useLocationDictionary().data ?? EMPTY_REGIONS;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    id: 0,
    receiverName: "",
    phone: "",
    province: "",
    city: "",
    district: "",
    detail: "",
    isDefault: false,
  });

  const cities = citiesOf(regions, form.province);

  const load = () => {
    serviceMarketApi
      .addresses()
      .then((list) => setRows(list ?? []))
      .catch(() => setRows([]));
  };
  useEffect(load, []);

  const save = async () => {
    try {
      await serviceMarketApi.addressSave({
        body: {
          ...(form.id ? { id: form.id } : {}),
          receiverName: form.receiverName,
          phone: form.phone,
          province: form.province,
          city: form.city,
          district: form.district,
          detail: form.detail,
          isDefault: form.isDefault,
        },
      });
      message.success("地址已保存");
      setOpen(false);
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "保存失败");
    }
  };

  const remove = async (id: number) => {
    try {
      await serviceMarketApi.addressRemove({ body: { id } });
      load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : "删除失败");
    }
  };

  return (
    <>
      <PageHero
        title="收货地址"
        desc="实物商品下单使用；下单时地址会被快照到订单，后续修改不影响已下单地址。"
        extra={
          <Link href="/service-market">
            <Button>返回积分商城</Button>
          </Link>
        }
      />
      <Panel
        title="我的地址"
        extra={
          <Button
            type="primary"
            onClick={() => {
              setForm({
                id: 0,
                receiverName: "",
                phone: "",
                province: "",
                city: "",
                district: "",
                detail: "",
                isDefault: rows.length === 0,
              });
              setOpen(true);
            }}
          >
            新增地址
          </Button>
        }
      >
        {rows.length ? (
          <Table<ServiceMarketAddress>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={rows}
            columns={[
              { title: "收件人", dataIndex: "receiverName", width: 120 },
              { title: "电话", dataIndex: "phone", width: 140 },
              {
                title: "地址",
                render: (_, row) =>
                  `${row.province}${row.city}${row.district}${row.detail}`,
              },
              {
                title: "默认",
                dataIndex: "isDefault",
                width: 80,
                render: (value) => (value ? "是" : "—"),
              },
              {
                title: "操作",
                width: 140,
                render: (_, row) => (
                  <Space>
                    <Button
                      size="small"
                      onClick={() => {
                        setForm({ ...row });
                        setOpen(true);
                      }}
                    >
                      编辑
                    </Button>
                    <Button size="small" danger onClick={() => void remove(row.id)}>
                      删除
                    </Button>
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <EmptyState text="还没有收货地址" />
        )}
      </Panel>

      <Modal
        open={open}
        title={form.id ? "编辑地址" : "新增地址"}
        onCancel={() => setOpen(false)}
        onOk={() => void save()}
        okText="保存"
        destroyOnHidden
      >
        <div style={{ display: "grid", gap: 10 }}>
          <Input
            placeholder="收件人"
            value={form.receiverName}
            onChange={(event) => setForm({ ...form, receiverName: event.target.value })}
          />
          <Input
            placeholder="手机号"
            value={form.phone}
            onChange={(event) => setForm({ ...form, phone: event.target.value })}
          />
          <Select
            showSearch
            placeholder="省份"
            value={form.province || undefined}
            options={regions.map((row) => ({ value: row.value, label: row.label }))}
            onChange={(value) => setForm({ ...form, province: value, city: "" })}
          />
          <Select
            showSearch
            placeholder="城市"
            value={form.city || undefined}
            options={cities}
            onChange={(value) => setForm({ ...form, city: value })}
          />
          <Input
            placeholder="区/县"
            value={form.district}
            onChange={(event) => setForm({ ...form, district: event.target.value })}
          />
          <Input.TextArea
            rows={2}
            placeholder="详细地址"
            value={form.detail}
            onChange={(event) => setForm({ ...form, detail: event.target.value })}
          />
          <Space>
            <Switch
              checked={form.isDefault}
              onChange={(checked) => setForm({ ...form, isDefault: checked })}
            />
            <span>设为默认地址</span>
          </Space>
        </div>
      </Modal>
    </>
  );
}
