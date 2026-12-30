import type { Context } from 'hono';
import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { randomBytes } from 'node:crypto';
import { endpoints, z } from '@enterprise/contracts';
import { ok } from '../common/api';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import type { CurrentUser } from '../auth/current-user';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { serializeResponse } from '../http/response';
import { errorResponse } from '../http/route-groups/common';
import {
  SiteSettingsService,
  SUPPORTED_LANGUAGES,
} from './site-settings.service';
import {
  HomepageSettingsService,
  HOMEPAGE_CUSTOM_ZIP_MAX_BYTES,
  type HomepageSettings,
} from './homepage-settings.service';
import { HomepageLeadService } from './homepage-lead.service';
import {
  homepageLeadSubmitSchema,
  homepageLeadApiKeySchema,
} from '@enterprise/contracts';
import { RateWindow } from '../common/rate-window';
import {
  buildHomepageSampleZip,
  HOMEPAGE_SAMPLE_ZIP_NAME,
  HOMEPAGE_SAMPLE_ZIP_PATH,
} from './homepage-sample';
import { ExtensionEntryService } from './extension-entry.service';
import type { ExtensionCatalogService } from './extension-catalog.service';
import { ContactPageService } from './contact-page.service';

export class PlatformModule {
  readonly site: SiteSettingsService;
  readonly homepage: HomepageSettingsService;
  /** 首页「留线索」板块：用后台配置的 ek_ API Key 写入该账号自己的 CRM。 */
  readonly homepageLead: HomepageLeadService;
  readonly contact: ContactPageService;
  readonly extension: ExtensionEntryService;
  readonly catalog: ExtensionCatalogService;
  /** 站点素材上传要落系统资产台账（按管理员账号归属）。 */
  readonly services: Services;
  /** 首页留线索公开提交的按 IP 限流（每分钟 20 次）。 */
  readonly leadRate = new RateWindow(20, 60_000);

  constructor(services: Services) {
    this.services = services;
    this.site = new SiteSettingsService(services.prisma);
    this.homepageLead = new HomepageLeadService(
      services.prisma,
      services.users,
      services.controllers?.crmController?.leadsService,
    );
    this.homepage = new HomepageSettingsService(services.prisma, () =>
      this.homepageLead.status(),
    );
    this.contact = new ContactPageService(services.prisma);
    this.extension = new ExtensionEntryService(services.prisma, this.site);
    // 复用服务容器里的单例：派发链路（获客插件/分发）与后台管理必须看到同一份能力状态。
    this.catalog = services.extensionCatalog;
  }
}

export function createPlatformModule(services: Services): PlatformModule {
  return new PlatformModule(services);
}

/** 公开路由（挂在根 app，与 /api/auth/* 同通道，不走业务鉴权）：前端 SSR 读取。 */
export function registerPlatformPublicRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: PlatformModule,
) {
  app.get('/api/site-config', async (c) =>
    c.json(ok(await module.site.view())),
  );
  // 官网首页（静态落地页）的可编辑内容：未登录也要能读，缺失时返回内置默认。
  // 公开视图不含 API Key 脱敏串，只回 apiKeyReady（是否已配置可用 Key）。
  app.get('/api/homepage', async (c) =>
    c.json(ok(await module.homepage.viewPublic())),
  );
  // 内置首页「留线索」板块表单提交（公开访客）：用后台配置的 ek_ API Key 写入该账号自己的 CRM。
  app.post('/api/public/homepage/lead', async (c) => {
    const ip = clientIp(c);
    module.leadRate.consume(`homepage-lead:${ip}`, '提交太频繁，请稍后再试');
    const parsed = homepageLeadSubmitSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        first?.message || '留资信息格式不正确',
      );
    }
    const settings = await module.homepage.viewPublic();
    const lead = await module.homepageLead.submit(
      parsed.data,
      settings.lead.source,
      {
        ip,
        userAgent: c.req.header('user-agent') || '',
      },
    );
    return c.json(ok({ received: true, id: lead.id }));
  });
  // 联系我们（公开富文本页）：未登录访客可读。
  app.get('/api/contact-page', async (c) =>
    c.json(ok(await module.contact.view())),
  );
  // 自定义 html 官网样例 zip 包下载（首页设置 → 自定义html官网 下方）：
  // 现场生成含 index.html / assets / README 的最小可运行样例，供管理员参考结构与相对路径。
  app.get(HOMEPAGE_SAMPLE_ZIP_PATH, () => {
    const bytes = buildHomepageSampleZip();
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${HOMEPAGE_SAMPLE_ZIP_NAME}"`,
        'Content-Length': String(bytes.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  });
  // 自定义 html 官网（首页设置 → 自定义html官网）：未登录访客直接读取 zip 解压后的静态文件。
  // 只读该目录，禁止目录穿越，元数据文件不可见；空路径与 `/` 落到入口文件。
  app.get('/api/public/homepage-site/*', async (c) => {
    const prefix = '/api/public/homepage-site/';
    const requestPath = c.req.path;
    const relative = requestPath.startsWith(prefix)
      ? requestPath.slice(prefix.length)
      : '';
    const hit = relative
      ? module.homepage.readCustomSiteFile(relative)
      : module.homepage.readCustomSiteFile(
          (await module.homepage.view()).customSite.entry || 'index.html',
        );
    if (!hit) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    const contentType = homepageContentType(hit.filePath);
    // 目录 / 裸路径请求没有文件名结尾，相对资源会解析到上一级：给 HTML 注入 <base href>
    // 让 `assets/...` 回到官网根目录；直接请求 `index.html` 等文件时不注入，
    // 保持页面内 `#锚点` 只滚动不跳转的原生行为。
    const isDirectoryRequest = !relative || relative.endsWith('/');
    const body =
      contentType.startsWith('text/html') && isDirectoryRequest
        ? injectBaseHref(
            hit.content.toString('utf8'),
            homepageBaseHref(requestPath, prefix),
          )
        : new Uint8Array(hit.content);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
      },
    });
  });
}

/**
 * 自定义官网页面的 `<base href>`：取所请求 HTML 所在目录（以 `/` 结尾）。
 * 页面里的相对资源（`assets/css/...`）因此始终解析到 `/api/public/homepage-site/...`，
 * 即使访客从 `/api/public/homepage-site`（无末尾斜杠）进入也不会把资源解析到上一级。
 */
function homepageBaseHref(requestPath: string, prefix: string): string {
  const path = String(requestPath || '')
    .split(/[?#]/)[0]
    .replace(/\\/g, '/');
  if (!path.startsWith(prefix)) return prefix;
  const slash = path.lastIndexOf('/');
  const dir = slash >= prefix.length - 1 ? path.slice(0, slash + 1) : prefix;
  return dir.replace(/\/+$/, '/') || prefix;
}

/** 在 HTML 的 `<head>` 开头注入 `<base href>`；页面已自带 `<base>` 时原样返回。 */
function injectBaseHref(html: string, baseHref: string): string {
  if (/<base[\s>]/i.test(html)) return html;
  const tag = `<base href="${baseHref
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')}"/>`;
  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  const markdown = /<html\b[^>]*>/i.exec(html);
  if (markdown) {
    const at = markdown.index + markdown[0].length;
    return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
  }
  return `${tag}${html}`;
}

/** 公开请求的来源 IP（经过反向代理时取第一个转发地址）。 */
function clientIp(c: Context<ApiEnv>): string {
  return (
    (c.req.header('x-forwarded-for') || '').split(',')[0].trim() ||
    c.req.header('x-real-ip') ||
    '0.0.0.0'
  );
}

/** 自定义官网静态文件的 Content-Type：按扩展名判定，未知类型按二进制下载不内联执行。 */
function homepageContentType(filePath: string): string {
  const ext = String(filePath || '')
    .toLowerCase()
    .split('.')
    .pop();
  const map: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'application/javascript; charset=utf-8',
    mjs: 'application/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    pdf: 'application/pdf',
  };
  return (ext && map[ext]) || 'application/octet-stream';
}

/** 管理端路由（挂在 business，经统一鉴权中间件；全部要求平台管理员身份）。 */
export function registerPlatformAdminRoutes(
  app: OpenAPIHono<ApiEnv>,
  module: PlatformModule,
  requireAdmin: (user: CurrentUser) => void,
) {
  const userOf = (c: Context<ApiEnv>): CurrentUser => {
    const user = c.get('user');
    if (!user) throw new BusinessException(ErrorCode.UNAUTHORIZED, '请先登录');
    return user;
  };
  const json = (c: Context<ApiEnv>, data: unknown, message = 'ok') =>
    c.json(ok(data, message));

  // ---------- 顶部统一浏览器插件入口 ----------
  // 登录用户都能读；管理员关闭总开关或平台未发布插件包时 enabled=false，前台不渲染图标。
  app.get('/enterprise/extension/info', async (c) => {
    const forwardedProto = c.req
      .header('x-forwarded-proto')
      ?.split(',')[0]
      .trim();
    const forwardedHost = c.req
      .header('x-forwarded-host')
      ?.split(',')[0]
      .trim();
    const url = new URL(c.req.url);
    const proto = forwardedProto || url.protocol.replace(':', '');
    const host = forwardedHost || c.req.header('host') || url.host;
    return json(c, await module.extension.view(`${proto}://${host}`));
  });

  // ---------- 统一插件能力目录（§10.7） ----------
  // 登录用户可读：前端顶部入口、营销工具页与 MCP 读同一份能力清单 + 发布信息。
  {
    const endpoint = endpoints['Extension_catalog'];
    app.openapi(
      createRoute({
        method: endpoint.method,
        path: endpoint.path,
        operationId: 'Extension_catalog',
        tags: ['Extension'],
        request: { params: endpoint.params, query: endpoint.query },
        responses: {
          200: {
            description: 'Success',
            content: { 'application/json': { schema: endpoint.response } },
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          500: errorResponse,
        },
      }),
      async (c) =>
        c.json(
          serializeResponse(
            endpoint.response,
            ok(await module.catalog.catalog()),
          ),
          200,
        ),
    );
  }
  // 平台管理员维护单个能力的启用 / 灰度 / 强制升级 / 下线。
  {
    const endpoint = endpoints['Extension_capabilitySave'];
    app.openapi(
      createRoute({
        method: endpoint.method,
        path: endpoint.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}'),
        operationId: 'Extension_capabilitySave',
        tags: ['Extension'],
        request: {
          params: endpoint.params,
          body: {
            required: true,
            content: { 'application/json': { schema: endpoint.body } },
          },
        },
        responses: {
          200: {
            description: 'Success',
            content: { 'application/json': { schema: endpoint.response } },
          },
          400: errorResponse,
          401: errorResponse,
          403: errorResponse,
          404: errorResponse,
          500: errorResponse,
        },
      }),
      async (c) => {
        const actor = userOf(c);
        requireAdmin(actor);
        const result = await module.catalog.save(
          c.req.valid('param').key,
          c.req.valid('json'),
          actor.userId,
        );
        return c.json(serializeResponse(endpoint.response, ok(result)), 200);
      },
    );
  }

  // ---------- 站点设置 ----------
  app.get('/enterprise/admin/site-settings', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.site.view());
  });
  app.put('/enterprise/admin/site-settings', async (c) => {
    requireAdmin(userOf(c));
    const body = z
      .object({
        siteName: z.string().max(120).optional(),
        siteLogo: z.string().max(512).optional(),
        siteDesc: z.string().max(500).optional(),
        icpRecord: z.string().max(128).optional(),
        footerLinks: z
          .array(
            z.object({ label: z.string().max(64), url: z.string().max(512) }),
          )
          .max(20)
          .optional(),
        aipddReferralCode: z.string().max(64).optional(),
        hiddenMenuPaths: z.array(z.string().max(512)).max(128).optional(),
        // 业务服务板块页签显隐：token = `<板块>:<角色>`，白名单与归一化在 service 里做
        hiddenBoardTabs: z.array(z.string().max(64)).max(64).optional(),
        defaultLanguage: z.enum(SUPPORTED_LANGUAGES).optional(),
        // 站点对外地址：宽松收进来（含空串＝清空），协议/域名合法性与归一化在 service 里做
        siteUrl: z.string().max(512).optional(),
        // 顶部统一 Chrome 插件入口总开关：关掉后所有用户都看不到入口图标
        extensionEntryEnabled: z.boolean().optional(),
        // 下载地址：手机端（AWBot）、桌面端（AWBotDSH）、Chrome 插件，官网与管理后台的下载页按此跳转；留空＝暂未提供，归一化在 service 里做
        mobileDownloadUrl: z.string().max(512).optional(),
        pcDownloadUrl: z.string().max(512).optional(),
        chromeDownloadUrl: z.string().max(512).optional(),
      })
      .parse(await c.req.json());
    return json(c, await module.site.save(body), '站点设置已保存');
  });

  // ---------- 首页设置（系统设置 → 首页设置页签） ----------
  app.get('/enterprise/admin/homepage', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.homepage.view());
  });
  app.put('/enterprise/admin/homepage', async (c) => {
    requireAdmin(userOf(c));
    // 逐字段归一化在 service 内完成（脏值回落默认），这里只收对象。
    const body = z
      .object({})
      .passthrough()
      .parse(await c.req.json()) as Partial<HomepageSettings>;
    return json(c, await module.homepage.save(body), '首页设置已保存');
  });

  /** 首页设置 → 自定义html官网：上传 zip 包，解压覆盖旧官网。 */
  app.post('/enterprise/admin/homepage/custom-site', async (c) => {
    requireAdmin(userOf(c));
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '请选择要上传的 zip 包',
      );
    }
    if (!/\.zip$/i.test(file.name || '')) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '仅支持 .zip 格式的官网压缩包',
      );
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length > HOMEPAGE_CUSTOM_ZIP_MAX_BYTES) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `zip 包超过 ${Math.round(HOMEPAGE_CUSTOM_ZIP_MAX_BYTES / 1024 / 1024)}MB 上限`,
      );
    }
    const customSite = await module.homepage.saveCustomSite(bytes, file.name);
    return json(c, customSite, '自定义官网已上传');
  });

  /** 首页设置 → 自定义html官网：删除已上传的 zip 解压文件。 */
  app.delete('/enterprise/admin/homepage/custom-site', (c) => {
    requireAdmin(userOf(c));
    const customSite = module.homepage.removeCustomSite();
    return json(c, customSite, '自定义官网已删除');
  });

  /** 首页设置 → 留线索：读取 CRM API Key 配置状态（只回脱敏值，永不回显明文）。 */
  app.get('/enterprise/admin/homepage/lead-key', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.homepageLead.status());
  });
  /** 首页设置 → 留线索：保存（或传入空串清除）CRM API Key，保存前校验是有效的 ACTIVE ek_ Key。 */
  app.put('/enterprise/admin/homepage/lead-key', async (c) => {
    requireAdmin(userOf(c));
    const body = homepageLeadApiKeySchema.parse(await c.req.json());
    if (!body.apiKey) {
      return json(
        c,
        await module.homepageLead.clearApiKey(),
        'CRM API Key 已清除',
      );
    }
    return json(
      c,
      await module.homepageLead.saveApiKey(body.apiKey),
      'CRM API Key 已保存',
    );
  });
  /** 首页设置 → 留线索：清除已配置的 CRM API Key。 */
  app.delete('/enterprise/admin/homepage/lead-key', async (c) => {
    requireAdmin(userOf(c));
    return json(
      c,
      await module.homepageLead.clearApiKey(),
      'CRM API Key 已清除',
    );
  });

  // ---------- 联系我们（系统设置 → 联系我们页签；公开页 /contact） ----------
  app.get('/enterprise/admin/contact-page', async (c) => {
    requireAdmin(userOf(c));
    return json(c, await module.contact.view());
  });
  app.put('/enterprise/admin/contact-page', async (c) => {
    const actor = userOf(c);
    requireAdmin(actor);
    const body = z
      .object({
        title: z.string().max(120).optional(),
        html: z.string().max(200_000).optional(),
      })
      .parse(await c.req.json());
    return json(c, await module.contact.save(body), '联系我们已保存');
  });

  /** 站点素材上传（联系我们富文本插图 / 附件）：仅平台管理员，落本站 OSS 并登记资产台账。 */
  app.post('/enterprise/admin/site-media', async (c) => {
    const actor = userOf(c);
    requireAdmin(actor);
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请选择要上传的文件');
    }
    const type = SITE_MEDIA_TYPES[file.type || ''];
    if (!type) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '仅支持图片（jpg/png/webp/gif）与常见附件（pdf/doc/docx/xls/xlsx/txt/zip）',
      );
    }
    const limit = type.image ? 5 * 1024 * 1024 : 20 * 1024 * 1024;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!bytes.length || bytes.length > limit) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `${type.image ? '图片' : '附件'}为空或超过 ${type.image ? '5MB' : '20MB'} 上限`,
      );
    }
    const name = `${Date.now()}-${randomBytes(4).toString('hex')}${type.ext}`;
    const stored = await module.services.systemAsset.put({
      ownerUserId: actor.userId,
      path: `enterprise/site-media/${name}`,
      bytes,
      name,
      assetType: type.image ? 'image' : 'file',
      bizRef: 'contact-page',
    });
    return json(c, {
      key: stored.key,
      url: stored.url,
      fileName: file.name || name,
    });
  });
}

const SITE_MEDIA_TYPES: Record<string, { ext: string; image: boolean }> = {
  'image/jpeg': { ext: '.jpg', image: true },
  'image/png': { ext: '.png', image: true },
  'image/webp': { ext: '.webp', image: true },
  'image/gif': { ext: '.gif', image: true },
  'application/pdf': { ext: '.pdf', image: false },
  'application/msword': { ext: '.doc', image: false },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    ext: '.docx',
    image: false,
  },
  'application/vnd.ms-excel': { ext: '.xls', image: false },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    ext: '.xlsx',
    image: false,
  },
  'text/plain': { ext: '.txt', image: false },
  'application/zip': { ext: '.zip', image: false },
};
