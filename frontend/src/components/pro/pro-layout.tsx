"use client";

import {
  AimOutlined,
  ApartmentOutlined,
  CarOutlined,
  CarryOutOutlined,
  FolderOpenOutlined,
  GiftOutlined,
  AppstoreOutlined,
  AuditOutlined,
  BankOutlined,
  BookOutlined,
  ClusterOutlined,
  CheckOutlined,
  CodeOutlined,
  CompassOutlined,
  DashboardOutlined,
  DownOutlined,
  FileDoneOutlined,
  FileProtectOutlined,
  GlobalOutlined,
  HomeOutlined,
  IdcardOutlined,
  KeyOutlined,
  LinkOutlined,
  LockOutlined,
  MobileOutlined,
  QrcodeOutlined,
  MailOutlined,
  LogoutOutlined,
  NotificationOutlined,
  PayCircleOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  ReadOutlined,
  RocketOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ApiOutlined,
  BarChartOutlined,
  DesktopOutlined,
  SearchOutlined,
  SettingOutlined,
  ShopOutlined,
  TableOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UsergroupAddOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { ProLayout } from "@ant-design/pro-components";
import { App, Button, Dropdown, Result, Spin, Tooltip } from "antd";
import Link from "next/link";
import { NotificationBell } from "@/components/notification-bell";
import { AgentSwitchBanner } from "@/components/agent-switch-banner";
import { WechatMpBindingEntry } from "@/components/wechat-mp-binding";
import { ClientDownloadEntries } from "@/components/client-download-entry";
import { ExtensionEntry } from "@/components/extension-entry";
import { OrgContextSwitcher } from "@/components/org-context-switcher";
import { PageAssistant } from "@/components/page-assistant";
import { PointsBalanceChip } from "@/components/points-balance-chip";
import { TermsGate } from "@/components/terms-gate";
import { UsageTracker } from "@/components/usage-tracker";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { AccessSetupStatus } from "@enterprise/contracts";
import { pointsAccessApi } from "@/api/points-access";
import { PRO_AVATAR, PRO_LAYOUT_BACKGROUNDS } from "@/config/default-settings";
import { navigationFor, type EnterpriseRoute } from "@/config/routes";
import { governanceApi } from "@/api/governance";
import { useSiteBrand } from "@/lib/site-brand";
import { useI18n } from "@/lib/i18n/i18n";
import { aipddDisabled, useCapabilities } from "@/lib/capabilities";
import { LanguageSwitcher } from "@/components/language-switcher";
import { PRODUCT_NAME } from "@/lib/brand";
import { BUSINESS_IDENTITIES, identityLabel } from "@/lib/identity";
import { useSession } from "@/lib/session";
import { usePersonalization } from "@/lib/personalization";
import { IdentitySelectModal } from "../identity-select-modal";
import { BrandLogo } from "../brand-logo";

/** 侧栏菜单图标表：菜单渲染与驾驶舱「快捷导航」共用同一张表，避免两处图标漂移。 */
export const ROUTE_ICONS = {
  dashboard: <DashboardOutlined />,
  idcard: <IdcardOutlined />,
  contract: <FileProtectOutlined />,
  shop: <ShopOutlined />,
  global: <GlobalOutlined />,
  audit: <AuditOutlined />,
  compass: <CompassOutlined />,
  safety: <SafetyCertificateOutlined />,
  team: <TeamOutlined />,
  peoples: <UsergroupAddOutlined />,
  setting: <SettingOutlined />,
  api: <ApiOutlined />,
  rocket: <RocketOutlined />,
  code: <CodeOutlined />,
  chip: <RobotOutlined />,
  robot: <RobotOutlined />,
  play: <PlayCircleOutlined />,
  folder: <FolderOpenOutlined />,
  horn: <NotificationOutlined />,
  credential: <LockOutlined />,
  table: <TableOutlined />,
  bank: <BankOutlined />,
  asset: <HomeOutlined />,
  key: <KeyOutlined />,
  book: <BookOutlined />,
  read: <ReadOutlined />,
  bolt: <ThunderboltOutlined />,
  link: <LinkOutlined />,
  network: <ClusterOutlined />,
  "file-done": <FileDoneOutlined />,
  search: <SearchOutlined />,
  apps: <AppstoreOutlined />,
  appstore: <AppstoreOutlined />,
  mail: <MailOutlined />,
  qrcode: <QrcodeOutlined />,
  mobile: <MobileOutlined />,
  chart: <BarChartOutlined />,
  target: <AimOutlined />,
  gift: <GiftOutlined />,
  "pay-circle": <PayCircleOutlined />,
  tasks: <CarryOutOutlined />,
  car: <CarOutlined />,
  workflow: <ApartmentOutlined />,
} as const;

type MenuRoute = {
  path?: string;
  name?: string;
  key?: string;
  type?: "group";
  syntheticGroup?: boolean;
  icon?: ReactNode;
  hideInMenu?: boolean;
  routes?: MenuRoute[];
};

function withRouteIcons(
  route: EnterpriseRoute,
  t: (text: string) => string,
): MenuRoute {
  const path =
    route.path ||
    (route.type === "group" && route.name
      ? `/__menu/${encodeURIComponent(route.name)}`
      : undefined);
  return {
    path,
    // 菜单名按当前语言取译名（字典未命中回落中文原文）；分组 key 仍用中文原名，不受翻译影响。
    name: route.name ? t(route.name) : route.name,
    key: path,
    syntheticGroup: route.type === "group",
    hideInMenu: route.hideInMenu,
    icon: route.icon
      ? // 图标名写错时回落通用图标，避免出现没有图标的菜单项（口径与「功能存在但不可达＝没交付」一致）。
        (ROUTE_ICONS[route.icon as keyof typeof ROUTE_ICONS] ?? ROUTE_ICONS.apps)
      : undefined,
    routes: route.routes
      ?.map((child) => withRouteIcons(child, t))
      .filter((child) =>
        child.syntheticGroup
          ? Boolean(child.routes?.length)
          : Boolean(child.path || child.routes?.length),
      ),
  };
}

/**
 * FeatureCatalog 开关过滤（§5.10）：后端 menu 接口把 PLATFORM∪ORG 合并后的 closed 节点
 * 已级联到叶子 path，这里只按叶子剔除；剔空后的合成分组一并移除。
 * 接口不可用时不调用本函数（fail-open 保留原菜单），直接访问链路由后端 FEATURE_CLOSED 拦截。
 */
function filterClosedMenu(route: MenuRoute, closed: Set<string>): MenuRoute {
  if (!route.routes) return route;
  const routes = route.routes
    .filter((child) => !(child.path && closed.has(child.path)))
    .map((child) => filterClosedMenu(child, closed))
    .filter((child) =>
      child.syntheticGroup ? Boolean(child.routes?.length) : true,
    );
  return { ...route, routes: routes.length ? routes : undefined };
}

const IDENTITY_GUIDE: Record<string, string> = {
  ENTERPRISE_USER: "请先到「身份与资质」提交用户信息。",
  SERVICE_PROVIDER: "请先到「身份与资质」提交服务商备案并等待审核。",
  PROVIDER_STAFF: "请先到「身份与资质」提交职员备案并完成绑定。",
};

const ACCESS_SETUP_ALLOWED_PATHS = [
  "/onboarding",
  "/points",
  "/model-settings",
  "/model-plaza",
  "/api-plaza",
  "/developer/keys",
  "/identity",
  "/account",
  "/help",
];

function isAccessSetupAllowed(pathname: string | null) {
  if (!pathname) return false;
  return ACCESS_SETUP_ALLOWED_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

export function EnterpriseProLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { message, modal } = App.useApp();
  const { me, loading, switchingIdentity, switchIdentity, logout } =
    useSession();
  const { t } = useI18n();
  const { settings, hiddenMenuPaths } = usePersonalization();
  const [pathnameReady, setPathnameReady] = useState(false);
  const isAdmin = Boolean(me?.identities?.includes("PLATFORM_ADMIN"));
  const isPlatformArea =
    pathname === "/admin" || pathname.startsWith("/admin/");
  const identity = me?.currentIdentity;
  const accessSurface = identity === "PLATFORM_ADMIN" || isPlatformArea ? "ADMIN" : "USER";
  const setupAllowed = isAccessSetupAllowed(pathname);
  const [accessStatus, setAccessStatus] = useState<AccessSetupStatus | null>(null);
  const [accessLoading, setAccessLoading] = useState(true);
  const [accessError, setAccessError] = useState("");
  const [accessNonce, setAccessNonce] = useState(0);
  // 管理员在「站点设置」隐藏的用户侧菜单项（含首页与各分组）：站配置经 SiteBrandProvider 全局透出，保存后即时生效。
  const siteBrand = useSiteBrand();
  const capabilities = useCapabilities();
  const aipddOff = aipddDisabled(capabilities);
  // AIPDD 关闭时，依赖它的业务/社交/撮合入口整体隐藏；直链由页面显示“功能未启用”。
  const aipddHiddenPaths = aipddOff
    ? [
        "/marketing",
        "/supply",
        "/tax",
        "/overseas",
        "/flex",
        "/logistics",
        "/smart",
        "/ip",
        "/legal",
        "/think-tank",
        "/asset",
        "/market",
        "/service-market",
        "/question-hall",
        "/ai-social",
      ]
    : [];
  // 功能开关（§5.10）：登录后拉有效目录，closed 节点的 path 集合用于菜单过滤；身份切换重拉。
  const [closedMenuPaths, setClosedMenuPaths] = useState<string[]>([]);
  useEffect(() => {
    if (!me?.userId) {
      setClosedMenuPaths([]);
      return;
    }
    let alive = true;
    void governanceApi
      .menu()
      .then((nodes) => {
        if (alive)
          setClosedMenuPaths(
            (nodes || [])
              .filter((node) => node.state === "closed" && node.path)
              .map((node) => node.path),
          );
      })
      // fail-open：接口失败保持现有菜单（直链与业务接口另有后端 FEATURE_CLOSED 拦截）
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [me?.userId, identity]);
  const menuRoute = filterClosedMenu(
    withRouteIcons(navigationFor(me, siteBrand.hiddenMenuPaths || []), t),
    // 平台级开关（closedMenuPaths）与用户自定义显隐（hiddenMenuPaths）叠加：两者只收窄菜单，不放开。
    new Set([...closedMenuPaths, ...hiddenMenuPaths, ...aipddHiddenPaths]),
  );
  const aipddGatePath =
    !!pathname &&
    aipddHiddenPaths.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`),
    );
  const aipddPathBlocked = aipddOff && aipddGatePath;
  const aipddNeedsBind =
    !aipddOff &&
    !!capabilities &&
    aipddGatePath &&
    !capabilities.aipdd.business;
  const identityOptions = [
    ...BUSINESS_IDENTITIES,
    ...(isAdmin ? ["PLATFORM_ADMIN"] : []),
  ].map((value) => ({
    value,
    label: identityLabel(value, me?.enterprise?.subjectType),
  }));

  const changeIdentity = async (next: string, destination = "/dashboard") => {
    if (switchingIdentity) return;
    if (!me?.identities.includes(next)) {
      modal.confirm({
        title: `「${identityLabel(next, me?.enterprise?.subjectType)}」身份尚未开通`,
        content: IDENTITY_GUIDE[next] || "该身份尚未开通",
        okText: "去提交材料",
        cancelText: "稍后再说",
        onOk: () => router.push(`/identity?identity=${next}`),
      });
      return;
    }
    try {
      if (next !== identity) await switchIdentity(next);
      window.localStorage.setItem("identity_selected", "1");
      // 回到新身份的驾驶舱，避免停留在原身份的页签或已隐藏模块中。
      router.replace(destination);
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : "身份切换失败，请重试",
      );
    }
  };

  useEffect(() => {
    setPathnameReady(true);
  }, []);

  useEffect(() => {
    if (!me?.userId) return;
    let alive = true;
    setAccessLoading(true);
    setAccessError("");
    setAccessStatus(null);
    void pointsAccessApi
      .setupStatus({ query: { surface: accessSurface } })
      .then((status) => {
        if (alive) setAccessStatus(status);
      })
      .catch((error) => {
        if (alive) {
          setAccessError(error instanceof Error ? error.message : "初始化状态读取失败");
        }
      })
      .finally(() => {
        if (alive) setAccessLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [accessSurface, accessNonce, me?.userId]);

  useEffect(() => {
    const refresh = () => setAccessNonce((value) => value + 1);
    // 只响应站内初始化完成事件；窗口重新获得焦点不再刷新，
    // 避免切回页面时整页 loading 卸载正在填写的表单与弹窗。
    window.addEventListener("access-setup:changed", refresh);
    return () => {
      window.removeEventListener("access-setup:changed", refresh);
    };
  }, []);

  useEffect(() => {
    if (!pathnameReady || !me || accessLoading || accessError || !accessStatus) return;
    if (pathname === "/onboarding") return;
    const flag = `access-onboarding-active:${me.userId}`;
    if (!setupAllowed) {
      if (!accessStatus.completed) {
        window.sessionStorage.setItem(flag, "1");
        router.replace(`/onboarding?surface=${accessSurface}`);
      }
      return;
    }
    if (accessStatus.completed && window.sessionStorage.getItem(flag) === "1") {
      window.sessionStorage.removeItem(flag);
      router.replace(accessSurface === "ADMIN" ? "/admin" : "/dashboard");
    }
  }, [
    accessError,
    accessLoading,
    accessStatus,
    accessSurface,
    me,
    pathname,
    pathnameReady,
    router,
    setupAllowed,
  ]);

  // 新注册账号（一个身份都没开通）：先完成充值或模型配置，再引导提交身份材料。
  useEffect(() => {
    if (!me || isPlatformArea || pathname?.startsWith("/identity")) return;
    if (pathname === "/onboarding" || isAccessSetupAllowed(pathname)) return;
    if (!accessStatus?.completed || me.identities?.length) return;
    const asked = `aiworkin-identity-onboarded:${me.userId}`;
    if (window.sessionStorage.getItem(asked)) return;
    window.sessionStorage.setItem(asked, "1");
    router.replace("/identity?identity=ENTERPRISE_USER");
  }, [accessStatus?.completed, isPlatformArea, me, pathname, router]);

  return (
    <div id="enterprise-pro-layout" className="enterprise-pro-layout">
      <AgentSwitchBanner />
      <IdentitySelectModal />
      <UsageTracker />
      <TermsGate />
      <ProLayout
        {...settings}
        key={identity || "loading"}
        title={siteBrand.siteName || PRODUCT_NAME}
        logo={<BrandLogo src={siteBrand.siteLogo || undefined} />}
        location={{ pathname: pathnameReady ? pathname : "/" }}
        route={menuRoute}
        menu={{ ...settings.menu, defaultOpenAll: false, autoClose: false }}
        bgLayoutImgList={PRO_LAYOUT_BACKGROUNDS}
        menuItemRender={(item, dom) => {
          if (!item.path || item.children?.length) {
            return dom;
          }
          if (/^https?:\/\//.test(item.path)) {
            return (
              <a href={item.path} target="_blank" rel="noreferrer">
                {dom}
              </a>
            );
          }
          return (
            <a
              href={item.path}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                router.push(item.path || "/dashboard");
              }}
            >
              {dom}
            </a>
          );
        }}
        menuProps={{
          onClick: ({ key, domEvent }) => {
            // 菜单容器也响应点击；分组和外链交给各自的默认行为。
            if (
              typeof key !== "string" ||
              !key.startsWith("/") ||
              key.startsWith("/__menu/")
            )
              return;
            if (
              domEvent.metaKey ||
              domEvent.ctrlKey ||
              domEvent.shiftKey ||
              domEvent.altKey
            )
              return;
            domEvent.preventDefault();
            router.push(key);
          },
        }}
        breadcrumbRender={(routers = []) => [
          { path: "/dashboard", title: siteBrand.siteName || PRODUCT_NAME },
          ...routers,
        ]}
        itemRender={(route) => {
          const href =
            "path" in route && typeof route.path === "string"
              ? route.path
              : "/dashboard";
          const title =
            ("title" in route && route.title) ||
            ("breadcrumbName" in route && route.breadcrumbName) ||
            href;
          return <Link href={href || "/dashboard"}>{title}</Link>;
        }}
        actionsRender={() => [
          <OrgContextSwitcher key="org-context" />,
          <PointsBalanceChip key="points" />,
          <LanguageSwitcher key="lang" compact />,
          <NotificationBell key="notifications" />,
          <WechatMpBindingEntry key="wechat-mp" />,
          <ExtensionEntry key="extension" />,
          <ClientDownloadEntries key="client-download" />,
          <Tooltip title={t("帮助中心")} key="help">
            <Button
              type="text"
              size="small"
              icon={<QuestionCircleOutlined />}
              style={{ opacity: 0.65 }}
              onClick={() => router.push("/help")}
              aria-label={t("帮助中心")}
            />
          </Tooltip>,
          <div key="identity" className="workspace-identity">
            <Dropdown
              trigger={["click"]}
              disabled={loading || switchingIdentity || !me}
              menu={{
                className: "workspace-identity-menu",
                selectedKeys: identity ? [identity] : [],
                items: identityOptions.map((option) => ({
                  key: option.value,
                  icon: (
                    <span className="workspace-identity-check">
                      {option.value === identity && <CheckOutlined />}
                    </span>
                  ),
                  label: (
                    <span className="workspace-identity-option">
                      {option.label}
                      {!me?.identities.includes(option.value) && (
                        <span className="text-12 muted">{t("去开通")}</span>
                      )}
                    </span>
                  ),
                })),
                onClick: ({ key }) => void changeIdentity(key),
              }}
            >
              <Button
                type="text"
                className="workspace-identity-trigger"
                aria-label={`当前身份：${identityLabel(identity, me?.enterprise?.subjectType)}，切换身份`}
                aria-haspopup="menu"
                loading={loading || switchingIdentity}
                disabled={loading || switchingIdentity || !me}
                icon={<UserOutlined />}
              >
                <span className="workspace-identity-text">
                  {identityLabel(identity, me?.enterprise?.subjectType)}
                </span>
                <DownOutlined className="workspace-identity-arrow" />
              </Button>
            </Dropdown>
          </div>,
        ]}
        avatarProps={{
          src: me?.avatarUrl || PRO_AVATAR,
          size: "small",
          title: me?.displayName || me?.username || t("未登录"),
          render: (_, avatarChildren) => (
            <Dropdown
              menu={{
                items: [
                  ...(isAdmin && identity !== "PLATFORM_ADMIN"
                    ? [
                        {
                          key: "platform",
                          icon: <AppstoreOutlined />,
                          label: t("切换到平台管理"),
                          disabled: switchingIdentity,
                          onClick: () =>
                            void changeIdentity("PLATFORM_ADMIN", "/dashboard"),
                        },
                        { type: "divider" as const },
                      ]
                    : []),
                  ...(isPlatformArea
                    ? [
                        {
                          key: "back",
                          icon: <AppstoreOutlined />,
                          label: t("返回驾驶舱"),
                          onClick: () => router.push("/dashboard"),
                        },
                        { type: "divider" as const },
                      ]
                    : []),
                  {
                    key: "help",
                    icon: <QuestionCircleOutlined />,
                    label: t("帮助中心"),
                    onClick: () => router.push("/help"),
                  },
                  { type: "divider" },
                  {
                    key: "devices",
                    icon: <DesktopOutlined />,
                    label: t("我的设备"),
                    onClick: () => router.push("/account/devices"),
                  },
                  {
                    key: "security",
                    icon: <SafetyCertificateOutlined />,
                    label: t("账号安全"),
                    onClick: () => router.push("/account/security"),
                  },
                  {
                    key: "identity",
                    icon: <UserOutlined />,
                    label: t("身份与资质"),
                    onClick: () => router.push("/identity"),
                  },
                  {
                    key: "invite",
                    icon: <GiftOutlined />,
                    label: t("邀请注册"),
                    onClick: () => router.push("/invite"),
                  },
                  { type: "divider" },
                  {
                    key: "logout",
                    icon: <LogoutOutlined />,
                    label: t("退出登录"),
                    onClick: logout,
                  },
                ],
              }}
            >
              {avatarChildren}
            </Dropdown>
          ),
        }}
        footerRender={false}
      >
        {loading || switchingIdentity ? (
          <div className="workspace-loading">
            <Spin description={t("正在确认身份…")}>
              <div />
            </Spin>
          </div>
        ) : !me ? (
          <Result
            status="warning"
            title={t("无法确认当前身份")}
            extra={
              <Button onClick={() => window.location.reload()}>
                {t("刷新页面")}
              </Button>
            }
          />
        ) : isPlatformArea && identity !== "PLATFORM_ADMIN" ? (
          <Result
            status="403"
            title={
              isAdmin
                ? t("请切换到平台管理员身份")
                : t("当前身份无法访问平台管理")
            }
            subTitle={t("平台管理使用独立的身份和导航。")}
            extra={
              isAdmin ? (
                <Button
                  type="primary"
                  onClick={() =>
                    void changeIdentity("PLATFORM_ADMIN", pathname)
                  }
                >
                  {t("以平台管理员身份进入")}
                </Button>
              ) : (
                <Button onClick={() => router.replace("/dashboard")}>
                  {t("返回驾驶舱")}
                </Button>
              )
            }
          />
        ) : !setupAllowed && accessError ? (
          <Result
            status="warning"
            title={t("暂时无法确认初始化状态")}
            subTitle={accessError}
            extra={
              <Button type="primary" onClick={() => setAccessNonce((value) => value + 1)}>
                {t("重试")}
              </Button>
            }
          />
        ) : !setupAllowed && (accessLoading || !accessStatus || !accessStatus.completed) ? (
          <div className="workspace-loading">
            <Spin description={t("正在检查使用准备…")}>
              <div />
            </Spin>
          </div>
        ) : aipddPathBlocked ? (
          <Result
            status="info"
            title="功能未启用"
            subTitle="平台管理员未启用 AIPDD 对接，当前入口不可用；本站其他功能不受影响。"
          />
        ) : aipddNeedsBind ? (
          <Result
            status="warning"
            title="需要绑定 AIPDD API Key"
            subTitle="商业社交、业务服务、服务商城与撮合使用你的 AIPDD API Key 作为身份与授权凭据。"
            extra={
              <Link href="/developer/keys#aipdd-key">
                <Button type="primary">去绑定 API Key</Button>
              </Link>
            }
          />
        ) : (
          <Fragment key={`${me.userId}:${identity}`}>{children}</Fragment>
        )}
      </ProLayout>
      <PageAssistant />
    </div>
  );
}
