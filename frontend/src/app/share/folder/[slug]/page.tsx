"use client";

import { FileOutlined, SoundOutlined, VideoCameraOutlined } from "@ant-design/icons";
import { Empty, Skeleton, Tag } from "antd";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import type { ContentPublicAssetFolder } from "@enterprise/contracts";
import { assetFolderPublicApi } from "@/api/content";
import { RawImg } from "@/components/ui/raw-img";

const TYPE_LABEL: Record<string, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
  file: "文件",
};

function formatSize(mb: number) {
  if (!mb) return "—";
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(mb * 1024)} KB`;
}

/**
 * 文件夹公开分享页：免登录访问，只读展示分享者公开的资产。
 * 链接关闭或标识不存在时统一提示不可访问，不泄露文件夹是否存在。
 */
export default function PublicAssetFolderPage() {
  const params = useParams<{ slug: string }>();
  const slug = params?.slug || "";
  const [data, setData] = useState<ContentPublicAssetFolder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    assetFolderPublicApi
      .view(slug)
      .then((result) => {
        setData(result);
        setError("");
      })
      .catch((caught: unknown) => {
        setError((caught as Error)?.message || "分享不存在或已关闭");
        setData(null);
      })
      .finally(() => setLoading(false));
  }, [slug]);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--bg-muted)",
        padding: "32px 16px 56px",
      }}
    >
      <div style={{ maxWidth: 1080, margin: "0 auto", display: "grid", gap: 20 }}>
        <div
          style={{
            background: "var(--card)",
            borderRadius: 14,
            padding: "20px 22px",
            boxShadow: "0 2px 10px rgba(0,0,0,0.04)",
            display: "grid",
            gap: 8,
          }}
        >
          <div style={{ fontSize: 20, fontWeight: 600 }}>
            {data?.name || (loading ? "正在打开分享…" : "共享文件夹")}
          </div>
          {data?.description ? (
            <div className="text-12 muted">{data.description}</div>
          ) : null}
          {data ? (
            <div className="text-12 muted">
              {`分享者：${data.ownerName} · ${data.items.length} 个资产`}
            </div>
          ) : null}
        </div>

        {loading ? (
          <div style={{ background: "var(--card)", borderRadius: 14, padding: 20 }}>
            <Skeleton active paragraph={{ rows: 6 }} />
          </div>
        ) : null}

        {!loading && error ? (
          <div
            style={{
              background: "var(--card)",
              borderRadius: 14,
              padding: 40,
              textAlign: "center",
            }}
          >
            <Empty description={error} />
          </div>
        ) : null}

        {!loading && data && !data.items.length ? (
          <div style={{ background: "var(--card)", borderRadius: 14, padding: 40 }}>
            <Empty description="这个文件夹还没有公开的资产" />
          </div>
        ) : null}

        {!loading && data && data.items.length ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: 16,
            }}
          >
            {data.items.map((item) => (
              <div
                key={item.id}
                style={{
                  background: "var(--card)",
                  borderRadius: 12,
                  padding: 12,
                  display: "grid",
                  gap: 10,
                  alignContent: "start",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.04)",
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    height: 150,
                    borderRadius: 8,
                    background: "var(--bg-muted)",
                    display: "grid",
                    placeItems: "center",
                    overflow: "hidden",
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
                        objectFit: "contain",
                      }}
                    />
                  ) : item.type === "video" ? (
                    <video
                      src={item.url}
                      controls
                      preload="metadata"
                      style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }}
                    />
                  ) : item.type === "audio" ? (
                    <div style={{ display: "grid", gap: 8, justifyItems: "center", width: "100%", padding: 10 }}>
                      <SoundOutlined style={{ fontSize: 26 }} aria-hidden />
                      <audio src={item.url} controls style={{ width: "100%" }} />
                    </div>
                  ) : (
                    <div style={{ display: "grid", gap: 6, justifyItems: "center" }}>
                      <FileOutlined style={{ fontSize: 30 }} aria-hidden />
                      <span className="text-12 muted">文件</span>
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {item.type === "video" ? (
                    <VideoCameraOutlined aria-hidden />
                  ) : item.type === "audio" ? (
                    <SoundOutlined aria-hidden />
                  ) : item.type === "file" ? (
                    <FileOutlined aria-hidden />
                  ) : null}
                  <strong
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flex: 1,
                    }}
                  >
                    {item.name || "未命名"}
                  </strong>
                  <Tag>{TYPE_LABEL[item.type] || item.type}</Tag>
                </div>
                <div className="text-12 muted">{formatSize(item.fileSize)}</div>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontSize: 13 }}
                >
                  打开原文件
                </a>
              </div>
            ))}
          </div>
        ) : null}

        <div className="text-12 muted" style={{ textAlign: "center" }}>
          由分享者通过「数字资产管理 · 文件夹」公开，关闭公开后本页立即失效。
        </div>
      </div>
    </div>
  );
}