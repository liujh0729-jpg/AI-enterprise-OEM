import path from "node:path";
import type { NextConfig } from "next";

const backendUrl = process.env.BACKEND_URL || "http://127.0.0.1:1690";

// 目前是 Report-Only：只上报、不拦截。
// 不能直接上强制 CSP 的原因：整个站点 144 个路由都是静态预渲染，而 Next 的 nonce CSP
// 要求全部动态渲染（nonce 在 SSR 时注入），一上强制策略就会把静态化与 CDN 缓存全部打掉；
// 另外 antd 的 cssinjs 与 AntdRegistry 注入的内联 <style> 也要拿到同一个 nonce
// （ConfigProvider 的 csp.nonce），需要一并改造。先观测真实违规，再决定是否走 nonce 或 SRI。
const isDev = process.env.NODE_ENV === "development";
const cspReportOnly = [
  "default-src 'self'",
  // Next 的内联启动脚本与 flight 数据脚本目前没有 nonce，先放行内联；
  // 开发环境 React 调试还依赖 eval。
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  // antd cssinjs 运行时注入内联样式，Tailwind 产物是外链样式表。
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  // globals.css 的 @font-face 指向 mdn.alipayobjects.com。
  "font-src 'self' data: https://mdn.alipayobjects.com",
  "media-src 'self' blob: data:",
  // 业务请求都走同源 /api；开发环境的 HMR 需要 ws。
  `connect-src 'self'${isDev ? " ws://127.0.0.1:* ws://localhost:*" : ""}`,
  // 微信扫码登录把 open.weixin.qq.com 放进 iframe（登录页）。
  "frame-src 'self' https://open.weixin.qq.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // 故意不写 frame-ancestors：embed/* 是给外部站点嵌入用的，是否禁止要看部署形态。
].join("; ");

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // 关闭开发环境的 Next.js 指示器（左下角那个 N 浮层）
  devIndicators: false,
  experimental: {
    // dev 的 Turbopack 落盘缓存会持续膨胀（本机曾涨到 87GB），且 SST 文件被回收/占用后
    // 启动会直接 panic（Unable to open static sorted file ... os error 2），
    // 表现为编译 worker 反复重启，最终抛出「Jest worker encountered N child process exceptions」。
    // 改走内存缓存：重启慢一些，但不会再有脏缓存引发的崩溃。
    turbopackFileSystemCacheForDev: false,
  },
  turbopack: {
    root: path.resolve(__dirname, ".."),
  },
  // 本机开发没有 Nginx 时，让 Next 自己把同源 /api/* 透传给 Hono 后端。
  // 生产由 Nginx 先把 /api/* 交给 Hono，Next 收不到这些请求，故此处仅在非生产生效。
  async rewrites() {
    // 活码落地页 `/s/:code` 始终转发给后端（客户 CDN 只改回源 Host，不需要配 URL 改写）
    // GEO 独立站的本站路径 `/geo-site/:slug/*` 同理：主站域名下也能看整个站点，
    // 生产环境泛子域/自定义域名由 Nginx 直接交给后端按 Host 反查，不经过 Next。
    const publicPaths = [
      { source: "/s/:code", destination: `${backendUrl}/api/public/lk/s/:code` },
      { source: "/geo-site/:slug", destination: `${backendUrl}/geo-site/:slug` },
      // 子页面与爬虫三件套（robots/sitemap/llms）都走同一条：整站是多页结构
      {
        source: "/geo-site/:slug/:path*",
        destination: `${backendUrl}/geo-site/:slug/:path*`,
      },
    ];
    if (process.env.NODE_ENV === "production") return publicPaths;
    return [
      ...publicPaths,
      { source: "/api/:path*", destination: `${backendUrl}/api/:path*` },
      // 模型广场的 OpenAI 兼容网关挂在后端根路径 /v1，本机没有 Nginx 时也透传，
      // 这样页面里给出的调用示例可以直接跑通。
      { source: "/v1/:path*", destination: `${backendUrl}/v1/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy-Report-Only",
            value: cspReportOnly,
          },
        ],
      },
    ];
  },
  // 平台管理后台入口落到侧栏菜单的第一个板块（板块清单见 src/config/routes.ts 的 ADMIN_SECTIONS）
  async redirects() {
    return [
      { source: "/admin", destination: "/admin/users", permanent: false },
      // 平台数据总览已并入驾驶舱，旧地址重定向避免站内收藏/历史链接失效
      { source: "/admin/overview", destination: "/dashboard", permanent: false },
      // AIPDD Key 绑定已并入「模型服务 → API Key 管理」，旧地址重定向避免站内收藏/历史链接失效
      {
        source: "/developer/aipdd",
        destination: "/developer/keys",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
