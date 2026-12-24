"use client";

import {
  ApiOutlined,
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import {
  App,
  AutoComplete,
  Button,
  Input,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Tag,
} from "antd";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  aipddDisabled,
  modelConfigDisabled,
  useCapabilities,
} from "@/lib/capabilities";
import {
  CONTENT_CHANNEL_PRESET_BASE_URLS,
  CONTENT_CHANNEL_PRESET_LABELS,
  CONTENT_CHANNEL_PRESETS,
  CONTENT_CHANNEL_PROVIDER_LABELS,
  CONTENT_MEDIA_TYPES,
  CONTENT_MEDIA_TYPE_LABELS,
  isProviderSupported,
  type ContentChannelPreset,
  type ContentChannelProvider,
  type ContentMediaType,
  type ContentModel,
  type ContentModelChannel,
  type ContentSettings,
} from "@enterprise/contracts";
import { contentApi } from "@/api/content";
import { Notice, PageHero, Panel } from "@/components/ui/panel";
import { useI18n } from "@/lib/i18n/i18n";

type SlotDraft = { channelId: number; model: string };
type Draft = Record<string, SlotDraft>;

const SLOT_TYPES: ContentMediaType[] = [...CONTENT_MEDIA_TYPES];

/** 内置虚拟渠道（0=AIPDD / -1=LocalAPI）与自建渠道的统一渠道类型判定。 */
function providerOfChannel(channel: ContentModelChannel): ContentChannelProvider {
  if (channel.id === 0) return "aipdd";
  if (channel.id === -1) return "localapi";
  return channel.provider;
}

/** 每个槽位能选哪些模型：视觉理解优先带 vision 标记的文本模型，其余按 kind 对齐。 */
function filterModels(mediaType: string, models: ContentModel[]) {
  return models.filter((model) => {
    if (mediaType === "vision") return model.vision;
    if (mediaType === "text") return model.kind === "text";
    return model.kind === mediaType;
  });
}

/** 火山 MediaKit 的渠道卡片说明（它只提供超分与字幕/文字擦除）。 */
const MEDIAKIT_HINT = "提供生成式视频超分与字幕/文字擦除，只填 Key 即可";

export default function ModelSettingsPage() {
  const capabilities = useCapabilities();
  const aipddOff = aipddDisabled(capabilities);
  const modelConfigOff = modelConfigDisabled(capabilities);
  const { message } = App.useApp();
  const { t } = useI18n();
  const [settings, setSettings] = useState<ContentSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [models, setModels] = useState<Record<number, ContentModel[]>>({});
  const [modelErrors, setModelErrors] = useState<Record<number, string>>({});
  const [loadingModels, setLoadingModels] = useState<Record<number, boolean>>(
    {},
  );

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ContentModelChannel | null>(null);
  const [form, setForm] = useState({
    provider: "custom" as ContentChannelProvider,
    preset: "openai" as ContentChannelPreset,
    name: "",
    baseUrl: "",
    apiKey: "",
    asrApiKey: "",
  });
  const [testing, setTesting] = useState(false);
  const [savingChannel, setSavingChannel] = useState(false);

  const applySettings = useCallback((next: ContentSettings | null) => {
    if (!next) return;
    setSettings(next);
    setDraft(
      Object.fromEntries(
        next.slots.map((slot) => [
          slot.mediaType,
          { channelId: slot.channelId, model: slot.model },
        ]),
      ),
    );
  }, []);

  const reload = useCallback(async () => {
    try {
      const result = await contentApi.settings();
      applySettings(result);
      setError("");
    } catch (caught) {
      setError((caught as Error).message || t("模型设置加载失败"));
    } finally {
      setLoading(false);
    }
  }, [applySettings, t]);

  const loadModels = useCallback(
    async (channelId: number, force = false) => {
      if (!force && (models[channelId] || loadingModels[channelId])) return;
      setLoadingModels((prev) => ({ ...prev, [channelId]: true }));
      setModelErrors((prev) => ({ ...prev, [channelId]: "" }));
      try {
        const result = await contentApi.models({ query: { channelId } });
        setModels((prev) => ({ ...prev, [channelId]: result?.models || [] }));
      } catch (caught) {
        setModels((prev) => ({ ...prev, [channelId]: [] }));
        setModelErrors((prev) => ({
          ...prev,
          [channelId]: (caught as Error).message || t("模型列表读取失败"),
        }));
      } finally {
        setLoadingModels((prev) => ({ ...prev, [channelId]: false }));
      }
    },
    [loadingModels, models, t],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!settings) return;
    const used = new Set(
      Object.values(draft)
        .map((slot) => slot.channelId)
        // -1 是 LocalAPI 虚拟渠道，和 0（AIPDD）一样要自动加载模型
        .filter((id) => id >= -1),
    );
    for (const channelId of used) void loadModels(channelId);
  }, [settings, draft, loadModels]);

  const channelOptions = useMemo(
    () =>
      (settings?.channels || []).map((channel) => {
        const supported = isProviderSupported(
          settings?.policy,
          providerOfChannel(channel),
        );
        const reason = !supported
          ? t("平台管理员已关闭该算力渠道")
          : channel.unavailableReason || t("不可用");
        return {
          value: channel.id,
          label:
            channel.id === 0
              ? "AIPDD"
              : channel.id === -1
                ? t(CONTENT_CHANNEL_PROVIDER_LABELS.localapi)
                : channel.available
                  ? channel.name
                  : `${channel.name}（${reason}）`,
          disabled: !channel.available,
        };
      }),
    [settings, t],
  );

  /** 平台管理员关闭的算力渠道不渲染在「渠道」卡片里（不显示、也选不到）。 */
  const visibleChannels = useMemo(
    () =>
      (settings?.channels || []).filter((channel) =>
        isProviderSupported(settings?.policy, providerOfChannel(channel)),
      ),
    [settings],
  );

  const dirty = useMemo(() => {
    if (!settings) return false;
    const savedSlots = Object.fromEntries(
      settings.slots.map((slot) => [
        slot.mediaType,
        { channelId: slot.channelId, model: slot.model },
      ]),
    );
    return JSON.stringify(savedSlots) !== JSON.stringify(draft);
  }, [settings, draft]);

  const save = async () => {
    setSaving(true);
    try {
      const result = await contentApi.saveSettings({
        body: {
          slots: SLOT_TYPES.map((mediaType) => ({
            mediaType,
            channelId: draft[mediaType]?.channelId || 0,
            model: draft[mediaType]?.model || "",
          })),
        },
      });
      if (result) applySettings(result);
      message.success(t("已保存模型设置"));
      window.dispatchEvent(new Event("access-setup:changed"));
    } catch (caught) {
      message.error((caught as Error).message || t("保存失败"));
    } finally {
      setSaving(false);
    }
  };

  const presetTypeOf = (preset: string) => {
    const mediaType = settings?.policy?.presetTypes?.[preset];
    return mediaType ? CONTENT_MEDIA_TYPE_LABELS[mediaType] : "";
  };

  const providerOptions = useMemo(() => {
    if (editing?.provider === "aipdd") {
      return [
        {
          value: "aipdd" as ContentChannelProvider,
          label: t(CONTENT_CHANNEL_PROVIDER_LABELS.aipdd),
        },
      ];
    }
    const allowCustom =
      (settings?.policy?.allowCustom !== false ||
        editing?.provider === "custom") &&
      isProviderSupported(settings?.policy, "custom");
    const values: ContentChannelProvider[] = [
      ...(allowCustom ? (["custom"] as ContentChannelProvider[]) : []),
      ...(["volcengine", "mediakit"] as ContentChannelProvider[]).filter(
        (provider) => isProviderSupported(settings?.policy, provider),
      ),
    ];
    return values.map((value) => ({
      value,
      label: t(CONTENT_CHANNEL_PROVIDER_LABELS[value]),
    }));
  }, [editing, settings, t]);

  const openChannelModal = (channel: ContentModelChannel | null) => {
    setEditing(channel);
    const preset = (channel?.preset || "openai") as ContentChannelPreset;
    const policy = settings?.policy;
    const provider: ContentChannelProvider = channel
      ? channel.provider
      : isProviderSupported(policy, "custom")
        ? "custom"
        : isProviderSupported(policy, "volcengine")
          ? "volcengine"
          : "mediakit";
    const builtinName =
      provider === "volcengine"
        ? "火山引擎"
        : provider === "mediakit"
          ? "火山 AI MediaKit"
          : CONTENT_CHANNEL_PRESET_LABELS[preset];
    const builtinUrl =
      provider === "volcengine"
        ? "https://ark.cn-beijing.volces.com/api/v3"
        : provider === "mediakit"
          ? "https://mediakit.cn-beijing.volces.com/api/v1"
          : CONTENT_CHANNEL_PRESET_BASE_URLS[preset] || "";
    setForm({
      provider,
      preset,
      name: channel?.name || builtinName,
      baseUrl: channel?.baseUrl || builtinUrl,
      apiKey: "",
      asrApiKey: "",
    });
    setModalOpen(true);
  };

  const pickProvider = (provider: ContentChannelProvider) => {
    setForm((prev) => {
      if (provider === "volcengine") {
        return {
          ...prev,
          provider,
          name: "火山引擎",
          baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        };
      }
      if (provider === "mediakit") {
        return {
          ...prev,
          provider,
          name: "火山 AI MediaKit",
          baseUrl: "https://mediakit.cn-beijing.volces.com/api/v1",
        };
      }
      return {
        ...prev,
        provider,
        preset: "openai",
        name: CONTENT_CHANNEL_PRESET_LABELS.openai,
        baseUrl: CONTENT_CHANNEL_PRESET_BASE_URLS.openai,
      };
    });
  };

  const pickPreset = (preset: ContentChannelPreset) => {
    setForm((prev) => {
      const previousUrl = CONTENT_CHANNEL_PRESET_BASE_URLS[prev.preset] || "";
      const nextUrl = CONTENT_CHANNEL_PRESET_BASE_URLS[preset] || "";
      // 地址没被手工改过才跟着预设切换，避免覆盖用户自己填的网关
      const keepUrl = prev.baseUrl.trim() && prev.baseUrl !== previousUrl;
      const previousName = CONTENT_CHANNEL_PRESET_LABELS[prev.preset];
      const keepName = prev.name.trim() && prev.name !== previousName;
      return {
        ...prev,
        preset,
        baseUrl: keepUrl ? prev.baseUrl : nextUrl,
        name: keepName
          ? prev.name
          : preset === "custom"
            ? ""
            : CONTENT_CHANNEL_PRESET_LABELS[preset],
      };
    });
  };

  const testChannel = async () => {
    setTesting(true);
    try {
      const result = await contentApi.testChannel({
        body: {
          id: editing?.id || 0,
          provider: form.provider,
          preset: form.provider === "custom" ? form.preset : "",
          name: form.name,
          baseUrl: form.baseUrl,
          apiKey: form.apiKey,
          asrApiKey: form.asrApiKey,
        },
      });
      if (!result) throw new Error(t("连通测试没有返回结果"));
      if (result.ok) message.success(result.message);
      else message.warning(result.message);
      if (editing?.id) await reload();
    } catch (caught) {
      message.error((caught as Error).message || t("连通测试失败"));
    } finally {
      setTesting(false);
    }
  };

  const saveChannel = async () => {
    setSavingChannel(true);
    try {
      const saved = await contentApi.saveChannel({
        body: {
          id: editing?.id || 0,
          provider: form.provider,
          preset: form.provider === "custom" ? form.preset : "",
          name: form.name,
          baseUrl: form.baseUrl,
          apiKey: form.apiKey,
        },
      });
      setModalOpen(false);
      message.success(t("渠道已保存"));
      setModels({});
      // 保存后立刻用已落库的凭据校验一次：通过才会被允许选为默认模型
      if (saved?.id) {
        try {
          const checked = await contentApi.testChannel({
            body: { id: saved.id, provider: saved.provider },
          });
          if (checked?.ok) message.success(checked.message);
          else message.warning(checked?.message || t("连通校验未通过"));
        } catch (caught) {
          message.warning(
            (caught as Error).message || t("连通校验未通过，渠道暂不可选"),
          );
        }
      }
      await reload();
      window.dispatchEvent(new Event("access-setup:changed"));
    } catch (caught) {
      message.error((caught as Error).message || t("渠道保存失败"));
    } finally {
      setSavingChannel(false);
    }
  };

  const removeChannel = async (channel: ContentModelChannel) => {
    try {
      await contentApi.removeChannel({ params: { id: String(channel.id) } });
      message.success(t("渠道已删除"));
      setModels({});
      await reload();
    } catch (caught) {
      message.error((caught as Error).message || t("删除失败"));
    }
  };

  const aipdd = settings?.aipdd;
  const aipddSupported =
    !aipddOff && isProviderSupported(settings?.policy, "aipdd");
  const localapiSupported = isProviderSupported(settings?.policy, "localapi");
  // 0 是 AIPDD、-1 是 LocalAPI，两者都是内置虚拟渠道，只有正数 id 才是用户自建渠道
  const customChannels = visibleChannels.filter((channel) => channel.id > 0);
  // 三个自建渠道类型全部被平台关闭时，连「新增渠道」入口都不渲染
  const canAddChannel =
    isProviderSupported(settings?.policy, "volcengine") ||
    isProviderSupported(settings?.policy, "mediakit") ||
    (settings?.policy?.allowCustom !== false &&
      isProviderSupported(settings?.policy, "custom"));

  return (
    <div>
      <PageHero
        title="模型设置"
        desc={
          modelConfigOff
            ? "平台管理员已统一配置模型，当前不支持用户自行配置模型。"
            : aipddOff
              ? "Agent 与内容创作共用的模型配置。当前平台未启用 AIPDD，可接入本地、自定义 OpenAI 兼容网关或火山 AI MediaKit。"
              : "Agent 与内容创作共用的模型配置。AIPDD 渠道仅在已绑定 Key 且平台允许时显示；也可以接入其他 OpenAI 兼容网关与火山 AI MediaKit。"
        }
        extra={
          <Button
            icon={<ReloadOutlined aria-hidden />}
            onClick={() => {
              setModels({});
              void reload();
            }}
          >
            {t("刷新")}
          </Button>
        }
      />

      {modelConfigOff ? (
        <Notice variant="info">
          平台管理员已关闭用户自行配置模型，当前统一使用平台默认模型。
          使用功能时如积分不足，系统会提醒您
          <Link href="/points">充值积分</Link>。
        </Notice>
      ) : null}
      {!modelConfigOff && error ? (
        <Notice variant="error">{`${t("模型设置加载失败")}: ${error}`}</Notice>
      ) : null}
      {!modelConfigOff && loading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : null}

      {!modelConfigOff && !loading && settings ? (
        <>
          {!aipddOff && !aipdd?.configured ? (
            <Notice variant="info">
              {t("当前登录账号还没有 API Key，AIPDD 渠道暂时不可用。")}
              <Link href="/developer/keys">
                {" "}
                {t("去「API Key 管理」生成一把 sk- Key")}
              </Link>
              {t("，回来刷新即可。")}
            </Notice>
          ) : null}

          <Panel
            title="渠道"
            titleExtra={
              <span className="text-12 muted">
                {t("AIPDD 使用当前账号的 API Key（在「API Key 管理」维护）；其余渠道的 Key 加密保存在本系统")}
              </span>
            }
            extra={
              canAddChannel ? (
                <Button
                  icon={<PlusOutlined aria-hidden />}
                  onClick={() => openChannelModal(null)}
                >
                  {t("新增渠道")}
                </Button>
              ) : null
            }
          >
            <div style={{ display: "grid", gap: 14 }}>
              {settings.policy.allowCustom ? null : (
                <Notice variant="info">
                  {t("平台已关闭新增自定义 OpenAI 兼容渠道，已有渠道仍可使用。你可以继续使用 AIPDD（")}
                  <Link href="/developer/keys">{t("管理 API Key")}</Link>
                  {t("）或 LocalAPI；需要接入新的自建网关，请联系平台管理员开启。")}
                </Notice>
              )}
              {!aipddOff && !aipddSupported ? (
                <Notice variant="warn">
                  {t("平台管理员已关闭 AIPDD 算力渠道，模型设置里暂时选不到 AIPDD；「API Key 管理」里的 AIPDD Key 仍可用于其它功能（如业务服务）。")}
                </Notice>
              ) : null}
              {aipddSupported ? (
                <div
                  style={{
                    border: "1px solid var(--line, #f0f0f0)",
                    borderRadius: 10,
                    padding: "12px 14px",
                  }}
                >
                  <Space size={8} wrap>
                    <Tag color="processing">AIPDD</Tag>
                    <span className="muted text-12">{aipdd?.baseUrl}</span>
                    <span className="text-12">
                      {aipdd?.configured
                        ? `API Key ${aipdd.keyMasked}`
                        : t("当前账号未生成 API Key")}
                    </span>
                  </Space>
                  <div className="text-12 muted" style={{ marginTop: 6 }}>
                    {t("AIPDD 渠道：模型都从这里拉取，使用当前登录账号在「API Key 管理」里的同源 API Key。")}
                    {aipdd?.configured ? null : (
                      <>
                        {" "}
                        <Link href="/developer/keys">{t("去生成一把 sk- Key")}</Link>
                        {t("，回来刷新即可；不需要为渠道单独配置。")}
                      </>
                    )}
                  </div>
                </div>
              ) : null}

              {localapiSupported ? (
                <div
                  style={{
                    border: "1px solid var(--line, #f0f0f0)",
                    borderRadius: 10,
                    padding: "12px 14px",
                  }}
                >
                  <Space size={8} wrap>
                    <Tag color="geekblue">LocalAPI</Tag>
                    <span className="muted text-12">{t("本站模型广场 · 免 Key")}</span>
                    <Tag color="green">{t("可直接选择")}</Tag>
                  </Space>
                  <div className="text-12 muted" style={{ marginTop: 6 }}>
                    {t("使用本站「模型广场」统一上架的模型，不需要你生成任何 API Key；每次调用按目录价扣积分，余额不足会被拒绝。")}
                  </div>
                </div>
              ) : null}

              {customChannels.map((channel) => (
                <div
                  key={channel.id}
                  style={{
                    border: "1px solid var(--line, #f0f0f0)",
                    borderRadius: 10,
                    padding: "12px 14px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 12,
                      flexWrap: "wrap",
                    }}
                  >
                    <Space size={8} wrap>
                      <Tag>
                        {t(CONTENT_CHANNEL_PROVIDER_LABELS[channel.provider])}
                      </Tag>
                      {channel.provider === "custom" &&
                      presetTypeOf(channel.preset) ? (
                        <Tag color="blue">{t(presetTypeOf(channel.preset))}</Tag>
                      ) : null}
                      <span>{channel.name}</span>
                      <span className="muted text-12">{channel.baseUrl}</span>
                      <span className="text-12">
                        {channel.keyMasked
                          ? `Key ${channel.keyMasked}`
                          : t("未保存 Key")}
                      </span>
                      {channel.verified ? (
                        <Tag color="green">{t("已校验")}</Tag>
                      ) : (
                        <Tag color="orange">{t("未校验")}</Tag>
                      )}
                      {channel.provider === "volcengine" ? (
                        <span className="text-12">
                          {channel.asrKeyMasked
                            ? `ASR Key ${channel.asrKeyMasked}`
                            : t("ASR Key 未配置")}
                        </span>
                      ) : null}
                    </Space>
                    <Space size={4}>
                      <Button
                        icon={<ApiOutlined aria-hidden />}
                        onClick={async () => {
                          try {
                            const checked = await contentApi.testChannel({
                              body: {
                                id: channel.id,
                                provider: channel.provider,
                              },
                            });
                            if (!checked)
                              throw new Error(t("连通测试没有返回结果"));
                            if (checked.ok) message.success(checked.message);
                            else message.warning(checked.message);
                            await reload();
                          } catch (caught) {
                            message.error(
                              (caught as Error).message || t("连通测试失败"),
                            );
                          }
                        }}
                      >
                        {t("测试连通")}
                      </Button>
                      <Button onClick={() => openChannelModal(channel)}>
                        {t("编辑")}
                      </Button>
                      <Popconfirm
                        title={t("删除该渠道？")}
                        description={t("用到它的默认模型会被清空，需要重新选择")}
                        okText={t("删除")}
                        cancelText={t("取消")}
                        onConfirm={() => void removeChannel(channel)}
                      >
                        <Button danger icon={<DeleteOutlined aria-hidden />}>
                          {t("删除")}
                        </Button>
                      </Popconfirm>
                    </Space>
                  </div>
                  {channel.provider === "mediakit" ? (
                    <div className="text-12 muted" style={{ marginTop: 6 }}>
                      {t(MEDIAKIT_HINT)}
                    </div>
                  ) : null}
                </div>
              ))}

              {!customChannels.length ? (
                <div className="text-12 muted">
                  {t("还没有自定义渠道。只有 AIPDD 一个渠道也能正常使用。")}
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel
            title="默认模型"
            titleExtra={
              <span className="text-12 muted">
                {t("缺哪一类，对应功能提交时会直接提示，不会替你猜一个模型")}
              </span>
            }
            extra={
              <Button
                icon={<ApiOutlined aria-hidden />}
                onClick={() => {
                  const used = new Set(
                    Object.values(draft).map((slot) => slot.channelId),
                  );
                  for (const channelId of used)
                    void loadModels(channelId, true);
                }}
              >
                {t("刷新模型列表")}
              </Button>
            }
          >
            <div style={{ display: "grid", gap: 14 }}>
              {SLOT_TYPES.map((mediaType) => {
                const slot = draft[mediaType] || { channelId: 0, model: "" };
                const list = models[slot.channelId] || [];
                const candidates = filterModels(mediaType, list);
                const channelError = modelErrors[slot.channelId];
                return (
                  <div
                    key={mediaType}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "120px 220px 1fr",
                      gap: 12,
                      alignItems: "center",
                    }}
                  >
                    <span>{t(CONTENT_MEDIA_TYPE_LABELS[mediaType])}</span>
                    <Select
                      value={slot.channelId}
                      options={channelOptions}
                      onChange={(channelId) => {
                        setDraft((prev) => ({
                          ...prev,
                          [mediaType]: { channelId, model: "" },
                        }));
                        void loadModels(channelId);
                      }}
                    />
                    {slot.channelId === 0 || slot.channelId === -1 ? (
                      <Select
                        value={slot.model || undefined}
                        placeholder={
                          loadingModels[slot.channelId]
                            ? t("正在读取模型列表…")
                            : channelError ||
                              (slot.channelId === -1
                                ? t("选择模型广场模型")
                                : t("选择默认模型"))
                        }
                        loading={Boolean(loadingModels[slot.channelId])}
                        showSearch
                        allowClear
                        options={candidates.map((model) => ({
                          value: model.id,
                          label: model.vision
                            ? `${model.id}${t("（视觉）")}`
                            : model.id,
                        }))}
                        notFoundContent={
                          channelError ? (
                            channelError
                          ) : loadingModels[slot.channelId] ? (
                            t("读取中…")
                          ) : slot.channelId === -1 ? (
                            <span>
                              {t("本站模型广场还没有这一类型的已上架模型。")}
                              <Link href="/model-plaza">{t("去模型广场")}</Link>
                            </span>
                          ) : (
                            t("该渠道没有这一类型的模型")
                          )
                        }
                        onChange={(model) =>
                          setDraft((prev) => ({
                            ...prev,
                            [mediaType]: {
                              channelId: slot.channelId,
                              model: model || "",
                            },
                          }))
                        }
                      />
                    ) : (
                      // 自定义渠道 / 火山引擎未必提供 /models：允许直接手填模型名，下拉只是候选
                      <AutoComplete
                        value={slot.model || undefined}
                        placeholder={
                          channelError
                            ? t("该渠道读不到模型列表，直接填模型名")
                            : t("选择或直接填写模型名")
                        }
                        options={candidates.map((model) => ({
                          value: model.id,
                          label: model.vision
                            ? `${model.id}${t("（视觉）")}`
                            : model.id,
                        }))}
                        allowClear
                        onChange={(model) =>
                          setDraft((prev) => ({
                            ...prev,
                            [mediaType]: {
                              channelId: slot.channelId,
                              model: model || "",
                            },
                          }))
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </Panel>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 10,
            }}
          >
            <span className="text-12 muted">
              {dirty ? t("有未保存的改动") : t("改完点这里「保存设置」才生效")}
            </span>
            <Button
              type="primary"
              icon={<SaveOutlined aria-hidden />}
              disabled={!dirty}
              loading={saving}
              onClick={() => void save()}
            >
              {t("保存设置")}
            </Button>
          </div>
        </>
      ) : null}

      <Modal
        open={modalOpen}
        title={editing ? t("编辑渠道") : t("新增渠道")}
        okText={t("保存")}
        cancelText={t("取消")}
        confirmLoading={savingChannel}
        onOk={() => void saveChannel()}
        onCancel={() => setModalOpen(false)}
        footer={[
          <Button
            key="test"
            loading={testing}
            onClick={() => void testChannel()}
          >
            {t("测试连通")}
          </Button>,
          <Button key="cancel" onClick={() => setModalOpen(false)}>
            {t("取消")}
          </Button>,
          <Button
            key="ok"
            type="primary"
            loading={savingChannel}
            onClick={() => void saveChannel()}
          >
            {t("保存")}
          </Button>,
        ]}
      >
        <div style={{ display: "grid", gap: 14 }}>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>
              {t("渠道类型")}
            </div>
            <Select
              style={{ width: "100%" }}
              value={form.provider}
              disabled={Boolean(editing)}
              options={providerOptions}
              onChange={(provider) => pickProvider(provider)}
            />
          </div>
          {form.provider === "custom" ? (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 6 }}>
                {t("渠道预设")}
              </div>
              <Select
                style={{ width: "100%" }}
                value={form.preset}
                options={CONTENT_CHANNEL_PRESETS.map((value) => ({
                  value,
                  label: t(CONTENT_CHANNEL_PRESET_LABELS[value]),
                }))}
                onChange={(value: ContentChannelPreset) => pickPreset(value)}
              />
              <div className="text-12 muted" style={{ marginTop: 6 }}>
                {form.preset === "anthropic"
                  ? t("Claude 走 Anthropic 原生协议（/messages + x-api-key），可选「文本」「视觉理解」两类默认模型")
                  : t("预设只决定默认地址与接口协议；换成自定义可接 NewAPI 等任意 OpenAI 兼容网关")}
                <div style={{ marginTop: 4 }}>
                  {t("平台配置的兜底模型类型：")}
                  {t(presetTypeOf(form.preset)) || t("未配置")}
                  {t("（仅在上游 /models 没有声明类型时使用）")}
                </div>
              </div>
            </div>
          ) : null}
          {form.provider === "aipdd" ? null : (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 6 }}>
                {t("渠道名称")}
              </div>
              <Input
                value={form.name}
                placeholder={
                  form.provider === "mediakit"
                    ? t("火山 AI MediaKit")
                    : form.provider === "volcengine"
                      ? t("火山引擎")
                      : t("例如：公司网关")
                }
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, name: event.target.value }))
                }
              />
            </div>
          )}
          {form.provider === "aipdd" ? null : (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 6 }}>
                {t("渠道地址")}
              </div>
              <Input
                value={form.baseUrl}
                placeholder={
                  form.provider === "mediakit"
                    ? "https://mediakit.cn-beijing.volces.com/api/v1"
                    : form.provider === "volcengine"
                      ? "https://ark.cn-beijing.volces.com/api/v3"
                      : "https://api.example.com/v1"
                }
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, baseUrl: event.target.value }))
                }
              />
            </div>
          )}
          {form.provider === "volcengine" ? (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 6 }}>
                {t("豆包语音识别 Key（可选，与方舟 Key 不通用）")}
              </div>
              <Input.Password
                value={form.asrApiKey}
                placeholder={
                  editing?.asrKeyMasked
                    ? t("已保存 {key}；留空＝不修改").replace("{key}", editing.asrKeyMasked)
                    : t("豆包语音控制台「API Key 管理」里的 Key；不填则语音识别不可用")
                }
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    asrApiKey: event.target.value,
                  }))
                }
              />
            </div>
          ) : null}
          {form.provider === "aipdd" ? null : (
            <div>
              <div className="text-12 muted" style={{ marginBottom: 6 }}>
                API Key
              </div>
              <Input.Password
                value={form.apiKey}
                placeholder={
                  editing?.keyMasked
                    ? t("留空＝不修改已保存的 Key")
                    : t("填写渠道密钥")
                }
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, apiKey: event.target.value }))
                }
              />
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
