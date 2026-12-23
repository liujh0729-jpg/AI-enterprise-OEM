"use client";

import { Card, Result, Spin, Typography } from "antd";
import Link from "next/link";
import { useEffect, useState } from "react";
import { sanitizeRichTextHtml } from "@enterprise/contracts";
import { contactPageApi } from "@/api/contact-page";
import { PRODUCT_NAME } from "@/lib/brand";
import { useSiteBrand } from "@/lib/site-brand";

/** 公开「联系我们」页：内容由平台管理员在后台富文本编辑，免登录可读。 */
export default function ContactPage() {
  const brand = useSiteBrand();
  const [page, setPage] = useState<{ title: string; html: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    contactPageApi
      .view()
      .then((data) => {
        if (alive) setPage(data);
      })
      .catch((caught: unknown) => {
        if (alive) setError((caught as Error)?.message || "页面加载失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", padding: "48px 16px" }}>
      <div style={{ maxWidth: 820, margin: "0 auto" }}>
        <div style={{ textAlign: "center", marginBottom: 20, fontSize: 13, color: "var(--text-3)" }}>
          <Link href="/">{brand.siteName || PRODUCT_NAME}</Link>
          {" · "}
          <Link href="/contact">联系我们</Link>
        </div>

        {loading ? (
          <Card>
            <div style={{ textAlign: "center", padding: "60px 0" }}>
              <Spin />
            </div>
          </Card>
        ) : error && !page ? (
          <Card>
            <Result status="warning" title="无法打开页面" subTitle={error} />
          </Card>
        ) : (
          <Card>
            <Typography.Title level={3} style={{ marginTop: 0 }}>
              {page?.title || "联系我们"}
            </Typography.Title>
            <div
              className="rich-text-content"
              style={{ lineHeight: 1.9, fontSize: 14, color: "#333" }}
              dangerouslySetInnerHTML={{
                __html: sanitizeRichTextHtml(page?.html || ""),
              }}
            />
          </Card>
        )}
      </div>
    </div>
  );
}