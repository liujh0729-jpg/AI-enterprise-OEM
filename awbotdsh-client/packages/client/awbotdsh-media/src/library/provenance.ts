/**
 * 产物来源（Provenance）必填校验。
 *
 * 契约：没有完整 provenance 的产物不得进入候选组或绑定（docs/ARCHITECTURE.md §4.3）。
 * 这里只做结构校验，不解析哈希算法与渠道差异——供应商差异属于适配器。
 */

import type { Channel, Provenance } from '../contract/artifact.ts'
import { isId, type JobId, type JobStepId } from '../contract/ids.ts'
import { throwLibraryError } from './errors.ts'

export const CHANNELS: readonly Channel[] = ['host', 'local', 'comfyui', 'aipddcut', 'toolbox']

/** provenance 的必填字段顺序，与契约声明一致；错误消息按此顺序列出缺失项。 */
export const PROVENANCE_FIELDS = [
  'provider',
  'model',
  'channel',
  'paramsHash',
  'promptHash',
  'jobId',
  'stepId',
] as const

const TEXT_FIELDS = ['provider', 'model', 'paramsHash', 'promptHash'] as const

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 校验并要求一份完整 provenance；缺失或非法抛 VALIDATION_FAILED。
 *
 * @param value - 任意输入（来自调用方、磁盘记录或任务结果）。
 * @param label - 错误消息里的对象描述，默认“产物”。
 */
export function requireProvenance(value: unknown, label = '产物'): Provenance {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throwLibraryError('VALIDATION_FAILED', `${label}缺少 provenance，不允许进入候选组或绑定`, {
      missing: [...PROVENANCE_FIELDS],
    })
  }
  const candidate = value as Record<string, unknown>
  const missing: string[] = []
  const text: Record<(typeof TEXT_FIELDS)[number], string> = { provider: '', model: '', paramsHash: '', promptHash: '' }
  for (const field of TEXT_FIELDS) {
    const parsed = nonEmptyText(candidate[field])
    if (parsed === undefined) missing.push(field)
    else text[field] = parsed
  }
  const channel = candidate.channel
  const channelOk = typeof channel === 'string' && (CHANNELS as readonly string[]).includes(channel)
  if (!channelOk) missing.push('channel')
  const jobId = candidate.jobId
  if (typeof jobId !== 'string' || !isId('job', jobId)) missing.push('jobId')
  const stepId = candidate.stepId
  if (typeof stepId !== 'string' || !isId('jobStep', stepId)) missing.push('stepId')
  if (missing.length > 0) {
    throwLibraryError('VALIDATION_FAILED', `${label} provenance 不完整：缺少 ${missing.join('、')}`, { missing })
  }
  return {
    provider: text.provider,
    model: text.model,
    channel: channel as Channel,
    paramsHash: text.paramsHash,
    promptHash: text.promptHash,
    jobId: jobId as JobId,
    stepId: stepId as JobStepId,
  }
}

/** 非抛出版判断：仅用于只读展示路径，写入与分组必须走 `requireProvenance`。 */
export function hasCompleteProvenance(value: unknown): boolean {
  try {
    requireProvenance(value)
    return true
  } catch {
    return false
  }
}
