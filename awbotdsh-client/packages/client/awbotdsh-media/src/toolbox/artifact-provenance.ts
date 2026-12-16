/**
 * 工具任务的产物来源（Provenance）。
 *
 * 工具箱与画布节点、Agent 工具共用同一套图像能力，产物也必须进同一个产物库：
 * 这里只把已有的任务身份、模型与输入参数整理成契约要求的 provenance，
 * 不复制任何生成逻辑。任务身份缺失时返回 undefined，由调用方保持原行为。
 */
import { createHash } from 'node:crypto'
import type { Channel, Provenance } from '../contract/artifact.js'
import { isId, newJobStepId, type JobId } from '../contract/ids.js'

function hashText(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`
}

/** 稳定 JSON：键排序、丢弃 undefined，同一输入永远同一哈希。 */
function stableJson(value: unknown): string {
  // JSON.stringify 对 undefined / 函数等返回 undefined，这里统一记为 null。
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

/** provenance.provider：模型 id 形如 `provider|model` / `provider:model` 时取前缀，否则记为网关。 */
export function providerOf(model: string): string {
  const head = model.split(/[|:]/u)[0]?.trim() ?? ''
  return head === '' || head === model ? 'aipdd' : head
}

/** 宿主任务 id 不是契约形状时稳定派生，保证同一任务每次得到同一 id。 */
export function contractJobIdOf(jobId: string): JobId {
  if (isId('job', jobId)) return jobId
  return `job_${createHash('sha256').update(jobId).digest('hex').slice(0, 24)}` as JobId
}

/**
 * 一次工具运行的 provenance。
 * @param input - 宿主任务 id、实际模型、提示词与执行器输入。
 * @returns 契约 provenance；没有任务身份时 undefined（不伪造 jobId）。
 */
export function toolboxProvenanceOf(input: {
  readonly jobId?: string | undefined
  readonly model: string
  readonly prompt: string
  readonly params: unknown
  readonly channel?: Channel
}): Provenance | undefined {
  const jobId = input.jobId?.trim()
  if (jobId === undefined || jobId === '') return undefined
  return {
    provider: providerOf(input.model),
    model: input.model,
    channel: input.channel ?? 'toolbox',
    paramsHash: hashText(stableJson(input.params)),
    promptHash: hashText(input.prompt),
    jobId: contractJobIdOf(jobId),
    stepId: newJobStepId(),
  }
}
