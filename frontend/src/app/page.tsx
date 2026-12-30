import { redirect } from "next/navigation";
import { homepageCustomSiteEntryHref } from "@/api/homepage";
import { fetchHomepageSettings } from "@/lib/homepage-server";
import { HomeLanding } from "./_components/home-landing";

// 首页模式（本站动态生成首页 / 自定义html官网）由后台实时控制：
// 必须动态渲染，不能在建站时静态预渲染，否则切换模式后首页不生效。
export const dynamic = "force-dynamic";

/**
 * 官网首页（服务端组件）：
 * 1. 服务端读取首页设置，若选择「自定义html官网」且已上传 zip 包，直接在服务端重定向到自定义官网入口，
 *    浏览器第一次请求就落到目标页面，不会先渲染内置官网再客户端跳转（避免客户看到闪烁 / 旧官网）。
 * 2. 其余情况渲染内置落地页，并把首屏配置直接传入客户端组件，避免客户端再请求一次。
 */
export default async function HomePage() {
  const config = await fetchHomepageSettings();
  if (config.mode === "custom" && config.customSite.uploaded) {
    // 跳到入口文件（默认 index.html）而不是目录前缀：Next 会把带末尾斜杠的路径 308 规范化去掉斜杠，
    // 目录地址下的相对资源（assets/css/...）会解析到上一级而 404、页面丢样式。
    redirect(homepageCustomSiteEntryHref(config.customSite.entry));
  }
  return <HomeLanding initialConfig={config} />;
}
