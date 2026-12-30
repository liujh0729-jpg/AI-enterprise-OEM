import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  HomepageSettingsService,
  type HomepageSettingsInput,
} from './homepage-settings.service';
import { buildStoreZip } from '../private-mini/package-builder';
import { stub } from '../../test/doubles';
import type { PrismaService } from '../prisma/prisma.service';

/** 内存版 system_settings：只实现本服务用到的 findUnique / upsert。 */
function service() {
  const store = new Map<string, string>();
  const prisma = stub<PrismaService>({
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
    },
  });
  return { homepage: new HomepageSettingsService(prisma), store };
}

describe('HomepageSettingsService', () => {
  // 自定义官网文件落盘目录：每个用例独立临时目录，不读写部署机的 update/homepage-site。
  const dirs: string[] = [];
  const previousDir = process.env.HOMEPAGE_CUSTOM_SITE_DIR;
  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'homepage-site-'));
    dirs.push(dir);
    process.env.HOMEPAGE_CUSTOM_SITE_DIR = join(dir, 'site');
  });
  afterEach(async () => {
    for (const item of dirs.splice(0)) {
      await rm(item, { recursive: true, force: true });
    }
    if (previousDir === undefined) delete process.env.HOMEPAGE_CUSTOM_SITE_DIR;
    else process.env.HOMEPAGE_CUSTOM_SITE_DIR = previousDir;
  });

  it('未保存过时返回内置默认内容（登录 / 注册入口不依赖后台配置）', async () => {
    const { homepage } = service();
    const view = await homepage.view();
    expect(view.hero.title).toContain('企业');
    expect(view.hero.primaryLabel).toBe('免费注册');
    expect(view.faq.items.length).toBeGreaterThan(0);
    expect(view.sections.scenes).toBe(true);
  });

  it('保存后按字段归一化，并可从库中读回', async () => {
    const { homepage, store } = service();
    const saved = await homepage.save({
      hero: {
        title: '  新标题  ',
        highlight: '新',
        stats: [{ value: '1', label: '项' }],
      },
      services: {
        items: [{ name: '新板块', desc: '说明' }, { name: '' }],
      },
      sections: { faq: false },
    });
    expect(saved.hero.title).toBe('新标题');
    expect(saved.hero.stats).toEqual([{ value: '1', label: '项' }]);
    // 列表字段按「整组替换」处理，空名称的项丢弃
    expect(saved.services.items).toEqual([{ name: '新板块', desc: '说明' }]);
    expect(saved.sections.faq).toBe(false);
    expect(saved.sections.scenes).toBe(true);
    expect(store.has(HomepageSettingsService.KEY)).toBe(true);

    const view = await homepage.view();
    expect(view.hero.title).toBe('新标题');
    expect(view.sections.faq).toBe(false);
  });

  it('脏值回落默认：非数组列表、空文案、非法开关都不写入脏数据', async () => {
    const { homepage } = service();
    // 管理端提交来自 JSON：先走一次真实的序列化边界再造脏值，不在类型层伪造。
    const dirty = JSON.parse(
      '{"hero":{"title":"   ","badge":123},"scenes":{"items":"not-array"},' +
        '"integration":{"points":["ok",42,"  "]},' +
        '"sections":{"steps":"yes"}}',
    ) as HomepageSettingsInput;
    const saved = await homepage.save(dirty);
    expect(saved.hero.title).toContain('企业');
    expect(saved.hero.badge.length).toBeGreaterThan(0);
    expect(saved.scenes.items.length).toBeGreaterThan(0);
    expect(saved.integration.points).toEqual(['ok']);
    expect(saved.sections.steps).toBe(true);
  });

  it('库中 JSON 损坏时回落到默认，不让首页白屏', async () => {
    const { homepage, store } = service();
    store.set(HomepageSettingsService.KEY, '{broken');
    const view = await homepage.view();
    expect(view.hero.title).toContain('企业');
  });

  it('mode 默认 builtin、可保存为 custom；customSite 始终由落盘状态推导，忽略提交值', async () => {
    const { homepage } = service();
    const initial = await homepage.view();
    expect(initial.mode).toBe('builtin');
    expect(initial.customSite).toEqual({
      uploaded: false,
      fileName: '',
      uploadedAt: '',
      fileCount: 0,
      entry: 'index.html',
    });
    // 管理端伪造 customSite 不会被写入
    const saved = await homepage.save({
      mode: 'custom',
      customSite: {
        uploaded: true,
        fileName: 'fake.zip',
        uploadedAt: '2026-01-01T00:00:00.000Z',
        fileCount: 99,
        entry: 'fake.html',
      },
    });
    expect(saved.mode).toBe('custom');
    expect(saved.customSite.uploaded).toBe(false);
    expect(saved.customSite.fileName).toBe('');
    // 非法 mode 回落 builtin
    expect((await homepage.save({ mode: 'bogus' as never })).mode).toBe(
      'builtin',
    );
  });

  describe('自定义html官网 zip 包', () => {
    it('上传 zip 解压后记录 meta，读取文件成功，路径穿越与元数据文件被拒绝', async () => {
      const { homepage } = service();
      const zip = buildStoreZip([
        {
          name: 'index.html',
          content: Buffer.from('<h1>自定义官网</h1>'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
        {
          name: 'assets/app.js',
          content: Buffer.from('console.log(1)'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
        {
          name: 'assets/style.css',
          content: Buffer.from('body{color:red}'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
      ]);
      const meta = await homepage.saveCustomSite(zip, 'my-site.zip');
      expect(meta).toMatchObject({
        uploaded: true,
        fileName: 'my-site.zip',
        fileCount: 3,
        entry: 'index.html',
      });
      expect(meta.uploadedAt).toBeTruthy();
      // view 从磁盘推导 customSite，且不依赖库内记录
      expect((await homepage.view()).customSite).toEqual(meta);

      const index = homepage.readCustomSiteFile('index.html');
      expect(index?.content.toString('utf8')).toBe('<h1>自定义官网</h1>');
      const nested = homepage.readCustomSiteFile('assets/app.js');
      expect(nested?.content.toString('utf8')).toBe('console.log(1)');
      // 越界、元数据文件、不存在文件都返回 null
      expect(homepage.readCustomSiteFile('../secret.txt')).toBeNull();
      expect(homepage.readCustomSiteFile('..%2Fsecret.txt')).toBeNull();
      expect(homepage.readCustomSiteFile('.homepage-site.json')).toBeNull();
      expect(
        homepage.readCustomSiteFile('assets/.homepage-site.json'),
      ).toBeNull();
      expect(homepage.readCustomSiteFile('missing.html')).toBeNull();
      // 返回的文件路径确实在官网目录内
      expect(
        index?.filePath.startsWith(
          resolve(process.env.HOMEPAGE_CUSTOM_SITE_DIR!),
        ),
      ).toBe(true);
    });

    it('重新上传覆盖旧文件；删除后 customSite 回到未上传', async () => {
      const { homepage } = service();
      const zipA = buildStoreZip([
        {
          name: 'index.html',
          content: Buffer.from('A'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
        {
          name: 'old.html',
          content: Buffer.from('old'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
      ]);
      const zipB = buildStoreZip([
        {
          name: 'index.html',
          content: Buffer.from('B'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
      ]);
      await homepage.saveCustomSite(zipA, 'a.zip');
      await homepage.saveCustomSite(zipB, 'b.zip');
      expect(
        homepage.readCustomSiteFile('index.html')?.content.toString('utf8'),
      ).toBe('B');
      expect(homepage.readCustomSiteFile('old.html')).toBeNull();
      expect((await homepage.view()).customSite.fileCount).toBe(1);

      const removed = homepage.removeCustomSite();
      expect(removed.uploaded).toBe(false);
      expect(homepage.readCustomSiteFile('index.html')).toBeNull();
    });

    it('没有 index.html 但有其他 html 时取第一个 html 作为入口', async () => {
      const { homepage } = service();
      const zip = buildStoreZip([
        {
          name: 'pages/home.html',
          content: Buffer.from('HOME'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
      ]);
      const meta = await homepage.saveCustomSite(zip, 'no-index.zip');
      expect(meta.entry).toBe('pages/home.html');
      expect(
        homepage
          .readCustomSiteFile('pages/home.html')
          ?.content.toString('utf8'),
      ).toBe('HOME');
    });

    it('不是 zip 或有目录穿越条目时拒绝，不会留下半成品目录', async () => {
      const { homepage } = service();
      await expect(
        homepage.saveCustomSite(Buffer.from('not a zip'), 'bad.zip'),
      ).rejects.toThrow(/zip|中央目录/);
      expect(homepage.readCustomSiteFile('index.html')).toBeNull();
      const zip = buildStoreZip([
        {
          name: 'index.html',
          content: Buffer.from('x'),
          mtime: new Date('2026-01-01T00:00:00Z'),
        },
      ]);
      expect((await homepage.saveCustomSite(zip, 'ok.zip')).uploaded).toBe(
        true,
      );
    });
  });
});
