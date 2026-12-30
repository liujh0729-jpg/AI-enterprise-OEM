import {
  DEFAULT_HOMEPAGE,
  homepageSettingsSchema,
  type HomepageSettings,
} from "@enterprise/contracts";
import { serverGetJson } from "@/api/http";

/**
 * 服务端（Next.js SSR / RSC）读取首页配置：经统一传输层请求后端 `/api/homepage`。
 * 首页模式（本站动态生成首页 / 自定义html官网）由后台实时控制，所以不缓存、每次请求都读；
 * 后端不可达或响应不符合约定时回落到内置默认，保证首页不白屏。
 *
 * @returns 首页设置（含 mode / customSite）。
 */
export async function fetchHomepageSettings(): Promise<HomepageSettings> {
  const settings = await serverGetJson("/api/homepage", homepageSettingsSchema);
  return settings ?? DEFAULT_HOMEPAGE;
}
