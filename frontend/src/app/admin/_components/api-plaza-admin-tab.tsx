"use client";

import {
  AuditOutlined,
  DeleteOutlined,
  DollarOutlined,
  EditOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  App,
  Button,
  DatePicker,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Dayjs } from "dayjs";
import { useCallback, useEffect, useState } from "react";
import type {
  ApAdminInterface,
  ApCatalogSave,
  ApOperation,
  ApPlatform,
  ApPolicy,
  ApReconcileResult,
  ApSettleState,
  ApSource,
  ApUpstream,
  MpAipddView,
} from "@enterprise/contracts";
import { apiPlazaAdminApi } from "@/api/api-plaza";
import {
  EmptyState,
  Notice,
  Panel,
  PanelTabs,
  StatCard,
  StatGrid,
} from "@/components/ui/panel";
import { money, points } from "@/lib/model-plaza-pricing";
import {
  AP_LOCATOR_LABEL,
  AP_LOCATOR_OPTIONS,
  AP_OPERATION_LABEL,
  AP_OPERATION_OPTIONS,
  AP_PLATFORM_LABEL,
  AP_PLATFORM_OPTIONS,
  AP_SETTLE_OPTIONS,
  AP_SOURCE_LABEL,
  AP_SOURCE_OPTIONS,
  settleStateView,
} from "@/lib/api-plaza-format";

type Tab = "catalog" | "upstreams" | "ledger" | "policy";

/** 响应类型一律从 api 层（即契约 schema）推导，不在页面重抄结构。 */
type ApOverview = NonNullable<Awaited<ReturnType<typeof apiPlazaAdminApi.overview>>>;
type ApUsageRow = NonNullable<
  Awaited<ReturnType<typeof apiPlazaAdminApi.usageList>>
>["list"][number];

const PAGE_SIZE = 20;

const EMPTY_CATALOG: ApCatalogSave = {
  id: 0,
  templateKey: "",
  upstreamId: 0,
  provider: "AIPDD",
  platform: "xhs",
  operation: "search",
  name: "",
  summary: "",
  docUrl: "",
  tags: [],
  locator: "id_or_url",
  idField: "",
  listKey: "",
  upstreamPath: "",
  billingUnit: "call",
  priceRmb: 0,
  costAwcoin: 0,
  costRmb: 0,
  minimumRmb: 0,
  freeCallsDaily: 0,
  enabled: false,
  sort: 0,
  remark: "",
};

type BatchDraft = {
  platforms: ApPlatform[];
  operations: ApOperation[];
  priceRmb: number | null;
  costAwcoin: number | null;
  costRmb: number | null;
  freeCallsDaily: number | null;
  /** undefined＝不动 */
  enabled: boolean | undefined;
};

const EMPTY_BATCH: BatchDraft = {
  platforms: [],
  operations: [],
  priceRmb: null,
  costAwcoin: null,
  costRmb: null,
  freeCallsDaily: null,
  enabled: undefined,
};

function rowToDraft(row: ApAdminInterface): ApCatalogSave {
  return {
    id: row.id,
    templateKey: row.templateKey,
    upstreamId: row.upstreamId,
    provider: row.provider,
    platform: row.platform,
    operation: row.operation,
    name: row.name,
    summary: row.summary,
    docUrl: row.docUrl,
    tags: row.tags,
    locator: row.locator,
    idField: row.idField,
    listKey: row.listKey,
    upstreamPath: row.upstreamPath,
    billingUnit: row.billingUnit,
    priceRmb: row.price.unitRmb,
    costAwcoin: row.price.costAwcoin,
    costRmb: row.price.costRmb,
    minimumRmb: row.price.minimumRmb,
    freeCallsDaily: row.price.freeCallsDaily,
    enabled: row.enabled,
    sort: row.sort,
    remark: row.remark,
  };
}

/** 结算态待核销 / 待人工核对的台账行置顶，方便管理员当轮处理。 */
function settleRank(row: ApUsageRow) {
  if (row.settleState === "UNKNOWN") return 0;
  if (row.settleState === "PENDING") return 1;
  return 2;
}

export function ApiPlazaAdminTab() {
  const { message } = App.useApp();
  const [tab, setTab] = useState<Tab>("catalog");
  const [overview, setOverview] = useState<ApOverview | null>(null);
  const [aipdd, setAipdd] = useState<MpAipddView | null>(null);

  // —— 目录与定价 ——
  const [catalog, setCatalog] = useState<ApAdminInterface[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"ALL" | ApPlatform>("ALL");
  const [operationFilter, setOperationFilter] = useState<"ALL" | ApOperation>("ALL");
  const [enabledFilter, setEnabledFilter] = useState<"ALL" | "ON" | "OFF">("ALL");
  const [rate, setRate] = useState(0);
  const [upstreamOptions, setUpstreamOptions] = useState<
    { id: number; name: string; provider: string }[]
  >([{ id: 0, name: "AIPDD（平台 Key）", provider: "AIPDD" }]);
  const [catalogModal, setCatalogModal] = useState(false);
  const [catalogDraft, setCatalogDraft] = useState<ApCatalogSave>(EMPTY_CATALOG);
  const [catalogSaving, setCatalogSaving] = useState(false);
  const [batchModal, setBatchModal] = useState(false);
  const [batchDraft, setBatchDraft] = useState<BatchDraft>(EMPTY_BATCH);
  const [batchSaving, setBatchSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);

  // —— 上游渠道 ——
  const [upstreams, setUpstreams] = useState<ApUpstream[]>([]);
  const [upstreamLoading, setUpstreamLoading] = useState(false);

  // —— 全站台账 ——
  const [usage, setUsage] = useState<ApUsageRow[]>([]);
  const [usageTotal, setUsageTotal] = useState(0);
  const [usagePage, setUsagePage] = useState(1);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageUserId, setUsageUserId] = useState("");
  const [usagePlatform, setUsagePlatform] = useState<"ALL" | ApPlatform>("ALL");
  const [usageOperation, setUsageOperation] = useState<"ALL" | ApOperation>("ALL");
  const [usageSource, setUsageSource] = useState<"ALL" | ApSource>("ALL");
  const [usageSettle, setUsageSettle] = useState<"ALL" | ApSettleState>("ALL");
  const [usageRange, setUsageRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<ApReconcileResult | null>(null);

  // —— 策略 ——
  const [policy, setPolicy] = useState<ApPolicy | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      const data = await apiPlazaAdminApi.overview();
      if (!data) throw new Error("总览返回为空");
      setOverview(data);
      setAipdd(data.aipdd);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "总览加载失败");
    }
  }, [message]);

  const loadCatalog = useCallback(
    async (page = 1) => {
      setCatalogLoading(true);
      try {
        const data = await apiPlazaAdminApi.listCatalog({
          query: {
            page,
            pageSize: PAGE_SIZE,
            keyword,
            platform: platformFilter,
            operation: operationFilter,
            enabled: enabledFilter,
          },
        });
        if (!data) throw new Error("目录返回为空");
        setCatalog(data.list);
        setCatalogTotal(data.total);
        setCatalogPage(data.page);
        setRate(data.rate);
        setAipdd(data.aipdd);
        setUpstreamOptions([
          { id: 0, name: "AIPDD（平台 Key）", provider: "AIPDD" },
          ...data.upstreams.map((row) => ({
            id: row.id,
            name: row.name,
            provider: row.provider,
          })),
        ]);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : "目录加载失败");
      } finally {
        setCatalogLoading(false);
      }
    },
    [enabledFilter, keyword, message, operationFilter, platformFilter],
  );

  const loadUpstreams = useCallback(async () => {
    setUpstreamLoading(true);
    try {
      const data = await apiPlazaAdminApi.upstreams();
      if (!data) throw new Error("上游返回为空");
      setUpstreams(data.list);
      setAipdd(data.aipdd);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "上游渠道加载失败");
    } finally {
      setUpstreamLoading(false);
    }
  }, [message]);

  const loadUsage = useCallback(
    async (page = 1) => {
      setUsageLoading(true);
      try {
        const data = await apiPlazaAdminApi.usageList({
          query: {
            page,
            pageSize: PAGE_SIZE,
            userId: usageUserId,
            platform: usagePlatform,
            operation: usageOperation,
            source: usageSource,
            settleState: usageSettle,
            from: usageRange?.[0] ? usageRange[0].format("YYYY-MM-DD") : "",
            to: usageRange?.[1] ? usageRange[1].format("YYYY-MM-DD") : "",
          },
        });
        if (!data) throw new Error("台账返回为空");
        setUsage(data.list);
        setUsageTotal(data.total);
        setUsagePage(data.page);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : "台账加载失败");
      } finally {
        setUsageLoading(false);
      }
    },
    [
      message,
      usageOperation,
      usagePlatform,
      usageRange,
      usageSettle,
      usageSource,
      usageUserId,
    ],
  );

  const loadPolicy = useCallback(async () => {
    setPolicyLoading(true);
    try {
      const data = await apiPlazaAdminApi.policy();
      if (!data) throw new Error("策略返回为空");
      setPolicy(data);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "策略加载失败");
    } finally {
      setPolicyLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab === "catalog") void loadCatalog(1);
  }, [tab, loadCatalog]);

  useEffect(() => {
    if (tab === "upstreams") void loadUpstreams();
  }, [tab, loadUpstreams]);

  useEffect(() => {
    if (tab === "ledger") void loadUsage(1);
  }, [tab, loadUsage]);

  useEffect(() => {
    if (tab === "policy") void loadPolicy();
  }, [tab, loadPolicy]);

  const saveCatalog = async () => {
    if (!catalogDraft.name.trim()) {
      message.warning("请填写接口名称");
      return;
    }
    setCatalogSaving(true);
    try {
      await apiPlazaAdminApi.saveCatalog({ body: catalogDraft });
      message.success("接口已保存");
      setCatalogModal(false);
      await Promise.all([loadCatalog(catalogPage), loadOverview()]);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setCatalogSaving(false);
    }
  };

  const toggleCatalog = async (row: ApAdminInterface, enabled: boolean) => {
    try {
      await apiPlazaAdminApi.toggleCatalog({
        params: { id: row.id },
        body: { enabled },
      });
      setCatalog((prev) =>
        prev.map((item) => (item.id === row.id ? { ...item, enabled } : item)),
      );
      void loadOverview();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "上下架失败");
    }
  };

  const removeCatalog = async (row: ApAdminInterface) => {
    try {
      await apiPlazaAdminApi.removeCatalog({ params: { id: row.id } });
      message.success(`「${row.name}」已从目录移除`);
      await Promise.all([loadCatalog(catalogPage), loadOverview()]);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "删除失败");
    }
  };

  const seed = async () => {
    setSeeding(true);
    try {
      const result = await apiPlazaAdminApi.seed();
      if (!result) throw new Error("初始化返回为空");
      message.success(
        `已补齐内置接口：新增 ${result.created} 个，跳过 ${result.skipped} 个`,
      );
      await Promise.all([loadCatalog(1), loadOverview()]);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "补齐内置接口失败");
    } finally {
      setSeeding(false);
    }
  };

  const runBatchPrice = async () => {
    const hasValue =
      batchDraft.priceRmb !== null ||
      batchDraft.costAwcoin !== null ||
      batchDraft.costRmb !== null ||
      batchDraft.freeCallsDaily !== null ||
      batchDraft.enabled !== undefined;
    if (!hasValue) {
      message.warning("请至少填写一项要批量修改的值（留空的项目不会改动）");
      return;
    }
    setBatchSaving(true);
    try {
      const result = await apiPlazaAdminApi.batchPrice({
        body: {
          platforms: batchDraft.platforms,
          operations: batchDraft.operations,
          ...(batchDraft.priceRmb !== null
            ? { priceRmb: batchDraft.priceRmb }
            : {}),
          ...(batchDraft.costAwcoin !== null
            ? { costAwcoin: batchDraft.costAwcoin }
            : {}),
          ...(batchDraft.costRmb !== null ? { costRmb: batchDraft.costRmb } : {}),
          ...(batchDraft.freeCallsDaily !== null
            ? { freeCallsDaily: batchDraft.freeCallsDaily }
            : {}),
          ...(batchDraft.enabled !== undefined
            ? { enabled: batchDraft.enabled }
            : {}),
        },
      });
      if (!result) throw new Error("批量设价返回为空");
      message.success(`批量设价完成：更新 ${result.updated} 个接口`);
      setBatchModal(false);
      await Promise.all([loadCatalog(catalogPage), loadOverview()]);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "批量设价失败");
    } finally {
      setBatchSaving(false);
    }
  };

  const runReconcile = async () => {
    setReconciling(true);
    try {
      const result = await apiPlazaAdminApi.reconcile();
      if (!result) throw new Error("对账返回为空");
      setReconcileResult(result);
      message.success(
        `对账完成：扫描 ${result.scanned} 条，核销 ${result.settled}、冲回 ${result.refunded}、待结算 ${result.pending}、仍不确定 ${result.unknown}`,
      );
      void loadUsage(usagePage);
      void loadOverview();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "对账失败");
    } finally {
      setReconciling(false);
    }
  };

  const savePolicy = async () => {
    if (!policy) return;
    setPolicySaving(true);
    try {
      const next = await apiPlazaAdminApi.savePolicy({ body: policy });
      if (next) setPolicy(next);
      message.success("计费策略已保存");
      void loadOverview();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setPolicySaving(false);
    }
  };

  const catalogColumns: ColumnsType<ApAdminInterface> = [
    {
      title: "平台",
      dataIndex: "platform",
      width: 110,
      render: (value: ApPlatform) => (
        <Tag color="default">{AP_PLATFORM_LABEL[value]}</Tag>
      ),
    },
    {
      title: "操作",
      dataIndex: "operation",
      width: 110,
      render: (value: ApOperation) => (
        <Tag color="default">{AP_OPERATION_LABEL[value]}</Tag>
      ),
    },
    {
      title: "接口",
      dataIndex: "name",
      render: (value: string, row) => (
        <Space orientation="vertical" size={0}>
          <span>{value}</span>
          <span className="text-12 muted mono">{row.path}</span>
          <span className="text-12 muted">
            {AP_LOCATOR_LABEL[row.locator]}
            {row.idField ? ` · ${row.idField}` : ""}
          </span>
        </Space>
      ),
    },
    {
      title: "售价",
      width: 170,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={0}>
          <span>{money(row.price.unitRmb)} / 次</span>
          <span className="text-12 muted">
            {points(row.price.unitPoints, 4)} 积分 / 次
          </span>
          {row.price.minimumRmb > 0 ? (
            <span className="text-12 muted">
              最低 {money(row.price.minimumRmb)}
            </span>
          ) : null}
        </Space>
      ),
    },
    {
      title: "成本",
      width: 160,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={0}>
          <span>{points(row.price.costAwcoin, 4)} AWcoin</span>
          <span className="text-12 muted">{money(row.price.costRmb)} / 次</span>
        </Space>
      ),
    },
    {
      title: "预估毛利",
      width: 120,
      render: (_: unknown, row) => (
        <span style={row.price.marginRmb < 0 ? { color: "#cf1322" } : undefined}>
          {money(row.price.marginRmb)}
          {row.price.marginRmb < 0 ? (
            <Tooltip title="售价低于上游成本：如实展示，倒挂还是引流由平台决定">
              <Tag color="red" style={{ marginLeft: 4 }}>
                负毛利
              </Tag>
            </Tooltip>
          ) : null}
        </span>
      ),
    },
    {
      title: "免费额度",
      width: 90,
      render: (_: unknown, row) =>
        row.price.freeCallsDaily ? (
          <span>{row.price.freeCallsDaily} 次/日</span>
        ) : (
          <span className="text-12 muted">关闭</span>
        ),
    },
    {
      title: "状态",
      width: 140,
      render: (_: unknown, row) => (
        <Space size={6}>
          <Switch
            size="small"
            checked={row.enabled}
            onChange={(next) => void toggleCatalog(row, next)}
          />
          {row.available ? null : (
            <Tooltip title={row.unavailableReason || "上游凭据或开关未就绪"}>
              <Tag color="red">不可用</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: "近 7 天调用",
      width: 140,
      render: (_: unknown, row) =>
        row.usage7d.calls
          ? `${row.usage7d.calls} 次 · ${points(row.usage7d.pointsCost, 4)}`
          : "—",
    },
    {
      title: "操作",
      width: 110,
      render: (_: unknown, row) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<EditOutlined aria-hidden />}
            onClick={() => {
              setCatalogDraft(rowToDraft(row));
              setCatalogModal(true);
            }}
          />
          <Popconfirm title="从目录删除该接口？" onConfirm={() => void removeCatalog(row)}>
            <Button size="small" danger icon={<DeleteOutlined aria-hidden />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const usageColumns: ColumnsType<ApUsageRow> = [
    {
      title: "时间",
      dataIndex: "createdAt",
      width: 165,
      render: (value: string) => new Date(value).toLocaleString(),
    },
    {
      title: "用户",
      width: 140,
      render: (_: unknown, row) => row.userName || row.userId || "—",
    },
    {
      title: "接口",
      dataIndex: "name",
      render: (value: string, row) => (
        <Space orientation="vertical" size={0}>
          <span>{value}</span>
          <span className="text-12 muted">
            {AP_PLATFORM_LABEL[row.platform]} · {AP_OPERATION_LABEL[row.operation]}
          </span>
        </Space>
      ),
    },
    {
      title: "来源",
      dataIndex: "source",
      width: 100,
      render: (value: ApSource) => AP_SOURCE_LABEL[value],
    },
    {
      title: "结果",
      width: 150,
      render: (_: unknown, row) => (
        <Space size={4} wrap>
          <span>{row.itemCount} 条</span>
          {row.isPaging ? <Tag color="gold">续页</Tag> : null}
          {row.emptyResult ? <Tag>空结果</Tag> : null}
        </Space>
      ),
    },
    {
      title: "结算",
      dataIndex: "settleState",
      width: 210,
      render: (value: ApSettleState) => {
        const view = settleStateView(value);
        return (
          <Space orientation="vertical" size={0}>
            <Tag color={view.color}>{view.label}</Tag>
            {value === "PENDING" || value === "UNKNOWN" ? (
              <span className="text-12 muted">{view.note}</span>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: "收入 / 成本",
      width: 170,
      render: (_: unknown, row) => (
        <Space orientation="vertical" size={0}>
          <span>扣 {points(row.pointsCost, 4)} 积分</span>
          <span className="text-12 muted">
            收 {money(row.priceRmb)} · 本 {money(row.costRmb)}
          </span>
        </Space>
      ),
    },
    {
      title: "requestId",
      dataIndex: "requestId",
      width: 180,
      render: (value: string) => <span className="mono text-12">{value || "—"}</span>,
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 90,
      render: (value: string, row) =>
        value === "SUCCESS" ? (
          <Tag color="green">成功</Tag>
        ) : (
          <Tooltip title={row.message || "调用失败"}>
            <Tag color="red">失败</Tag>
          </Tooltip>
        ),
    },
  ];

  return (
    <>
      <StatGrid>
        <StatCard
          label="上架接口"
          value={
            overview
              ? `${overview.catalogEnabled} / ${overview.catalogTotal}`
              : "—"
          }
          hint="已上架 / 目录总数"
        />
        <StatCard
          label="近 7 天调用"
          value={overview ? overview.calls7d : "—"}
          hint={overview ? `${overview.activeUsers7d} 位用户` : ""}
        />
        <StatCard
          label="近 7 天消耗积分"
          value={overview ? points(overview.points7d, 4) : "—"}
          hint={overview ? `汇率 1 元 = ${points(overview.rate, 0)} 积分` : ""}
        />
        <StatCard
          label="近 7 天收入"
          value={overview ? money(overview.revenue7d) : "—"}
          hint={overview ? `上游成本 ${money(overview.cost7d)}` : ""}
        />
        <StatCard
          label="近 7 天毛利"
          value={
            overview ? (
              <span style={overview.gross7d < 0 ? { color: "#cf1322" } : undefined}>
                {money(overview.gross7d)}
              </span>
            ) : (
              "—"
            )
          }
          hint="收入 − 成本，可为负，如实展示"
        />
        <StatCard
          label="待核销"
          value={overview ? overview.pending7d : "—"}
          hint="PENDING / UNKNOWN，保留扣分不重复扣"
        />
      </StatGrid>

      <Panel title="API 广场维护">
        <PanelTabs
          value={tab}
          onChange={(key) => setTab(key as Tab)}
          items={[
            {
              key: "catalog",
              label: "接口目录与定价",
              children: (
                <Panel
                  title="按次接口目录"
                  titleExtra={
                    <span className="text-12 muted">
                      售价（元/次）是唯一扣分依据；成本为管理员录入的上游口径，由对账回填校准
                    </span>
                  }
                  extra={
                    <Space wrap>
                      <Input.Search
                        allowClear
                        placeholder="搜索接口名 / 路径"
                        style={{ width: 180 }}
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        onSearch={() => void loadCatalog(1)}
                      />
                      <Select
                        style={{ width: 130 }}
                        value={platformFilter}
                        onChange={setPlatformFilter}
                        options={[
                          { value: "ALL", label: "全部平台" },
                          ...AP_PLATFORM_OPTIONS,
                        ]}
                      />
                      <Select
                        style={{ width: 140 }}
                        value={operationFilter}
                        onChange={setOperationFilter}
                        options={[
                          { value: "ALL", label: "全部操作" },
                          ...AP_OPERATION_OPTIONS,
                        ]}
                      />
                      <Select
                        style={{ width: 110 }}
                        value={enabledFilter}
                        onChange={setEnabledFilter}
                        options={[
                          { value: "ALL", label: "全部状态" },
                          { value: "ON", label: "已上架" },
                          { value: "OFF", label: "未上架" },
                        ]}
                      />
                      <Button
                        icon={<ThunderboltOutlined aria-hidden />}
                        loading={seeding}
                        onClick={() => void seed()}
                      >
                        一键补齐内置接口
                      </Button>
                      <Button
                        icon={<DollarOutlined aria-hidden />}
                        onClick={() => {
                          setBatchDraft({ ...EMPTY_BATCH });
                          setBatchModal(true);
                        }}
                      >
                        批量设价
                      </Button>
                      <Button
                        type="primary"
                        icon={<PlusOutlined aria-hidden />}
                        onClick={() => {
                          setCatalogDraft({ ...EMPTY_CATALOG });
                          setCatalogModal(true);
                        }}
                      >
                        新增接口
                      </Button>
                    </Space>
                  }
                >
                  <Table
                    size="small"
                    rowKey="id"
                    loading={catalogLoading}
                    dataSource={catalog}
                    columns={catalogColumns}
                    scroll={{ x: 1360 }}
                    pagination={{
                      current: catalogPage,
                      total: catalogTotal,
                      pageSize: PAGE_SIZE,
                      showSizeChanger: false,
                      onChange: (page) => void loadCatalog(page),
                    }}
                  />
                </Panel>
              ),
            },
            {
              key: "upstreams",
              label: "上游渠道",
              children: (
                <Panel
                  title="上游渠道"
                  titleExtra={
                    <span className="text-12 muted">
                      与模型广场共用同一批渠道；AIPDD 平台 Key 在「系统设置」维护
                    </span>
                  }
                >
                  <Notice variant="info">
                    AIPDD 平台 Key：
                    {aipdd?.configured
                      ? `已配置（${aipdd.source === "db" ? "后台设置" : "环境变量"}，${aipdd.masked}）`
                      : "未配置，目录将照常展示但接口不可调用"}
                    {aipdd ? `；接口地址 ${aipdd.baseUrl}` : ""}
                    。如需更换，请到「系统设置 → AIPDD 平台 Key」页签配置；渠道本身在
                    「模型广场 → 上游通道」维护，这里只读展示。
                  </Notice>
                  {upstreamLoading ? (
                    <Skeleton active paragraph={{ rows: 4 }} />
                  ) : null}
                  {!upstreamLoading && !upstreams.length ? (
                    <EmptyState text="还没有自定义上游渠道；内置 12 个新媒体接口走 AIPDD 平台 Key，无需额外配置。" />
                  ) : null}
                  {!upstreamLoading && upstreams.length ? (
                    <Table
                      style={{ marginTop: 12 }}
                      size="small"
                      rowKey="id"
                      pagination={false}
                      dataSource={upstreams}
                      columns={[
                        { title: "名称", dataIndex: "name" },
                        { title: "渠道", dataIndex: "provider", width: 130 },
                        {
                          title: "接口地址",
                          dataIndex: "baseUrl",
                          render: (value: string) => (
                            <span className="mono text-12">{value}</span>
                          ),
                        },
                        {
                          title: "Key",
                          dataIndex: "keyMasked",
                          width: 160,
                          render: (value: string) => value || "—",
                        },
                        {
                          title: "接口数",
                          dataIndex: "interfaceCount",
                          width: 90,
                        },
                        {
                          title: "启用",
                          dataIndex: "enabled",
                          width: 80,
                          render: (value: boolean) =>
                            value ? (
                              <Tag color="green">启用</Tag>
                            ) : (
                              <Tag>停用</Tag>
                            ),
                        },
                        {
                          title: "备注",
                          dataIndex: "remark",
                          width: 180,
                          render: (value: string) => value || "—",
                        },
                      ]}
                    />
                  ) : null}
                </Panel>
              ),
            },
            {
              key: "ledger",
              label: "全站台账",
              children: (
                <Panel
                  title="全站调用台账"
                  titleExtra={
                    <span className="text-12 muted">
                      与用户侧同一条流水：待核销 / 待人工核对置顶，先处理这些
                    </span>
                  }
                  extra={
                    <Button
                      icon={<AuditOutlined aria-hidden />}
                      loading={reconciling}
                      onClick={() => void runReconcile()}
                    >
                      立即对账
                    </Button>
                  }
                >
                  <Space wrap style={{ marginBottom: 12 }}>
                    <Input
                      allowClear
                      placeholder="用户 ID 精确过滤"
                      style={{ width: 170 }}
                      value={usageUserId}
                      onChange={(event) => setUsageUserId(event.target.value)}
                      onPressEnter={() => void loadUsage(1)}
                    />
                    <Select
                      style={{ width: 130 }}
                      value={usagePlatform}
                      onChange={setUsagePlatform}
                      options={[
                        { value: "ALL", label: "全部平台" },
                        ...AP_PLATFORM_OPTIONS,
                      ]}
                    />
                    <Select
                      style={{ width: 140 }}
                      value={usageOperation}
                      onChange={setUsageOperation}
                      options={[
                        { value: "ALL", label: "全部操作" },
                        ...AP_OPERATION_OPTIONS,
                      ]}
                    />
                    <Select
                      style={{ width: 130 }}
                      value={usageSource}
                      onChange={setUsageSource}
                      options={[
                        { value: "ALL", label: "全部来源" },
                        ...AP_SOURCE_OPTIONS,
                      ]}
                    />
                    <Select
                      style={{ width: 150 }}
                      value={usageSettle}
                      onChange={setUsageSettle}
                      options={[
                        { value: "ALL", label: "全部结算态" },
                        ...AP_SETTLE_OPTIONS,
                      ]}
                    />
                    <DatePicker.RangePicker
                      value={usageRange}
                      onChange={(value) => setUsageRange(value)}
                      placeholder={["开始日期", "结束日期"]}
                    />
                  </Space>
                  {reconcileResult ? (
                    <Notice variant="info">
                      对账结果：扫描 {reconcileResult.scanned} 条 · 核销{" "}
                      {reconcileResult.settled} · 冲回 {reconcileResult.refunded} ·
                      待结算 {reconcileResult.pending} · 仍不确定{" "}
                      {reconcileResult.unknown}
                    </Notice>
                  ) : null}
                  {reconcileResult && reconcileResult.drift.length ? (
                    <div style={{ marginTop: 8 }}>
                      <Notice variant="warn">
                        以下接口近段时间的真实上游成本中位数与目录成本价偏差超过
                        20%，请到「接口目录与定价」核对修改：
                        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                          {reconcileResult.drift.map((item) => (
                            <li key={`${item.platform}:${item.operation}`}>
                              {AP_PLATFORM_LABEL[item.platform]} ·{" "}
                              {AP_OPERATION_LABEL[item.operation]}：近 {item.samples}{" "}
                              次真实成本中位 {money(item.medianCostRmb)}/次，目录当前填{" "}
                              {money(item.configuredCostRmb)}/次
                            </li>
                          ))}
                        </ul>
                      </Notice>
                    </div>
                  ) : null}
                  <Table
                    style={{ marginTop: 12 }}
                    size="small"
                    rowKey="id"
                    loading={usageLoading}
                    dataSource={[...usage].sort(
                      (a, b) => settleRank(a) - settleRank(b),
                    )}
                    columns={usageColumns}
                    scroll={{ x: 1420 }}
                    pagination={{
                      current: usagePage,
                      total: usageTotal,
                      pageSize: PAGE_SIZE,
                      showSizeChanger: false,
                      onChange: (page) => void loadUsage(page),
                    }}
                  />
                </Panel>
              ),
            },
            {
              key: "policy",
              label: "策略",
              children: (
                <Panel
                  title="计费与风控策略"
                  titleExtra={<span className="text-12 muted">改动即时生效，覆盖所有按次接口</span>}
                >
                  {policyLoading || !policy ? (
                    <Skeleton active paragraph={{ rows: 5 }} />
                  ) : (
                    <Space orientation="vertical" size={14} style={{ width: "100%" }}>
                      <div className="form-2col">
                        <div>
                          <div className="text-12 muted" style={{ marginBottom: 4 }}>
                            单用户每日接口消费上限（元，0＝不限）
                          </div>
                          <InputNumber
                            style={{ width: "100%" }}
                            min={0}
                            step={1}
                            value={policy.dailyBudgetRmb}
                            onChange={(value) =>
                              setPolicy((prev) =>
                                prev
                                  ? { ...prev, dailyBudgetRmb: Number(value ?? 0) }
                                  : prev,
                              )
                            }
                          />
                        </div>
                        <div>
                          <div className="text-12 muted" style={{ marginBottom: 4 }}>
                            单用户每日调用次数上限（0＝不限）
                          </div>
                          <InputNumber
                            style={{ width: "100%" }}
                            min={0}
                            step={10}
                            value={policy.perUserDailyCalls}
                            onChange={(value) =>
                              setPolicy((prev) =>
                                prev
                                  ? { ...prev, perUserDailyCalls: Number(value ?? 0) }
                                  : prev,
                              )
                            }
                          />
                        </div>
                        <div>
                          <div className="text-12 muted" style={{ marginBottom: 4 }}>
                            对账窗口（天，只核这段时间内的 PENDING）
                          </div>
                          <InputNumber
                            style={{ width: "100%" }}
                            min={1}
                            max={90}
                            value={policy.reconcileDays}
                            onChange={(value) =>
                              setPolicy((prev) =>
                                prev
                                  ? { ...prev, reconcileDays: Number(value ?? 7) }
                                  : prev,
                              )
                            }
                          />
                        </div>
                        <div>
                          <div className="text-12 muted" style={{ marginBottom: 4 }}>
                            对账单轮最多处理条数
                          </div>
                          <InputNumber
                            style={{ width: "100%" }}
                            min={1}
                            max={500}
                            value={policy.reconcileBatch}
                            onChange={(value) =>
                              setPolicy((prev) =>
                                prev
                                  ? { ...prev, reconcileBatch: Number(value ?? 100) }
                                  : prev,
                              )
                            }
                          />
                        </div>
                        <div>
                          <div className="text-12 muted" style={{ marginBottom: 4 }}>
                            允许 AWBotDSH 走平台积分通道
                          </div>
                          <Switch
                            checked={policy.allowDshPointsChannel}
                            onChange={(value) =>
                              setPolicy((prev) =>
                                prev ? { ...prev, allowDshPointsChannel: value } : prev,
                              )
                            }
                          />
                        </div>
                      </div>
                      <Notice variant="info">
                        日预算帽与单用户日调用上限按「更严者生效」：Key 上单独设置的
                        rateLimitDay 仍独立约束；关闭 DSH 积分通道后，AWBotDSH
                        侧只能走用户自带 sk- Key 直连，不经平台扣分。
                      </Notice>
                      <div>
                        <Button
                          type="primary"
                          loading={policySaving}
                          onClick={() => void savePolicy()}
                        >
                          保存策略
                        </Button>
                      </div>
                    </Space>
                  )}
                </Panel>
              ),
            },
          ]}
        />
      </Panel>

      <Modal
        open={catalogModal}
        title={catalogDraft.id ? "编辑接口" : "新增接口"}
        onCancel={() => setCatalogModal(false)}
        onOk={() => void saveCatalog()}
        confirmLoading={catalogSaving}
        okText="保存"
        width={840}
        destroyOnHidden
      >
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <div className="form-2col">
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                所属渠道
              </div>
              <Select
                style={{ width: "100%" }}
                value={catalogDraft.upstreamId}
                onChange={(value) => {
                  const target = upstreamOptions.find((item) => item.id === value);
                  setCatalogDraft((prev) => ({
                    ...prev,
                    upstreamId: value,
                    provider: target?.provider || prev.provider,
                  }));
                }}
                options={upstreamOptions.map((item) => ({
                  value: item.id,
                  label: `${item.name}（${item.provider}）`,
                }))}
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                渠道标识
              </div>
              <Input
                value={catalogDraft.provider}
                maxLength={24}
                onChange={(event) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    provider: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                平台
              </div>
              <Select
                style={{ width: "100%" }}
                value={catalogDraft.platform}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    platform: value,
                    templateKey: `${value}:${prev.operation}`,
                  }))
                }
                options={AP_PLATFORM_OPTIONS}
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                操作
              </div>
              <Select
                style={{ width: "100%" }}
                value={catalogDraft.operation}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    operation: value,
                    templateKey: `${prev.platform}:${value}`,
                  }))
                }
                options={AP_OPERATION_OPTIONS}
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                接口名称
              </div>
              <Input
                value={catalogDraft.name}
                maxLength={128}
                placeholder="例如：小红书关键词搜索"
                onChange={(event) =>
                  setCatalogDraft((prev) => ({ ...prev, name: event.target.value }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                定位方式
              </div>
              <Select
                style={{ width: "100%" }}
                value={catalogDraft.locator}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({ ...prev, locator: value }))
                }
                options={AP_LOCATOR_OPTIONS}
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上游 ID 字段（note_id / aweme_id / sec_user_id / username）
              </div>
              <Input
                className="mono"
                value={catalogDraft.idField}
                maxLength={64}
                onChange={(event) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    idField: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上游列表数据键（items / notes / aweme_list / articles）
              </div>
              <Input
                className="mono"
                value={catalogDraft.listKey}
                maxLength={64}
                onChange={(event) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    listKey: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上游路径
              </div>
              <Input
                className="mono"
                value={catalogDraft.upstreamPath}
                maxLength={200}
                placeholder="/media/xhs/search"
                onChange={(event) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    upstreamPath: event.target.value,
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                计费单位（与上游背靠背一致，一期恒为按次）
              </div>
              <Select
                style={{ width: "100%" }}
                value={catalogDraft.billingUnit}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({ ...prev, billingUnit: value }))
                }
                options={[
                  { value: "call", label: "按次" },
                  { value: "image", label: "按张" },
                  { value: "second", label: "按秒" },
                  { value: "token", label: "按 Token" },
                ]}
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                排序（越大越靠前）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={-10000}
                max={10000}
                value={catalogDraft.sort}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    sort: Number(value ?? 0),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                文档地址
              </div>
              <Input
                value={catalogDraft.docUrl}
                maxLength={300}
                onChange={(event) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    docUrl: event.target.value,
                  }))
                }
              />
            </div>
          </div>

          <div className="form-2col">
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                售价（元 / 次，唯一扣分依据）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={0.01}
                value={catalogDraft.priceRmb}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    priceRmb: Number(value ?? 0),
                  }))
                }
              />
              <div className="text-12 muted" style={{ marginTop: 4 }}>
                折合 {points(catalogDraft.priceRmb * rate, 4)} 积分 / 次（汇率 1 元 ={" "}
                {points(rate, 0)} 积分）
              </div>
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上游成本（AWcoin / 次，管理员录入）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={1}
                value={catalogDraft.costAwcoin}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    costAwcoin: Number(value ?? 0),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上游成本（元 / 次，毛利与对账依据）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={0.01}
                value={catalogDraft.costRmb}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    costRmb: Number(value ?? 0),
                  }))
                }
              />
              <div
                className="text-12"
                style={{
                    marginTop: 4,
                    color:
                      catalogDraft.priceRmb - catalogDraft.costRmb < 0
                        ? "#cf1322"
                        : undefined,
                  }}
              >
                预估毛利 {money(catalogDraft.priceRmb - catalogDraft.costRmb)} / 次
                （可为负，如实展示）
              </div>
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                单次最低收费（元，一期一般为 0）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={0.01}
                value={catalogDraft.minimumRmb}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    minimumRmb: Number(value ?? 0),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                每用户每日免费次数（0＝关闭）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                max={10000}
                value={catalogDraft.freeCallsDaily}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({
                    ...prev,
                    freeCallsDaily: Number(value ?? 0),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                上架状态
              </div>
              <Switch
                checked={catalogDraft.enabled}
                onChange={(value) =>
                  setCatalogDraft((prev) => ({ ...prev, enabled: value }))
                }
              />
            </div>
          </div>

          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              标签（回车添加）
            </div>
            <Select
              mode="tags"
              style={{ width: "100%" }}
              value={catalogDraft.tags}
              tokenSeparators={[",", " "]}
              onChange={(value: string[]) =>
                setCatalogDraft((prev) => ({ ...prev, tags: value }))
              }
            />
          </div>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              接口说明（展示给用户）
            </div>
            <Input.TextArea
              rows={2}
              maxLength={500}
              value={catalogDraft.summary}
              onChange={(event) =>
                setCatalogDraft((prev) => ({
                  ...prev,
                  summary: event.target.value,
                }))
              }
            />
          </div>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              内部备注（不下发用户侧）
            </div>
            <Input
              value={catalogDraft.remark}
              maxLength={200}
              onChange={(event) =>
                setCatalogDraft((prev) => ({ ...prev, remark: event.target.value }))
              }
            />
          </div>
        </Space>
      </Modal>

      <Modal
        open={batchModal}
        title="批量设价"
        onCancel={() => setBatchModal(false)}
        onOk={() => void runBatchPrice()}
        confirmLoading={batchSaving}
        okText="应用到范围内接口"
        width={620}
        destroyOnHidden
      >
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <Notice variant="info">
            留空的字段不会改动；平台与操作范围都留空＝作用到全部已上架接口。
            售价改动只影响之后的调用，已产生的流水按当时快照价保留。
          </Notice>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              平台范围
            </div>
            <Select
              mode="multiple"
              style={{ width: "100%" }}
              value={batchDraft.platforms}
              placeholder="留空＝全部平台"
              options={AP_PLATFORM_OPTIONS}
              onChange={(value: ApPlatform[]) =>
                setBatchDraft((prev) => ({ ...prev, platforms: value }))
              }
            />
          </div>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              操作范围
            </div>
            <Select
              mode="multiple"
              style={{ width: "100%" }}
              value={batchDraft.operations}
              placeholder="留空＝全部操作"
              options={AP_OPERATION_OPTIONS}
              onChange={(value: ApOperation[]) =>
                setBatchDraft((prev) => ({ ...prev, operations: value }))
              }
            />
          </div>
          <div className="form-2col">
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                售价（元 / 次）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={0.01}
                value={batchDraft.priceRmb}
                placeholder="留空＝不改"
                onChange={(value) =>
                  setBatchDraft((prev) => ({
                    ...prev,
                    priceRmb: value === null ? null : Number(value),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                成本（AWcoin / 次）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={1}
                value={batchDraft.costAwcoin}
                placeholder="留空＝不改"
                onChange={(value) =>
                  setBatchDraft((prev) => ({
                    ...prev,
                    costAwcoin: value === null ? null : Number(value),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                成本（元 / 次）
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                step={0.01}
                value={batchDraft.costRmb}
                placeholder="留空＝不改"
                onChange={(value) =>
                  setBatchDraft((prev) => ({
                    ...prev,
                    costRmb: value === null ? null : Number(value),
                  }))
                }
              />
            </div>
            <div>
              <div className="text-12 muted" style={{ marginBottom: 4 }}>
                每日免费次数
              </div>
              <InputNumber
                style={{ width: "100%" }}
                min={0}
                max={10000}
                value={batchDraft.freeCallsDaily}
                placeholder="留空＝不改"
                onChange={(value) =>
                  setBatchDraft((prev) => ({
                    ...prev,
                    freeCallsDaily: value === null ? null : Number(value),
                  }))
                }
              />
            </div>
          </div>
          <div>
            <div className="text-12 muted" style={{ marginBottom: 4 }}>
              上架状态
            </div>
            <Select
              style={{ width: 200 }}
              value={
                batchDraft.enabled === undefined
                  ? "KEEP"
                  : batchDraft.enabled
                    ? "ON"
                    : "OFF"
              }
              onChange={(value: "KEEP" | "ON" | "OFF") =>
                setBatchDraft((prev) => ({
                  ...prev,
                  enabled:
                    value === "KEEP" ? undefined : value === "ON" ? true : false,
                }))
              }
              options={[
                { value: "KEEP", label: "不改动" },
                { value: "ON", label: "批量上架" },
                { value: "OFF", label: "批量下架" },
              ]}
            />
          </div>
        </Space>
      </Modal>
    </>
  );
}
