import { PrismaService } from '../prisma/prisma.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { text } from '../common/api';
import { AccountCrypto } from './account-crypto';

export type RegisterMode = 'USERNAME' | 'EMAIL' | 'PHONE';
export type LoginMethod = 'PASSWORD' | 'EMAIL_CODE' | 'SMS_CODE' | 'WECHAT';
/** 平台管理员单选的主登录方式：普通密码 + 图形验证码 / 手机验证码 / 邮箱验证码 / 普通密码免验证码。 */
export type LoginMode = 'CAPTCHA' | 'SMS_CODE' | 'EMAIL_CODE' | 'PASSWORD';
/** 平台管理员单选的密码重置方式：发送重置邮件 / 输入旧密码改密。 */
export type PasswordResetMode = 'EMAIL' | 'OLD_PASSWORD';
export type SmtpSettings = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  from: string;
  passCipher: string;
};
/** 平台服务邮箱的收信协议：发信固定走 SMTP，POP3 / IMAP 为平台后续收信扩展保留配置。 */
export type MailProtocol = 'SMTP' | 'POP3' | 'IMAP';
export type SmsSettings = {
  accessKeyId: string;
  accessKeySecretCipher: string;
  signName: string;
  templateCode: string;
  dailyLimit: number;
};
export type WechatSettings = {
  /** WECHAT_OPEN（开放平台网站应用扫码）等：绑定表里的 provider 口径。 */
  provider: string;
  appId: string;
  appSecretCipher: string;
  /** 后台总开关：关掉后登录页不出现「微信扫码」，回调也直接拒绝。 */
  enabled: boolean;
  /** 授权范围：开放平台网站应用固定 snsapi_login。 */
  scopes: string;
  /** 扫码后未绑定：true 自动建号，false 引导绑定已有账号。 */
  autoRegister: boolean;
};

/**
 * 账户板块的后台可配设置（存 system_settings 键值表）：
 * 注册通道、登录方式、找回密码链接前缀、注销冷静期，以及 SMTP / 阿里云短信 / 微信凭据（敏感项 AES-GCM 密文存储）。
 */
export class AccountSettingsService {
  static readonly REGISTER_MODES_KEY = 'account_register_modes';
  static readonly LOGIN_METHODS_KEY = 'account_login_methods';
  static readonly LOGIN_MODE_KEY = 'account_login_mode';
  static readonly PASSWORD_RESET_MODE_KEY = 'account_password_reset_mode';
  static readonly SMTP_KEY = 'account_smtp';
  static readonly MAIL_PROTOCOL_KEY = 'account_mail_protocol';
  static readonly SMS_KEY = 'account_sms';
  static readonly WECHAT_KEY = 'account_wechat';
  static readonly COOLDOWN_KEY = 'account_deactivate_cooldown_days';
  static readonly RESET_LINK_KEY = 'account_reset_link_base';

  private readonly crypto = new AccountCrypto();

  constructor(private readonly prisma: PrismaService) {}

  private async read(key: string): Promise<string> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    return row?.value || '';
  }
  private async write(key: string, value: string) {
    await this.prisma.systemSetting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
  }

  /** 注册通道：默认只开用户名注册（开源版开箱即用，无外部依赖）。 */
  async registerModes(): Promise<RegisterMode[]> {
    try {
      const parsed = JSON.parse(
        await this.read(AccountSettingsService.REGISTER_MODES_KEY),
      ) as unknown[];
      if (Array.isArray(parsed)) {
        const modes = parsed.filter((m): m is RegisterMode =>
          ['USERNAME', 'EMAIL', 'PHONE'].includes(text(m)),
        );
        if (modes.length) return [...new Set(modes)];
      }
    } catch {
      /* 配置损坏时回落默认 */
    }
    return ['USERNAME'];
  }

  /** 各通道可用性：EMAIL/PHONE 必须在后台配好对应渠道才可选。 */
  async channelAvailability() {
    return {
      USERNAME: true,
      EMAIL: await this.smtpConfigured(),
      PHONE: await this.smsConfigured(),
    };
  }

  /** 登录方式：默认只开常规登录（账号 + 密码），开箱即用无外部依赖。 */
  async loginMethods(): Promise<LoginMethod[]> {
    try {
      const parsed = JSON.parse(
        await this.read(AccountSettingsService.LOGIN_METHODS_KEY),
      ) as unknown[];
      if (Array.isArray(parsed)) {
        const methods = parsed.filter((m): m is LoginMethod =>
          ['PASSWORD', 'EMAIL_CODE', 'SMS_CODE', 'WECHAT'].includes(text(m)),
        );
        if (methods.length) return [...new Set(methods)];
      }
    } catch {
      /* 配置损坏时回落默认 */
    }
    return ['PASSWORD'];
  }

  /**
   * 管理员单选的主登录方式。旧数据没有该键时从 loginMethods 推导：
   * 邮箱验证码 → 手机验证码 → 常规密码登录；默认常规密码登录。
   */
  async loginMode(): Promise<LoginMode> {
    const raw = (await this.read(AccountSettingsService.LOGIN_MODE_KEY)).trim();
    if (['CAPTCHA', 'SMS_CODE', 'EMAIL_CODE', 'PASSWORD'].includes(raw)) {
      return raw as LoginMode;
    }
    const methods = await this.loginMethods();
    // 兼容旧的多选配置：同时勾了密码登录时仍按密码登录处理，避免升级后登录页被切换
    if (methods.includes('PASSWORD')) return 'PASSWORD';
    if (methods.includes('EMAIL_CODE')) return 'EMAIL_CODE';
    if (methods.includes('SMS_CODE')) return 'SMS_CODE';
    return 'PASSWORD';
  }

  /** 各登录方式可用性：验证码类需配好对应渠道、微信需配好参数才可选。 */
  async loginAvailability() {
    const [smtp, sms, wechat] = await Promise.all([
      this.smtpConfigured(),
      this.smsConfigured(),
      this.wechatConfigured(),
    ]);
    return {
      PASSWORD: true,
      EMAIL_CODE: smtp,
      SMS_CODE: sms,
      WECHAT: wechat,
    };
  }

  /** 管理员单选的密码重置方式：未配置时默认「旧密码重置」以兼容旧站点的账号安全页习惯。 */
  async passwordResetMode(): Promise<PasswordResetMode> {
    const raw = (
      await this.read(AccountSettingsService.PASSWORD_RESET_MODE_KEY)
    ).trim();
    if (raw === 'EMAIL' || raw === 'OLD_PASSWORD') return raw;
    return 'OLD_PASSWORD';
  }

  /**
   * 找回密码 / 已登录验证码设密可用性。
   * 新策略由 passwordResetMode 决定：EMAIL 需要 SMTP 已配置；OLD_PASSWORD 始终提供。
   * 同时保留旧通道字段（EMAIL/SMS）
   * 给已登录「验证码设置密码」与旧前端使用。
   */
  async passwordRecoveryAvailability() {
    const [mode, availability, methods] = await Promise.all([
      this.passwordResetMode(),
      this.loginAvailability(),
      this.loginMethods(),
    ]);
    const EMAIL = mode === 'EMAIL' && availability.EMAIL_CODE;
    const SMS = methods.includes('SMS_CODE') && availability.SMS_CODE;
    return {
      enabled: mode === 'OLD_PASSWORD' || EMAIL || SMS,
      PASSWORD: true,
      EMAIL,
      SMS,
      MODE: mode,
      OLD_PASSWORD: mode === 'OLD_PASSWORD',
      EMAIL_LINK: mode === 'EMAIL' && availability.EMAIL_CODE,
    };
  }

  /**
   * 公开配置：登录页据此渲染「有哪些方式」「微信开没开」「忘记密码能不能点」。
   * 只回布尔与方式名，微信 AppID/Secret 永不回传。
   */
  async publicLoginView() {
    const [methods, availability, wechat, passwordRecovery, loginMode] =
      await Promise.all([
        this.loginMethods(),
        this.loginAvailability(),
        this.wechat(),
        this.passwordRecoveryAvailability(),
        this.loginMode(),
      ]);
    return {
      loginMethods: methods,
      loginAvailability: availability,
      loginMode,
      captchaRequired: loginMode === 'CAPTCHA',
      wechat: { enabled: !!wechat?.enabled },
      passwordRecovery,
    };
  }

  async cooldownDays(): Promise<number> {
    const raw = Number(await this.read(AccountSettingsService.COOLDOWN_KEY));
    return Number.isInteger(raw) && raw >= 0 ? raw : 15;
  }
  /** 找回密码邮件里的重置链接前缀（前端页面地址）；未配置时邮箱走验证码而非链接。 */
  async resetLinkBase(): Promise<string> {
    return (await this.read(AccountSettingsService.RESET_LINK_KEY)).trim();
  }

  // ---------- SMTP / 平台服务邮箱 ----------
  /** 平台服务邮箱协议：默认 SMTP（重置邮件/验证码发信都走 SMTP）。 */
  async mailProtocol(): Promise<MailProtocol> {
    const raw = (
      await this.read(AccountSettingsService.MAIL_PROTOCOL_KEY)
    ).trim();
    return raw === 'POP3' || raw === 'IMAP' ? raw : 'SMTP';
  }
  async saveMailProtocol(protocol: MailProtocol) {
    if (protocol !== 'SMTP' && protocol !== 'POP3' && protocol !== 'IMAP') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '邮箱协议无效');
    }
    await this.write(AccountSettingsService.MAIL_PROTOCOL_KEY, protocol);
  }

  private parseSmtp(raw: string): SmtpSettings | null {
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as SmtpSettings;
      return value?.host && value?.user && value?.from ? value : null;
    } catch {
      return null;
    }
  }
  async smtpConfigured(): Promise<boolean> {
    return !!this.parseSmtp(await this.read(AccountSettingsService.SMTP_KEY));
  }
  async smtp(): Promise<SmtpSettings | null> {
    return this.parseSmtp(await this.read(AccountSettingsService.SMTP_KEY));
  }
  smtpPassword(settings: SmtpSettings): string {
    return this.crypto.decrypt(settings.passCipher);
  }
  /** 保存 SMTP 设置：密码字段传空串表示保留原密码。 */
  async saveSmtp(body: {
    host?: string;
    port?: number;
    secure?: boolean;
    user?: string;
    from?: string;
    password?: string;
  }) {
    if (!body.host || !body.user || !body.from) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        'SMTP 的 host / 账号 / 发件人必填',
      );
    }
    const previous = this.parseSmtp(
      await this.read(AccountSettingsService.SMTP_KEY),
    );
    const next: SmtpSettings = {
      host: String(body.host).trim(),
      port: Number(body.port) || 465,
      secure: body.secure !== false,
      user: String(body.user).trim(),
      from: String(body.from).trim(),
      passCipher: body.password
        ? this.crypto.encrypt(String(body.password))
        : previous?.passCipher || '',
    };
    await this.write(AccountSettingsService.SMTP_KEY, JSON.stringify(next));
  }

  // ---------- 阿里云短信 ----------
  private parseSms(raw: string): SmsSettings | null {
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as SmsSettings;
      return value?.accessKeyId && value?.signName && value?.templateCode
        ? value
        : null;
    } catch {
      return null;
    }
  }
  async smsConfigured(): Promise<boolean> {
    return !!this.parseSms(await this.read(AccountSettingsService.SMS_KEY));
  }
  async sms(): Promise<SmsSettings | null> {
    return this.parseSms(await this.read(AccountSettingsService.SMS_KEY));
  }
  smsSecret(settings: SmsSettings): string {
    return this.crypto.decrypt(settings.accessKeySecretCipher);
  }
  /** 保存短信设置：AccessKeySecret 传空串表示保留原值。 */
  async saveSms(body: {
    accessKeyId?: string;
    accessKeySecret?: string;
    signName?: string;
    templateCode?: string;
    dailyLimit?: number;
  }) {
    if (!body.accessKeyId || !body.signName || !body.templateCode) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '阿里云短信的 AccessKeyId / 签名 / 模板 Code 必填',
      );
    }
    const previous = this.parseSms(
      await this.read(AccountSettingsService.SMS_KEY),
    );
    const next: SmsSettings = {
      accessKeyId: String(body.accessKeyId).trim(),
      accessKeySecretCipher: body.accessKeySecret
        ? this.crypto.encrypt(String(body.accessKeySecret))
        : previous?.accessKeySecretCipher || '',
      signName: String(body.signName).trim(),
      templateCode: String(body.templateCode).trim(),
      dailyLimit: Number(body.dailyLimit) > 0 ? Number(body.dailyLimit) : 10,
    };
    await this.write(AccountSettingsService.SMS_KEY, JSON.stringify(next));
  }

  // ---------- 微信扫码 ----------
  private parseWechat(raw: string): WechatSettings | null {
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as WechatSettings;
      return value?.appId ? value : null;
    } catch {
      return null;
    }
  }
  /** 参数齐备＝能发起扫码授权（AppID 有值且密钥非空），与 enabled 开关分开判断。 */
  async wechatConfigured(): Promise<boolean> {
    const settings = this.parseWechat(
      await this.read(AccountSettingsService.WECHAT_KEY),
    );
    return !!settings && !!settings.appSecretCipher;
  }
  async wechat(): Promise<WechatSettings | null> {
    return this.parseWechat(await this.read(AccountSettingsService.WECHAT_KEY));
  }
  wechatSecret(settings: WechatSettings): string {
    return this.crypto.decrypt(settings.appSecretCipher);
  }
  /** 保存微信设置：AppSecret 传空串表示保留原密钥。 */
  async saveWechat(body: {
    provider?: string;
    appId?: string;
    appSecret?: string;
    enabled?: boolean;
    scopes?: string;
    autoRegister?: boolean;
  }) {
    if (!body.appId) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '微信 AppID 必填');
    }
    const previous = this.parseWechat(
      await this.read(AccountSettingsService.WECHAT_KEY),
    );
    const next: WechatSettings = {
      provider: String(
        body.provider || previous?.provider || 'WECHAT_OPEN',
      ).trim(),
      appId: String(body.appId).trim(),
      appSecretCipher: body.appSecret
        ? this.crypto.encrypt(String(body.appSecret))
        : previous?.appSecretCipher || '',
      enabled: body.enabled === true,
      scopes: String(body.scopes || previous?.scopes || 'snsapi_login').trim(),
      autoRegister: body.autoRegister !== false,
    };
    if (next.enabled && !next.appSecretCipher) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '启用微信登录前先填 AppSecret',
      );
    }
    await this.write(AccountSettingsService.WECHAT_KEY, JSON.stringify(next));
  }

  // ---------- 注册通道开关 ----------
  async saveRegisterModes(
    modes: RegisterMode[],
    availability: Record<RegisterMode, boolean>,
  ) {
    const picked = [...new Set(modes)];
    if (!picked.length) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '至少保留一种注册方式',
      );
    }
    for (const mode of picked) {
      if (!availability[mode]) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          mode === 'EMAIL'
            ? '开通邮箱注册 / 找回前先配好 SMTP'
            : '开通手机号注册 / 找回前先配好阿里云短信',
        );
      }
    }
    await this.write(
      AccountSettingsService.REGISTER_MODES_KEY,
      JSON.stringify(picked),
    );
  }

  // ---------- 登录方式开关 ----------
  async saveLoginMethods(
    methods: LoginMethod[],
    availability: Record<LoginMethod, boolean>,
  ) {
    const picked = [...new Set(methods)];
    if (!picked.length) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '至少保留一种登录方式',
      );
    }
    for (const method of picked) {
      if (!availability[method]) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          method === 'EMAIL_CODE'
            ? '开通邮箱验证码登录前先配好 SMTP'
            : method === 'SMS_CODE'
              ? '开通手机验证码登录前先配好阿里云短信'
              : '开通微信登录前先配好微信参数',
        );
      }
    }
    await this.write(
      AccountSettingsService.LOGIN_METHODS_KEY,
      JSON.stringify(picked),
    );
  }

  /** 保存管理员单选的主登录方式，并同步旧的 loginMethods 数组（保留微信开关）。 */
  async saveLoginMode(
    mode: LoginMode,
    availability: Record<LoginMethod, boolean>,
  ) {
    if (!['CAPTCHA', 'SMS_CODE', 'EMAIL_CODE', 'PASSWORD'].includes(mode)) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '登录方式无效');
    }
    if (mode === 'EMAIL_CODE' && !availability.EMAIL_CODE) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '选择邮箱验证码登录前先配好 SMTP',
      );
    }
    if (mode === 'SMS_CODE' && !availability.SMS_CODE) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '选择手机验证码登录前先配好阿里云短信',
      );
    }
    await this.write(AccountSettingsService.LOGIN_MODE_KEY, mode);
    const legacy: LoginMethod[] =
      mode === 'EMAIL_CODE'
        ? ['EMAIL_CODE']
        : mode === 'SMS_CODE'
          ? ['SMS_CODE']
          : ['PASSWORD'];
    const wechatEnabled =
      availability.WECHAT && (await this.wechat())?.enabled === true;
    if (wechatEnabled) legacy.push('WECHAT');
    await this.write(
      AccountSettingsService.LOGIN_METHODS_KEY,
      JSON.stringify(legacy),
    );
  }

  /** 保存管理员单选的密码重置方式；邮件重置要求先配好 SMTP。 */
  async savePasswordResetMode(
    mode: PasswordResetMode,
    availability: Record<LoginMethod, boolean>,
  ) {
    if (mode !== 'EMAIL' && mode !== 'OLD_PASSWORD') {
      throw new BusinessException(ErrorCode.BAD_REQUEST, '密码重置方式无效');
    }
    if (mode === 'EMAIL' && !availability.EMAIL_CODE) {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        '选择发送密码重置邮件前先配好 SMTP',
      );
    }
    await this.write(AccountSettingsService.PASSWORD_RESET_MODE_KEY, mode);
  }

  async saveAccountPolicy(body: {
    cooldownDays?: number;
    resetLinkBase?: string;
  }) {
    if (body.cooldownDays !== undefined) {
      const days = Number(body.cooldownDays);
      if (!Number.isInteger(days) || days < 0 || days > 365) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '冷静期需为 0-365 的整数天',
        );
      }
      await this.write(AccountSettingsService.COOLDOWN_KEY, String(days));
    }
    if (body.resetLinkBase !== undefined) {
      const base = String(body.resetLinkBase).trim();
      if (base && !/^https?:\/\//.test(base)) {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '重置链接前缀需以 http(s):// 开头',
        );
      }
      await this.write(AccountSettingsService.RESET_LINK_KEY, base);
    }
  }

  /** 后台展示用：脱敏快照。 */
  async maskedView() {
    const [
      modes,
      loginMethods,
      loginMode,
      resetMode,
      mailProtocol,
      smtp,
      sms,
      wechat,
      cooldown,
      resetLink,
    ] = await Promise.all([
      this.registerModes(),
      this.loginMethods(),
      this.loginMode(),
      this.passwordResetMode(),
      this.mailProtocol(),
      this.smtp(),
      this.sms(),
      this.wechat(),
      this.cooldownDays(),
      this.resetLinkBase(),
    ]);
    return {
      registerModes: modes,
      loginMethods,
      loginMode,
      passwordResetMode: resetMode,
      mailProtocol,
      availability: await this.channelAvailability(),
      loginAvailability: await this.loginAvailability(),
      smtp: smtp
        ? {
            host: smtp.host,
            port: smtp.port,
            secure: smtp.secure,
            user: smtp.user,
            from: smtp.from,
            configured: true,
          }
        : { configured: false },
      sms: sms
        ? {
            accessKeyId: sms.accessKeyId,
            signName: sms.signName,
            templateCode: sms.templateCode,
            dailyLimit: sms.dailyLimit,
            configured: true,
          }
        : { configured: false },
      wechat: {
        provider: wechat?.provider || 'WECHAT_OPEN',
        appId: wechat?.appId || '',
        enabled: !!wechat?.enabled,
        scopes: wechat?.scopes || 'snsapi_login',
        autoRegister: wechat?.autoRegister !== false,
        configured: !!wechat?.appSecretCipher,
      },
      cooldownDays: cooldown,
      resetLinkBase: resetLink,
      passwordRecovery: await this.passwordRecoveryAvailability(),
    };
  }
}
