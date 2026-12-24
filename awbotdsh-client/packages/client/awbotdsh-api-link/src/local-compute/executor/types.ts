/**
 * 任务执行器的统一契约：平台派发任务，插件按能力分派给 Ollama 或 ComfyUI，
 * 回传结果与如实记录的用量证据（token 数、耗时）。这里不算积分。
 */

/** 本插件支持的任务类别，与平台 taskTypeCode 对齐（映射集中在 `catalog.ts`）。 */
export type TaskKind = 'llm' | 'comfyui-image' | 'comfyui-video' | 'funasr' | 'lightx2v-video' | 'lightx2v-image' | 'aipddcut'

/** 平台派发的一次任务。 */
export interface ComputeTask {
  readonly id: string
  readonly kind: TaskKind
  /** 任务参数，按 kind 由对应执行器解释。 */
  readonly payload: Record<string, unknown>
}

/** 如实上报的用量证据：只描述发生了什么，不折算成任何金额或积分。 */
export interface UsageEvidence {
  /** 耗时（毫秒）。 */
  readonly elapsedMs: number
  /** LLM 的输入/输出 token 数（执行器能从响应读到时才填）。 */
  readonly promptTokens?: number
  readonly completionTokens?: number
  /** 产物数量（图片/视频）。 */
  readonly artifacts?: number
}

/** 执行结果。 */
export interface TaskResult {
  readonly ok: boolean
  /** 结果正文或产物引用；失败时为空。 */
  readonly output?: unknown
  /** 失败原因。 */
  readonly error?: string
  readonly usage: UsageEvidence
}

/** 一个执行器把任务变成结果。 */
export interface TaskExecutor {
  readonly kind: TaskKind
  /**
   * 执行一次任务。
   * @param task - 平台派发的任务。
   * @param signal - 中止信号，取消时应尽快停止。
   * @returns 结果与用量证据。
   */
  run(task: ComputeTask, signal: AbortSignal): Promise<TaskResult>
}
