import { Logger } from '../common/logger';
import type { ServiceMarketService } from './service-market.service';

/**
 * 积分商城账期批处理：实物发货超期自动确认收货。
 * 幂等（只处理 SHIPPED 且已到 autoReceiveAt 的订单）。
 * 可用 SERVICE_MARKET_SCHEDULER_DISABLED=1 关闭、SERVICE_MARKET_SCHEDULER_TICK_MS 调间隔。
 */
export class ServiceMarketScheduler {
  private readonly logger = new Logger(ServiceMarketScheduler.name);
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(private readonly market: ServiceMarketService) {}

  onModuleInit() {
    if (
      String(process.env.SERVICE_MARKET_SCHEDULER_DISABLED || '').trim() === '1'
    ) {
      this.logger.warn('积分商城自动收货批处理已禁用');
      return;
    }
    const intervalMs = Number(
      process.env.SERVICE_MARKET_SCHEDULER_TICK_MS || 600000,
    );
    this.timer = setInterval(() => void this.tick(), intervalMs);
    void this.tick();
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const summary = await this.market.autoReceiveSweep();
      if (summary.completed) {
        this.logger.log(`积分商城自动收货：${summary.completed} 单`);
      }
    } catch (error) {
      this.logger.error(
        `积分商城自动收货失败：${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.busy = false;
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
