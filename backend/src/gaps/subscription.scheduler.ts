import { Logger } from '../common/logger';
import type { SubscriptionService } from './subscription.service';

/**
 * 账号套餐账期日批（进程内定时器）：每小时 tick，runDailyBatch 幂等可重入
 * （到期转宽限、宽限结束回收席位），多实例并发也安全。
 * 可用 SUBSCRIPTION_SCHEDULER_DISABLED=1 关闭、SUBSCRIPTION_SCHEDULER_TICK_MS 调间隔。
 */
export class SubscriptionScheduler {
  private readonly logger = new Logger(SubscriptionScheduler.name);
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(private readonly subscriptions: SubscriptionService) {}

  onModuleInit() {
    if (
      String(process.env.SUBSCRIPTION_SCHEDULER_DISABLED || '').trim() === '1'
    ) {
      this.logger.warn(
        '账号套餐账期日批已禁用（SUBSCRIPTION_SCHEDULER_DISABLED=1）',
      );
      return;
    }
    const intervalMs = Number(
      process.env.SUBSCRIPTION_SCHEDULER_TICK_MS || 3600000,
    );
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const summary = await this.subscriptions.runDailyBatch();
      if (summary.toGrace || summary.expired) {
        this.logger.log(
          `账号套餐账期：转宽限 ${summary.toGrace}，到期回收 ${summary.expired}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `账号套餐账期日批失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.busy = false;
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
