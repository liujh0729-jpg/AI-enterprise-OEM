"use client";

import {
  DeleteOutlined,
  EditOutlined,
  FileOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  LinkOutlined,
  PictureOutlined,
  PlusOutlined,
  SoundOutlined,
  TeamOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import {
  App,
  Button,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Switch,
  Tag,
} from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ContentAssetFolder,
  ContentAssetFolderDetail,
  ContentAssetFolderTargets,
  ContentDigitalAsset,
  ContentSharedFolder,
  ContentShareTarget,
} from "@enterprise/contracts";
import { contentApi } from "@/api/content";
import { Notice, Panel } from "@/components/ui/panel";
import { RawImg } from "@/components/ui/raw-img";

const TYPE_LABEL: Record<string, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  file: "文件",
};
const ORG_TYPE_LABEL: Record<string, string> = {
  ENTERPRISE: "企业",
  PROVIDER: "服务商",
};

function errText(error: unknown) {
  return (error as Error)?.message || "操作失败";
}

function formatSize(mb: number) {
  if (!mb) return "—";
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(mb * 1024)} KB`;
}

function typeIcon(type: string) {
  if (type === "image") return <PictureOutlined aria-hidden />;
  if (type === "video") return <VideoCameraOutlined aria-hidden />;
  if (type === "audio") return <SoundOutlined aria-hidden />;
  return <FileOutlined aria-hidden />;
}

/** 文件公开链接：保存公开开关后后端生成不可猜测的标识。 */
function publicFolderUrl(slug: string) {
  if (!slug) return "";
  const origin =
    typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/share/folder/${slug}`;
}

/** 文件夹分享设置：公开链接 / 组织内指定成员 / 关联组织全员，三种范围可叠加。 */
export function FolderShareModal({
  folder,
  onClose,
  onSaved,
}: {
  folder: ContentAssetFolder | null;
  onClose: () => void;
  onSaved: (folder: ContentAssetFolder) => void;
}) {
  const { message } = App.useApp();
  const [targets, setTargets] = useState<ContentAssetFolderTargets | null>(null);
  const [detail, setDetail] = useState<ContentAssetFolderDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [publicEnabled, setPublicEnabled] = useState(false);
  const [userIds, setUserIds] = useState<string[]>([]);
  const [orgKeys, setOrgKeys] = useState<string[]>([]);

  useEffect(() => {
    if (!folder) return;
    setLoading(true);
    setError("");
    setDetail(null);
    setTargets(null);
    Promise.all([
      contentApi.assetFolderTargets(),
      contentApi.assetFolderDetail({ params: { id: String(folder.id) } }),
    ])
      .then(([targetData, detailData]) => {
        setTargets(targetData);
        setDetail(detailData);
        setPublicEnabled(detailData?.folder.publicEnabled || false);
        setUserIds((detailData?.grants.users || []).map((item) => item.userId));
        setOrgKeys(
          (detailData?.grants.orgs || []).map(
            (item) => `${item.orgType}:${item.orgUserId}`,
          ),
        );
      })
      .catch((caught: unknown) => setError(errText(caught)))
      .finally(() => setLoading(false));
  }, [folder]);

  const users: ContentShareTarget[] = targets?.users || [];
  const orgs = targets?.orgs || [];
  const slug = detail?.folder.publicSlug || folder?.publicSlug || "";

  const save = async () => {
    if (!folder) return;
    setSaving(true);
    try {
      const updated = await contentApi.saveAssetFolderGrants({
        params: { id: String(folder.id) },
        body: {
          publicEnabled,
          userIds,
          orgs: orgKeys.map((key) => {
            const [orgType, orgUserId] = key.split(":");
            return {
              orgType: orgType as "ENTERPRISE" | "PROVIDER",
              orgUserId,
            };
          }),
        },
      });
      if (updated) onSaved(updated);
      setDetail((prev) =>
        prev && updated ? { ...prev, folder: updated } : prev,
      );
      if (publicEnabled) {
        message.success("分享设置已保存，复制公开链接发给对方即可");
      } else {
        message.success("分享设置已保存");
        onClose();
      }
    } catch (caught) {
      message.error(errText(caught));
    } finally {
      setSaving(false);
    }
  };

  const copyLink = async () => {
    const url = publicFolderUrl(slug);
    if (!url) {
      message.info("保存并打开公开后才会生成链接");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      message.success("公开链接已复制");
    } catch {
      message.warning("浏览器不允许复制，请手动选中链接复制");
    }
  };

  return (
    <Modal
      open={Boolean(folder)}
      title={`分享文件夹 · ${folder?.name || ""}`}
      width={640}
      okText="保存分享设置"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void save()}
      onCancel={onClose}
      destroyOnHidden
    >
      {error ? <Notice variant="error">{error}</Notice> : null}
      {loading ? <Skeleton active paragraph={{ rows: 5 }} /> : null}
      {!loading && targets ? (
        <div style={{ display: "grid", gap: 16 }}>
          <div
            style={{
              border: "1px solid var(--line, #f0f0f0)",
              borderRadius: 10,
              padding: 12,
              display: "grid",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <LinkOutlined aria-hidden />
              <strong>公开给互联网所有人</strong>
              <Switch
                checked={publicEnabled}
                onChange={setPublicEnabled}
                style={{ marginLeft: "auto" }}
              />
            </div>
            <div className="text-12 muted">
              打开后任何人（含未登录访客）都能通过链接查看文件夹里的资产；关闭后链接立即失效。
            </div>
            {publicEnabled ? (
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Input
                  readOnly
                  value={slug ? publicFolderUrl(slug) : "保存后生成公开链接"}
                />
                <Button onClick={() => void copyLink()} disabled={!slug}>
                  复制链接
                </Button>
              </div>
            ) : null}
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <TeamOutlined aria-hidden />
              <strong>指定成员</strong>
              <span className="text-12 muted" style={{ marginLeft: "auto" }}>
                {targets.orgName ? `${targets.orgName} · ` : ""}
                已选 {userIds.length} 人
              </span>
            </div>
            <Select
              mode="multiple"
              style={{ width: "100%" }}
              value={userIds}
              onChange={(values: string[]) => setUserIds(values)}
              optionFilterProp="label"
              placeholder="从你所在组织的成员里选择"
              options={users.map((item) => ({
                value: item.userId,
                label: `${item.name}${item.department ? `（${item.department}）` : ""}${item.phone ? ` · ${item.phone}` : ""}`,
              }))}
            />
            {!users.length ? (
              <span className="text-12 muted">
                当前账号不在已认证企业或服务商组织中，或组织内还没有其他在职成员。
              </span>
            ) : (
              <span className="text-12 muted">
                只给选中的这几位成员查看，文件仍归你所有。
              </span>
            )}
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <FolderOpenOutlined aria-hidden />
              <strong>指定组织全员</strong>
              <span className="text-12 muted" style={{ marginLeft: "auto" }}>
                已选 {orgKeys.length} 个组织
              </span>
            </div>
            <Select
              mode="multiple"
              style={{ width: "100%" }}
              value={orgKeys}
              onChange={(values: string[]) => setOrgKeys(values)}
              optionFilterProp="label"
              placeholder="选择你所在或有关联签约的企业、服务商"
              options={orgs.map((item) => ({
                value: `${item.orgType}:${item.orgUserId}`,
                label: `${ORG_TYPE_LABEL[item.orgType] || item.orgType} · ${item.name}`,
              }))}
            />
            <span className="text-12 muted">
              {orgs.length
                ? "选中的组织里，全体在职成员都能查看；后续新入职成员同样可见。"
                : "当前账号没有可整组织分享的企业或服务商（需已认证企业/服务商，或有生效签约关系）。"}
            </span>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/** 批量把本账号资产加入某个文件夹：只列台账里已有的资产。 */
function AddFolderAssetsModal({
  folderId,
  existingIds,
  onClose,
  onAdded,
}: {
  folderId: number | null;
  existingIds: number[];
  onClose: () => void;
  onAdded: () => void;
}) {
  const { message } = App.useApp();
  const [keyword, setKeyword] = useState("");
  const [appliedKeyword, setAppliedKeyword] = useState("");
  const [list, setList] = useState<ContentDigitalAsset[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!folderId) return;
    setLoading(true);
    contentApi
      .digitalAssets({
        query: {
          page: 1,
          pageSize: 100,
          keyword: appliedKeyword || undefined,
        },
      })
      .then((result) => setList(result?.list || []))
      .catch((caught: unknown) => message.error(errText(caught)))
      .finally(() => setLoading(false));
  }, [folderId, appliedKeyword, message]);

  const existing = useMemo(() => new Set(existingIds), [existingIds]);
  const options = list
    .filter((item) => !existing.has(item.id))
    .map((item) => ({
      value: String(item.id),
      label: `${item.name || "未命名"} · ${TYPE_LABEL[item.type] || item.type}`,
    }));

  const add = async () => {
    if (!folderId || !picked.length) {
      message.warning("请选择要加入的资产");
      return;
    }
    setSaving(true);
    try {
      const result = await contentApi.addAssetFolderItems({
        params: { id: String(folderId) },
        body: { assetIds: picked },
      });
      message.success(`已加入 ${result?.added ?? picked.length} 个资产`);
      setPicked([]);
      onAdded();
      onClose();
    } catch (caught) {
      message.error(errText(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(folderId)}
      title="添加资产到文件夹"
      okText="加入"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void add()}
      onCancel={onClose}
      destroyOnHidden
    >
      <div style={{ display: "grid", gap: 12 }}>
        <Input.Search
          allowClear
          placeholder="按名称搜索本账号资产"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onSearch={(value) => setAppliedKeyword(value.trim())}
        />
        {loading ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
        {!loading && !options.length ? (
          <Empty description="没有可加入的资产；可在「数字资产」页签上传或生成后回来" />
        ) : null}
        {options.length ? (
          <Select
            mode="multiple"
            style={{ width: "100%" }}
            value={picked}
            onChange={(values: string[]) => setPicked(values)}
            optionFilterProp="label"
            placeholder="可多选资产"
            options={options}
          />
        ) : null}
      </div>
    </Modal>
  );
}

/** 文件夹内容：主人可增删资产，被共享者只读查看并打开文件。 */
export function FolderItemsModal({
  folderId,
  onClose,
}: {
  folderId: number | null;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [detail, setDetail] = useState<ContentAssetFolderDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [addOpen, setAddOpen] = useState(false);

  const load = useCallback(() => {
    if (!folderId) return;
    setLoading(true);
    contentApi
      .assetFolderDetail({ params: { id: String(folderId) } })
      .then((data) => {
        setDetail(data);
        setError("");
      })
      .catch((caught: unknown) => setError(errText(caught)))
      .finally(() => setLoading(false));
  }, [folderId]);

  useEffect(() => {
    load();
  }, [load]);

  const remove = async (assetId: number) => {
    if (!folderId) return;
    try {
      await contentApi.removeAssetFolderItem({
        params: { id: String(folderId), assetId: String(assetId) },
      });
      message.success("已从文件夹移除");
      load();
    } catch (caught) {
      message.error(errText(caught));
    }
  };

  return (
    <>
      <Modal
        open={Boolean(folderId)}
        title={`文件夹 · ${detail?.folder.name || ""}`}
        footer={null}
        width={720}
        onCancel={onClose}
        destroyOnHidden
      >
        {error ? <Notice variant="error">{error}</Notice> : null}
        {loading ? <Skeleton active paragraph={{ rows: 5 }} /> : null}
        {!loading && detail ? (
          <div style={{ display: "grid", gap: 12 }}>
            {detail.folder.description ? (
              <div className="text-12 muted">{detail.folder.description}</div>
            ) : null}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <Tag>{`资产 ${detail.folder.itemCount}`}</Tag>
              {detail.folder.publicEnabled ? <Tag color="green">公开</Tag> : null}
              {detail.folder.userShareCount ? (
                <Tag color="blue">{`指定 ${detail.folder.userShareCount} 人`}</Tag>
              ) : null}
              {detail.folder.orgShareCount ? (
                <Tag color="purple">{`组织 ${detail.folder.orgShareCount} 个`}</Tag>
              ) : null}
              {!detail.folder.publicEnabled &&
              !detail.folder.userShareCount &&
              !detail.folder.orgShareCount ? (
                <Tag>仅自己可见</Tag>
              ) : null}
              {detail.canEdit ? (
                <Button
                  type="primary"
                  size="small"
                  icon={<PlusOutlined aria-hidden />}
                  style={{ marginLeft: "auto" }}
                  onClick={() => setAddOpen(true)}
                >
                  添加资产
                </Button>
              ) : (
                <span className="text-12 muted" style={{ marginLeft: "auto" }}>
                  别人共享给你的文件夹，只读查看
                </span>
              )}
            </div>
            {!detail.items.length ? (
              <Empty description="文件夹里还没有资产" />
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {detail.items.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      border: "1px solid var(--line, #f0f0f0)",
                      borderRadius: 10,
                      padding: 8,
                    }}
                  >
                    <div
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 8,
                        background: "#fafafa",
                        display: "grid",
                        placeItems: "center",
                        overflow: "hidden",
                        flex: "none",
                      }}
                    >
                      {item.type === "image" ? (
                        <RawImg
                          src={item.previewUrl || item.url}
                          alt={item.name || "资产"}
                          style={{
                            display: "block",
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                          }}
                        />
                      ) : (
                        typeIcon(item.type)
                      )}
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {item.name || "未命名"}
                      </div>
                      <div className="text-12 muted">
                        {TYPE_LABEL[item.type] || item.type} · {formatSize(item.fileSize)}
                      </div>
                    </div>
                    <Button
                      size="small"
                      onClick={() =>
                        window.open(item.url, "_blank", "noopener,noreferrer")
                      }
                    >
                      打开
                    </Button>
                    {detail.canEdit ? (
                      <Popconfirm
                        title="从文件夹移除这个资产？"
                        description="只移除分组关系，资产仍保留在数字资产里。"
                        okText="移除"
                        cancelText="取消"
                        onConfirm={() => void remove(item.id)}
                      >
                        <Button size="small" danger icon={<DeleteOutlined aria-hidden />}>
                          移除
                        </Button>
                      </Popconfirm>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Modal>
      <AddFolderAssetsModal
        folderId={addOpen ? folderId : null}
        existingIds={detail?.items.map((item) => item.id) || []}
        onClose={() => setAddOpen(false)}
        onAdded={load}
      />
    </>
  );
}

/** 资产卡片上的「文件夹」入口：一次勾选多个文件夹，表达同一资产可多处归类。 */
export function AssetFolderPicker({
  asset,
  onClose,
}: {
  asset: ContentDigitalAsset | null;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [folders, setFolders] = useState<ContentAssetFolder[]>([]);
  const [checked, setChecked] = useState<number[]>([]);
  const [initial, setInitial] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!asset) return;
    setLoading(true);
    setError("");
    contentApi
      .assetFolders({ query: { assetId: String(asset.id) } })
      .then((list) => {
        const rows = list || [];
        setFolders(rows);
        const current = rows.filter((item) => item.contains).map((item) => item.id);
        setInitial(current);
        setChecked(current);
      })
      .catch((caught: unknown) => setError(errText(caught)))
      .finally(() => setLoading(false));
  }, [asset]);

  const toggle = (id: number) => {
    setChecked((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const save = async () => {
    if (!asset) return;
    setSaving(true);
    try {
      const assetId = String(asset.id);
      const added = checked.filter((id) => !initial.includes(id));
      const removed = initial.filter((id) => !checked.includes(id));
      await Promise.all([
        ...added.map((id) =>
          contentApi.addAssetFolderItems({
            params: { id: String(id) },
            body: { assetIds: [assetId] },
          }),
        ),
        ...removed.map((id) =>
          contentApi.removeAssetFolderItem({
            params: { id: String(id), assetId },
          }),
        ),
      ]);
      message.success("文件夹归类已更新");
      onClose();
    } catch (caught) {
      message.error(errText(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(asset)}
      title={`归档到文件夹 · ${asset?.name || "资产"}`}
      okText="保存归类"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void save()}
      onCancel={onClose}
      destroyOnHidden
    >
      {error ? <Notice variant="error">{error}</Notice> : null}
      {loading ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
      {!loading && !folders.length ? (
        <Empty description="还没有文件夹，请先在「文件夹」页签新建" />
      ) : null}
      {folders.length ? (
        <div style={{ display: "grid", gap: 8 }}>
          <div className="text-12 muted">
            可同时勾选多个文件夹；取消勾选即从该文件夹移出，资产本身不受影响。
          </div>
          {folders.map((folder) => {
            const active = checked.includes(folder.id);
            return (
              <label
                key={folder.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  border: `1px solid ${active ? "#1677ff" : "var(--line, #f0f0f0)"}`,
                  borderRadius: 10,
                  padding: "8px 12px",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={active}
                  onChange={() => toggle(folder.id)}
                />
                <span>{folder.name}</span>
                <span className="text-12 muted" style={{ marginLeft: "auto" }}>
                  {`${folder.itemCount} 个资产`}
                  {folder.publicEnabled ? " · 公开" : ""}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
    </Modal>
  );
}

/** 文件夹页签：本账号的虚拟文件夹（分组、分享、增删资产）。 */
export function AssetFoldersPanel() {
  const { message } = App.useApp();
  const [folders, setFolders] = useState<ContentAssetFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<ContentAssetFolder | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [sharing, setSharing] = useState<ContentAssetFolder | null>(null);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const [form, setForm] = useState({ name: "", description: "" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    contentApi
      .assetFolders()
      .then((list) => {
        setFolders(list || []);
        setError("");
      })
      .catch((caught: unknown) => setError(errText(caught)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm({ name: "", description: "" });
    setFormOpen(true);
  };

  const openEdit = (folder: ContentAssetFolder) => {
    setEditing(folder);
    setForm({ name: folder.name, description: folder.description });
    setFormOpen(true);
  };

  const closeForm = () => {
    setEditing(null);
    setForm({ name: "", description: "" });
    setFormOpen(false);
  };

  const saveForm = async () => {
    const name = form.name.trim();
    if (!name) {
      message.warning("请填写文件夹名称");
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const updated = await contentApi.updateAssetFolder({
          params: { id: String(editing.id) },
          body: { name, description: form.description.trim() },
        });
        if (updated) {
          setFolders((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item)),
          );
        }
        message.success("文件夹已更新");
      } else {
        const created = await contentApi.createAssetFolder({
          body: { name, description: form.description.trim() },
        });
        if (created) setFolders((prev) => [created, ...prev]);
        message.success("文件夹已创建");
      }
      closeForm();
    } catch (caught) {
      message.error(errText(caught));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (folder: ContentAssetFolder) => {
    try {
      await contentApi.deleteAssetFolder({ params: { id: String(folder.id) } });
      setFolders((prev) => prev.filter((item) => item.id !== folder.id));
      message.success("文件夹已删除，资产不受影响");
    } catch (caught) {
      message.error(errText(caught));
    }
  };

  return (
    <>
      {error ? <Notice variant="error">{`文件夹读取失败：${error}`}</Notice> : null}
      <Panel
        title="虚拟文件夹"
        titleExtra={
          <span className="text-12 muted">
            只做分组与分享；不复制文件，一个资产可以同时放进多个文件夹
          </span>
        }
        extra={
          <Button
            type="primary"
            icon={<FolderAddOutlined aria-hidden />}
            onClick={openCreate}
          >
            新建文件夹
          </Button>
        }
      >
        {loading ? <Skeleton active paragraph={{ rows: 4 }} /> : null}
        {!loading && !folders.length ? (
          <Empty description="还没有文件夹；新建后把资产归进来，再设置公开或组织分享" />
        ) : null}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: 14,
          }}
        >
          {folders.map((folder) => (
            <div
              key={folder.id}
              style={{
                border: "1px solid var(--line, #f0f0f0)",
                borderRadius: 12,
                padding: 12,
                display: "grid",
                gap: 10,
                alignContent: "start",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <FolderOpenOutlined aria-hidden />
                <strong
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {folder.name}
                </strong>
                <Tag style={{ marginInlineStart: "auto" }}>{`${folder.itemCount} 个资产`}</Tag>
              </div>
              {folder.description ? (
                <div className="text-12 muted">{folder.description}</div>
              ) : null}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {folder.publicEnabled ? <Tag color="green">公开</Tag> : null}
                {folder.userShareCount ? (
                  <Tag color="blue">{`指定 ${folder.userShareCount} 人`}</Tag>
                ) : null}
                {folder.orgShareCount ? (
                  <Tag color="purple">{`组织 ${folder.orgShareCount} 个`}</Tag>
                ) : null}
                {!folder.publicEnabled &&
                !folder.userShareCount &&
                !folder.orgShareCount ? (
                  <Tag>仅自己可见</Tag>
                ) : null}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <Button size="small" onClick={() => setViewingId(folder.id)}>
                  查看资产
                </Button>
                <Button
                  size="small"
                  icon={<LinkOutlined aria-hidden />}
                  onClick={() => setSharing(folder)}
                >
                  分享设置
                </Button>
                <Button
                  size="small"
                  icon={<EditOutlined aria-hidden />}
                  onClick={() => openEdit(folder)}
                >
                  重命名
                </Button>
                <Popconfirm
                  title="删除这个文件夹？"
                  description="文件夹与分享关系会删除，里面的资产仍保留在数字资产里。"
                  okText="删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void remove(folder)}
                >
                  <Button size="small" danger icon={<DeleteOutlined aria-hidden />}>
                    删除
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Modal
        open={formOpen}
        title={editing ? "编辑文件夹" : "新建文件夹"}
        okText={editing ? "保存" : "创建"}
        cancelText="取消"
        confirmLoading={saving}
        onOk={() => void saveForm()}
        onCancel={closeForm}
      >
        <div style={{ display: "grid", gap: 12 }}>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>
              文件夹名称
            </div>
            <Input
              value={form.name}
              maxLength={80}
              placeholder="例如：2026 春季新品素材"
              onChange={(event) =>
                setForm((prev) => ({ ...prev, name: event.target.value }))
              }
            />
          </div>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 6 }}>
              说明（可选）
            </div>
            <Input.TextArea
              value={form.description}
              maxLength={300}
              rows={3}
              placeholder="这个文件夹用来做什么、给谁看"
              onChange={(event) =>
                setForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
          </div>
        </div>
      </Modal>

      <FolderItemsModal folderId={viewingId} onClose={() => setViewingId(null)} />
      <FolderShareModal
        folder={sharing}
        onClose={() => setSharing(null)}
        onSaved={(updated) =>
          setFolders((prev) =>
            prev.map((item) => (item.id === updated.id ? updated : item)),
          )
        }
      />
    </>
  );
}

/** 共享资料页签里的「收到的文件夹」：来自指定成员或所在组织全员。 */
export function SharedFoldersPanel() {
  const [list, setList] = useState<ContentSharedFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [viewingId, setViewingId] = useState<number | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    contentApi
      .sharedAssetFolders()
      .then((rows) => {
        setList(rows || []);
        setError("");
      })
      .catch((caught: unknown) => setError(errText(caught)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      {error ? <Notice variant="error">{`共享文件夹读取失败：${error}`}</Notice> : null}
      <Panel
        title="共享文件夹"
        titleExtra={
          <span className="text-12 muted">
            别人共享给你的文件夹；文件仍归分享者所有
          </span>
        }
      >
        {loading ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
        {!loading && !list.length ? (
          <Empty description="还没有收到别人共享的文件夹" />
        ) : null}
        <div style={{ display: "grid", gap: 8 }}>
          {list.map((folder) => (
            <div
              key={folder.id}
              style={{
                border: "1px solid var(--line, #f0f0f0)",
                borderRadius: 10,
                padding: "10px 12px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <FolderOpenOutlined aria-hidden />
              <strong>{folder.name}</strong>
              <Tag>{`${folder.itemCount} 个资产`}</Tag>
              <span className="text-12 muted">
                {folder.source === "USER"
                  ? `来自：${folder.ownerName}`
                  : `来自组织：${folder.orgName || folder.ownerName}`}
              </span>
              {folder.description ? (
                <span className="text-12 muted">{folder.description}</span>
              ) : null}
              <Button
                size="small"
                style={{ marginLeft: "auto" }}
                onClick={() => setViewingId(folder.id)}
              >
                查看
              </Button>
            </div>
          ))}
        </div>
      </Panel>
      <FolderItemsModal folderId={viewingId} onClose={() => setViewingId(null)} />
    </>
  );
}
