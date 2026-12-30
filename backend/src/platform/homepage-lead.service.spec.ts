import { createHash } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { UserLookupService } from '../directory/user-lookup.service';
import type { CrmLeadService } from '../crm/crm.lead.service';
import { stub } from '../../test/doubles';
import {
  HOMEPAGE_LEAD_API_KEY_SETTINGS,
  HomepageLeadService,
  maskHomepageLeadApiKey,
} from './homepage-lead.service';

const KEY = 'ek_26a67dcca8ee3e9061f739c83262236a15bba49a648f0997';
const KEY_HASH = createHash('sha256').update(KEY).digest('hex');

function build(
  options: {
    activeKeyUserId?: string | null;
    existingCipher?: string;
    leadsService?: { create?: jest.Mock };
    users?: Partial<UserLookupService>;
  } = {},
) {
  const store = new Map<string, string>();
  if (options.existingCipher) {
    store.set(HOMEPAGE_LEAD_API_KEY_SETTINGS, options.existingCipher);
  }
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
        if (options.activeKeyUserId === null) return null;
        if (where.keyHash !== KEY_HASH || where.status !== 'ACTIVE')
          return null;
        return { id: 24, userId: options.activeKeyUserId ?? 'owner-9' };
      },
    },
  });
  const users = stub<UserLookupService>({
    requireActiveUser:
      options.users?.requireActiveUser ??
      jest.fn(async () => ({ id: 'owner-9', enabled: true })),
  });
  const leadsService = {
    create:
      options.leadsService?.create ??
      jest.fn(async () => ({ id: 101, name: 'x' })),
  } as unknown as CrmLeadService;
  const service = new HomepageLeadService(prisma, users, leadsService);
  return { service, store, users, leadsService };
}

describe('HomepageLeadService（首页留线索 CRM 接入口径）', () => {
  const previous = process.env.EXTERNAL_CRED_KEY;
  beforeEach(() => {
    process.env.EXTERNAL_CRED_KEY = 'unit-test-external-cred-key';
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.EXTERNAL_CRED_KEY;
    else process.env.EXTERNAL_CRED_KEY = previous;
  });

  it('未配置 Key 时状态为未配置，提交给出需先配置 API Key 的明确提示', async () => {
    const create = jest.fn();
    const { service } = build({ leadsService: { create } });
    expect(await service.status()).toEqual({ configured: false, masked: '' });
    await expect(
      service.submit(
        {
          name: '李总',
          phone: '13800138000',
          company: '',
          remark: '',
          page: '',
        },
        '官网留资',
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('尚未配置 CRM API Key'),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('保存格式不正确的 Key 直接 400，不访问数据库也不落库', async () => {
    const { service, store } = build();
    await expect(service.saveApiKey('sk-not-an-ek-key')).rejects.toMatchObject({
      message: expect.stringContaining('格式不正确'),
    });
    await expect(service.saveApiKey('   ')).rejects.toMatchObject({
      message: '请填写 CRM API Key',
    });
    expect(store.size).toBe(0);
  });

  it('格式正确但查不到 ACTIVE Key 时提示无效或已吊销', async () => {
    const { service, store } = build({ activeKeyUserId: null });
    await expect(service.saveApiKey(KEY)).rejects.toMatchObject({
      message: expect.stringContaining('无效或已吊销'),
    });
    expect(store.size).toBe(0);
  });

  it('保存有效 Key：密文落库（非明文）、只返回脱敏值；清除后回到未配置', async () => {
    const { service, store } = build();
    const saved = await service.saveApiKey(KEY);
    expect(saved).toEqual({
      configured: true,
      masked: maskHomepageLeadApiKey(KEY),
    });
    expect(saved.masked).toBe('ek_26a****0997');
    const cipher = store.get(HOMEPAGE_LEAD_API_KEY_SETTINGS) || '';
    expect(cipher).not.toBe('');
    expect(cipher).not.toContain(KEY);
    expect(await service.status()).toEqual({
      configured: true,
      masked: 'ek_26a****0997',
    });

    const cleared = await service.clearApiKey();
    expect(cleared).toEqual({ configured: false, masked: '' });
    expect(store.has(HOMEPAGE_LEAD_API_KEY_SETTINGS)).toBe(false);
  });

  it('提交时用 Key 所属账号新建 CRM 线索：企业名作线索名，来源用首页配置，自定义字段进 custom', async () => {
    const create = jest.fn(async () => ({ id: 101, name: '云茶商贸' }));
    const { service } = build({ leadsService: { create } });
    await service.saveApiKey(KEY);

    const lead = await service.submit(
      {
        name: '李总',
        phone: '13800138000',
        company: '云茶商贸',
        remark: '经销返利总算不清',
        page: 'http://127.0.0.1:15890/',
      },
      '官网留资',
      { ip: '10.0.0.1', userAgent: 'jest' },
    );
    expect(lead).toEqual({ id: 101, name: '云茶商贸' });
    expect(create).toHaveBeenCalledTimes(1);
    const call = create.mock.calls[0] as unknown[];
    const user = call[0] as { userId: string; role: string };
    const body = call[1] as Record<string, unknown>;
    expect(user).toMatchObject({ userId: 'owner-9', role: 'user' });
    expect(body).toMatchObject({
      name: '云茶商贸',
      contactName: '李总',
      phone: '13800138000',
      source: '官网留资',
      stage: 'NEW',
      remark: '企业名称：云茶商贸\n想先解决的问题：经销返利总算不清',
    });
    expect(body.custom).toMatchObject({
      channel: 'homepage-builtin',
      name: '李总',
      company: '云茶商贸',
      note: '经销返利总算不清',
      page: 'http://127.0.0.1:15890/',
      ip: '10.0.0.1',
      userAgent: 'jest',
    });
  });

  it('没有企业名时用姓名作为线索名，来源留空时回落「官网留资」', async () => {
    const create = jest.fn(async () => ({ id: 102 }));
    const { service } = build({ leadsService: { create } });
    await service.saveApiKey(KEY);
    await service.submit(
      { name: '李总', phone: '13800138000', company: '', remark: '', page: '' },
      '',
    );
    expect(
      (create.mock.calls[0] as unknown[])[1] as Record<string, unknown>,
    ).toMatchObject({
      name: '李总',
      source: '官网留资',
      remark: '',
    });
  });

  it('Key 已吊销后提交提示重新配置，不写库', async () => {
    const create = jest.fn(async () => ({ id: 1 }));
    // 直接用一份密文模拟「曾经保存过、之后被吊销」的 Key
    const cipher = await (async () => {
      const { AccountCrypto } = await import('../account/account-crypto');
      return new AccountCrypto().encrypt(KEY);
    })();
    const revoked = build({
      activeKeyUserId: null,
      existingCipher: cipher,
      leadsService: { create },
    });
    await expect(
      revoked.service.submit(
        {
          name: '李总',
          phone: '13800138000',
          company: '',
          remark: '',
          page: '',
        },
        '官网留资',
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('无效或已吊销'),
    });
    expect(create).not.toHaveBeenCalled();
  });
});
