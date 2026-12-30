import {
  apiEnvelope,
  homepageLeadKeyStatusSchema,
  homepageSettingsSchema,
  z,
  type HomepageLeadKeyStatus,
  type HomepageLeadSubmit,
  type HomepageSettings,
} from "@enterprise/contracts";
import { http, type HttpOptions } from "./http";

const envelope = apiEnvelope(homepageSettingsSchema);
const customSiteEnvelope = apiEnvelope(homepageSettingsSchema.shape.customSite);
const leadKeyStatusEnvelope = apiEnvelope(homepageLeadKeyStatusSchema);
const leadSubmitEnvelope = apiEnvelope(
  z.object({ received: z.boolean(), id: z.number() }),
);

async function unwrap(
  path: string,
  options: HttpOptions = {},
): Promise<HomepageSettings> {
  const result = await http(path, envelope, options);
  return result.data.data as HomepageSettings;
}

async function unwrapCustomSite(
  path: string,
  options: HttpOptions = {},
): Promise<HomepageSettings["customSite"]> {
  const result = await http(path, customSiteEnvelope, options);
  return result.data.data as HomepageSettings["customSite"];
}

async function unwrapLeadKeyStatus(
  path: string,
  options: HttpOptions = {},
): Promise<HomepageLeadKeyStatus> {
  const result = await http(path, leadKeyStatusEnvelope, options);
  return result.data.data as HomepageLeadKeyStatus;
}

/** 自定义html官网的公开访问前缀：后端按路径读取上传 zip 解压后的静态文件。 */
export const HOMEPAGE_CUSTOM_SITE_PREFIX = "/api/public/homepage-site/";
/** 自定义html官网样例 zip 包下载地址（含 index.html / assets / README）。 */
export const HOMEPAGE_SAMPLE_ZIP_HREF =
  "/api/public/homepage-site-sample.zip";
/** 内置首页「留线索」公开提交接口（访客免登录，后台用配置的 ek_ Key 写入 CRM）。 */
export const HOMEPAGE_LEAD_SUBMIT_HREF = "/api/public/homepage/lead";

/**
 * 自定义官网入口地址：指向具体入口文件（默认 index.html），避免只访问目录时
 * 被框架去掉末尾斜杠，导致页面里的相对资源（assets/...）解析到上一级而 404。
 */
export function homepageCustomSiteEntryHref(entry?: string): string {
  const safe = String(entry || "index.html")
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  return `${HOMEPAGE_CUSTOM_SITE_PREFIX}${safe}`;
}

/** 官网首页配置：公开读取 + 平台管理员维护（系统设置 → 首页设置）。 */
export const homepageApi = {
  view: (options?: HttpOptions) => unwrap("/api/homepage", options),
  adminGet: (options?: HttpOptions) =>
    unwrap("/api/backend/enterprise/admin/homepage", options),
  adminSave: (body: HomepageSettings, options?: HttpOptions) =>
    unwrap("/api/backend/enterprise/admin/homepage", {
      ...options,
      method: "PUT",
      body,
    }),
  /** 上传自定义html官网 zip 包（覆盖旧官网），返回解压后的状态。 */
  adminUploadCustomSite: (file: File, options?: HttpOptions) => {
    const form = new FormData();
    form.append("file", file);
    return unwrapCustomSite(
      "/api/backend/enterprise/admin/homepage/custom-site",
      {
        ...options,
        method: "POST",
        body: form,
        timeoutMs: 180000,
      },
    );
  },
  /** 删除已上传的自定义html官网文件。 */
  adminRemoveCustomSite: (options?: HttpOptions) =>
    unwrapCustomSite(
      "/api/backend/enterprise/admin/homepage/custom-site",
      { ...options, method: "DELETE" },
    ),
  /** 首页「留线索」CRM API Key 当前状态（只回脱敏值）。 */
  adminLeadKeyStatus: (options?: HttpOptions) =>
    unwrapLeadKeyStatus("/api/backend/enterprise/admin/homepage/lead-key", options),
  /** 保存首页「留线索」CRM API Key（明文只提交一次）。 */
  adminSaveLeadKey: (apiKey: string, options?: HttpOptions) =>
    unwrapLeadKeyStatus("/api/backend/enterprise/admin/homepage/lead-key", {
      ...options,
      method: "PUT",
      body: { apiKey },
    }),
  /** 清除首页「留线索」CRM API Key。 */
  adminClearLeadKey: (options?: HttpOptions) =>
    unwrapLeadKeyStatus("/api/backend/enterprise/admin/homepage/lead-key", {
      ...options,
      method: "DELETE",
    }),
  /**
   * 内置首页「留线索」表单提交（公开访客）。
   * 后端用后台配置的 ek_ API Key 写入该账号自己的 CRM；未配置 Key 时返回业务错误。
   */
  submitLead: async (
    body: HomepageLeadSubmit,
    options?: HttpOptions,
  ): Promise<{ received: boolean; id: number }> => {
    const result = await http(HOMEPAGE_LEAD_SUBMIT_HREF, leadSubmitEnvelope, {
      ...options,
      method: "POST",
      body,
    });
    const data = result.data.data as { received: boolean; id: number } | null;
    return data ?? { received: false, id: 0 };
  },
};
