import { isProviderSupported, type AccessSurface } from '@enterprise/contracts';
import type { CurrentUser } from '../auth/current-user';
import type { AipddKeyService } from '../account/aipdd-key.service';
import { readChannelPolicy } from '../content/channel-policy.service';
import type { ContentModelSettingService } from '../content/model-setting.service';
import type { OssSettingsService } from '../oss/oss-settings.service';
import type { AipddIntegrationService } from '../platform/aipdd-integration.service';
import type { PrismaService } from '../prisma/prisma.service';

export class AccessSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly modelSettings: ContentModelSettingService,
    private readonly integration: AipddIntegrationService,
    private readonly keys: AipddKeyService,
    private readonly ossSettings: OssSettingsService,
  ) {}

  async status(
    user: CurrentUser,
    token: string,
    surface: AccessSurface = 'USER',
  ) {
    const [rechargeCount, settings] = await Promise.all([
      this.prisma.rechargeOrder.count({
        where: { userId: user.userId, status: 'PAID' },
      }),
      this.modelSettings.settings(user, token),
    ]);
    const textSlot = settings.slots.find((slot) => slot.mediaType === 'text');
    const channel = settings.channels.find(
      (item) => item.id === textSlot?.channelId,
    );
    const modelConfigured = Boolean(
      textSlot?.model.trim() && channel?.available,
    );
    const rechargeCompleted = rechargeCount > 0;
    return {
      surface,
      requiredMode:
        surface === 'ADMIN'
          ? ('MODEL_ONLY' as const)
          : ('RECHARGE_OR_MODEL' as const),
      rechargeCompleted,
      modelConfigured,
      // 不再把积分充值或模型配置作为进入系统的强校验：
      // 状态字段仅用于界面展示/引导，具体功能不可用时按业务错误提示（积分不足时提示充值积分）。
      completed: true,
    };
  }

  async capabilities(user: CurrentUser) {
    const [policy, keyBound, oss, channelPolicy] = await Promise.all([
      this.integration.view(),
      this.keys.hasActiveBinding(user.userId),
      this.ossSettings.status().catch(() => ({ configured: false })),
      readChannelPolicy(this.prisma),
    ]);
    const gated = policy.enabled && keyBound;
    return {
      aipdd: {
        enabled: policy.enabled,
        platformReady: policy.platformReady,
        userKeyBound: keyBound,
        social: gated,
        business: gated,
        marketplace: gated,
        matching: gated,
        computeVisible: gated && isProviderSupported(channelPolicy, 'aipdd'),
        awcoinVisible: gated,
      },
      storage: { configured: oss.configured },
      allowUserModelConfig: channelPolicy.allowUserModelConfig !== false,
    };
  }
}
