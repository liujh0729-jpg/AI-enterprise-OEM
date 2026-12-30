import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { resolve, sep } from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { DEFAULT_HOMEPAGE, type HomepageSettings } from '@enterprise/contracts';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { extractZipBufferToDir } from '../miniprogram/zip-extract';
import { updateDir } from '../upgrade/upgrade.config';

export type { HomepageSettings } from '@enterprise/contracts';

/** 管理端提交的是「想覆盖的字段」：嵌套对象与列表项都允许只传一部分。 */
type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer U)[]
    ? DeepPartial<U>[]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};
export type HomepageSettingsInput = DeepPartial<HomepageSettings>;

const text = (value: unknown, fallback: string, max: number): string => {
  if (typeof value !== 'string') return fallback;
  const next = value.trim().slice(0, max);
  return next || fallback;
};

const flag = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback;

/** 数组字段归一化：非数组回落到默认，逐项由 mapper 清洗，空项丢弃并按上限截断。 */
function list<T>(
  value: unknown,
  fallback: T[],
  max: number,
  mapper: (item: Record<string, unknown>, index: number) => T | null,
): T[] {
  if (!Array.isArray(value)) return fallback;
  const rows = value
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item),
    )
    .map(mapper)
    .filter((item): item is T => item !== null)
    .slice(0, max);
  return rows.length ? rows : fallback;
}

/** 自定义 html 官网 zip 包上传上限：解压后总体积上限沿用 zip-extract 的 512MB。 */
export const HOMEPAGE_CUSTOM_ZIP_MAX_BYTES = 100 * 1024 * 1024;

/** 自定义官网目录内元数据文件（不参与公开访问）。 */
const CUSTOM_SITE_META = '.homepage-site.json';

type CustomSiteMeta = {
  fileName: string;
  uploadedAt: string;
  fileCount: number;
  entry: string;
};

/**
 * 自定义 html 官网页的解压产物目录。
 * 落在 `<部署根>/update/homepage-site`（与平台升级数据同盘，Docker 已挂载 /app/update），
 * 不用 OSS 公开桶：`objectContentType` 明确禁止公开存储 html / js / svg，官网源码必须经本站后端按路径读取。
 */
export function homepageCustomSiteDir(): string {
  return resolve(
    process.env.HOMEPAGE_CUSTOM_SITE_DIR ||
      resolve(updateDir(), 'homepage-site'),
  );
}

/**
 * 官网首页设置（system_settings 单键 JSON）。
 * 默认内容由后端内置，管理员只覆盖想改的字段；保存时按字段归一化，脏值回落到默认。
 *
 * 首页支持两种模式：
 * - `builtin`：本站动态生成首页（下方文案 / 图片 / 板块显隐配置生效）；
 * - `custom`：自定义 html 官网，管理员上传 zip 包后由公开路由 `/api/public/homepage-site/*` 提供页面，
 *   首页自动打开它。
 */
export class HomepageSettingsService {
  static readonly KEY = 'homepage_settings';

  constructor(
    private readonly prisma: PrismaService,
    /** 留线索 API Key 的可用状态（由 HomepageLeadService 提供）；未注入时按未配置处理。 */
    private readonly leadStatus?: () => Promise<{
      configured: boolean;
      masked: string;
    }>,
  ) {}

  /** 把留线索 API Key 状态补进首页设置；公开读取时不暴露脱敏串。 */
  private async withLeadStatus(
    settings: HomepageSettings,
    options: { publicView?: boolean } = {},
  ): Promise<HomepageSettings> {
    const status = this.leadStatus
      ? await this.leadStatus()
      : { configured: false, masked: '' };
    return {
      ...settings,
      lead: {
        ...settings.lead,
        apiKeyReady: status.configured,
        apiKeyMasked: options.publicView ? '' : status.masked,
      },
    };
  }

  /** 磁盘上的自定义官网状态；`fileCount` 与 `uploadedAt` 以落盘结果为准，不信任库内值。 */
  private readCustomMeta(): CustomSiteMeta | null {
    const metaFile = resolve(homepageCustomSiteDir(), CUSTOM_SITE_META);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(readFileSync(metaFile, 'utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      return null;
    }
    const fileName = text(parsed.fileName, '', 200);
    const uploadedAt = text(parsed.uploadedAt, '', 40);
    const entry = text(parsed.entry, 'index.html', 200);
    const fileCount =
      typeof parsed.fileCount === 'number' && Number.isFinite(parsed.fileCount)
        ? Math.max(0, Math.floor(parsed.fileCount))
        : 0;
    if (!fileName || !uploadedAt) return null;
    return { fileName, uploadedAt, fileCount, entry };
  }

  private customSiteView(): HomepageSettings['customSite'] {
    const meta = this.readCustomMeta();
    if (!meta) {
      return {
        uploaded: false,
        fileName: '',
        uploadedAt: '',
        fileCount: 0,
        entry: 'index.html',
      };
    }
    return {
      uploaded: true,
      fileName: meta.fileName,
      uploadedAt: meta.uploadedAt,
      fileCount: meta.fileCount,
      entry: meta.entry,
    };
  }

  async view(): Promise<HomepageSettings> {
    const base = await this.readSettings();
    return this.withLeadStatus(base);
  }

  /**
   * 公开读取（GET /api/homepage）：与后台视图同形，但不返回 API Key 的脱敏串，
   * 只保留 apiKeyReady 供首页决定是否允许提交。
   * @returns 前台可读的首页设置。
   */
  async viewPublic(): Promise<HomepageSettings> {
    const base = await this.readSettings();
    return this.withLeadStatus(base, { publicView: true });
  }

  private async readSettings(): Promise<HomepageSettings> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: HomepageSettingsService.KEY },
    });
    const fallback = this.withCustomSite(DEFAULT_HOMEPAGE);
    if (!row?.value) return fallback;
    try {
      const parsed = JSON.parse(row.value) as HomepageSettingsInput;
      return this.withCustomSite(this.normalize(parsed));
    } catch {
      return fallback;
    }
  }

  /** 自定义官网以磁盘为准：库内只存 mode 等配置，customSite 永远由落盘文件推导。 */
  private withCustomSite(settings: HomepageSettings): HomepageSettings {
    return { ...settings, customSite: this.customSiteView() };
  }

  async save(body: HomepageSettingsInput): Promise<HomepageSettings> {
    const next = this.normalize(body);
    await this.prisma.systemSetting.upsert({
      where: { key: HomepageSettingsService.KEY },
      create: {
        key: HomepageSettingsService.KEY,
        value: JSON.stringify(next),
      },
      update: { value: JSON.stringify(next) },
    });
    return this.withLeadStatus(this.withCustomSite(next));
  }

  /**
   * 保存自定义官网 zip 包：校验 zip、清空旧目录并解压到 `homepageCustomSiteDir()`，
   * 目录里必须有入口文件（默认 index.html）。
   * @param bytes - 上传的 zip 原始字节。
   * @param fileName - 原始文件名（只做展示与落元数据）。
   * @returns 解压后的自定义官网状态。
   */
  async saveCustomSite(
    bytes: Buffer,
    fileName: string,
  ): Promise<HomepageSettings['customSite']> {
    if (!bytes.length) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, 'zip 包为空');
    }
    if (bytes.length > HOMEPAGE_CUSTOM_ZIP_MAX_BYTES) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `zip 包超过 ${Math.round(HOMEPAGE_CUSTOM_ZIP_MAX_BYTES / 1024 / 1024)}MB 上限`,
      );
    }
    const dir = homepageCustomSiteDir();
    rmSync(dir, { recursive: true, force: true });
    const fileCount = await extractZipBufferToDir(bytes, dir);
    const entry = resolveEntry(dir);
    if (!entry) {
      rmSync(dir, { recursive: true, force: true });
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'zip 包内没有找到 index.html（或任意 .html 页面）',
      );
    }
    const meta: CustomSiteMeta = {
      fileName: text(fileName, 'site.zip', 200),
      uploadedAt: new Date().toISOString(),
      fileCount,
      entry,
    };
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, CUSTOM_SITE_META), JSON.stringify(meta), {
      encoding: 'utf8',
      mode: 0o600,
    });
    return this.customSiteView();
  }

  /** 删除自定义官网的落盘文件（不改变 mode，仍可在后台重新上传）。 */
  removeCustomSite(): HomepageSettings['customSite'] {
    rmSync(homepageCustomSiteDir(), { recursive: true, force: true });
    return this.customSiteView();
  }

  /**
   * 按相对路径读取自定义官网的静态文件；越界 / 不存在 / 元数据文件返回 null。
   * @param relativePath - URL 里 `/api/public/homepage-site/` 之后的相对路径（已解码或未解码均可）。
   * @returns 命中文件的绝对路径与内容。
   */
  readCustomSiteFile(relativePath: string): {
    filePath: string;
    content: Buffer;
  } | null {
    const dir = resolve(homepageCustomSiteDir());
    const raw = String(relativePath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // 非法百分号编码：保持原样交给越界检查
    }
    if (!decoded || decoded === CUSTOM_SITE_META) return null;
    const parts = decoded.split('/');
    if (parts.some((part) => part === CUSTOM_SITE_META || part === '..'))
      return null;
    const target = resolve(dir, decoded);
    if (target === dir || !target.startsWith(dir + sep)) return null;
    // 目录路径（带末尾斜杠或实际是目录）落到该目录下的 index.html
    const direct = readFileIfFile(target);
    if (direct) return direct;
    if (decoded.endsWith('/') || isDirectory(target)) {
      const fallback = resolve(target, 'index.html');
      if (fallback.startsWith(dir + sep)) {
        const file = readFileIfFile(fallback);
        if (file) return file;
      }
    }
    return null;
  }

  private normalize(input: HomepageSettingsInput): HomepageSettings {
    const d = DEFAULT_HOMEPAGE;
    const mode = input.mode === 'custom' ? 'custom' : 'builtin';
    const hero: DeepPartial<HomepageSettings['hero']> = input.hero ?? {};
    const scenes: DeepPartial<HomepageSettings['scenes']> = input.scenes ?? {};
    const services: DeepPartial<HomepageSettings['services']> =
      input.services ?? {};
    const integration: DeepPartial<HomepageSettings['integration']> =
      input.integration ?? {};
    const steps: DeepPartial<HomepageSettings['steps']> = input.steps ?? {};
    const faq: DeepPartial<HomepageSettings['faq']> = input.faq ?? {};
    const cta: DeepPartial<HomepageSettings['cta']> = input.cta ?? {};
    const lead: DeepPartial<HomepageSettings['lead']> = input.lead ?? {};
    const footer: DeepPartial<HomepageSettings['footer']> = input.footer ?? {};
    const sections: DeepPartial<HomepageSettings['sections']> =
      input.sections ?? {};
    return {
      mode,
      customSite: d.customSite,
      hero: {
        badge: text(hero.badge, d.hero.badge, 80),
        title: text(hero.title, d.hero.title, 80),
        highlight: text(hero.highlight, d.hero.highlight, 40),
        subtitle: text(hero.subtitle, d.hero.subtitle, 300),
        primaryLabel: text(hero.primaryLabel, d.hero.primaryLabel, 16),
        secondaryLabel: text(hero.secondaryLabel, d.hero.secondaryLabel, 16),
        image: text(hero.image, d.hero.image, 512),
        stats: list(hero.stats, d.hero.stats, 4, (item) => {
          const value =
            typeof item.value === 'string'
              ? item.value.trim().slice(0, 20)
              : '';
          const label =
            typeof item.label === 'string'
              ? item.label.trim().slice(0, 30)
              : '';
          return value && label ? { value, label } : null;
        }),
      },
      scenes: {
        title: text(scenes.title, d.scenes.title, 80),
        subtitle: text(scenes.subtitle, d.scenes.subtitle, 160),
        items: list(scenes.items, d.scenes.items, 6, (item) => {
          const title =
            typeof item.title === 'string'
              ? item.title.trim().slice(0, 60)
              : '';
          const desc =
            typeof item.desc === 'string' ? item.desc.trim().slice(0, 200) : '';
          if (!title && !desc) return null;
          return {
            tag: text(item.tag, '场景', 24),
            title: title || d.scenes.items[0].title,
            desc,
            image: text(item.image, d.hero.image, 512),
          };
        }),
      },
      services: {
        title: text(services.title, d.services.title, 80),
        subtitle: text(services.subtitle, d.services.subtitle, 160),
        items: list(services.items, d.services.items, 20, (item) => {
          const name =
            typeof item.name === 'string' ? item.name.trim().slice(0, 30) : '';
          const desc =
            typeof item.desc === 'string' ? item.desc.trim().slice(0, 80) : '';
          return name ? { name, desc } : null;
        }),
      },
      integration: {
        title: text(integration.title, d.integration.title, 80),
        subtitle: text(integration.subtitle, d.integration.subtitle, 160),
        points: Array.isArray(integration.points)
          ? integration.points
              .filter((point): point is string => typeof point === 'string')
              .map((point) => point.trim().slice(0, 160))
              .filter(Boolean)
              .slice(0, 6)
          : d.integration.points,
      },
      steps: {
        title: text(steps.title, d.steps.title, 80),
        subtitle: text(steps.subtitle, d.steps.subtitle, 160),
        items: list(steps.items, d.steps.items, 6, (item) => {
          const title =
            typeof item.title === 'string'
              ? item.title.trim().slice(0, 40)
              : '';
          const desc =
            typeof item.desc === 'string' ? item.desc.trim().slice(0, 160) : '';
          return title ? { title, desc } : null;
        }),
      },
      faq: {
        title: text(faq.title, d.faq.title, 80),
        items: list(faq.items, d.faq.items, 12, (item) => {
          const q =
            typeof item.q === 'string' ? item.q.trim().slice(0, 120) : '';
          const a =
            typeof item.a === 'string' ? item.a.trim().slice(0, 600) : '';
          return q && a ? { q, a } : null;
        }),
      },
      cta: {
        title: text(cta.title, d.cta.title, 80),
        subtitle: text(cta.subtitle, d.cta.subtitle, 160),
        primaryLabel: text(cta.primaryLabel, d.cta.primaryLabel, 16),
        secondaryLabel: text(cta.secondaryLabel, d.cta.secondaryLabel, 16),
      },
      lead: {
        title: text(lead.title, d.lead.title, 80),
        subtitle: text(lead.subtitle, d.lead.subtitle, 160),
        successText: text(lead.successText, d.lead.successText, 160),
        source: text(lead.source, d.lead.source, 60),
        apiKeyReady: false,
        apiKeyMasked: '',
      },
      footer: {
        slogan: text(footer.slogan, d.footer.slogan, 120),
        copyright: text(footer.copyright, d.footer.copyright, 160),
      },
      sections: {
        scenes: flag(sections.scenes, d.sections.scenes),
        services: flag(sections.services, d.sections.services),
        integration: flag(sections.integration, d.sections.integration),
        steps: flag(sections.steps, d.sections.steps),
        faq: flag(sections.faq, d.sections.faq),
        cta: flag(sections.cta, d.sections.cta),
        lead: flag(sections.lead, d.sections.lead),
      },
    };
  }
}

/** 读取命中路径：只有普通文件才返回内容，缺失 / 目录 / 无权限都返回 null。 */
function readFileIfFile(filePath: string): {
  filePath: string;
  content: Buffer;
} | null {
  try {
    if (!statSync(filePath).isFile()) return null;
    return { filePath, content: readFileSync(filePath) };
  } catch {
    return null;
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/** 入口文件：优先 index.html，其次任意根目录 html，再其次任意 .html。 */
function resolveEntry(dir: string): string {
  const preferred = ['index.html', 'index.htm'];
  for (const name of preferred) {
    if (existsSync(resolve(dir, name))) return name;
  }
  let found = '';
  const walk = (relative: string) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(resolve(dir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found) return;
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next);
      else if (/\.html?$/i.test(entry.name)) found = next;
    }
  };
  walk('');
  return found;
}
