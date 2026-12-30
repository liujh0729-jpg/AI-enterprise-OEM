"use client";

import { App, Button, Collapse, Form, Input, Popconfirm, Radio, Space, Switch, Tag, Upload } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { useEffect, useRef, useState } from "react";
import type { HomepageLeadKeyStatus, HomepageSettings } from "@enterprise/contracts";
import { DEFAULT_HOMEPAGE } from "@enterprise/contracts";
import {
  HOMEPAGE_SAMPLE_ZIP_HREF,
  homepageApi,
  homepageCustomSiteEntryHref,
} from "@/api/homepage";
import { Notice, Panel } from "@/components/ui/panel";
import { RawImg } from "@/components/ui/raw-img";
import { useOperationMutation } from "@/query/business";
import { presentMutationError } from "@/query/errors";
import { PermissionNotice, useAdminData } from "./common";

type Draft = HomepageSettings & { integrationPointsText: string };

/** 图片地址 + 缩略预览：默认图片放在站点 /home/*.webp，也可换成 OSS 地址。 */
function ImageUrlField({
  value,
  onChange,
  alt,
}: {
  value?: string;
  onChange?: (value: string) => void;
  alt?: string;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <Input
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        placeholder="/home/hero.webp"
        maxLength={512}
        allowClear
      />
      {value ? (
        <RawImg
          src={value}
          alt={alt || "图片预览"}
          style={{
            width: 240,
            maxWidth: "100%",
            height: 120,
            objectFit: "cover",
            borderRadius: 8,
            border: "1px solid #eee",
          }}
        />
      ) : null}
    </div>
  );
}

const rowStyle = {
  display: "grid",
  gap: 8,
  padding: 12,
  border: "1px solid #f0f0f0",
  borderRadius: 8,
  marginBottom: 10,
};

const rowHeadStyle = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
};

/**
 * 首页设置（系统设置最后一个页签）：官网落地页的文案、图片与板块显隐。
 * 首页是未登录可访问的静态页，顶部只有注册 / 登录两个入口；页脚 ICP / 站点名读站点设置。
 */
export function HomepageSettingsTab() {
  const { message } = App.useApp();
  const [form] = Form.useForm<Draft>();
  const { data, denied, loading, reload } = useAdminData("homepage", (signal) =>
    homepageApi.adminGet({ signal }),
  );
  // 模式切换（本站动态生成首页 / 自定义html官网）：与表单一起保存，不单独提交。
  const [mode, setMode] = useState<HomepageSettings["mode"]>("builtin");
  const serverModeRef = useRef<HomepageSettings["mode"] | null>(null);
  const [uploading, setUploading] = useState(false);
  // 留线索板块的 CRM API Key（只写不读：读取只拿脱敏值）
  const [leadApiKey, setLeadApiKey] = useState("");
  const [leadKeyStatus, setLeadKeyStatus] = useState<HomepageLeadKeyStatus>({
    configured: false,
    masked: "",
  });
  const [leadKeySaving, setLeadKeySaving] = useState(false);
  const save = useOperationMutation(
    (body: HomepageSettings) => homepageApi.adminSave(body),
    ["homepage", "*"],
  );
  const removeCustomSite = useOperationMutation(
    () => homepageApi.adminRemoveCustomSite(),
    ["homepage", "*"],
  );

  const loadLeadKeyStatus = async () => {
    try {
      const status = await homepageApi.adminLeadKeyStatus();
      setLeadKeyStatus(status);
    } catch {
      setLeadKeyStatus({ configured: false, masked: "" });
    }
  };

  const onSaveLeadKey = async () => {
    if (!leadApiKey.trim()) {
      message.error("请填写 ek_ 开头的 CRM API Key");
      return;
    }
    setLeadKeySaving(true);
    try {
      const status = await homepageApi.adminSaveLeadKey(leadApiKey.trim());
      setLeadKeyStatus(status);
      setLeadApiKey("");
      message.success("CRM API Key 已保存，首页留线索立即可以使用");
      await reload();
    } catch (error) {
      if (error instanceof Error)
        presentMutationError(error, (text) => message.error(text));
    } finally {
      setLeadKeySaving(false);
    }
  };

  const onClearLeadKey = async () => {
    setLeadKeySaving(true);
    try {
      const status = await homepageApi.adminClearLeadKey();
      setLeadKeyStatus(status);
      setLeadApiKey("");
      message.success("CRM API Key 已清除");
      await reload();
    } catch (error) {
      if (error instanceof Error)
        presentMutationError(error, (text) => message.error(text));
    } finally {
      setLeadKeySaving(false);
    }
  };

  useEffect(() => {
    if (!data) return;
    // 只在服务端模式变化时同步单选值：上传 zip 后 reload 回到同一模式，
    // 不能把用户刚选好但尚未保存的模式重置掉。
    if (serverModeRef.current !== data.mode) {
      serverModeRef.current = data.mode;
      setMode(data.mode);
    }
    form.setFieldsValue({
      ...data,
      integrationPointsText: data.integration.points.join("\n"),
    });
  }, [data, form]);

  useEffect(() => {
    void loadLeadKeyStatus();
  }, []);

  const customSite = data?.customSite;
  const customReady = Boolean(customSite?.uploaded);

  const onSubmit = async (values: Draft) => {
    if (mode === "custom" && !customReady) {
      message.error("请先上传自定义官网 zip 包，再保存");
      return;
    }
    // 自定义官网模式下内置配置区未挂载，表单值可能缺省：回落到当前已保存的数据，
    // 避免切换模式保存时把已有内置配置清空。
    const base = data ?? DEFAULT_HOMEPAGE;
    const body: HomepageSettings = {
      mode,
      customSite: data?.customSite ?? base.customSite,
      hero: {
        ...(values.hero ?? base.hero),
        stats: values.hero?.stats ?? base.hero.stats,
      },
      scenes: values.scenes ?? base.scenes,
      services: values.services ?? base.services,
      integration: {
        title: values.integration?.title ?? base.integration.title,
        subtitle: values.integration?.subtitle ?? base.integration.subtitle,
        points:
          values.integrationPointsText === undefined
            ? base.integration.points
            : String(values.integrationPointsText || "")
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean),
      },
      steps: values.steps ?? base.steps,
      faq: values.faq ?? base.faq,
      cta: values.cta ?? base.cta,
      lead: values.lead ?? base.lead,
      footer: values.footer ?? base.footer,
      sections: values.sections ?? base.sections,
    };
    try {
      await save.mutateAsync(body);
      message.success("首页设置已保存，前台即时生效");
      await reload();
    } catch (error) {
      if (error instanceof Error)
        presentMutationError(error, (text) => message.error(text));
    }
  };

  const onUploadZip = async (file: File) => {
    if (!/\.zip$/i.test(file.name || "")) {
      message.error("仅支持 .zip 格式的官网压缩包");
      return;
    }
    setUploading(true);
    try {
      const uploaded = await homepageApi.adminUploadCustomSite(file);
      message.success("自定义官网已上传");
      // 「自定义html官网」模式上传 zip 包即可生效：若当前模式尚未保存为 custom，自动保存一次。
      if (mode === "custom" && data && data.mode !== "custom") {
        await save.mutateAsync({
          ...data,
          mode: "custom",
          customSite: uploaded,
        });
        message.success("已切换到自定义html官网，前台首页即时生效");
      }
      await reload();
    } catch (error) {
      if (error instanceof Error)
        presentMutationError(error, (text) => message.error(text));
    } finally {
      setUploading(false);
    }
  };

  const onRemoveZip = async () => {
    try {
      await removeCustomSite.mutateAsync(undefined);
      message.success("自定义官网文件已删除");
      await reload();
    } catch (error) {
      if (error instanceof Error)
        presentMutationError(error, (text) => message.error(text));
    }
  };

  return (
    <>
      <PermissionNotice denied={denied} />
      <Panel
        title="首页设置"
        titleBadge={<span className="text-12 muted">官网落地页文案 / 图片 / 板块显隐</span>}
        extra={
          <Button href="/" target="_blank">
            预览首页
          </Button>
        }
      >
        <Notice variant="info">
          首页是未登录访客看到的静态落地页：顶部只有「登录 / 注册」两个入口，不放站内菜单；页脚 ICP、站点名与 Logo
          读取「站点设置」。这里修改的文案与图片保存后立即生效；列表类板块留空会回落到内置默认内容。
        </Notice>
        <div
          style={{
            marginTop: 16,
            marginBottom: 16,
            padding: 16,
            border: "1px solid #f0f0f0",
            borderRadius: 8,
            maxWidth: 860,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 8 }}>首页模式</div>
          <Radio.Group
            value={mode}
            onChange={(event) =>
              setMode(event.target.value as HomepageSettings["mode"])
            }
            disabled={loading}
          >
            <Radio value="builtin">本站动态生成首页</Radio>
            <Radio value="custom">自定义html官网</Radio>
          </Radio.Group>
          <div className="text-12 muted" style={{ marginTop: 8 }}>
            选择「本站动态生成首页」时，下方的官网落地页文案、图片与板块显隐配置生效；
            选择「自定义html官网」时，下方配置不生效，访客访问首页会自动打开上传的 zip
            包里的官网页面（入口默认 index.html）。
          </div>
          {mode === "custom" && (
            <div style={{ marginTop: 16 }}>
              <div className="text-12 muted" style={{ marginBottom: 10 }}>
                zip 包根目录需有入口文件 <code>index.html</code>；页面里的样式、脚本、图片请使用相对路径（如
                <code>assets/css/style.css</code>、<code>assets/js/main.js</code>），不要写
                <code>/assets/...</code> 这类站内绝对路径。样例 zip 含完整结构与「加入共创调研」客户留资表单
                （提交到标准 CRM 接口 <code>POST /api/v1/crm/leads</code>，需在请求头带 <code>ek_</code> API Key，
                线索进入 Key 所属账号自己的 CRM「线索」）：<code>index.html</code>、
                <code>assets/css/style.css</code>、<code>assets/js/main.js</code>、<code>README.md</code>。
              </div>
              <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <Button
                  icon={<DownloadOutlined />}
                  href={HOMEPAGE_SAMPLE_ZIP_HREF}
                  target="_blank"
                >
                  下载样例 zip 包
                </Button>
                <Upload
                  accept=".zip"
                  showUploadList={false}
                  disabled={uploading}
                  beforeUpload={(file) => {
                    void onUploadZip(file as unknown as File);
                    return false;
                  }}
                >
                  <Button loading={uploading}>
                    {customReady ? "重新上传 zip 包" : "上传官网 zip 包"}
                  </Button>
                </Upload>
                {customReady && (
                  <Button
                    danger
                    loading={removeCustomSite.isPending}
                    onClick={() => void onRemoveZip()}
                  >
                    删除已上传官网
                  </Button>
                )}
                {customReady && (
                  <Button
                    href={homepageCustomSiteEntryHref(customSite?.entry)}
                    target="_blank"
                  >
                    预览自定义官网
                  </Button>
                )}
              </div>
              <div style={{ marginTop: 10 }}>
                {customReady ? (
                  <span className="text-12" style={{ color: "#389e0d" }}>
                    已上传：{customSite?.fileName}（{customSite?.fileCount} 个文件，入口 {customSite?.entry}，
                    {customSite?.uploadedAt
                      ? `上传于 ${customSite.uploadedAt.slice(0, 19).replace("T", " ")}`
                      : ""}
                    ）
                  </span>
                ) : (
                  <span className="text-12 muted">尚未上传自定义官网 zip 包。</span>
                )}
              </div>
            </div>
          )}
        </div>
        <Form
          form={form}
          layout="vertical"
          disabled={loading}
          onFinish={onSubmit}
          style={{ marginTop: 12, maxWidth: 860 }}
        >
          {mode === "builtin" && (
          <Collapse
            defaultActiveKey={["hero"]}
            items={[
              {
                key: "hero",
                forceRender: true,
                label: "首屏 Hero",
                children: (
                  <>
                    <Form.Item name={["hero", "badge"]} label="顶部徽标文案">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item
                      name={["hero", "title"]}
                      label="主标题"
                      extra="建议一句话讲清价值，过长会在手机上换行过多。"
                    >
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item
                      name={["hero", "highlight"]}
                      label="主标题高亮词"
                      extra="需是主标题中的一段文字；没有出现在主标题里时整句普通展示。"
                    >
                      <Input maxLength={40} />
                    </Form.Item>
                    <Form.Item name={["hero", "subtitle"]} label="副标题">
                      <Input.TextArea rows={3} maxLength={300} showCount />
                    </Form.Item>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                      <Form.Item name={["hero", "primaryLabel"]} label="主按钮文案（固定去注册）">
                        <Input maxLength={16} />
                      </Form.Item>
                      <Form.Item name={["hero", "secondaryLabel"]} label="次按钮文案（固定去登录）">
                        <Input maxLength={16} />
                      </Form.Item>
                    </div>
                    <Form.Item name={["hero", "image"]} label="首屏背景图">
                      <ImageUrlField alt="首屏背景" />
                    </Form.Item>
                    <Form.List name={["hero", "stats"]}>
                      {(fields, { add, remove }) => (
                        <div style={{ marginBottom: 12 }}>
                          <div style={rowHeadStyle}>
                            <strong>首屏数据（建议 2–4 项）</strong>
                            <Button size="small" onClick={() => add({ value: "", label: "" })}>
                              添加数据
                            </Button>
                          </div>
                          {fields.map((field) => (
                            <div key={field.key} style={rowStyle}>
                              <div style={{ display: "grid", gridTemplateColumns: "180px 1fr auto", gap: 8 }}>
                                <Form.Item name={[field.name, "value"]} noStyle>
                                  <Input placeholder="15+" maxLength={20} />
                                </Form.Item>
                                <Form.Item name={[field.name, "label"]} noStyle>
                                  <Input placeholder="企业服务板块" maxLength={30} />
                                </Form.Item>
                                <Button danger size="small" onClick={() => remove(field.name)}>
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </Form.List>
                  </>
                ),
              },
              {
                key: "scenes",
                forceRender: true,
                label: "场景轮播",
                children: (
                  <>
                    <Form.Item name={["scenes", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["scenes", "subtitle"]} label="板块说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.List name={["scenes", "items"]}>
                      {(fields, { add, remove }) => (
                        <div>
                          <div style={rowHeadStyle}>
                            <strong>场景卡片</strong>
                            <Button
                              size="small"
                              onClick={() =>
                                add({
                                  tag: "",
                                  title: "",
                                  desc: "",
                                  image: "/home/scene-tax.webp",
                                })
                              }
                            >
                              添加场景
                            </Button>
                          </div>
                          {fields.map((field) => (
                            <div key={field.key} style={rowStyle}>
                              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr auto", gap: 8 }}>
                                <Form.Item name={[field.name, "tag"]} noStyle>
                                  <Input placeholder="标签，如 智能财税" maxLength={24} />
                                </Form.Item>
                                <Form.Item name={[field.name, "title"]} noStyle>
                                  <Input placeholder="场景标题" maxLength={60} />
                                </Form.Item>
                                <Button danger size="small" onClick={() => remove(field.name)}>
                                  删除
                                </Button>
                              </div>
                              <Form.Item name={[field.name, "desc"]} noStyle>
                                <Input.TextArea placeholder="场景说明" rows={2} maxLength={200} />
                              </Form.Item>
                              <Form.Item name={[field.name, "image"]} noStyle>
                                <ImageUrlField alt="场景图" />
                              </Form.Item>
                            </div>
                          ))}
                        </div>
                      )}
                    </Form.List>
                  </>
                ),
              },
              {
                key: "services",
                forceRender: true,
                label: "业务板块",
                children: (
                  <>
                    <Form.Item name={["services", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["services", "subtitle"]} label="板块说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.List name={["services", "items"]}>
                      {(fields, { add, remove }) => (
                        <div>
                          <div style={rowHeadStyle}>
                            <strong>业务条目</strong>
                            <Button size="small" onClick={() => add({ name: "", desc: "" })}>
                              添加业务
                            </Button>
                          </div>
                          {fields.map((field) => (
                            <div key={field.key} style={rowStyle}>
                              <div style={{ display: "grid", gridTemplateColumns: "200px 1fr auto", gap: 8 }}>
                                <Form.Item name={[field.name, "name"]} noStyle>
                                  <Input placeholder="板块名称" maxLength={30} />
                                </Form.Item>
                                <Form.Item name={[field.name, "desc"]} noStyle>
                                  <Input placeholder="一句话说明" maxLength={80} />
                                </Form.Item>
                                <Button danger size="small" onClick={() => remove(field.name)}>
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </Form.List>
                  </>
                ),
              },
              {
                key: "integration",
                forceRender: true,
                label: "开放集成",
                children: (
                  <>
                    <Form.Item name={["integration", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["integration", "subtitle"]} label="板块说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.Item
                      name="integrationPointsText"
                      label="开放能力要点（每行一条）"
                      extra="右侧代码示例为固定展示，不需要填写。"
                    >
                      <Input.TextArea rows={4} maxLength={600} />
                    </Form.Item>
                  </>
                ),
              },
              {
                key: "steps",
                forceRender: true,
                label: "使用步骤",
                children: (
                  <>
                    <Form.Item name={["steps", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["steps", "subtitle"]} label="板块说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.List name={["steps", "items"]}>
                      {(fields, { add, remove }) => (
                        <div>
                          <div style={rowHeadStyle}>
                            <strong>步骤</strong>
                            <Button size="small" onClick={() => add({ title: "", desc: "" })}>
                              添加步骤
                            </Button>
                          </div>
                          {fields.map((field) => (
                            <div key={field.key} style={rowStyle}>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr auto", gap: 8 }}>
                                <Form.Item name={[field.name, "title"]} noStyle>
                                  <Input placeholder="步骤标题" maxLength={40} />
                                </Form.Item>
                                <Form.Item name={[field.name, "desc"]} noStyle>
                                  <Input placeholder="步骤说明" maxLength={160} />
                                </Form.Item>
                                <Button danger size="small" onClick={() => remove(field.name)}>
                                  删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </Form.List>
                  </>
                ),
              },
              {
                key: "faq",
                forceRender: true,
                label: "常见问题",
                children: (
                  <>
                    <Form.Item name={["faq", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.List name={["faq", "items"]}>
                      {(fields, { add, remove }) => (
                        <div>
                          <div style={rowHeadStyle}>
                            <strong>问答</strong>
                            <Button size="small" onClick={() => add({ q: "", a: "" })}>
                              添加问答
                            </Button>
                          </div>
                          {fields.map((field) => (
                            <div key={field.key} style={rowStyle}>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
                                <Form.Item name={[field.name, "q"]} noStyle>
                                  <Input placeholder="问题" maxLength={120} />
                                </Form.Item>
                                <Button danger size="small" onClick={() => remove(field.name)}>
                                  删除
                                </Button>
                              </div>
                              <Form.Item name={[field.name, "a"]} noStyle>
                                <Input.TextArea placeholder="回答" rows={2} maxLength={600} />
                              </Form.Item>
                            </div>
                          ))}
                        </div>
                      )}
                    </Form.List>
                  </>
                ),
              },
              {
                key: "cta",
                forceRender: true,
                label: "底部行动区与页脚",
                children: (
                  <>
                    <Form.Item name={["cta", "title"]} label="行动区标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["cta", "subtitle"]} label="行动区说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                      <Form.Item name={["cta", "primaryLabel"]} label="注册按钮文案">
                        <Input maxLength={16} />
                      </Form.Item>
                      <Form.Item name={["cta", "secondaryLabel"]} label="登录按钮文案">
                        <Input maxLength={16} />
                      </Form.Item>
                    </div>
                    <Form.Item name={["footer", "slogan"]} label="页脚标语">
                      <Input maxLength={120} />
                    </Form.Item>
                    <Form.Item
                      name={["footer", "copyright"]}
                      label="版权文案"
                      extra="支持 {year} 占位，会自动替换为当前年份。"
                    >
                      <Input maxLength={160} />
                    </Form.Item>
                  </>
                ),
              },
              {
                key: "lead",
                forceRender: true,
                label: "留线索（CRM 线索收集）",
                children: (
                  <>
                    <Notice variant="info">
                      首页的「留线索」板块会把访客提交的信息写入 CRM 的「线索」。CRM
                      接口通过 <code>ek_</code> API Key 鉴权：请先在「模型服务 → API
                      Key 管理」生成 Key，再在这里保存，否则前台访客无法提交。
                    </Notice>
                    <div
                      style={{
                        margin: "12px 0",
                        padding: 12,
                        border: "1px solid #f0f0f0",
                        borderRadius: 8,
                      }}
                    >
                      <Space wrap style={{ marginBottom: 10 }}>
                        <Tag color={leadKeyStatus.configured ? "green" : "orange"}>
                          {leadKeyStatus.configured ? "CRM API Key 已配置" : "CRM API Key 未配置"}
                        </Tag>
                        {leadKeyStatus.configured && leadKeyStatus.masked ? (
                          <span className="text-12 muted">
                            当前 Key：<span className="mono">{leadKeyStatus.masked}</span>
                          </span>
                        ) : (
                          <span className="text-12 muted">
                            未配置 API Key 时，前台首页「留线索」会提示先配置，访客无法提交。
                          </span>
                        )}
                      </Space>
                      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                        <Input.Password
                          value={leadApiKey}
                          onChange={(event) => setLeadApiKey(event.target.value)}
                          placeholder="填写 ek_ 开头的 CRM API Key"
                          maxLength={200}
                          autoComplete="new-password"
                          style={{ width: 360 }}
                          disabled={leadKeySaving}
                        />
                        <Button
                          type="primary"
                          loading={leadKeySaving}
                          onClick={() => void onSaveLeadKey()}
                        >
                          {leadKeyStatus.configured ? "更新 CRM API Key" : "保存 CRM API Key"}
                        </Button>
                        {leadKeyStatus.configured ? (
                          <Popconfirm
                            title="清除已配置的 CRM API Key？"
                            description="清除后首页「留线索」将无法提交，访客会看到需先配置 API Key 的提示。"
                            okText="清除"
                            okButtonProps={{ danger: true }}
                            cancelText="取消"
                            onConfirm={() => void onClearLeadKey()}
                          >
                            <Button danger disabled={leadKeySaving}>
                              清除
                            </Button>
                          </Popconfirm>
                        ) : null}
                      </div>
                    </div>
                    <Form.Item name={["lead", "title"]} label="板块标题">
                      <Input maxLength={80} />
                    </Form.Item>
                    <Form.Item name={["lead", "subtitle"]} label="板块说明">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.Item name={["lead", "successText"]} label="提交成功提示">
                      <Input maxLength={160} />
                    </Form.Item>
                    <Form.Item
                      name={["lead", "source"]}
                      label="CRM 线索来源"
                      extra="写入 CRM 线索时的「来源」字段，默认「官网留资」。"
                    >
                      <Input maxLength={60} />
                    </Form.Item>
                  </>
                ),
              },
              {
                key: "sections",
                forceRender: true,
                label: "板块显隐",
                children: (
                  <div style={{ display: "grid", gap: 10 }}>
                    <Form.Item name={["sections", "scenes"]} label="场景轮播" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "services"]} label="业务板块" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "integration"]} label="开放集成" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "steps"]} label="使用步骤" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "faq"]} label="常见问题" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "cta"]} label="底部行动区" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                    <Form.Item name={["sections", "lead"]} label="留线索（CRM 线索收集）" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </div>
                ),
              },
            ]}
          />
          )}

          <div style={{ display: "flex", gap: 12, marginTop: 16 }}>
            <Button type="primary" htmlType="submit" loading={save.isPending}>
              保存首页设置
            </Button>
            <Button onClick={() => reload()}>重新载入</Button>
          </div>
        </Form>
      </Panel>
    </>
  );
}
