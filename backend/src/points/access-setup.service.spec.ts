import type { AipddKeyService } from '../account/aipdd-key.service';
import type { ContentModelSettingService } from '../content/model-setting.service';
import type { OssSettingsService } from '../oss/oss-settings.service';
import type { AipddIntegrationService } from '../platform/aipdd-integration.service';
import type { PrismaService } from '../prisma/prisma.service';
import { CurrentUser } from '../auth/current-user';
import { AccessSetupService } from './access-setup.service';
import { stub } from '../../test/doubles';

function harness(
  rechargeCount: number,
  modelConfigured: boolean,
  enabled = true,
  channelPolicy?: string,
) {
  const prisma = stub<PrismaService>({
    rechargeOrder: { count: async () => rechargeCount },
    systemSetting: {
      findUnique: async () =>
        channelPolicy === undefined
          ? null
          : { key: 'content_channel_policy', value: channelPolicy },
    },
  });
  const settings = stub<ContentModelSettingService>({
    settings: async () => ({
      slots: [
        {
          mediaType: 'text',
          channelId: 1,
          model: modelConfigured ? 'gpt-x' : '',
        },
      ],
      channels: [{ id: 1, available: true }],
    }),
  });
  const integration = stub<AipddIntegrationService>({
    view: async () => ({
      enabled,
      platformReady: enabled,
      updatedAt: null,
    }),
  });
  const keys = stub<AipddKeyService>({
    hasActiveBinding: async () => false,
  });
  const oss = stub<OssSettingsService>({
    status: async () => ({
      configured: true,
      source: 'env',
      updatedAt: null,
      bucket: '',
      endpoint: '',
      region: '',
      dir: '',
      accessKeyIdMasked: '',
    }),
  });
  return new AccessSetupService(prisma, settings, integration, keys, oss);
}

const user = new CurrentUser('1', 'demo', 'user');

describe('AccessSetupService', () => {
  it('普通用户完成真实充值后状态记录为已充值', async () => {
    const status = await harness(1, false).status(user, '', 'USER');
    expect(status).toMatchObject({
      rechargeCompleted: true,
      modelConfigured: false,
      completed: true,
      requiredMode: 'RECHARGE_OR_MODEL',
    });
  });

  it('不再把积分或模型配置作为强校验：未充值的平台管理员也直接放行', async () => {
    const status = await harness(0, false).status(user, '', 'ADMIN');
    expect(status).toMatchObject({
      rechargeCompleted: false,
      modelConfigured: false,
      completed: true,
      requiredMode: 'MODEL_ONLY',
    });
  });

  it('未充值的普通用户也直接放行，状态仍如实返回未准备', async () => {
    const status = await harness(0, false).status(user, '', 'USER');
    expect(status).toMatchObject({
      rechargeCompleted: false,
      modelConfigured: false,
      completed: true,
    });
  });

  it('可用文本模型配置仍如实标记 modelConfigured', async () => {
    const status = await harness(0, true).status(user, '', 'ADMIN');
    expect(status).toMatchObject({
      rechargeCompleted: false,
      modelConfigured: true,
      completed: true,
    });
  });

  it('AIPDD 关闭时状态仍保持可进入', async () => {
    const status = await harness(0, false, false).status(user, '', 'USER');
    expect(status).toMatchObject({
      rechargeCompleted: false,
      modelConfigured: false,
      completed: true,
    });
  });

  it('能力接口透出 allowUserModelConfig，默认为 true，关闭时为 false', async () => {
    const service = harness(0, false, true);
    const open = await service.capabilities(user);
    expect(open.allowUserModelConfig).toBe(true);

    const closed = harness(
      0,
      false,
      true,
      JSON.stringify({
        allowCustom: true,
        presetTypes: {},
        disabledProviders: [],
        platformComputeOnly: false,
        allowUserModelConfig: false,
      }),
    );
    const off = await closed.capabilities(user);
    expect(off.allowUserModelConfig).toBe(false);
  });
});
