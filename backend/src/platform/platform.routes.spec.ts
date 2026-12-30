import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAPIHono } from '@hono/zod-openapi';
import { extractZipBufferToDir } from '../miniprogram/zip-extract';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { stub } from '../../test/doubles';
import type { CurrentUser } from '../auth/current-user';
import { createPlatformModule } from './platform.routes';
import {
  registerPlatformAdminRoutes,
  registerPlatformPublicRoutes,
} from './platform.routes';
import { handleError } from '../http/error-handler';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { buildStoreZip } from '../private-mini/package-builder';
import { HOMEPAGE_SAMPLE_LEAD_API } from './homepage-sample';

const admin = stub<CurrentUser>({
  userId: 'admin-1',
  role: 'admin',
  isAdmin: () => true,
});
const visitor = stub<CurrentUser>({
  userId: 'user-1',
  role: 'user',
  isAdmin: () => false,
});

function build(
  options: {
    user?: CurrentUser;
    activeApiKeyUserId?: string | null;
    createLead?: jest.Mock;
  } = {},
) {
  const store = new Map<string, string>();
  const createLead = options.createLead ?? jest.fn(async () => ({ id: 101 }));
  const prisma = stub<Services['prisma']>({
    systemSetting: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        store.has(where.key)
          ? { key: where.key, value: store.get(where.key) }
          : null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { value: string };
        update: { value: string };
      }) => {
        store.set(where.key, create?.value ?? update.value);
        return { key: where.key, value: store.get(where.key) };
      },
      delete: async ({ where }: { where: { key: string } }) => {
        store.delete(where.key);
        return { key: where.key, value: '' };
      },
    },
    apiKey: {
      findFirst: async ({
        where,
      }: {
        where: { keyHash?: string; status?: string };
      }) => {
        if (options.activeApiKeyUserId === null) return null;
        if (!where.keyHash || where.status !== 'ACTIVE') return null;
        return { id: 24, userId: options.activeApiKeyUserId ?? 'owner-9' };
      },
    },
  });
  const services = stub<Services>({
    prisma,
    extensionCatalog: {} as Services['extensionCatalog'],
    users: {
      requireActiveUser: jest.fn(async () => ({
        id: 'owner-9',
        enabled: true,
      })),
    } as unknown as Services['users'],
    controllers: {
      crmController: { leadsService: { create: createLead } },
    } as unknown as Services['controllers'],
  });
  const module = createPlatformModule(services);
  const app = new OpenAPIHono<ApiEnv>();
  app.onError(handleError);
  app.use('*', async (c, next) => {
    c.set('user', options.user ?? admin);
    await next();
  });
  registerPlatformPublicRoutes(app, module);
  registerPlatformAdminRoutes(app, module, (user) => {
    if (!user.isAdmin()) {
      throw new BusinessException(ErrorCode.ROLE_MISMATCH, '需要平台管理员');
    }
  });
  return { app, module, store, createLead };
}

function zipOf(files: Record<string, string>): Buffer {
  const mtime = new Date('2026-01-01T00:00:00Z');
  return buildStoreZip(
    Object.entries(files).map(([name, content]) => ({
      name,
      content: Buffer.from(content),
      mtime,
    })),
  );
}

function zipForm(bytes: Buffer, name = 'site.zip'): FormData {
  const form = new FormData();
  form.append(
    'file',
    new File([new Uint8Array(bytes)], name, { type: 'application/zip' }),
  );
  return form;
}

describe('平台首页设置 · 自定义html官网', () => {
  const dirs: string[] = [];
  const previous = process.env.HOMEPAGE_CUSTOM_SITE_DIR;
  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'platform-homepage-'));
    dirs.push(dir);
    process.env.HOMEPAGE_CUSTOM_SITE_DIR = join(dir, 'site');
  });
  afterEach(async () => {
    for (const item of dirs.splice(0)) {
      await rm(item, { recursive: true, force: true });
    }
    if (previous === undefined) delete process.env.HOMEPAGE_CUSTOM_SITE_DIR;
    else process.env.HOMEPAGE_CUSTOM_SITE_DIR = previous;
  });

  it('公开读取 /api/homepage 返回默认 builtin 与未上传的 customSite', async () => {
    const { app } = build();
    const res = await app.request('/api/homepage');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      code: number;
      data: { mode: string; customSite: { uploaded: boolean } };
    };
    expect(body.code).toBe(0);
    expect(body.data.mode).toBe('builtin');
    expect(body.data.customSite.uploaded).toBe(false);
  });

  it('管理员上传 zip 后可选择 custom 模式，公开路由按路径返回文件与 Content-Type', async () => {
    const { app } = build();
    const upload = await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: zipForm(
        zipOf({
          'index.html': '<h1>自定义官网</h1>',
          'css/site.css': 'body{color:red}',
          'js/app.js': 'console.log(1)',
        }),
      ),
    });
    expect(upload.status).toBe(200);
    expect(await upload.json()).toMatchObject({
      code: 0,
      data: {
        uploaded: true,
        fileName: 'site.zip',
        fileCount: 3,
        entry: 'index.html',
      },
    });

    const save = await app.request('/enterprise/admin/homepage', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'custom' }),
    });
    expect(save.status).toBe(200);
    expect(((await save.json()) as { data: { mode: string } }).data.mode).toBe(
      'custom',
    );

    const index = await app.request('/api/public/homepage-site/index.html');
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(await index.text()).toBe('<h1>自定义官网</h1>');

    const css = await app.request('/api/public/homepage-site/css/site.css');
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toBe('body{color:red}');

    const js = await app.request('/api/public/homepage-site/js/app.js');
    expect(js.headers.get('content-type')).toContain('javascript');
    expect(await js.text()).toBe('console.log(1)');

    // 空路径落到入口文件，并注入 base href 让相对资源解析回官网根目录
    const root = await app.request('/api/public/homepage-site');
    expect(root.status).toBe(200);
    expect(await root.text()).toBe(
      '<base href="/api/public/homepage-site/"/><h1>自定义官网</h1>',
    );
  });

  it('目录请求的 HTML 注入 <base href>：<head> 内插入、按所在目录计算、已有 base 不重复、css/js 与具体文件请求不改写', async () => {
    const { app } = build();
    await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: zipForm(
        zipOf({
          'index.html':
            '<!DOCTYPE html><html><head><meta charset="utf-8"/><link rel="stylesheet" href="assets/css/site.css"/></head><body>x</body></html>',
          'pages/home.html':
            '<html><head><title>pages</title></head><body>pages</body></html>',
          'pages/index.html':
            '<html><head><title>pages-index</title></head><body>pages-index</body></html>',
          'exists.html':
            '<html><head><base href="/custom/"/></head><body>y</body></html>',
          'assets/css/site.css': 'body{color:red}',
        }),
      ),
    });
    // 目录请求（无文件名）：在 <head> 开头注入官网根目录的 base
    const root = await app.request('/api/public/homepage-site');
    expect(root.status).toBe(200);
    const rootHtml = await root.text();
    expect(rootHtml).toContain(
      '<head><base href="/api/public/homepage-site/"/><meta charset="utf-8"/>',
    );
    expect(rootHtml).toContain(
      '<link rel="stylesheet" href="assets/css/site.css"/>',
    );
    expect(rootHtml).toContain('<body>x</body>');

    // 子目录目录请求（带末尾斜杠）：按所在目录注入
    const pagesDir = await app.request('/api/public/homepage-site/pages/');
    expect(pagesDir.status).toBe(200);
    expect(await pagesDir.text()).toContain(
      '<head><base href="/api/public/homepage-site/pages/"/>',
    );

    // 直接请求具体文件（index.html / pages/home.html）：原样返回不注入，
    // 页面内相对资源按地址自身目录解析，`#锚点` 也不受 base 影响。
    expect(
      await (await app.request('/api/public/homepage-site/index.html')).text(),
    ).toBe(
      '<!DOCTYPE html><html><head><meta charset="utf-8"/><link rel="stylesheet" href="assets/css/site.css"/></head><body>x</body></html>',
    );
    expect(
      await (
        await app.request('/api/public/homepage-site/pages/home.html')
      ).text(),
    ).toBe('<html><head><title>pages</title></head><body>pages</body></html>');

    // 页面自带 <base> 时目录请求也不重复注入
    const exists = await app.request('/api/public/homepage-site/exists.html');
    expect(await exists.text()).toBe(
      '<html><head><base href="/custom/"/></head><body>y</body></html>',
    );

    // 非 HTML 资源不改写
    const css = await app.request(
      '/api/public/homepage-site/assets/css/site.css',
    );
    expect(await css.text()).toBe('body{color:red}');
  });

  it('路径穿越、元数据文件与不存在的文件都返回 404', async () => {
    const { app } = build();
    await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: zipForm(zipOf({ 'index.html': 'x' })),
    });
    for (const path of [
      '/api/public/homepage-site/../secret.txt',
      '/api/public/homepage-site/..%2Fsecret.txt',
      '/api/public/homepage-site/.homepage-site.json',
      '/api/public/homepage-site/missing.html',
    ]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
    }
  });

  it('非管理员（未上传 / 非平台管理员）上传与删除都被拒绝，且不会落盘', async () => {
    const { app } = build({ user: visitor });
    const upload = await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: zipForm(zipOf({ 'index.html': 'x' })),
    });
    expect(upload.status).toBe(403);
    const del = await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'DELETE',
    });
    expect(del.status).toBe(403);
    const publicRes = await app.request('/api/public/homepage-site/index.html');
    expect(publicRes.status).toBe(404);
  });

  it('上传非 zip 文件被拒绝并给出明确提示', async () => {
    const { app } = build();
    const form = new FormData();
    form.append(
      'file',
      new File([new Uint8Array([1, 2, 3])], 'site.txt', { type: 'text/plain' }),
    );
    const res = await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('.zip');
  });

  it('删除自定义官网后公开路由返回 404', async () => {
    const { app } = build();
    await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'POST',
      body: zipForm(zipOf({ 'index.html': 'x' })),
    });
    expect(
      (await app.request('/api/public/homepage-site/index.html')).status,
    ).toBe(200);
    const del = await app.request('/enterprise/admin/homepage/custom-site', {
      method: 'DELETE',
    });
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({
      code: 0,
      data: { uploaded: false },
    });
    expect(
      (await app.request('/api/public/homepage-site/index.html')).status,
    ).toBe(404);
  });
});

describe('平台首页设置 · 自定义html官网样例 zip 包', () => {
  it('GET /api/public/homepage-site-sample.zip 返回可解压的样例包，且可直接上传生效', async () => {
    const { app } = build();
    const res = await app.request('/api/public/homepage-site-sample.zip');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain(
      'homepage-sample.zip',
    );
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(0);
    expect(res.headers.get('content-length')).toBe(String(bytes.length));

    // 解压到临时目录验证结构与内容
    const dir = await mkdtemp(join(tmpdir(), 'homepage-sample-'));
    try {
      const count = await extractZipBufferToDir(bytes, dir);
      expect(count).toBe(4);
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      expect(html).toContain('href="assets/css/style.css"');
      expect(html).toContain('src="assets/js/main.js"');
      // 不写站内绝对路径引用静态资源
      expect(html).not.toContain('href="/assets/');
      expect(html).not.toContain('src="/assets/');
      // 含客户留资表单：字段与标准 CRM 线索接口一致（POST /api/v1/crm/leads，机器通道）
      expect(html).toContain('id="lead-form"');
      expect(html).toContain(`action="${HOMEPAGE_SAMPLE_LEAD_API}"`);
      expect(HOMEPAGE_SAMPLE_LEAD_API).toBe('/api/v1/crm/leads');
      for (const field of [
        'name="name"',
        'name="phone"',
        'name="company"',
        'name="industry"',
        'name="intent"',
        'name="note"',
      ]) {
        expect(html).toContain(field);
      }
      expect(html).toContain('加入共创调研');
      expect(html).toContain('提交并领取诊断报告');
      // 样例页明确提示：必须配置 ek_ API Key 才能用 CRM 收集线索
      expect(html).toContain('id="lead-key-tip"');
      expect(html).toContain('LEAD_API_KEY');
      expect(html).toContain('CRM');
      expect(readFileSync(join(dir, 'assets/css/style.css'), 'utf8')).toContain(
        '.hero',
      );
      const js = readFileSync(join(dir, 'assets/js/main.js'), 'utf8');
      expect(js).toContain('hello-btn');
      expect(js).toContain('/api/v1/crm/leads');
      expect(js).toContain('x-api-key');
      expect(js).toContain('lead-form');
      expect(js).toContain('LEAD_API_KEY_PLACEHOLDER');
      expect(js).toContain('尚未配置 CRM API Key');
      expect(() => new Function(js)).not.toThrow();
      const readme = readFileSync(join(dir, 'README.md'), 'utf8');
      expect(readme).toContain('index.html');
      expect(readme).toContain('assets/css/style.css');
      expect(readme).toContain('POST /api/v1/crm/leads');
      expect(readme).toContain('x-api-key');
      expect(readme).toContain('CRM');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    // 样例包可直接作为自定义官网上传（管理员接口，需临时目录）
    const siteDir = await mkdtemp(join(tmpdir(), 'homepage-sample-site-'));
    const previous = process.env.HOMEPAGE_CUSTOM_SITE_DIR;
    process.env.HOMEPAGE_CUSTOM_SITE_DIR = join(siteDir, 'site');
    try {
      const upload = await app.request(
        '/enterprise/admin/homepage/custom-site',
        {
          method: 'POST',
          body: zipForm(bytes, 'homepage-sample.zip'),
        },
      );
      expect(upload.status).toBe(200);
      expect(await upload.json()).toMatchObject({
        code: 0,
        data: {
          uploaded: true,
          fileName: 'homepage-sample.zip',
          fileCount: 4,
          entry: 'index.html',
        },
      });
      // 直接请求入口文件与相对资源都能取到
      const index = await app.request('/api/public/homepage-site/index.html');
      expect(index.status).toBe(200);
      expect(await index.text()).toContain('assets/css/style.css');
      expect(
        (await app.request('/api/public/homepage-site/assets/css/style.css'))
          .status,
      ).toBe(200);
      expect(
        (await app.request('/api/public/homepage-site/assets/js/main.js'))
          .status,
      ).toBe(200);
    } finally {
      if (previous === undefined) delete process.env.HOMEPAGE_CUSTOM_SITE_DIR;
      else process.env.HOMEPAGE_CUSTOM_SITE_DIR = previous;
      await rm(siteDir, { recursive: true, force: true });
    }
  });
});

describe('平台首页设置 · 留线索（CRM 线索收集）', () => {
  const previousCred = process.env.EXTERNAL_CRED_KEY;
  beforeEach(() => {
    process.env.EXTERNAL_CRED_KEY = 'unit-test-external-cred-key';
  });
  afterEach(() => {
    if (previousCred === undefined) delete process.env.EXTERNAL_CRED_KEY;
    else process.env.EXTERNAL_CRED_KEY = previousCred;
  });
  const validKey = `ek_${'a'.repeat(48)}`;

  it('未配置 API Key 时：公开首页 apiKeyReady=false 且不暴露脱敏串，公开提交返回 503 与配置提示', async () => {
    const createLead = jest.fn();
    const { app } = build({ createLead });
    const view = await app.request('/api/homepage');
    expect(view.status).toBe(200);
    const body = (await view.json()) as {
      data: { lead: { apiKeyReady: boolean; apiKeyMasked: string } };
    };
    expect(body.data.lead.apiKeyReady).toBe(false);
    expect(body.data.lead.apiKeyMasked).toBe('');

    const submit = await app.request('/api/public/homepage/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '李总',
        phone: '13800138000',
        company: '云茶商贸',
        remark: '想先了解',
      }),
    });
    expect(submit.status).toBe(503);
    expect(await submit.text()).toContain('尚未配置 CRM API Key');
    expect(createLead).not.toHaveBeenCalled();
  });

  it('管理员保存无效 Key 返回 400 并给出中文提示；非管理员访问 Key 配置接口 403', async () => {
    const { app } = build();
    const bad = await app.request('/enterprise/admin/homepage/lead-key', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-invalid' }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('格式不正确');

    const denied = build({ user: visitor });
    const res = await denied.app.request(
      '/enterprise/admin/homepage/lead-key',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey: validKey }),
      },
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('需要平台管理员');
  });

  it('管理员保存有效 Key：管理端返回脱敏值，公开首页只返回 apiKeyReady=true，访客提交写入当前账号 CRM', async () => {
    const createLead = jest.fn(async () => ({ id: 101 }));
    const { app } = build({ createLead });

    const save = await app.request('/enterprise/admin/homepage/lead-key', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: validKey }),
    });
    expect(save.status).toBe(200);
    expect(await save.json()).toMatchObject({
      code: 0,
      data: { configured: true, masked: 'ek_aaa****aaaa' },
    });

    const adminView = await app.request('/enterprise/admin/homepage');
    const adminBody = (await adminView.json()) as {
      data: { lead: { apiKeyReady: boolean; apiKeyMasked: string } };
    };
    expect(adminBody.data.lead.apiKeyReady).toBe(true);
    expect(adminBody.data.lead.apiKeyMasked).toBe('ek_aaa****aaaa');

    const publicView = await app.request('/api/homepage');
    const publicBody = (await publicView.json()) as {
      data: { lead: { apiKeyReady: boolean; apiKeyMasked: string } };
    };
    expect(publicBody.data.lead.apiKeyReady).toBe(true);
    expect(publicBody.data.lead.apiKeyMasked).toBe('');

    const submit = await app.request('/api/public/homepage/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '李总',
        phone: '13800138000',
        company: '云茶商贸',
        remark: '经销返利总算不清',
        page: 'http://127.0.0.1:15890/',
      }),
    });
    expect(submit.status).toBe(200);
    expect(await submit.json()).toEqual({
      code: 0,
      message: 'ok',
      data: { received: true, id: 101 },
    });
    expect(createLead).toHaveBeenCalledTimes(1);
    const call = createLead.mock.calls[0] as unknown[];
    const user = call[0] as { userId: string };
    const payload = call[1] as Record<string, unknown>;
    expect(user.userId).toBe('owner-9');
    expect(payload).toMatchObject({
      name: '云茶商贸',
      contactName: '李总',
      phone: '13800138000',
      source: '官网留资',
      stage: 'NEW',
    });

    // 表单校验：缺姓名 / 手机号格式错误返回 400
    const invalid = await app.request('/api/public/homepage/lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '李', phone: '123' }),
    });
    expect(invalid.status).toBe(400);

    // 管理员清除 Key 后，公开首页重新变为未配置
    const clear = await app.request('/enterprise/admin/homepage/lead-key', {
      method: 'DELETE',
    });
    expect(clear.status).toBe(200);
    expect(await clear.json()).toMatchObject({
      code: 0,
      data: { configured: false, masked: '' },
    });
    const afterClear = await app.request('/api/homepage');
    const afterBody = (await afterClear.json()) as {
      data: { lead: { apiKeyReady: boolean } };
    };
    expect(afterBody.data.lead.apiKeyReady).toBe(false);
  });
});
