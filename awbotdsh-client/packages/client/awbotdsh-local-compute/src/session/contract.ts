/**
 * 任务时序契约：移植自 AIPDD `TimingContract` 的默认值。
 *
 * 这些是协议常量（平台与设备共同依赖的时序），不是可调参数；
 * 需要时按任务覆盖，但默认值必须与平台一致。
 */

/** 一次任务的心跳、租约与执行时序（秒）。 */
export interface TimingContract {
  /** 设备心跳间隔。 */
  readonly heartbeatSecs: number
  /** 多久没有心跳视为离线。 */
  readonly offlineSecs: number
  /** 租约心跳间隔。 */
  readonly leaseHeartbeatSecs: number
  /** 初始租约时长。 */
  readonly initialLeaseSecs: number
  /** 提前多久续约。 */
  readonly renewAheadSecs: number
  /** 续期后的租约时长。 */
  readonly renewalLeaseSecs: number
  /** 续约宽限。 */
  readonly graceSecs: number
  /** 单次执行超时。 */
  readonly executionTimeoutSecs: number
  /** 结果上报宽限。 */
  readonly reportGraceSecs: number
  /** 单次 RPC 超时。 */
  readonly rpcSecs: number
}

/** 与参考实现一致的默认值。 */
export const DEFAULT_TIMING: TimingContract = Object.freeze({
  heartbeatSecs: 15,
  offlineSecs: 90,
  leaseHeartbeatSecs: 30,
  initialLeaseSecs: 900,
  renewAheadSecs: 180,
  renewalLeaseSecs: 900,
  graceSecs: 120,
  executionTimeoutSecs: 1800,
  reportGraceSecs: 300,
  rpcSecs: 20,
})

/**
 * 由任务声明覆盖默认值：只接受正数，其余字段回落默认。
 * @param partial - 平台下发的部分契约（秒）。
 * @returns 合并后的契约。
 */
export function resolveTiming(partial: Partial<Record<keyof TimingContract, unknown>> | null | undefined): TimingContract {
  const result = { ...DEFAULT_TIMING } as Record<keyof TimingContract, number>
  for (const key of Object.keys(DEFAULT_TIMING) as Array<keyof TimingContract>) {
    const value = Number(partial?.[key])
    if (Number.isFinite(value) && value > 0) result[key] = value
  }
  return result
}

/** 由执行超时与提前量算出租约续期间隔（毫秒），至少 1 秒。 */
export function leaseIntervalMs(timing: TimingContract): number {
  return Math.max(1_000, (timing.leaseHeartbeatSecs) * 1000)
}
