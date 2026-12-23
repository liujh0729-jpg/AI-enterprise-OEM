import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { CurrentUser } from '../auth/current-user';
import { AccountCrypto } from './account-crypto';
import type { Account } from '../../generated/prisma';
import {
  AccountSettingsService,
  type RegisterMode,
} from './account-settings.service';
import { NotifyChannelService } from './notify-channel.service';
import { CaptchaService } from './captcha.service';
import { SERVICE_TYPES } from '../common/constants';
import type { PointsService } from '../points/points.service';

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const PASSWORD_MIN_LENGTH = 8;
const LOCK_THRESHOLD = 5;
const LOCK_MS = 10 * 60_000;
/** 邀请码字母表：去掉易混淆的 0/O/1/I，32 字符 × 6 位约 10 亿组合，碰撞重采样。 */
const INVITE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const maskEmail = (value?: string | null) => {
  if (!value) return '';
  const [name, domain] = value.split('@');
  if (!domain) return '***';
  return `${name.slice(0, 2)}***@${domain}`;
};
const maskPhone = (value?: string | null) =>
  value ? `${value.slice(0, 3)}****${value.slice(-4)}` : '';
/** 与「API Key 管理」同口径：前 6 位 + 掩码 + 后 4 位。 */
const maskApiKey = (plain: string) =>
  `${plain.slice(0, 6)}****${plain.slice(-4)}`;

export type LoginContext = { ip?: string; userAgent?: string };
/** 注册链路需要的协议能力：TermsService 满足该接口，避免账户域反向依赖 gaps 实现。 */
export type AccountAgreements = {
  requireRegisterConsent: (
    submitted: { code: string; version: string }[],
  ) => Promise<
    {
      id: number;
      code: string;
      version: string;
      title: string;
    }[]
  >;
};
/** 与 TermsAcceptance 同口径的同意留痕（编码/版本/时间/IP/UA）。 */
export type AgreementAcceptance = {
  documentId: number;
  code: string;
  version: string;
  userId: string;
  ip?: string;
  userAgent?: string;
};
/** 微信授权拉回来的身份资料（openid 维度绑定，unionid 用于跨应用识别同一人）。 */
export type WechatProfileInput = {
  provider: string;
  openId: string;
  unionId?: string;
  nickname?: string;
  avatarUrl?: string;
};

/**
 * 本地账户服务（开源版核心增量）：注册 / 登录 / 找回密码 / 改密 / 换绑 / 注销 / 登录日志，
 * 以及平台管理员兜底（重置密码、封禁）。上游账号服务不再参与任何环节。
 */
export class AccountService {
  /** 连错锁定：进程内窗口（重启即清零，登录日志仍完整留档）。 */
  private readonly failures = new Map<
    string,
    { count: number; lockedUntil: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AccountSettingsService,
    private readonly channels: NotifyChannelService,
    /** 积分域可选：注册赠分/邀请奖励尽力而为，未注入则跳过（不影响注册成功）。 */
    private readonly points?: PointsService,
    /** 注册协议/隐私政策：未注入时跳过强制同意（仅测试桩场景） */
    private readonly agreements?: AccountAgreements,
    /** 图形验证码：仅管理员选择「普通验证码登录」时校验 */
    private readonly captcha?: CaptchaService,
  ) {}

  // ---------- 查询与转换 ----------

  async findById(id: number): Promise<Account | null> {
    return this.prisma.account.findUnique({ where: { id } });
  }
  async findByUserId(userId: string): Promise<Account | null> {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return this.findById(id);
  }
  /** 会话失效判定与封禁拦截用：拿不到有效账户一律拒绝。 */
  async activeAccount(userId: string): Promise<Account | null> {
    const account = await this.findByUserId(userId);
    return account && account.status === 'ACTIVE' ? account : null;
  }

  /** 每次带会话的请求核对：封禁/注销/改密后旧令牌立即失效（token_version 比对）。 */
  async assertSessionValid(userId: string, tokenVersion: number) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '会话无效，请重新登录',
      );
    }
    const account = await this.findById(id);
    if (!account) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '会话无效，请重新登录',
      );
    }
    if (account.status === 'BANNED') {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        `账号已被封禁${account.banReason ? `：${account.banReason}` : ''}`,
      );
    }
    if (account.status === 'DELETED') {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '会话无效，请重新登录',
      );
    }
    if (account.tokenVersion !== tokenVersion) {
      throw new BusinessException(
        ErrorCode.UNAUTHORIZED,
        '会话已失效，请重新登录',
      );
    }
  }

  private toPublic(account: Account) {
    return {
      id: String(account.id),
      username: account.username,
      email: account.email || '',
      phone: account.phone || '',
      emailVerified: account.emailVerified === 1,
      phoneVerified: account.phoneVerified === 1,
      role: account.role,
      status: account.status,
      mustChangePassword: account.mustChangePassword === 1,
      avatar: account.avatar || '',
      intro: account.intro || '',
      lang: account.lang,
      lastLoginAt: account.lastLoginAt?.toISOString() || null,
      createdAt: account.createdAt.toISOString(),
    };
  }

  // ---------- 注册 ----------

  /** 敏感操作二次验密（兼容端点 /api/auth/verify-password）：只回布尔，不抛业务错。 */
  async verifyPassword(userId: string, password: string) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const account = await this.findById(id);
    if (!account?.passwordHash || account.status !== 'ACTIVE') return false;
    return bcrypt.compare(password, account.passwordHash);
  }

  /** 开发态免密登录（/api/dev/session）：按用户名取本地账户的会话素材；不命中返回 null。 */
  async devSession(username: string) {
    const account = await this.prisma.account.findUnique({
      // 用户名统一小写存储（见 register），这里同口径匹配，避免 PG 大小写敏感查不到。
      where: { username: username.trim().toLowerCase() },
    });
    if (!account || account.status !== 'ACTIVE') return null;
    return {
      userId: String(account.id),
      username: account.username,
      role: account.role === 'PLATFORM_ADMIN' ? 'admin' : 'user',
      tokenVersion: account.tokenVersion,
    } as const;
  }

  /** 开发态账号候选列表（仅本地用户，供一键登录面板）。 */
  async listActiveForDev() {
    const rows = await this.prisma.account.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { id: 'asc' },
      take: 50,
      select: { id: true, username: true, role: true },
    });
    return rows.map((row) => ({
      username: row.username,
      userId: String(row.id),
      displayName: row.username,
      role: row.role === 'PLATFORM_ADMIN' ? 'admin' : 'user',
    }));
  }

  async register(
    input: {
      mode?: RegisterMode;
      username?: string;
      password?: string;
      email?: string;
      phone?: string;
      code?: string;
      /** 可选邀请码：填写则必须存在，建立邀请关系；未填/不存在时报错不静默忽略。 */
      inviteCode?: string;
      /** 选填行业：必须是管理员配置且启用的行业，未填则不记录。 */
      industry?: string;
      /** 前端勾选认可的协议（编码 + 版本），版本过期或缺失一律拒绝注册。 */
      terms?: { code: string; version: string }[];
    },
    ctx: LoginContext = {},
  ) {
    const mode = input.mode || 'USERNAME';
    // 同意校验放在最前：未同意不消耗验证码、不占用用户名，用户勾选后可直接重试
    const consents = this.agreements
      ? await this.agreements.requireRegisterConsent(input.terms || [])
      : [];
    const modes = await this.settings.registerModes();
    if (!modes.includes(mode)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该注册方式未被管理员开启',
      );
    }
    const availability = await this.settings.channelAvailability();
    if (mode === 'EMAIL' && !availability.EMAIL) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '邮箱注册未配置 SMTP，暂不可用',
      );
    }
    if (mode === 'PHONE' && !availability.PHONE) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '手机号注册未配置短信服务，暂不可用',
      );
    }
    this.assertPassword(input.password || '');
    // 用户名归一化为小写：MySQL 默认排序规则不区分大小写、PostgreSQL 区分，
    // 统一在小写口径写入与匹配，才能让「大小写不敏感的用户名」在两库上行为一致（登录/唯一约束）。
    let username = (input.username || '').trim().toLowerCase();
    let email: string | null = null;
    let phone: string | null = null;
    if (mode === 'USERNAME') {
      if (!USERNAME_PATTERN.test(username)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '用户名需为 3-32 位字母、数字、下划线或连字符',
        );
      }
    } else if (mode === 'EMAIL') {
      email = (input.email || '').trim().toLowerCase();
      if (!EMAIL_PATTERN.test(email)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '邮箱格式不正确');
      }
      await this.channels.consumeCode(
        'REGISTER',
        'EMAIL',
        email,
        input.code || '',
      );
      // 邮箱注册自动生成可用名（截断去重留给冲突检查兜底）
      if (!username)
        username = email
          .split('@')[0]
          .slice(0, 32)
          .replace(/[^\w-]/g, '_');
    } else {
      phone = (input.phone || '').trim();
      if (!PHONE_PATTERN.test(phone)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '手机号格式不正确');
      }
      await this.channels.consumeCode(
        'REGISTER',
        'SMS',
        phone,
        input.code || '',
      );
      if (!username) username = `u_${phone.slice(-8)}`;
    }
    await this.assertUnique({ username, email, phone });
    // 行业（非必填）：只接受管理员配置且启用的行业，避免写入任意文本
    const industry = (input.industry || '').trim();
    if (industry) {
      const option = await this.prisma.industryOption.findFirst({
        where: { name: industry, enabled: true },
        select: { id: true },
      });
      if (!option) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '所选行业不存在或已停用，请重新选择',
        );
      }
    }
    // 邀请码（非必填）：填了就要能对上邀请人，否则明确报错
    const inviteCodeInput = (input.inviteCode || '').trim().toUpperCase();
    let inviterId: number | null = null;
    if (inviteCodeInput) {
      const inviter = await this.prisma.account.findUnique({
        where: { inviteCode: inviteCodeInput },
      });
      if (!inviter) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '邀请码不存在，请核对后重试',
        );
      }
      inviterId = inviter.id;
    }
    // 用户名撞车时加随机后缀重试一次（邮箱/手机注册生成的名字）
    if (await this.prisma.account.findFirst({ where: { username } })) {
      username = `${username}_${randomBytes(2).toString('hex')}`.slice(0, 32);
    }
    const created = await this.prisma.account.create({
      data: {
        username,
        email,
        phone,
        passwordHash: await bcrypt.hash(input.password || '', 10),
        emailVerified: email ? 1 : 0,
        phoneVerified: phone ? 1 : 0,
        industry,
        inviteCode: await this.reserveInviteCode(),
        invitedBy: inviterId,
      },
    });
    await this.recordAgreements(created.id, consents, ctx);
    await this.syncDirectory(created);
    await this.audit(created.id.toString(), 'ACCOUNT_REGISTER', `mode=${mode}`);
    await this.createRegistrationApiKey(created.id);
    // 注册赠分 + 邀请奖励：best-effort，失败绝不阻断注册主流程。
    if (this.points) {
      try {
        await this.points.grantOnRegister(String(created.id), inviterId);
      } catch {
        // 忽略积分发放异常
      }
    }
    return this.toPublic(created);
  }

  /**
   * 注册即签发一把 ek_ 开放接口 Key：账号首次登录「API Key 管理」就有可用凭据，
   * AWBotDSH 连接平台后也能同步到本机。
   * 明文只在本次写入时存在于进程内，落库只存 SHA-256 指纹与密文。
   */
  private async createRegistrationApiKey(userId: number) {
    const plain = `ek_${randomBytes(24).toString('hex')}`;
    const row = await this.prisma.apiKey.create({
      data: {
        userId: String(userId),
        keyHash: createHash('sha256').update(plain).digest('hex'),
        keyCipher: new AccountCrypto().encrypt(plain),
        masked: maskApiKey(plain),
        name: '注册自动创建',
      },
    });
    await this.audit(
      String(userId),
      'API_KEY_CREATE',
      `#${row.id} ${row.masked}（注册自动创建）`,
    );
  }

  private async assertUnique(input: {
    username: string;
    email: string | null;
    phone: string | null;
  }) {
    const or: Record<string, unknown>[] = [{ username: input.username }];
    if (input.email) or.push({ email: input.email });
    if (input.phone) or.push({ phone: input.phone });
    const clash = await this.prisma.account.findFirst({ where: { OR: or } });
    if (clash) {
      const field =
        clash.username === input.username
          ? '用户名'
          : input.email && clash.email === input.email
            ? '邮箱'
            : '手机号';
      throw new BusinessException(ErrorCode.CONFLICT, `${field}已被占用`);
    }
  }

  private assertPassword(password: string) {
    if (
      password.length < PASSWORD_MIN_LENGTH ||
      !/[A-Za-z]/.test(password) ||
      !/\d/.test(password)
    ) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '密码至少 8 位，且需同时包含字母和数字',
      );
    }
  }

  // ---------- 发送验证码（注册 / 登录 / 找回密码 / 换绑） ----------

  async sendRegisterCode(channel: 'EMAIL' | 'SMS', target: string) {
    const modes = await this.settings.registerModes();
    const mode = channel === 'EMAIL' ? 'EMAIL' : 'PHONE';
    if (!modes.includes(mode)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该注册方式未被管理员开启',
      );
    }
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    if (channel === 'EMAIL') {
      if (!EMAIL_PATTERN.test(normalized)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '邮箱格式不正确');
      }
      await this.channels.sendEmailCode(
        'REGISTER',
        normalized,
        '【账户注册】验证码',
        (code) => `您的注册验证码是 ${code}，5 分钟内有效。`,
      );
    } else {
      if (!PHONE_PATTERN.test(normalized)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '手机号格式不正确');
      }
      await this.channels.sendSmsCode('REGISTER', normalized);
    }
    return { sent: true };
  }

  // ---------- 登录 ----------

  /** 本地登录：返回签好名的会话令牌（路由层写 Cookie）。 */
  async login(
    identifier: string,
    password: string,
    ctx: LoginContext,
    captcha?: { captchaId?: string; captchaCode?: string },
  ) {
    const loginMode = await this.settings.loginMode();
    if (loginMode === 'EMAIL_CODE' || loginMode === 'SMS_CODE') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        loginMode === 'EMAIL_CODE'
          ? '当前登录方式为邮箱验证码登录，请使用邮箱验证码登录'
          : '当前登录方式为手机验证码登录，请使用手机验证码登录',
      );
    }
    if (loginMode === 'CAPTCHA') {
      if (!this.captcha) {
        throw new BusinessException(
          ErrorCode.SERVICE_UNAVAILABLE,
          '图形验证码服务不可用，请联系管理员',
        );
      }
      await this.captcha.assertValid(
        captcha?.captchaId || '',
        captcha?.captchaCode || '',
      );
    }
    const key = identifier.trim().toLowerCase();
    const state = this.failures.get(key);
    if (state && state.lockedUntil > Date.now()) {
      await this.logLogin(
        key,
        null,
        false,
        ctx,
        '尝试过于频繁，账号已临时锁定',
      );
      throw new BusinessException(
        ErrorCode.RATE_LIMITED,
        '连续失败次数过多，账号已锁定 10 分钟',
      );
    }
    const account = await this.prisma.account.findFirst({
      where: {
        OR: [{ username: key }, { email: key }, { phone: identifier.trim() }],
      },
    });
    const ok =
      account?.passwordHash &&
      (await bcrypt.compare(password, account.passwordHash));
    if (!account || !ok) {
      this.registerFailure(key);
      await this.logLogin(
        key,
        account?.id.toString(),
        false,
        ctx,
        '账号或密码错误',
      );
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号或密码错误');
    }
    return this.establishSession(account, key, ctx);
  }

  /**
   * 身份核验通过后的统一收口（密码登录与验证码登录共用）：
   * 锁定计数清零 → 封禁/注销处置（冷静期内登录即撤销注销）→ 续期 → 审计 → 会话素材。
   */
  private async establishSession(
    account: Account,
    key: string,
    ctx: LoginContext,
  ) {
    this.failures.delete(key);
    if (account.status === 'BANNED') {
      await this.logLogin(key, String(account.id), false, ctx, '账号已被封禁');
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        `账号已被封禁${account.banReason ? `：${account.banReason}` : ''}，如需申诉请联系管理员`,
      );
    }
    if (account.status === 'DELETED') {
      const cooldownMs = (await this.settings.cooldownDays()) * 86_400_000;
      const cancelled =
        account.deletedAt &&
        Date.now() - account.deletedAt.getTime() <= cooldownMs;
      if (!cancelled) {
        await this.logLogin(key, String(account.id), false, ctx, '账号已注销');
        throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号或密码错误');
      }
      // 冷静期内重新登录 = 撤销注销
      await this.prisma.account.update({
        where: { id: account.id },
        data: { status: 'ACTIVE', deletedAt: null },
      });
      await this.syncDirectory({ ...account, status: 'ACTIVE' });
      await this.audit(
        String(account.id),
        'ACCOUNT_DEACTIVATE_CANCELLED',
        '冷静期内重新登录',
      );
    }
    const renewed = await this.prisma.account.update({
      where: { id: account.id },
      data: { lastLoginAt: new Date() },
    });
    await this.logLogin(key, String(account.id), true, ctx);
    // 子账号：数据归属主账号，令牌里带实际上操作人与可访问模块。
    const sub = await this.prisma.subAccount.findUnique({
      where: { accountId: renewed.id },
    });
    if (sub) {
      if (sub.status !== 'ACTIVE') {
        await this.logLogin(
          key,
          String(account.id),
          false,
          ctx,
          '子账号已停用',
        );
        throw new BusinessException(
          ErrorCode.FORBIDDEN,
          '该子账号已被主账号停用，请联系主账号恢复后重试',
        );
      }
      const owner = await this.prisma.account.findUnique({
        where: { id: Number(sub.ownerUserId) },
      });
      if (!owner || owner.status !== 'ACTIVE') {
        await this.logLogin(
          key,
          String(account.id),
          false,
          ctx,
          '主账号不可用',
        );
        throw new BusinessException(
          ErrorCode.FORBIDDEN,
          '所属主账号不可用，请联系主账号处理',
        );
      }
      await this.prisma.subAccount.update({
        where: { id: sub.id },
        data: { lastLoginAt: new Date() },
      });
      return {
        userId: sub.ownerUserId,
        username: renewed.username,
        role: 'user',
        tokenVersion: owner.tokenVersion,
        mustChangePassword: renewed.mustChangePassword === 1,
        public: this.toPublic(renewed),
        actorUserId: String(renewed.id),
        subAccountId: sub.id,
        subAccountName: sub.name,
        scopes: Array.isArray(sub.scopesJson)
          ? (sub.scopesJson as string[]).filter(
              (item): item is string => typeof item === 'string',
            )
          : [],
      };
    }
    return {
      userId: String(renewed.id),
      username: renewed.username,
      role: renewed.role === 'PLATFORM_ADMIN' ? 'admin' : 'user',
      tokenVersion: renewed.tokenVersion,
      mustChangePassword: renewed.mustChangePassword === 1,
      public: this.toPublic(renewed),
    };
  }

  // ---------- 验证码登录 ----------

  /**
   * 发送登录验证码：要求「该登录方式已开 + 通道已配」，目标必须已注册。
   * 为防枚举，账号不存在时同样回「已发送」而不真的发码（与找回密码同口径）。
   */
  async sendLoginCode(channel: 'EMAIL' | 'SMS', target: string) {
    const methods = await this.settings.loginMethods();
    const method = channel === 'EMAIL' ? 'EMAIL_CODE' : 'SMS_CODE';
    if (!methods.includes(method)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该登录方式未被管理员开启',
      );
    }
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    if (channel === 'EMAIL') {
      if (!EMAIL_PATTERN.test(normalized)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '邮箱格式不正确');
      }
    } else if (!PHONE_PATTERN.test(normalized)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '手机号格式不正确');
    }
    const account = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL' ? { email: normalized } : { phone: normalized },
    });
    if (!account) return { sent: true };
    if (channel === 'EMAIL') {
      await this.channels.sendEmailCode(
        'LOGIN',
        normalized,
        '【登录】验证码',
        (code) => `您的登录验证码是 ${code}，5 分钟内有效。`,
      );
    } else {
      await this.channels.sendSmsCode('LOGIN', normalized);
    }
    return { sent: true };
  }

  /** 验证码登录：核销 LOGIN 验证码 → 按邮箱/手机找账号 → 与密码登录同一收口。 */
  async loginByCode(
    channel: 'EMAIL' | 'SMS',
    target: string,
    code: string,
    ctx: LoginContext,
  ) {
    const methods = await this.settings.loginMethods();
    const method = channel === 'EMAIL' ? 'EMAIL_CODE' : 'SMS_CODE';
    if (!methods.includes(method)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '该登录方式未被管理员开启',
      );
    }
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    await this.channels.consumeCode('LOGIN', channel, normalized, code);
    const account = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL' ? { email: normalized } : { phone: normalized },
    });
    if (!account) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号不存在');
    }
    return this.establishSession(account, normalized, ctx);
  }

  // ---------- 微信扫码 ----------

  /**
   * 扫码授权回来后：优先按 unionId、其次 openId 找绑定。
   * 已绑定 → 登录；未绑定且后台开了自动注册 → 建号并绑定；否则回「待绑定」，由前端用
   * 账号密码 / 验证码证明身份后再绑。
   */
  async wechatAuthenticate(
    profile: WechatProfileInput,
    ctx: LoginContext,
    terms: { code: string; version: string }[] = [],
  ): Promise<
    | { status: 'LOGIN'; session: Awaited<ReturnType<AccountService['login']>> }
    | { status: 'BIND'; profile: WechatProfileInput }
  > {
    let binding = profile.unionId
      ? await this.prisma.accountBinding.findFirst({
          where: { provider: profile.provider, unionId: profile.unionId },
        })
      : null;
    if (!binding) {
      binding = await this.prisma.accountBinding.findUnique({
        where: {
          provider_openId: {
            provider: profile.provider,
            openId: profile.openId,
          },
        },
      });
    }
    if (binding) {
      const account = await this.findById(Number(binding.userId));
      if (account) {
        // 同一微信在新应用下换了 openid：补一条绑定，后续按新 openid 直达
        if (binding.openId !== profile.openId) {
          await this.prisma.accountBinding
            .create({
              data: this.bindingData(account.id, profile),
            })
            .catch(() => undefined);
        }
        await this.prisma.accountBinding
          .update({
            where: { id: binding.id },
            data: {
              unionId: profile.unionId || undefined,
              nickname: profile.nickname || undefined,
              avatarUrl: profile.avatarUrl || undefined,
            },
          })
          .catch(() => undefined);
        await this.audit(
          String(account.id),
          'ACCOUNT_WECHAT_LOGIN',
          `provider=${profile.provider}`,
        );
        return {
          status: 'LOGIN',
          session: await this.establishSession(account, profile.openId, ctx),
        };
      }
    }
    const wechat = await this.settings.wechat();
    if (wechat?.autoRegister) {
      // 自动注册同样受协议约束：扫码页未勾选同意时不建号，明确告知回注册页勾选
      const consents = this.agreements
        ? await this.agreements.requireRegisterConsent(terms)
        : [];
      const account = await this.createWechatAccount(profile, consents, ctx);
      await this.audit(
        String(account.id),
        'ACCOUNT_WECHAT_LOGIN',
        `provider=${profile.provider} auto-register`,
      );
      return {
        status: 'LOGIN',
        session: await this.establishSession(account, profile.openId, ctx),
      };
    }
    return { status: 'BIND', profile };
  }

  /** 把当前微信身份绑到已核验身份的账号上（已绑同账号幂等，绑了别人则明确冲突）。 */
  async bindWechat(userId: string, profile: WechatProfileInput) {
    const accountId = Number(userId);
    const existing = await this.prisma.accountBinding.findUnique({
      where: {
        provider_openId: {
          provider: profile.provider,
          openId: profile.openId,
        },
      },
    });
    if (existing) {
      if (existing.userId === String(accountId)) return { bound: true };
      throw new BusinessException(
        ErrorCode.CONFLICT,
        '该微信已绑定其他账号，无法重复绑定',
      );
    }
    await this.prisma.accountBinding.create({
      data: this.bindingData(accountId, profile),
    });
    await this.audit(
      userId,
      'ACCOUNT_WECHAT_BIND',
      `provider=${profile.provider}`,
    );
    return { bound: true };
  }

  private bindingData(accountId: number, profile: WechatProfileInput) {
    return {
      userId: String(accountId),
      provider: profile.provider,
      openId: profile.openId,
      unionId: profile.unionId || null,
      nickname: profile.nickname?.slice(0, 64) || null,
      avatarUrl: profile.avatarUrl?.slice(0, 512) || null,
    };
  }

  /** 微信自动注册：生成 wx_ 前缀用户名，密码留空（只能走微信/验证码登录）。 */
  private async createWechatAccount(
    profile: WechatProfileInput,
    consents: { id: number; code: string; version: string }[],
    ctx: LoginContext,
  ): Promise<Account> {
    const tail = profile.openId.slice(-8).replace(/[^A-Za-z0-9]/g, '');
    let username = `wx_${tail || Date.now().toString(36)}`
      .toLowerCase()
      .slice(0, 32);
    if (await this.prisma.account.findFirst({ where: { username } })) {
      username = `${username}_${randomBytes(2).toString('hex')}`.slice(0, 32);
    }
    const account = await this.prisma.account.create({
      data: {
        username,
        passwordHash: null,
        inviteCode: await this.reserveInviteCode(),
        avatar: profile.avatarUrl?.slice(0, 512) || null,
      },
    });
    try {
      await this.prisma.accountBinding.create({
        data: this.bindingData(account.id, profile),
      });
    } catch {
      // 并发下同 openid 已抢先绑定：回收刚建的账号，交由下一次登录命中绑定
      await this.prisma.account.delete({ where: { id: account.id } });
      throw new BusinessException(
        ErrorCode.CONFLICT,
        '该微信正在绑定中，请重试',
      );
    }
    await this.recordAgreements(account.id, consents, ctx);
    await this.syncDirectory(account);
    await this.audit(String(account.id), 'ACCOUNT_REGISTER', 'mode=WECHAT');
    if (this.points) {
      try {
        await this.points.grantOnRegister(String(account.id), null);
      } catch {
        // 忽略积分发放异常
      }
    }
    return account;
  }

  private registerFailure(key: string) {
    const state = this.failures.get(key) || { count: 0, lockedUntil: 0 };
    state.count += 1;
    if (state.count >= LOCK_THRESHOLD) {
      state.lockedUntil = Date.now() + LOCK_MS;
      state.count = 0;
    }
    this.failures.set(key, state);
  }

  private async logLogin(
    account: string,
    userId: string | null | undefined,
    success: boolean,
    ctx: LoginContext,
    reason?: string,
  ) {
    await this.prisma.loginLog
      .create({
        data: {
          account: account.slice(0, 160),
          userId: userId || null,
          success: success ? 1 : 0,
          reason: reason?.slice(0, 120) || null,
          ip: ctx.ip?.slice(0, 64) || null,
          userAgent: ctx.userAgent?.slice(0, 255) || null,
        },
      })
      .catch(() => undefined);
  }

  async loginLogs(user: CurrentUser, limit = 20) {
    const rows = await this.prisma.loginLog.findMany({
      where: { userId: user.selfId() },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((row) => ({
      id: row.id,
      account: row.account,
      success: row.success === 1,
      reason: row.reason || '',
      ip: row.ip || '',
      userAgent: row.userAgent || '',
      createdAt: row.createdAt.toISOString(),
    }));
  }

  // ---------- 找回密码 ----------

  /**
   * 找回 / 设密统一策略校验：与登录方式同一份后台配置。
   * 密码登录关闭时整条链路关闭；通道需「勾选登录方式 + 凭据已配置」。
   */
  private async assertRecoveryChannel(channel: 'EMAIL' | 'SMS') {
    const recovery = await this.settings.passwordRecoveryAvailability();
    if (!recovery.enabled) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '管理员未开启密码找回，请联系平台管理员在后台「账号与登录」里设置',
      );
    }
    if (channel === 'EMAIL' && !recovery.EMAIL) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '邮箱找回未启用：请确认管理员已选择「发送密码重置邮件」并配置 SMTP',
      );
    }
    if (channel === 'SMS' && !recovery.SMS) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '短信找回未启用：请确认管理员已开启手机验证码登录并配置阿里云短信',
      );
    }
  }

  async requestPasswordReset(
    channel: 'EMAIL' | 'SMS',
    target: string,
    linkBase?: string,
  ) {
    await this.assertRecoveryChannel(channel);
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    const account = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL' ? { email: normalized } : { phone: normalized },
    });
    // 账号不存在与存在都返回成功，避免探测注册库
    if (!account) return { sent: true };
    if (channel === 'EMAIL') {
      const mode = await this.settings.passwordResetMode();
      await this.channels.sendEmailCode(
        'RESET_PASSWORD',
        normalized,
        '【找回密码】重置密码',
        () => `您正在重置登录密码，请点击下方链接完成设置。`,
        {
          forceLink: mode === 'EMAIL',
          linkBase: linkBase || undefined,
        },
      );
    } else {
      await this.channels.sendSmsCode('RESET_PASSWORD', normalized);
    }
    return { sent: true };
  }

  /**
   * 未登录状态用「账号 + 旧密码」改密：仅当管理员选择「输入旧密码重置」时开放。
   * 账号可以是用户名 / 邮箱 / 手机号；旧密码错误按与登录相同的失败计数锁定，防止爆破。
   */
  async resetPasswordByOldPassword(
    identifier: string,
    oldPassword: string,
    newPassword: string,
  ) {
    const mode = await this.settings.passwordResetMode();
    if (mode !== 'OLD_PASSWORD') {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '管理员未开启旧密码重置方式',
      );
    }
    this.assertPassword(newPassword);
    const key = identifier.trim().toLowerCase();
    const state = this.failures.get(key);
    if (state && state.lockedUntil > Date.now()) {
      throw new BusinessException(
        ErrorCode.RATE_LIMITED,
        '连续失败次数过多，账号已锁定 10 分钟',
      );
    }
    const raw = identifier.trim();
    const account = await this.prisma.account.findFirst({
      where: {
        OR: [{ username: key }, { email: key }, { phone: raw }],
      },
    });
    const ok =
      account?.passwordHash &&
      (await bcrypt.compare(oldPassword, account.passwordHash));
    if (!account || !ok) {
      this.registerFailure(key);
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号或旧密码错误');
    }
    this.failures.delete(key);
    if (account.status === 'BANNED') {
      throw new BusinessException(
        ErrorCode.FORBIDDEN,
        `账号已被封禁${account.banReason ? `：${account.banReason}` : ''}`,
      );
    }
    if (account.status === 'DELETED') {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号已注销');
    }
    await this.writePassword(account.id, newPassword);
    await this.audit(
      String(account.id),
      'ACCOUNT_PASSWORD_RESET',
      'via=old-password',
    );
    return { reset: true };
  }

  async resetPassword(
    channel: 'EMAIL' | 'SMS',
    target: string,
    code: string,
    newPassword: string,
  ) {
    await this.assertRecoveryChannel(channel);
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    this.assertPassword(newPassword);
    await this.channels.consumeCode(
      'RESET_PASSWORD',
      channel,
      normalized,
      code,
    );
    const account = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL' ? { email: normalized } : { phone: normalized },
    });
    if (!account)
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号不存在');
    await this.writePassword(account.id, newPassword);
    await this.audit(
      String(account.id),
      'ACCOUNT_PASSWORD_RESET',
      `channel=${channel}`,
    );
    return { reset: true };
  }

  /** 邮件一次性链接找回：令牌换目标，再按同一套策略与密码口径重置。 */
  async resetPasswordByToken(token: string, newPassword: string) {
    this.assertPassword(newPassword);
    const { channel, target } = await this.channels.consumeToken(
      'RESET_PASSWORD',
      token,
    );
    await this.assertRecoveryChannel(channel);
    const account = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL'
          ? { email: target.toLowerCase() }
          : { phone: target },
    });
    if (!account)
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号不存在');
    await this.writePassword(account.id, newPassword);
    await this.audit(
      String(account.id),
      'ACCOUNT_PASSWORD_RESET',
      `channel=${channel};via=link`,
    );
    return { reset: true };
  }

  private async writePassword(accountId: number, newPassword: string) {
    return this.prisma.account.update({
      where: { id: accountId },
      data: {
        passwordHash: await bcrypt.hash(newPassword, 10),
        tokenVersion: { increment: 1 },
        mustChangePassword: 0,
      },
    });
  }

  private sessionOf(account: Account, user?: CurrentUser) {
    const role = account.role === 'PLATFORM_ADMIN' ? 'admin' : 'user';
    if (user?.isSubAccount()) {
      // 子账号改密后仍以主账号为数据归属：tokenVersion 沿用主账号的，避免被主账号会话校验拦下。
      return {
        userId: user.userId,
        username: account.username,
        role,
        tokenVersion: user.tokenVersion ?? account.tokenVersion,
        actorUserId: String(account.id),
        subAccountId: user.subAccountId,
        subAccountName: user.subAccountName,
        scopes: user.scopes,
      };
    }
    return {
      userId: String(account.id),
      username: account.username,
      role,
      tokenVersion: account.tokenVersion,
    };
  }

  // ---------- 登录态：账号安全视图 / 验证码设置密码 ----------

  /** 账号安全页数据：绑定情况（脱敏）+ 可用的验证码设密通道，与后台策略同源。 */
  async securityView(user: CurrentUser) {
    const account = await this.ownedAccount(user);
    const recovery = await this.settings.passwordRecoveryAvailability();
    return {
      username: account.username,
      hasPassword: !!account.passwordHash,
      email: maskEmail(account.email),
      phone: maskPhone(account.phone),
      emailVerified: account.emailVerified === 1,
      phoneVerified: account.phoneVerified === 1,
      passwordLoginEnabled: recovery.PASSWORD,
      codeChannels: {
        EMAIL: recovery.EMAIL && !!account.email,
        SMS: recovery.SMS && !!account.phone,
      },
    };
  }

  /** 向当前账号自身绑定的邮箱/手机发「设置密码」验证码（独立 SET_PASSWORD 场景）。 */
  async sendSetPasswordCode(user: CurrentUser, channel: 'EMAIL' | 'SMS') {
    const account = await this.ownedAccount(user);
    await this.assertRecoveryChannel(channel);
    const target = channel === 'EMAIL' ? account.email : account.phone;
    if (!target) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        channel === 'EMAIL'
          ? '当前账号未绑定邮箱，请先在资料中绑定'
          : '当前账号未绑定手机号，请先在资料中绑定',
      );
    }
    if (channel === 'EMAIL') {
      await this.channels.sendEmailCode(
        'SET_PASSWORD',
        target,
        '【设置密码】设置登录密码',
        (code) => `您的设置密码验证码是 ${code}，5 分钟内有效。`,
      );
    } else {
      await this.channels.sendSmsCode('SET_PASSWORD', target);
    }
    return {
      sent: true,
      target: channel === 'EMAIL' ? maskEmail(target) : maskPhone(target),
    };
  }

  /** 已登录且无旧密码：验证本人绑定的邮箱/手机后设置新密码，当前设备换发会话。 */
  async setPasswordByCode(
    user: CurrentUser,
    channel: 'EMAIL' | 'SMS',
    code: string,
    newPassword: string,
  ) {
    const account = await this.ownedAccount(user);
    await this.assertRecoveryChannel(channel);
    const target = channel === 'EMAIL' ? account.email : account.phone;
    if (!target) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '当前账号未绑定该通道，请先完成绑定',
      );
    }
    this.assertPassword(newPassword);
    await this.channels.consumeCode('SET_PASSWORD', channel, target, code);
    const updated = await this.writePassword(account.id, newPassword);
    await this.audit(
      user.selfId(),
      'ACCOUNT_PASSWORD_SET',
      `channel=${channel}`,
    );
    return { changed: true, session: this.sessionOf(updated, user) };
  }

  // ---------- 登录态自助：改密 / 资料 / 换绑 / 注销 ----------

  private async ownedAccount(user: CurrentUser): Promise<Account> {
    const account = await this.findByUserId(user.selfId());
    if (!account)
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号不存在');
    return account;
  }

  async changePassword(
    user: CurrentUser,
    oldPassword: string,
    newPassword: string,
  ) {
    const account = await this.ownedAccount(user);
    if (
      !account.passwordHash ||
      !(await bcrypt.compare(oldPassword, account.passwordHash))
    ) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '原密码不正确');
    }
    this.assertPassword(newPassword);
    const updated = await this.prisma.account.update({
      where: { id: account.id },
      data: {
        passwordHash: await bcrypt.hash(newPassword, 10),
        tokenVersion: { increment: 1 },
        mustChangePassword: 0,
      },
    });
    await this.audit(user.selfId(), 'ACCOUNT_PASSWORD_CHANGED', '');
    // 回传新会话素材：路由据此换发 Cookie，使当前设备免重登，其余旧会话失效。
    return {
      changed: true,
      session: this.sessionOf(updated, user),
    };
  }

  async updateProfile(
    user: CurrentUser,
    body: { avatar?: string; intro?: string; lang?: string },
  ) {
    const account = await this.ownedAccount(user);
    const updated = await this.prisma.account.update({
      where: { id: account.id },
      data: {
        ...(body.avatar !== undefined
          ? { avatar: body.avatar.slice(0, 512) }
          : {}),
        ...(body.intro !== undefined
          ? { intro: body.intro.slice(0, 500) }
          : {}),
        ...(body.lang !== undefined ? { lang: body.lang.slice(0, 16) } : {}),
      },
    });
    await this.syncDirectory(updated);
    return this.toPublic(updated);
  }

  async sendRebindCode(
    user: CurrentUser,
    channel: 'EMAIL' | 'SMS',
    target: string,
  ) {
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    const clash = await this.prisma.account.findFirst({
      where:
        channel === 'EMAIL' ? { email: normalized } : { phone: normalized },
    });
    if (clash && clash.id.toString() !== user.userId) {
      throw new BusinessException(
        ErrorCode.CONFLICT,
        '该渠道已被其他账号绑定，无法换绑',
      );
    }
    if (channel === 'EMAIL') {
      if (!EMAIL_PATTERN.test(normalized)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '邮箱格式不正确');
      }
      await this.channels.sendEmailCode(
        'REBIND',
        normalized,
        '【换绑邮箱】验证码',
        (code) => `您的换绑验证码是 ${code}，5 分钟内有效。`,
      );
    } else {
      if (!PHONE_PATTERN.test(normalized)) {
        throw new BusinessException(ErrorCode.BAD_REQUEST, '手机号格式不正确');
      }
      await this.channels.sendSmsCode('REBIND', normalized);
    }
    return { sent: true };
  }

  async confirmRebind(
    user: CurrentUser,
    channel: 'EMAIL' | 'SMS',
    target: string,
    code: string,
  ) {
    const normalized =
      channel === 'EMAIL' ? target.trim().toLowerCase() : target.trim();
    await this.channels.consumeCode('REBIND', channel, normalized, code);
    const account = await this.ownedAccount(user);
    const updated = await this.prisma.account.update({
      where: { id: account.id },
      data:
        channel === 'EMAIL'
          ? { email: normalized, emailVerified: 1 }
          : { phone: normalized, phoneVerified: 1 },
    });
    await this.syncDirectory(updated);
    await this.audit(user.userId, 'ACCOUNT_REBIND', `channel=${channel}`);
    return this.toPublic(updated);
  }

  async deactivate(user: CurrentUser) {
    const account = await this.ownedAccount(user);
    const updated = await this.prisma.account.update({
      where: { id: account.id },
      data: {
        status: 'DELETED',
        deletedAt: new Date(),
        tokenVersion: { increment: 1 },
      },
    });
    await this.syncDirectory(updated);
    await this.audit(user.userId, 'ACCOUNT_DEACTIVATED', '');
    return {
      deactivated: true,
      cooldownDays: await this.settings.cooldownDays(),
    };
  }

  async me(user: CurrentUser) {
    const account = await this.prisma.account.findUnique({
      where: { id: Number(user.selfId()) },
    });
    if (!account)
      throw new BusinessException(ErrorCode.UNAUTHORIZED, '账号不存在');
    return {
      ...this.toPublic(account),
      // 子账号：前端据此隐藏主账号专属入口并按 scopes 过滤菜单。
      isSubAccount: user.isSubAccount(),
      ownerUserId: user.userId,
      subAccountId: user.subAccountId ?? null,
      subAccountName: user.subAccountName || '',
      scopes: user.scopes ?? null,
    };
  }

  // ---------- 邀请体系 ----------

  /** 采样一个未被占用的 6 位邀请码（重试兜底后扩到 8 位，几乎不可能走到）。 */
  private async reserveInviteCode(): Promise<string> {
    for (const length of [6, 8]) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const bytes = randomBytes(length);
        const code = Array.from(
          bytes,
          (byte) => INVITE_ALPHABET[byte % INVITE_ALPHABET.length],
        ).join('');
        const clash = await this.prisma.account.findUnique({
          where: { inviteCode: code },
        });
        if (!clash) return code;
      }
    }
    return `INV${Date.now().toString(36).toUpperCase().slice(-8)}`;
  }

  /**
   * 我的邀请信息：自己的邀请码（存量账户无码时懒生成落库）、被谁邀请、已邀请人数。
   * 邀请码本就用于对外分享，非机密。
   */
  async inviteInfo(user: CurrentUser) {
    const account = await this.ownedAccount(user);
    let inviteCode = account.inviteCode || '';
    if (!inviteCode) {
      inviteCode = await this.reserveInviteCode();
      // 并发下唯一索引兜底：冲突则重读已有码
      const updated = await this.prisma.account
        .update({ where: { id: account.id }, data: { inviteCode } })
        .catch(() =>
          this.prisma.account.findUniqueOrThrow({ where: { id: account.id } }),
        );
      if (!updated.inviteCode) {
        throw new BusinessException(
          ErrorCode.INTERNAL_ERROR,
          '邀请码生成失败，请稍后重试',
        );
      }
      inviteCode = updated.inviteCode;
    }
    const [inviter, invitedCount] = await Promise.all([
      account.invitedBy
        ? this.prisma.account.findUnique({
            where: { id: account.invitedBy },
            select: { id: true, username: true },
          })
        : Promise.resolve(null),
      this.prisma.account.count({ where: { invitedBy: account.id } }),
    ]);
    return {
      inviteCode,
      invitedBy: inviter
        ? { userId: String(inviter.id), username: inviter.username }
        : null,
      invitedCount,
    };
  }

  // ---------- 平台管理员兜底 ----------

  async adminResetPassword(user: CurrentUser, userId: string) {
    const account = await this.findByUserId(userId);
    if (!account)
      throw new BusinessException(ErrorCode.NOT_FOUND, '用户不存在');
    const plain = `${randomBytes(6).toString('base64url')}aA1`;
    await this.prisma.account.update({
      where: { id: account.id },
      data: {
        passwordHash: await bcrypt.hash(plain, 10),
        tokenVersion: { increment: 1 },
        mustChangePassword: 1,
      },
    });
    await this.audit(user.userId, 'ADMIN_PASSWORD_RESET', `target=${userId}`);
    // 一次性明文：仅本次响应出现，之后不可再取
    return { userId, newPassword: plain, mustChangePassword: true };
  }

  async adminSetStatus(
    user: CurrentUser,
    userId: string,
    status: 'ACTIVE' | 'BANNED',
    reason = '',
  ) {
    const account = await this.findByUserId(userId);
    if (!account)
      throw new BusinessException(ErrorCode.NOT_FOUND, '用户不存在');
    const updated = await this.prisma.account.update({
      where: { id: account.id },
      data: {
        status,
        banReason: status === 'BANNED' ? reason.slice(0, 255) : null,
        tokenVersion: { increment: 1 },
      },
    });
    await this.syncDirectory(updated);
    await this.audit(
      user.userId,
      status === 'BANNED' ? 'ADMIN_USER_BANNED' : 'ADMIN_USER_UNBANNED',
      `target=${userId} reason=${reason}`.slice(0, 480),
    );
    return this.toPublic(updated);
  }

  async adminSearchUsers(user: CurrentUser, keyword: string, limit = 20) {
    const trimmed = keyword.trim();
    // 用户名/邮箱以小写存储，手机号为数字：关键词统一小写后 contains，保证 PG 与 MySQL 命中一致。
    const needle = trimmed.toLowerCase();
    const rows = await this.prisma.account.findMany({
      where: trimmed
        ? {
            OR: [
              { username: { contains: needle } },
              { email: { contains: needle } },
              { phone: { contains: needle } },
            ],
          }
        : {},
      orderBy: { id: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((row) => this.toPublic(row));
  }

  /**
   * 平台后台直接开通账号并一次性配置多种身份：
   * - 基础账号（用户名/邮箱/手机/初始密码，首登强制改密）；
   * - 企业档案（企业名 / 信用代码 / 主体类型 / 省市）；
   * - 服务商备案（可多类目，直接 APPROVED；PLATFORM_AGENT 会顺带建代理商档案）；
   * - 企业成员关系（加入某企业主账号）；
   * - 平台管理员角色。
   * 全部在一个事务内完成，失败整体回滚；最后写审计。
   */
  async adminProvision(user: CurrentUser, body: Record<string, unknown>) {
    // 管理员校验在路由层 requireAdmin 完成（AccountService 不持有 IdentityService）。
    const text = (value: unknown) =>
      typeof value === 'string' ? value.trim() : '';
    const username = text(body.username);
    const password = typeof body.password === 'string' ? body.password : '';
    if (username.length < 3 || password.length < 6) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '用户名至少 3 位、初始密码至少 6 位',
      );
    }
    if (!USERNAME_PATTERN.test(username)) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '用户名需为 3-32 位字母、数字、下划线或连字符',
      );
    }
    const email = text(body.email).toLowerCase() || null;
    const phone = text(body.phone) || null;
    await this.assertUnique({ username, email, phone });
    const rawEnterprise = (
      body.enterprise && typeof body.enterprise === 'object'
        ? body.enterprise
        : null
    ) as Record<string, unknown> | null;
    const enterprise = rawEnterprise
      ? {
          name: text(rawEnterprise.name).slice(0, 200),
          uscc: text(rawEnterprise.uscc).slice(0, 32),
          subjectType: ['COMPANY', 'INDIVIDUAL', 'PERSONAL'].includes(
            text(rawEnterprise.subjectType),
          )
            ? text(rawEnterprise.subjectType)
            : 'COMPANY',
          province: text(rawEnterprise.province).slice(0, 48),
          city: text(rawEnterprise.city).slice(0, 48),
        }
      : null;
    const providerTypes = Array.isArray(body.providerTypes)
      ? (body.providerTypes as unknown[])
          .map((item) => text(item))
          .filter(
            (item) =>
              SERVICE_TYPES.includes(item as never) ||
              item === 'PLATFORM_AGENT',
          )
      : [];
    const memberOf = text(body.memberOfOrgUserId);
    const makeAdmin = body.makePlatformAdmin === true;
    const passwordHash = await bcrypt.hash(password, 10);
    const created = await this.prisma.$transaction(async (tx) => {
      const account = await tx.account.create({
        data: {
          username,
          email,
          phone,
          passwordHash,
          emailVerified: email ? 1 : 0,
          phoneVerified: phone ? 1 : 0,
          mustChangePassword: 1,
          role: makeAdmin ? 'PLATFORM_ADMIN' : 'USER',
        },
      });
      const userId = String(account.id);
      if (enterprise?.name) {
        await tx.enterpriseProfile.create({
          data: {
            userId,
            name: enterprise.name,
            uscc: enterprise.uscc,
            subjectType: enterprise.subjectType,
            province: enterprise.province,
            city: enterprise.city,
            status: 'APPROVED',
          },
        });
      }
      for (const providerType of providerTypes) {
        await tx.providerApplication.create({
          data: {
            userId,
            providerType,
            orgName: enterprise?.name || username,
            status: 'APPROVED',
            auditedAt: new Date(),
            intro: '平台后台直接开通',
          },
        });
        if (providerType === 'PLATFORM_AGENT') {
          const seq = (await tx.agentProfile.count()) + 1;
          await tx.agentProfile.create({
            data: {
              userId,
              agentNo: `AG${String(seq).padStart(5, '0')}`,
              province: enterprise?.province || '',
              city: enterprise?.city || '',
              createdBy: user.userId,
            },
          });
        }
      }
      if (memberOf) {
        const exists = await tx.orgStaff.findUnique({
          where: {
            orgType_orgUserId_memberUserId: {
              orgType: 'ENTERPRISE',
              orgUserId: memberOf,
              memberUserId: userId,
            },
          },
        });
        if (!exists) {
          await tx.orgStaff.create({
            data: {
              orgType: 'ENTERPRISE',
              orgUserId: memberOf,
              memberUserId: userId,
              status: 'ACTIVE',
              invitedBy: user.userId,
              confirmedAt: new Date(),
            },
          });
        }
      }
      return account;
    });
    await this.syncDirectory(created);
    await this.audit(
      user.userId,
      'ADMIN_PROVISION',
      `target=${created.id} roles=${providerTypes.join('/')}${makeAdmin ? ' admin' : ''}`,
    );
    return this.toPublic(created);
  }

  // ---------- 目录同步与审计 ----------

  /** user_directory 是本地 users 的投影：各模块「createdBy → 显示名」的查询不改代码。 */
  async syncDirectory(
    account: Pick<
      Account,
      'id' | 'username' | 'email' | 'avatar' | 'status' | 'createdAt'
    >,
  ) {
    const data = {
      username: account.username,
      displayName: account.username,
      email: account.email || '',
      avatarUrl: account.avatar || '',
      role: '',
      enabled: account.status === 'ACTIVE' ? 1 : 0,
      syncedAt: new Date(),
    };
    await this.prisma.userDirectory
      .upsert({
        where: { userId: String(account.id) },
        update: data,
        create: {
          userId: String(account.id),
          createdAt: account.createdAt,
          ...data,
        },
      })
      .catch(() => undefined);
  }

  /**
   * 注册同意留痕：编码/版本/时间/IP/UA 写 TermsAcceptance。
   * 留痕失败只记审计不回滚账号——注册前的版本强校验已成立，这里补的是凭证。
   */
  private async recordAgreements(
    accountId: number,
    consents: { id: number; code: string; version: string }[],
    ctx: LoginContext,
  ) {
    if (!consents.length) return;
    const userId = String(accountId);
    const ip = (ctx.ip || '').slice(0, 64);
    const userAgent = (ctx.userAgent || '').slice(0, 300);
    try {
      await this.prisma.$transaction(
        consents.map((doc) =>
          this.prisma.termsAcceptance.upsert({
            where: {
              userId_code_version: {
                userId,
                code: doc.code,
                version: doc.version,
              },
            },
            create: {
              documentId: doc.id,
              code: doc.code,
              version: doc.version,
              userId,
              ip,
              userAgent,
            },
            update: { ip, userAgent, acceptedAt: new Date() },
          }),
        ),
      );
    } catch (error) {
      await this.audit(
        userId,
        'ACCOUNT_AGREEMENT_RECORD_FAILED',
        `codes=${consents.map((doc) => `${doc.code}@${doc.version}`).join(',')} error=${String(error).slice(0, 200)}`,
      );
    }
  }

  private async audit(userId: string, action: string, detail: string) {
    await this.prisma.auditLog
      .create({
        data: {
          userId,
          action: action.slice(0, 64),
          detail: detail.slice(0, 500),
        },
      })
      .catch(() => undefined);
  }
}
