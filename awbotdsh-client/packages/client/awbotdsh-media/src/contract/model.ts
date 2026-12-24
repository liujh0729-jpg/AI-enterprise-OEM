/**
 * 模型与工具结果契约（对应 ARCHITECTURE.md §4.5 / §5.2）。
 *
 * 能力元数据只来自宿主模型目录；本文件只声明形状，不内置任何模型清单或默认值。
 */

export interface ModelRef {
  provider: string
  model: string
}

/** HTTP 路径中 `{ref}` 的编码：`<provider>:<model>`。 */
export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}:${ref.model}`
}

export function parseModelRef(value: string): ModelRef | undefined {
  const index = value.indexOf(':')
  if (index <= 0 || index === value.length - 1) return undefined
  return { provider: value.slice(0, index), model: value.slice(index + 1) }
}

export function modelRefEquals(a: ModelRef, b: ModelRef): boolean {
  return a.provider === b.provider && a.model === b.model
}

export type CapabilityKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'music'
  | 'asr'
  | 'vision'
  | 'embedding'
  | 'enhance'
  | 'threeD'

export const CAPABILITY_KINDS: readonly CapabilityKind[] = [
  'text',
  'image',
  'video',
  'audio',
  'music',
  'asr',
  'vision',
  'embedding',
  'enhance',
  'threeD',
]

export function isCapabilityKind(value: unknown): value is CapabilityKind {
  return typeof value === 'string' && (CAPABILITY_KINDS as readonly string[]).includes(value)
}

import type { Cost } from './artifact.js'

/** 能力元数据里声明支持的可选参数；缺省即不支持，调用时必须显式给出或依据解析顺序回退。 */
export interface CapabilityOptions {
  ratio?: string
  size?: string
  quality?: string
  resolution?: string
  /** 秒。 */
  duration?: number
  mode?: string
  maxReferences?: number
}

export interface CapabilityLimits {
  maxReferences?: number
  /** 秒。 */
  maxDurationSec?: number
  maxBatchSize?: number
}

export interface Capability {
  kind: CapabilityKind
  options: CapabilityOptions
  channel: string
  pricing?: Cost
  limits?: CapabilityLimits
}

/**
 * 工具结果只返回稳定 ID、告警与实际生效的模型。
 * 不返回整库状态、settings/凭据或任何内部路径、适配器对象（§5.1 契约规则、§5.2）。
 */
export interface ToolResult {
  /** 生成任务提交后才有；查询类工具可省略。 */
  taskId?: string
  artifactIds: readonly string[]
  warnings: readonly string[]
  resolvedModel: ModelRef
}

/** 这些键出现在工具结果里即泄漏内部状态，调用方必须拒绝。 */
export const TOOL_RESULT_FORBIDDEN_KEYS: readonly string[] = [
  'settings',
  'credentials',
  'secrets',
  'models',
  'catalog',
  'adapter',
  'adapters',
  'projectDir',
  'rootDir',
  'absPath',
  'internalPath',
]

export class ToolResultShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolResultShapeError'
  }
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isModelRef(value: unknown): value is ModelRef {
  if (typeof value !== 'object' || value === null) return false
  const ref = value as Record<string, unknown>
  return typeof ref.provider === 'string' && ref.provider.length > 0
    && typeof ref.model === 'string' && ref.model.length > 0
}

export function isToolResult(value: unknown): value is ToolResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const result = value as Record<string, unknown>
  if (TOOL_RESULT_FORBIDDEN_KEYS.some(key => key in result)) return false
  if (result.taskId !== undefined && typeof result.taskId !== 'string') return false
  if (!isStringArray(result.artifactIds)) return false
  if (!isStringArray(result.warnings)) return false
  return isModelRef(result.resolvedModel)
}

export function assertToolResult(value: unknown): asserts value is ToolResult {
  if (!isToolResult(value)) {
    throw new ToolResultShapeError('tool result must carry artifactIds, warnings and resolvedModel only')
  }
}
