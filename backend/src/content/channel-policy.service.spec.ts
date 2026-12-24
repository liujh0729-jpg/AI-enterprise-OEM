import type { PrismaService } from '../prisma/prisma.service';
import type { IdentityService } from '../identity/identity.service';
import { CurrentUser } from '../auth/current-user';
import { stub } from '../../test/doubles';
import {
  ContentChannelPolicyService,
  readChannelPolicy,
} from './channel-policy.service';

function setup(stored?: string) {
  let value = stored;
  const prisma = stub<PrismaService>({
    systemSetting: {
      findUnique: jest.fn(async () =>
        value === undefined ? null : { key: 'content_channel_policy', value },
      ),
      upsert: jest.fn(
        async ({
          create,
          update,
        }: {
          create: { value: string };
          update: { value: string };
        }) => {
          value = update?.value ?? create?.value;
          return { key: 'content_channel_policy', value };
        },
      ),
    },
  });
  const audit = jest.fn(async () => ({}));
  const identity = stub<IdentityService>({ audit });
  return {
    service: new ContentChannelPolicyService(prisma, identity),
    audit,
    stored: () => value,
  };
}

const admin = new CurrentUser('1', 'admin', 'admin');

describe('ContentChannelPolicyService 用户模型配置开关', () => {
  it('默认允许用户自行配置模型', async () => {
    const policy = await readChannelPolicy(
      stub<PrismaService>({
        systemSetting: { findUnique: jest.fn(async () => null) },
      }),
    );
    expect(policy.allowUserModelConfig).toBe(true);
  });

  it('旧数据缺少 allowUserModelConfig 时按允许处理', async () => {
    const policy = await readChannelPolicy(
      stub<PrismaService>({
        systemSetting: {
          findUnique: jest.fn(async () => ({
            key: 'content_channel_policy',
            value: JSON.stringify({
              allowCustom: false,
              presetTypes: {},
              disabledProviders: [],
              platformComputeOnly: true,
            }),
          })),
        },
      }),
    );
    expect(policy.allowUserModelConfig).toBe(true);
    expect(policy.allowCustom).toBe(false);
  });

  it('保存关闭开关后持久化，并拒绝用户配置模型写操作', async () => {
    const { service, audit, stored } = setup();
    const saved = await service.save(admin, {
      allowCustom: true,
      allowUserModelConfig: false,
    });
    expect(saved.allowUserModelConfig).toBe(false);
    expect(JSON.parse(stored() || '{}').allowUserModelConfig).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      '1',
      '模型广场保存用户渠道策略',
      expect.stringContaining('禁止用户配置模型'),
    );
    await expect(service.assertUserModelConfigAllowed()).rejects.toThrow(
      '平台管理员已关闭用户自行配置模型',
    );
  });
});
