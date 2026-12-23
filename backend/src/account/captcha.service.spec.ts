import type { PrismaService } from '../prisma/prisma.service';
import { stub } from '../../test/doubles';
import { CaptchaService } from './captcha.service';
import type { AccountSettingsService } from './account-settings.service';

function make() {
  let stored: {
    id: number;
    scene: string;
    channel: string;
    target: string;
    codeHash: string;
    failCount: number;
    expiresAt: Date;
    usedAt: Date | null;
  } | null = null;
  const prisma = stub<PrismaService>({
    verifyCode: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: {
            scene: string;
            channel: string;
            target: string;
            codeHash: string;
            expiresAt: Date;
          };
        }) => {
          stored = {
            id: 1,
            ...data,
            failCount: 0,
            usedAt: null,
          };
          return stored;
        },
      ),
      findFirst: jest.fn(async () =>
        stored && !stored.usedAt ? stored : null,
      ),
      update: jest.fn(
        async ({
          data,
        }: {
          data: {
            failCount?: { increment: number };
            usedAt?: Date;
          };
        }) => {
          if (!stored) return null;
          if (data.failCount) stored.failCount += data.failCount.increment;
          if (data.usedAt) stored.usedAt = data.usedAt;
          return stored;
        },
      ),
    },
  });
  const settings = stub<AccountSettingsService>({});
  return {
    service: new CaptchaService(prisma, settings),
    getStored: () => stored,
  };
}

describe('CaptchaService 图形验证码', () => {
  it('生成 SVG 验证码，并只存哈希；正确答案可校验通过且用后作废', async () => {
    const { service, getStored } = make();
    const view = await service.create();
    expect(view.captchaId).toMatch(/^[a-f0-9]{32}$/);
    expect(view.image.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const stored = getStored();
    expect(stored?.scene).toBe('LOGIN_CAPTCHA');
    expect(stored?.channel).toBe('IMAGE');
    const svg = Buffer.from(view.image.split(',')[1], 'base64').toString(
      'utf8',
    );
    const code = [...svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)]
      .map((match) => match[1])
      .join('');
    expect(code).toHaveLength(4);
    expect(stored?.codeHash).not.toContain(code);
    const wrong = await service.verify(view.captchaId, '0000');
    expect(wrong.ok).toBe(false);
    expect(getStored()?.failCount).toBe(1);
    const ok = await service.verify(view.captchaId, code.toLowerCase());
    expect(ok).toEqual({ ok: true });
    expect(getStored()?.usedAt).toBeInstanceOf(Date);
    const reused = await service.verify(view.captchaId, code);
    expect(reused.ok).toBe(false);
  });

  it('过期或缺少参数时返回可操作错误', async () => {
    const { service } = make();
    expect(await service.verify('', '')).toEqual({
      ok: false,
      message: '请输入图形验证码',
    });
    expect(await service.verify('missing', '1234')).toEqual({
      ok: false,
      message: '图形验证码已过期，请点击图片刷新',
    });
  });
});
