/**
 * 接单状态机：把「用户意图」与「设备真实可接单」分开。
 *
 * 只有 Key 可用、会话建立成功、能力健康之后才允许向平台上报
 * `accepting=true`；任何一步失败都回落到 `registered` 并如实上报不可接单。
 * 参考 AIPDD 桌面端的接单顺序，但不沿用它的进程模型。
 */

/** 状态机的稳定阶段。 */
export type SessionPhase =
  | 'closed'
  | 'key-ready'
  | 'registered'
  | 'session-up'
  | 'accepting'
  | 'failed'

/** 一次迁移的结果：新阶段 + 是否允许上报可接单 + 可读原因。 */
export interface PhaseState {
  readonly phase: SessionPhase
  /** 向平台上报的 accepting 值；只有 `accepting` 阶段为 true。 */
  readonly accepting: boolean
  /** 失败或不可接单时的原因，成功时为空串。 */
  readonly reason: string
}

/** 各阶段的初始状态；`failed` 带上原因。 */
export function stateOf(phase: SessionPhase, reason = ''): PhaseState {
  return { phase, accepting: phase === 'accepting', reason }
}

/**
 * 打开接单：用户意图为开且 Key 已配置才能进入 `key-ready`。
 * @param hasKey - 是否已配置 AIPDD Key。
 * @param intent - 用户的接单意图。
 * @returns 下一状态。
 */
export function requestOpen(hasKey: boolean, intent: boolean): PhaseState {
  if (!intent) return stateOf('closed', '未开启接单')
  if (!hasKey) return stateOf('failed', '未配置 AIPDD API Key')
  return stateOf('key-ready')
}

/**
 * 会话建立成功：从 `registered` 进入 `session-up`。
 * @param current - 当前状态。
 * @returns 下一状态；不在 `registered` 时原样保持。
 */
export function sessionEstablished(current: PhaseState): PhaseState {
  return current.phase === 'registered' ? stateOf('session-up') : current
}

/**
 * 心跳成功且能力健康：只有 `session-up` 才能上报可接单。
 * @param current - 当前状态。
 * @param healthy - 本机运行时与能力是否健康。
 * @returns 下一状态。
 */
export function heartbeatAccepted(current: PhaseState, healthy: boolean): PhaseState {
  if (current.phase !== 'session-up') return current
  return healthy ? stateOf('accepting') : stateOf('registered', '本机能力未就绪')
}

/**
 * 任一环节失败：回落到不可接单，并保留原因。
 * @param reason - 失败原因。
 * @returns `failed` 状态（accepting 恒为 false）。
 */
export function failed(reason: string): PhaseState {
  return stateOf('failed', reason)
}

/** 关闭接单：先报不可接单，再停会话（调用方按此顺序执行副作用）。 */
export function closed(): PhaseState {
  return stateOf('closed')
}
