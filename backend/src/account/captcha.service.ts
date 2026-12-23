import { createHmac, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { AccountSettingsService } from './account-settings.service';

const CAPTCHA_TTL_MS = 5 * 60_000;
const CAPTCHA_LENGTH = 4;
const CAPTCHA_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CAPTCHA_MAX_FAILS = 5;

export type CaptchaCheck = { ok: true } | { ok: false; message: string };

function secretOf(): string {
  return (
    process.env.EXTERNAL_CRED_KEY ||
    process.env.SESSION_SECRET ||
    'oem-login-captcha-secret'
  );
}

function hashOf(id: string, code: string): string {
  return createHmac('sha256', secretOf())
    .update(`${id}:${code.trim().toUpperCase()}`)
    .digest('hex');
}

/**
 * 登录图形验证码（「普通验证码登录」）：
 * 服务端生成 4 位字符并画成 SVG，答案只存 HMAC 哈希（verify_codes 表，scene=LOGIN_CAPTCHA），
 * 5 分钟有效、用一次即作废、连错 5 次作废。
 */
export class CaptchaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AccountSettingsService,
  ) {}

  private async store(id: string, code: string) {
    await this.prisma.verifyCode.create({
      data: {
        scene: 'LOGIN_CAPTCHA',
        channel: 'IMAGE',
        target: id,
        codeHash: hashOf(id, code),
        expiresAt: new Date(Date.now() + CAPTCHA_TTL_MS),
      },
    });
  }

  private noise(width: number, height: number): string {
    const parts: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const x1 = Math.floor(Math.random() * width);
      const y1 = Math.floor(Math.random() * height);
      const x2 = Math.floor(Math.random() * width);
      const y2 = Math.floor(Math.random() * height);
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(120,120,120,0.35)" stroke-width="1"/>`,
      );
    }
    for (let i = 0; i < 20; i += 1) {
      parts.push(
        `<circle cx="${Math.floor(Math.random() * width)}" cy="${Math.floor(Math.random() * height)}" r="1" fill="rgba(120,120,120,0.35)"/>`,
      );
    }
    return parts.join('');
  }

  private svg(code: string): string {
    const width = 120;
    const height = 40;
    const chars = [...code]
      .map((char, index) => {
        const x = 14 + index * 26 + Math.floor(Math.random() * 4);
        const y = 27 + Math.floor(Math.random() * 5) - 2;
        const rotate = Math.floor(Math.random() * 30) - 15;
        const color = ['#1677ff', '#13c2c2', '#722ed1', '#fa8c16', '#eb2f96'][
          Math.floor(Math.random() * 5)
        ];
        return `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="24" font-weight="700" fill="${color}" transform="rotate(${rotate} ${x} ${y})">${char}</text>`;
      })
      .join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="验证码"><rect width="${width}" height="${height}" fill="#f5f7fa"/>${this.noise(width, height)}${chars}</svg>`;
  }

  /** 生成一张新的图形验证码；每次调用都新建一条记录。 */
  async create(): Promise<{
    captchaId: string;
    image: string;
    expiresInSeconds: number;
  }> {
    const id = randomBytes(16).toString('hex');
    const code = Array.from({ length: CAPTCHA_LENGTH }, () =>
      CAPTCHA_CHARS.charAt(Math.floor(Math.random() * CAPTCHA_CHARS.length)),
    ).join('');
    await this.store(id, code);
    return {
      captchaId: id,
      image: `data:image/svg+xml;base64,${Buffer.from(this.svg(code)).toString('base64')}`,
      expiresInSeconds: CAPTCHA_TTL_MS / 1000,
    };
  }

  /** 校验并消费图形验证码：成功标记已用；失败累计次数，超限或过期都要求刷新。 */
  async verify(captchaId: string, code: string): Promise<CaptchaCheck> {
    const id = String(captchaId || '').trim();
    const input = String(code || '').trim();
    if (!id || !input) {
      return { ok: false, message: '请输入图形验证码' };
    }
    const row = await this.prisma.verifyCode.findFirst({
      where: {
        scene: 'LOGIN_CAPTCHA',
        channel: 'IMAGE',
        target: id,
        usedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || row.expiresAt < new Date()) {
      return { ok: false, message: '图形验证码已过期，请点击图片刷新' };
    }
    if (row.failCount >= CAPTCHA_MAX_FAILS) {
      return { ok: false, message: '图形验证码错误次数过多，请点击图片刷新' };
    }
    if (hashOf(id, input) !== row.codeHash) {
      await this.prisma.verifyCode.update({
        where: { id: row.id },
        data: { failCount: { increment: 1 } },
      });
      return { ok: false, message: '图形验证码不正确' };
    }
    await this.prisma.verifyCode.update({
      where: { id: row.id },
      data: { usedAt: new Date() },
    });
    return { ok: true };
  }

  /** 登录入口强制要求图形验证码时使用：校验失败直接抛业务异常。 */
  async assertValid(captchaId: string, code: string): Promise<void> {
    const result = await this.verify(captchaId, code);
    if (!result.ok) {
      throw new BusinessException(ErrorCode.BAD_REQUEST, result.message);
    }
  }

  /** 仅判断当前策略是否需要图形验证码（供路由/服务做提示或条件分支）。 */
  async required(): Promise<boolean> {
    return (await this.settings.loginMode()) === 'CAPTCHA';
  }
}
