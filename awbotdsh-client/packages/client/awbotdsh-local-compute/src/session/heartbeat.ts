/**
 * 周期性心跳：接单期间按固定间隔向平台上报 accepting 与能力，
 * 连续失败达到阈值后回调调用方回落到不可接单。
 *
 * - 每次心跳读取当前 accepting 值，避免用启动时的旧值。
 * - 失败不立即放弃：网络抖动时继续重试，连续失败才上报。
 * - `stop` 等待在途心跳结束，不留悬挂承诺。
 */

/** 调度参数。 */
export interface HeartbeatOptions {
  /** 心跳间隔（毫秒）。 */
  intervalMs: number
  /** 连续失败多少次后触发 `onLost`。 */
  failureThreshold: number
  /** 执行一次心跳，抛错表示失败。 */
  beat(signal: AbortSignal): Promise<void>
  /** 连续失败达到阈值：调用方应回落到不可接单。 */
  onLost(reason: string): void
}

/** 默认间隔 15 秒，与参考实现的心跳节奏一致。 */
export const DEFAULT_HEARTBEAT_MS = 15_000

/** 一个可启停的心跳调度器。 */
export class Heartbeat {
  private controller: AbortController | null = null
  private drained: Promise<void> | null = null

  constructor(private readonly options: HeartbeatOptions) {}

  /** 是否正在心跳。 */
  get active(): boolean {
    return this.controller !== null
  }

  /** 开始心跳；已在运行时为空操作。 */
  start(): void {
    if (this.controller) return
    const controller = new AbortController()
    this.controller = controller
    this.drained = this.run(controller.signal)
  }

  /** 停止并等待在途心跳。 */
  async stop(): Promise<void> {
    this.controller?.abort()
    this.controller = null
    await this.drained?.catch(() => undefined)
    this.drained = null
  }

  private async run(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.intervalMs)
        signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
      })
      if (signal.aborted) return
      try {
        await this.options.beat(signal)
        failures = 0
      } catch (error) {
        failures += 1
        if (failures >= this.options.failureThreshold) {
          this.options.onLost(error instanceof Error ? error.message : String(error))
          return
        }
      }
    }
  }
}
