import { createHash } from 'node:crypto';
import {
  MCP_API_KEY_PREFIX,
  type HomepageLeadKeyStatus,
} from '@enterprise/contracts';
import { AccountCrypto } from '../account/account-crypto';
import { CurrentUser } from '../auth/current-user';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { PrismaService } from '../prisma/prisma.service';
import type { UserLookupService } from '../directory/user-lookup.service';
import type { CrmLeadService } from '../crm/crm.lead.service';

/**
 * system_settings 键：首页「留线索」板块调 CRM 用的 API Key 密文。
 * 只存 AES-256-GCM 密文（AccountCrypto），任何接口都不回显原文，公开首页只拿到是否可用。
 */
export const HOMEPAGE_LEAD_API_KEY_SETTINGS = 'homepage_lead_api_key';

/** API Key 前缀：与机器通道一致，必须是 ek_ 开头。 */
const API_KEY_PATTERN = new RegExp(`^${MCP_API_KEY_PREFIX}[A-Za-z0-9_-]{8,}$`);

/** 与「API Key 管理」同口径：前 6 位 + **** + 后 4 位。 */
export function maskHomepageLeadApiKey(plain: string): string {
  const value = String(plain || '');
  if (value.length <= 10) return value ? '****' : '';
  return `${value.slice(0, 6)}****${value.slice(-4)}`;
}

/**
 * 首页「留线索」板块的 CRM 接入口径。
 *
 * 内置首页是未登录访客页面，不能把 API Key 放进浏览器；
 * 管理员在「首页设置 → 留线索」里配置一把 ek_ API Key（落库加密），
 * 访客提交时由后端用这把 Key 走与机器通道完全一致的鉴权（sha256 哈希查 ACTIVE Key → Key 所属账号），
 * 再走与 OpenApi_crmCreateLead 相同的 CrmLeadService.create 写入该账号自己的 CRM
 * （阶段固定 NEW，来源取首页设置，默认「官网留资」）。
 */
export class HomepageLeadService {
  private crypto: AccountCrypto | null = null;
  private get keyCrypto(): AccountCrypto {
    return (this.crypto ??= new AccountCrypto());
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UserLookupService,
    private readonly leadsService?: CrmLeadService,
  ) {}

  private async readCipher(): Promise<string> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: HOMEPAGE_LEAD_API_KEY_SETTINGS },
    });
    return row?.value || '';
  }

  private decrypt(cipher: string): string {
    if (!cipher) return '';
    try {
      return this.keyCrypto.decrypt(cipher);
    } catch {
      return '';
    }
  }

  /**
   * 当前配置的 API Key 明文（仅后端内部调用；未配置或密文不可解返回空串）。
   * @returns 明文 Key 或空串。
   */
  async resolveApiKey(): Promise<string> {
    return this.decrypt(await this.readCipher());
  }

  /**
   * 当前 Key 的可用状态：已配置且能查到 ACTIVE 的 ek_ Key。
   * @returns `{ configured, masked }`，不含明文。
   */
  async status(): Promise<HomepageLeadKeyStatus> {
    const plain = await this.resolveApiKey();
    if (!plain) return { configured: false, masked: '' };
    const row = await this.prisma.apiKey.findFirst({
      where: { keyHash: this.hash(plain), status: 'ACTIVE' },
      select: { id: true },
    });
    return {
      configured: Boolean(row),
      masked: row ? maskHomepageLeadApiKey(plain) : '',
    };
  }

  /**
   * 保存 API Key：必须是 ek_ 开头的 ACTIVE Key（在「模型服务 → API Key 管理」生成）。
   * 明文只加密落库，返回值只有脱敏串。
   * @param plainKey - 管理员填写的 API Key。
   * @returns 保存后的 Key 状态。
   */
  async saveApiKey(plainKey: string): Promise<HomepageLeadKeyStatus> {
    const key = String(plainKey || '').trim();
    if (!key) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '请填写 CRM API Key');
    }
    if (!API_KEY_PATTERN.test(key)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `CRM API Key 格式不正确（应为 ${MCP_API_KEY_PREFIX} 开头，可在「模型服务 → API Key 管理」生成）`,
      );
    }
    const row = await this.prisma.apiKey.findFirst({
      where: { keyHash: this.hash(key), status: 'ACTIVE' },
    });
    if (!row) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'CRM API Key 无效或已吊销，请到「模型服务 → API Key 管理」确认当前生效的 ek_ Key',
      );
    }
    const cipher = this.keyCrypto.encrypt(key);
    await this.prisma.systemSetting.upsert({
      where: { key: HOMEPAGE_LEAD_API_KEY_SETTINGS },
      create: { key: HOMEPAGE_LEAD_API_KEY_SETTINGS, value: cipher },
      update: { value: cipher },
    });
    return { configured: true, masked: maskHomepageLeadApiKey(key) };
  }

  /**
   * 清除已配置的 API Key（之后前台留线索不可提交）。
   * @returns 清除后的 Key 状态。
   */
  async clearApiKey(): Promise<HomepageLeadKeyStatus> {
    await this.prisma.systemSetting
      .delete({ where: { key: HOMEPAGE_LEAD_API_KEY_SETTINGS } })
      .catch(() => undefined);
    return { configured: false, masked: '' };
  }

  private hash(plain: string): string {
    return createHash('sha256').update(plain).digest('hex');
  }

  /**
   * 用已配置的 API Key 解析出 Key 所属账号（与 AuthService 机器通道同一套校验口径：
   * 只认 ACTIVE Key，并要求账号仍可用）。
   * @returns 代表 Key 所属账号的 CurrentUser。
   */
  async authenticate(): Promise<CurrentUser> {
    const plain = await this.resolveApiKey();
    if (!plain) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '首页留线索尚未配置 CRM API Key：请在「平台管理后台 → 系统设置 → 首页设置 → 留线索」填写 ek_ API Key 后再提交',
      );
    }
    const row = await this.prisma.apiKey.findFirst({
      where: { keyHash: this.hash(plain), status: 'ACTIVE' },
    });
    if (!row) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        '首页留线索配置的 CRM API Key 无效或已吊销：请在「平台管理后台 → 系统设置 → 首页设置 → 留线索」重新配置 ek_ API Key',
      );
    }
    await this.users.requireActiveUser(row.userId);
    return new CurrentUser(row.userId, row.userId, 'user');
  }

  /**
   * 访客在首页「留线索」板块提交后，写入 Key 所属账号自己的 CRM。
   * 复用 CrmLeadService.create：租户键、权限、变更日志、crm.lead.created 机制事件全部与 CRM 界面一致。
   * @param input - 已经过 homepageLeadSubmitSchema 校验的表单。
   * @param source - 首页设置里的线索来源文案（默认「官网留资」）。
   * @param meta - 提交环境（IP / UA），用于线索去重与排查。
   * @returns 写入后的 CRM 线索。
   */
  async submit(
    input: {
      name: string;
      phone: string;
      company: string;
      remark: string;
      page: string;
    },
    source: string,
    meta: { ip?: string; userAgent?: string } = {},
  ) {
    if (!this.leadsService) {
      throw new BusinessException(
        ErrorCode.SERVICE_UNAVAILABLE,
        'CRM 服务暂不可用，请稍后再试',
      );
    }
    const user = await this.authenticate();
    const lines: string[] = [];
    if (input.company) lines.push(`企业名称：${input.company}`);
    if (input.remark) lines.push(`想先解决的问题：${input.remark}`);
    return this.leadsService.create(user, {
      name: input.company || input.name,
      contactName: input.name,
      phone: input.phone,
      source: source || '官网留资',
      stage: 'NEW',
      remark: lines.join('\n').slice(0, 2000),
      custom: {
        channel: 'homepage-builtin',
        name: input.name,
        company: input.company,
        note: input.remark,
        page: input.page,
        ip: meta.ip || '',
        userAgent: (meta.userAgent || '').slice(0, 300),
      },
    });
  }
}
