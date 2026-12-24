"use client";

import { MessageOutlined, ReloadOutlined } from "@ant-design/icons";
import {
  Button,
  Input,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useState } from "react";
import {
  appIssuesApi,
  type AppIssueErrorItem,
  type AppIssueItem,
  type AppIssueSuggestionItem,
} from "@/api/app-issues";
import { EmptyState, Notice, Panel, PillTabs } from "@/components/ui/panel";
import { PermissionNotice, fmtTime, useAdminData } from "./common";

/* ============================================================
   平台管理后台「问题反馈」：
   - 建议：AWBotDSH 用户手动提交（app_suggestions），落库后自动投递管理员 AI 客服；
   - 报错：AWBotDSH 客户端出错时自动上报（app_error_reports），只落库留档；
   - 两个页签同屏切换，均支持关键词过滤与分页；报错页可展开看堆栈与运行环境。
   ============================================================ */

type IssueTab = "suggestion" | "error";

const SYNC_STATUS_LABEL: Record<string, { label: string; color: string }> = {
  SYNCED: { label: "已同步 AI 客服", color: "green" },
  PENDING: { label: "待同步", color: "orange" },
  FAILED: { label: "同步失败", color: "red" },
};

/** 关键词过滤：服务端已过滤，这里只做提交时的空值归一，避免把空串当关键词传下去。 */
function normalizedKeyword(keyword: string): string | undefined {
  const value = keyword.trim();
  return value ? value : undefined;
}

/** 长文本单元格：保留换行、限制展开行高，避免一屏被堆栈撑爆。 */
function LongText({ value }: { value: string }) {
  if (!value) return <span className="muted">—</span>;
  return (
    <Typography.Paragraph
      style={{ marginBottom: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}
      ellipsis={{ rows: 3, expandable: true, symbol: "展开" }}
    >
      {value}
    </Typography.Paragraph>
  );
}

function SuggestionPane({
  page,
  pageSize,
  keyword,
  reloadKey,
  onPage,
}: {
  page: number;
  pageSize: number;
  keyword: string;
  reloadKey: number;
  onPage: (page: number) => void;
}) {
  const { data, loading, denied, error, reload } = useAdminData(
    "admin-app-issues-suggestions",
    (signal) =>
      appIssuesApi.page(
        {
          query: {
            category: "suggestion",
            page,
            pageSize,
            keyword: normalizedKeyword(keyword),
          },
        },
        { signal },
      ),
    { page, pageSize, keyword, reloadKey },
  );
  const rows = (data?.items ?? []).filter(
    (item): item is AppIssueSuggestionItem => item.category === "suggestion",
  );

  const columns: ColumnsType<AppIssueItem> = [
    {
      title: "模块",
      dataIndex: "module",
      width: 180,
      render: (value: string) => <span style={{ fontWeight: 600 }}>{value}</span>,
    },
    {
      title: "建议内容",
      dataIndex: "content",
      render: (value: string) => <LongText value={value} />,
    },
    {
      title: "提交人",
      dataIndex: "username",
      width: 160,
      render: (value: string) => (
        <span className="mono text-12">{value || "—"}</span>
      ),
    },
    {
      title: "AI 客服投递",
      dataIndex: "category",
      width: 140,
      render: (_: unknown, row: AppIssueItem) => {
        const suggestion = row.category === "suggestion" ? row : null;
        const meta =
          (suggestion && SYNC_STATUS_LABEL[suggestion.syncStatus]) || null;
        return meta ? <Tag color={meta.color}>{meta.label}</Tag> : <span className="muted">—</span>;
      },
    },
    {
      title: "提交时间",
      dataIndex: "createdAt",
      width: 160,
      render: (value: string) => (
        <span className="text-12 muted">{fmtTime(value)}</span>
      ),
    },
  ];

  return (
    <>
      <PermissionNotice denied={denied} />
      <Notice variant="info">
        用户通过 AWBotDSH 右上角「提建议」提交，落库后自动投递到平台管理员 AI 客服会话；投递失败时保留记录并给管理员发站内通知。
      </Notice>
      {error && !denied ? (
        <div style={{ marginTop: 12 }}>
          <Notice variant="error">{error.message || "加载建议列表失败"}</Notice>
        </div>
      ) : null}
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <Table<AppIssueItem>
          rowKey={(row) => `${row.category}-${row.id}`}
          loading={loading}
          dataSource={rows}
          size="middle"
          pagination={{
            current: page,
            pageSize,
            total: data?.total ?? 0,
            showSizeChanger: false,
            onChange: onPage,
          }}
          locale={{
            emptyText: (
              <EmptyState
                icon={<MessageOutlined aria-hidden />}
                text={error && !denied ? "加载失败，请点「刷新」重试" : "暂无用户建议"}
              />
            ),
          }}
          columns={columns}
        />
      </div>
      <div style={{ marginTop: 12 }}>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void reload()}>
          刷新
        </Button>
      </div>
    </>
  );
}

function ErrorPane({
  page,
  pageSize,
  keyword,
  reloadKey,
  onPage,
}: {
  page: number;
  pageSize: number;
  keyword: string;
  reloadKey: number;
  onPage: (page: number) => void;
}) {
  const { data, loading, denied, error, reload } = useAdminData(
    "admin-app-issues-errors",
    (signal) =>
      appIssuesApi.page(
        {
          query: {
            category: "error",
            page,
            pageSize,
            keyword: normalizedKeyword(keyword),
          },
        },
        { signal },
      ),
    { page, pageSize, keyword, reloadKey },
  );
  const rows = (data?.items ?? []).filter(
    (item): item is AppIssueErrorItem => item.category === "error",
  );

  const columns: ColumnsType<AppIssueItem> = [
    {
      title: "模块",
      dataIndex: "module",
      width: 160,
      render: (value: string) => <span style={{ fontWeight: 600 }}>{value}</span>,
    },
    {
      title: "错误内容",
      dataIndex: "content",
      render: (value: string) => <LongText value={value} />,
    },
    {
      title: "提交人",
      dataIndex: "username",
      width: 140,
      render: (value: string) => (
        <span className="mono text-12">{value || "—"}</span>
      ),
    },
    {
      title: "客户端版本",
      dataIndex: "category",
      width: 120,
      render: (_: unknown, row: AppIssueItem) =>
        row.category === "error" ? (
          <span className="mono text-12">{row.clientVersion || "—"}</span>
        ) : (
          "—"
        ),
    },
    {
      title: "平台",
      dataIndex: "category",
      width: 110,
      render: (_: unknown, row: AppIssueItem) =>
        row.category === "error" ? (
          <Tag>{row.platform || "未知"}</Tag>
        ) : (
          "—"
        ),
    },
    {
      title: "上报时间",
      dataIndex: "createdAt",
      width: 160,
      render: (value: string) => (
        <span className="text-12 muted">{fmtTime(value)}</span>
      ),
    },
  ];

  return (
    <>
      <PermissionNotice denied={denied} />
      <Notice variant="info">
        AWBotDSH 客户端出错时自动上报：模块、错误摘要与运行环境（版本 / 平台 / 堆栈 / 详情）均落库留档，同一客户端请求编号重试只记一条。
      </Notice>
      {error && !denied ? (
        <div style={{ marginTop: 12 }}>
          <Notice variant="error">{error.message || "加载报错列表失败"}</Notice>
        </div>
      ) : null}
      <div className="table-wrap" style={{ marginTop: 12 }}>
        <Table<AppIssueItem>
          rowKey={(row) => `${row.category}-${row.id}`}
          loading={loading}
          dataSource={rows}
          size="middle"
          scroll={{ x: 1100 }}
          pagination={{
            current: page,
            pageSize,
            total: data?.total ?? 0,
            showSizeChanger: false,
            onChange: onPage,
          }}
          expandable={{
            rowExpandable: (row) => row.category === "error",
            expandedRowRender: (row) => {
              if (row.category !== "error") return null;
              return (
                <Space orientation="vertical" size={8} style={{ width: "100%" }}>
                  <div>
                    <span className="text-12 muted">错误堆栈：</span>
                    <LongText value={row.stack} />
                  </div>
                  <div>
                    <span className="text-12 muted">上下文详情：</span>
                    <LongText value={row.detail} />
                  </div>
                  <div className="text-12 muted">
                    客户端请求编号：<span className="mono">{row.clientRequestId || "—"}</span>
                    {" · "}
                    账号编号：<span className="mono">{row.userId}</span>
                  </div>
                </Space>
              );
            },
          }}
          locale={{
            emptyText: (
              <EmptyState
                icon={<MessageOutlined aria-hidden />}
                text={error && !denied ? "加载失败，请点「刷新」重试" : "暂无客户端报错"}
              />
            ),
          }}
          columns={columns}
        />
      </div>
      <div style={{ marginTop: 12 }}>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void reload()}>
          刷新
        </Button>
      </div>
    </>
  );
}

/** 板块入口：两个页签同屏切换（建议 / 报错），各自保留页码与关键词。 */
export function AppIssuesTab() {
  const [tab, setTab] = useState<IssueTab>("suggestion");
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState("");
  const [searchText, setSearchText] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const pageSize = 20;

  const switchTab = (next: string) => {
    setTab(next === "error" ? "error" : "suggestion");
    setPage(1);
    setKeyword("");
    setSearchText("");
    setReloadKey((value) => value + 1);
  };

  const search = (value: string) => {
    setKeyword(value.trim());
    setSearchText(value);
    setPage(1);
    setReloadKey((value) => value + 1);
  };

  const paneProps = { page, pageSize, keyword, reloadKey, onPage: setPage };

  return (
    <Panel
      title="问题反馈"
      titleBadge={
        <span className="text-12 muted">
          AWBotDSH 客户端的用户建议与自动报错
        </span>
      }
    >
      <PillTabs
        value={tab}
        onChange={switchTab}
        items={[
          { key: "suggestion", label: "建议" },
          { key: "error", label: "报错" },
        ]}
      />
      <Space style={{ margin: "12px 0" }}>
        <Input.Search
          placeholder="搜索模块 / 内容 / 提交人"
          allowClear
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          onSearch={search}
          style={{ width: 300 }}
        />
      </Space>
      {tab === "suggestion" ? (
        <SuggestionPane {...paneProps} />
      ) : (
        <ErrorPane {...paneProps} />
      )}
    </Panel>
  );
}
