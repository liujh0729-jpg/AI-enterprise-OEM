"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { DEFAULT_HOMEPAGE, type HomepageSettings } from "@enterprise/contracts";
import { homepageApi } from "@/api/homepage";
import { BrandLogo } from "@/components/brand-logo";
import { POWERED_BY, PRODUCT_NAME } from "@/lib/brand";
import { useSiteBrand } from "@/lib/site-brand";
import styles from "../home.module.css";

const REGISTER_HREF = "/login?mode=register";
const LOGIN_HREF = "/login";
const ICP_HREF = "https://beian.miit.gov.cn/";
const CURRENT_YEAR = new Date().getFullYear();

/** 官网下载入口：桌面端 / 手机端 / Chrome 插件，各自跳到站内下载页（下载地址由管理员在后台配置）。 */
const DOWNLOAD_LINKS = [
  { label: "桌面端下载", href: "/downloads/desktop" },
  { label: "手机端下载", href: "/downloads/mobile" },
  { label: "Chrome 插件", href: "/downloads/chrome" },
];

const CODE_SAMPLE = [
  '{ "jsonrpc": "2.0", "id": 1,',
  '  "method": "tools/call",',
  '  "params": {',
  '    "name": "tax.declaration.preview",',
  '    "arguments": { "period": "2026-10" }',
  "  } }",
].join("\n");

function HighlightedTitle({ text, highlight }: { text: string; highlight: string }) {
  const index = highlight ? text.indexOf(highlight) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <span className={styles.highlight}>{highlight}</span>
      {text.slice(index + highlight.length)}
    </>
  );
}

function isExternal(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

type LeadStatus = { tone: "ok" | "err"; text: string };

export function HomeLanding({
  initialConfig,
}: {
  initialConfig?: HomepageSettings;
}) {
  const brand = useSiteBrand();
  const [config, setConfig] = useState<HomepageSettings>(
    initialConfig ?? DEFAULT_HOMEPAGE,
  );
  const [sceneIndex, setSceneIndex] = useState(0);
  const [leadName, setLeadName] = useState("");
  const [leadPhone, setLeadPhone] = useState("");
  const [leadCompany, setLeadCompany] = useState("");
  const [leadRemark, setLeadRemark] = useState("");
  const [leadSubmitting, setLeadSubmitting] = useState(false);
  const [leadStatus, setLeadStatus] = useState<LeadStatus | null>(null);

  const submitLead = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (leadSubmitting) return;
    if (leadName.trim().length < 2) {
      setLeadStatus({ tone: "err", text: "请填写姓名（至少 2 个字）。" });
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(leadPhone.trim())) {
      setLeadStatus({ tone: "err", text: "请填写 11 位手机号码。" });
      return;
    }
    setLeadSubmitting(true);
    setLeadStatus({ tone: "ok", text: "正在提交…" });
    try {
      await homepageApi.submitLead({
        name: leadName.trim(),
        phone: leadPhone.trim(),
        company: leadCompany.trim(),
        remark: leadRemark.trim(),
        page: typeof window === "undefined" ? "" : window.location.href,
      });
      setLeadStatus({ tone: "ok", text: config.lead.successText });
      setLeadName("");
      setLeadPhone("");
      setLeadCompany("");
      setLeadRemark("");
    } catch (error) {
      setLeadStatus({
        tone: "err",
        text:
          error instanceof Error && error.message
            ? error.message
            : "提交失败，请稍后重试。",
      });
    } finally {
      setLeadSubmitting(false);
    }
  };

  // 服务端已经读取过首页配置并完成自定义官网的直跳；
  // 这里只在必要时（如未拿到首屏配置）刷新一次，避免首帧跳到默认内容。
  useEffect(() => {
    if (initialConfig) return;
    const controller = new AbortController();
    homepageApi
      .view({ signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) setConfig(next);
      })
      .catch(() => {
        /* 读取失败保留内置默认内容，首页依旧完整可看 */
      });
    return () => controller.abort();
  }, [initialConfig]);

  const scenes = config.scenes.items;
  const sceneCount = scenes.length;
  const activeIndex = sceneCount > 0 ? sceneIndex % sceneCount : 0;
  const activeScene = scenes[activeIndex];
  const { sections } = config;
  const footerLinks = brand.footerLinks.filter((link) => link.label && link.url);
  // 公开「联系我们」页固定出现在页脚（后台已加 /contact 时不重复）。
  if (!footerLinks.some((link) => link.url === "/contact")) {
    footerLinks.push({ label: "联系我们", url: "/contact" });
  }
  const copyright = config.footer.copyright.replaceAll("{year}", String(CURRENT_YEAR));

  useEffect(() => {
    if (sceneCount < 2) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      setSceneIndex((current) => (current + 1) % sceneCount);
    }, 7000);
    return () => window.clearInterval(timer);
  }, [sceneCount]);

  const goScene = (step: number) => {
    if (sceneCount === 0) return;
    setSceneIndex((current) => (current + step + sceneCount) % sceneCount);
  };

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link className={styles.brand} href="/">
          <BrandLogo size={30} priority src={brand.siteLogo || undefined} />
          <span>{brand.siteName || PRODUCT_NAME}</span>
        </Link>
        <nav className={styles.actions} aria-label="账号入口">
          {DOWNLOAD_LINKS.map((link) => (
            <Link key={link.href} className={styles.ghostButton} href={link.href}>
              {link.label}
            </Link>
          ))}
          <a className={styles.ghostButton} href={LOGIN_HREF}>
            登录
          </a>
          <a className={styles.primaryButton} href={REGISTER_HREF}>
            免费注册
          </a>
        </nav>
      </header>

      <section
        className={styles.hero}
        style={{ backgroundImage: `url("${config.hero.image || DEFAULT_HOMEPAGE.hero.image}")` }}
      >
        <div className={styles.heroShade} aria-hidden="true" />
        <div className={styles.heroInner}>
          {config.hero.badge && <p className={styles.heroBadge}>{config.hero.badge}</p>}
          <h1 className={styles.heroTitle}>
            <HighlightedTitle text={config.hero.title} highlight={config.hero.highlight} />
          </h1>
          <p className={styles.heroSubtitle}>{config.hero.subtitle}</p>
          <div className={styles.heroActions}>
            <a className={styles.heroPrimary} href={REGISTER_HREF}>
              {config.hero.primaryLabel}
            </a>
            <a className={styles.heroSecondary} href={LOGIN_HREF}>
              {config.hero.secondaryLabel}
            </a>
          </div>
          {config.hero.stats.length > 0 && (
            <dl className={styles.stats}>
              {config.hero.stats.map((stat, index) => (
                <div className={styles.stat} key={`${stat.label}-${index}`}>
                  <dd>{stat.value}</dd>
                  <dt>{stat.label}</dt>
                </div>
              ))}
            </dl>
          )}
        </div>
      </section>

      {sections.scenes && activeScene && (
        <section className={styles.section} aria-labelledby="home-scenes-title">
          <header className={styles.sectionHead}>
            <p className={styles.eyebrow}>Service Scenes</p>
            <h2 id="home-scenes-title">{config.scenes.title}</h2>
            {config.scenes.subtitle && <p className={styles.sectionDesc}>{config.scenes.subtitle}</p>}
          </header>
          <article className={styles.sceneCard}>
            <div
              className={styles.sceneImage}
              style={{ backgroundImage: `url("${activeScene.image}")` }}
              role="img"
              aria-label={activeScene.title}
            />
            <div className={styles.sceneShade} aria-hidden="true" />
            <div className={styles.sceneBody}>
              {activeScene.tag && <span className={styles.sceneTag}>{activeScene.tag}</span>}
              <h3>{activeScene.title}</h3>
              <p>{activeScene.desc}</p>
            </div>
            {sceneCount > 1 && (
              <div className={styles.sceneControls}>
                <span className={styles.sceneIndex}>
                  {String(activeIndex + 1).padStart(2, "0")} / {String(sceneCount).padStart(2, "0")}
                </span>
                <div className={styles.sceneBars}>
                  {scenes.map((item, index) => (
                    <button
                      key={`${item.tag}-${index}`}
                      type="button"
                      className={index === activeIndex ? styles.sceneBarActive : styles.sceneBar}
                      aria-label={`查看场景：${item.title}`}
                      aria-current={index === activeIndex}
                      onClick={() => setSceneIndex(index)}
                    />
                  ))}
                </div>
                <div className={styles.sceneArrows}>
                  <button type="button" aria-label="上一个场景" onClick={() => goScene(-1)}>
                    ←
                  </button>
                  <button type="button" aria-label="下一个场景" onClick={() => goScene(1)}>
                    →
                  </button>
                </div>
              </div>
            )}
          </article>
        </section>
      )}

      {sections.services && config.services.items.length > 0 && (
        <section className={styles.section} aria-labelledby="home-services-title">
          <header className={styles.sectionHead}>
            <p className={styles.eyebrow}>Full Stack</p>
            <h2 id="home-services-title">{config.services.title}</h2>
            {config.services.subtitle && <p className={styles.sectionDesc}>{config.services.subtitle}</p>}
          </header>
          <div className={styles.serviceGrid}>
            {config.services.items.map((item, index) => (
              <article className={styles.serviceCard} key={`${item.name}-${index}`}>
                <span className={styles.serviceIndex}>{String(index + 1).padStart(2, "0")}</span>
                <h3>{item.name}</h3>
                <p>{item.desc}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {sections.integration && (
        <section className={`${styles.section} ${styles.split}`} aria-labelledby="home-integration-title">
          <div className={styles.splitCopy}>
            <p className={styles.eyebrow}>Open Integration</p>
            <h2 id="home-integration-title">{config.integration.title}</h2>
            {config.integration.subtitle && (
              <p className={styles.sectionDesc}>{config.integration.subtitle}</p>
            )}
            {config.integration.points.length > 0 && (
              <ul className={styles.points}>
                {config.integration.points.map((point, index) => (
                  <li key={`${point}-${index}`}>{point}</li>
                ))}
              </ul>
            )}
          </div>
          <div className={styles.codeCard} aria-hidden="true">
            <div className={styles.codeBar}>
              <span>MCP · JSON-RPC</span>
              <span>POST /mcp</span>
            </div>
            <pre className={styles.code}>
              <code>{CODE_SAMPLE}</code>
            </pre>
            <p className={styles.codeFoot}>统一 ek_ Key 鉴权与用量计量</p>
          </div>
        </section>
      )}

      {sections.steps && config.steps.items.length > 0 && (
        <section className={styles.section} aria-labelledby="home-steps-title">
          <header className={styles.sectionHead}>
            <p className={styles.eyebrow}>Get Started</p>
            <h2 id="home-steps-title">{config.steps.title}</h2>
            {config.steps.subtitle && <p className={styles.sectionDesc}>{config.steps.subtitle}</p>}
          </header>
          <ol className={styles.steps}>
            {config.steps.items.map((step, index) => (
              <li className={styles.step} key={`${step.title}-${index}`}>
                <span className={styles.stepNo}>{String(index + 1).padStart(2, "0")}</span>
                <h3>{step.title}</h3>
                <p>{step.desc}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {sections.faq && config.faq.items.length > 0 && (
        <section className={styles.section} aria-labelledby="home-faq-title">
          <header className={styles.sectionHead}>
            <p className={styles.eyebrow}>FAQ</p>
            <h2 id="home-faq-title">{config.faq.title}</h2>
          </header>
          <div className={styles.faq}>
            {config.faq.items.map((item, index) => (
              <details className={styles.faqItem} key={`${item.q}-${index}`}>
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>
      )}

      {sections.cta && (
        <section className={styles.cta}>
          <h2>{config.cta.title}</h2>
          {config.cta.subtitle && <p>{config.cta.subtitle}</p>}
          <div className={styles.ctaActions}>
            <a className={styles.heroPrimary} href={REGISTER_HREF}>
              {config.cta.primaryLabel}
            </a>
            <a className={styles.heroSecondary} href={LOGIN_HREF}>
              {config.cta.secondaryLabel}
            </a>
          </div>
        </section>
      )}

      {sections.lead && (
        <section
          className={`${styles.section} ${styles.lead}`}
          aria-labelledby="home-lead-title"
        >
          <div className={styles.leadCard}>
            <h2 id="home-lead-title">{config.lead.title}</h2>
            {config.lead.subtitle && <p>{config.lead.subtitle}</p>}
            {!config.lead.apiKeyReady && (
              <div className={styles.leadNotice} role="status">
                尚未配置 CRM API Key：请先在「模型服务 → API Key 管理」生成
                <code>ek_</code> 开头的 API Key，再由管理员到「平台管理后台 →
                系统设置 → 首页设置 → 留线索」保存该 Key，保存后客户留下的线索才会写入
                CRM。
              </div>
            )}
            <form onSubmit={(event) => void submitLead(event)} noValidate>
              <div className={styles.leadRow}>
                <label className={styles.leadField}>
                  <span>姓名</span>
                  <input
                    className={styles.leadInput}
                    name="name"
                    value={leadName}
                    onChange={(event) => setLeadName(event.target.value)}
                    placeholder="怎么称呼您"
                    maxLength={60}
                    autoComplete="name"
                    disabled={leadSubmitting}
                  />
                </label>
                <label className={styles.leadField}>
                  <span>手机号</span>
                  <input
                    className={styles.leadInput}
                    name="phone"
                    value={leadPhone}
                    onChange={(event) => setLeadPhone(event.target.value)}
                    placeholder="11 位手机号"
                    maxLength={11}
                    inputMode="tel"
                    autoComplete="tel"
                    disabled={leadSubmitting}
                  />
                </label>
              </div>
              <label className={styles.leadField}>
                <span>企业名称（选填）</span>
                <input
                  className={styles.leadInput}
                  name="company"
                  value={leadCompany}
                  onChange={(event) => setLeadCompany(event.target.value)}
                  placeholder="用于匹配同行业案例"
                  maxLength={200}
                  disabled={leadSubmitting}
                />
              </label>
              <label className={styles.leadField}>
                <span>想先解决的问题（选填）</span>
                <textarea
                  className={styles.leadInput}
                  name="remark"
                  value={leadRemark}
                  onChange={(event) => setLeadRemark(event.target.value)}
                  placeholder="例如：经销返利总算不清"
                  rows={3}
                  maxLength={2000}
                  disabled={leadSubmitting}
                />
              </label>
              <button
                className={styles.leadSubmit}
                type="submit"
                disabled={leadSubmitting}
              >
                {leadSubmitting ? "正在提交…" : "提交，顾问 1 个工作日内联系我"}
              </button>
              {leadStatus && (
                <p
                  className={styles.leadStatus}
                  data-tone={leadStatus.tone}
                  role="status"
                  aria-live="polite"
                >
                  {leadStatus.text}
                </p>
              )}
            </form>
          </div>
        </section>
      )}

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <div className={styles.footerBrand}>
            <Link className={styles.brand} href="/">
              <BrandLogo size={26} src={brand.siteLogo || undefined} />
              <span>{brand.siteName || PRODUCT_NAME}</span>
            </Link>
            {brand.siteDesc && <p>{brand.siteDesc}</p>}
            <p className={styles.footerSlogan}>{config.footer.slogan}</p>
          </div>
          <div className={styles.footerMeta}>
            <nav className={styles.footerLinks} aria-label="下载入口">
              {DOWNLOAD_LINKS.map((link) => (
                <Link key={link.href} href={link.href}>
                  {link.label}
                </Link>
              ))}
            </nav>
            {footerLinks.length > 0 && (
              <nav className={styles.footerLinks} aria-label="页脚链接">
                {footerLinks.map((link) => (
                  <a
                    key={`${link.label}-${link.url}`}
                    href={link.url}
                    target={isExternal(link.url) ? "_blank" : undefined}
                    rel={isExternal(link.url) ? "noreferrer" : undefined}
                  >
                    {link.label}
                  </a>
                ))}
              </nav>
            )}
            {brand.icpRecord && (
              <a href={ICP_HREF} target="_blank" rel="noreferrer">
                {brand.icpRecord}
              </a>
            )}
            <span>{copyright}</span>
            <span>{POWERED_BY}</span>
          </div>
        </div>
      </footer>
    </main>
  );
}
