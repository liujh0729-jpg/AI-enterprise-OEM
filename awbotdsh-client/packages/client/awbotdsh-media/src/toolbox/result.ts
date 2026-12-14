/**
 * 工具结果裁剪：只把稳定 ID、告警与实际生效的模型回给模型
 * （ARCHITECTURE.md §5.1/§5.2、docs/CONTRACT.md §2）。
 *
 * 生成类工具的执行结果里有产物相对路径、url、像素尺寸等模型需要的信息，
 * 也有本机绝对路径、settings、整库目录等不该外泄的内部状态。这里统一：
 * - 产物用**项目相对路径**作为稳定 `artifactId`；
 * - 去掉内部路径键与绝对路径字符串、设置快照与凭据；
 * - 回填本次运行真正解析出的 `resolvedModel`。
 *
 * @module toolbox/result
 */

import {
  TOOL_RESULT_FORBIDDEN_KEYS,
  type ModelRef,
  type ToolResult,
} from '../contract/model.js'
import { modelRefOf } from './models.js'

/** 产物摘要里额外禁止出现的键：内部路径与设置快照。 */
const PATH_KEYS: readonly string[] = [
  'path',
  'absolutePath',
  'absPath',
  'projectDir',
  'workspaceDir',
  'rootDir',
  'internalPath',
  'settings',
]

/** 内部绝对路径：Windows 盘符/UNC 与常见 POSIX 根目录。 */
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root|tmp|var|Volumes|private)\/)/u

const FORBIDDEN_KEYS = new Set<string>([...TOOL_RESULT_FORBIDDEN_KEYS, ...PATH_KEYS])

/** 生成类工具的统一结果：契约四字段 + 去路径后的执行摘要。 */
export interface ToolOutcome extends ToolResult {
  /** 去路径后的执行摘要：只剩相对路径（artifact id）、文本与数值。 */
  readonly output: Record<string, unknown>
}

/** One tool call's raw value plus the run facts needed to build {@link ToolOutcome}. */
export interface ToolOutcomeInput {
  readonly value: unknown
  readonly taskId?: string
  /** 本次运行实际解析出的模型；空表示本机工具没调用任何模型。 */
  readonly usedModels?: readonly string[]
  /** 没有模型的纯本机工具用它标记路由（例如 `ffmpeg`）。 */
  readonly localModel?: string
}

interface SanitizeSink {
  readonly artifacts: Set<string>
  readonly warnings: string[]
}

/** Depth guard:执行结果就是 JSON，超过该深度的分支视为内部对象直接丢弃。 */
const MAX_DEPTH = 8

function isModelRef(value: unknown): value is ModelRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const ref = value as Record<string, unknown>
  return typeof ref.provider === 'string' && ref.provider.length > 0
    && typeof ref.model === 'string' && ref.model.length > 0
}

function sanitize(value: unknown, sink: SanitizeSink, depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined
  if (typeof value === 'string') return ABSOLUTE_PATH.test(value) ? undefined : value
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const rows: unknown[] = []
    for (const item of value) {
      const cleaned = sanitize(item, sink, depth + 1)
      if (cleaned !== undefined) rows.push(cleaned)
    }
    return rows
  }
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    if (key === 'relative' && typeof item === 'string' && item.trim()) sink.artifacts.add(item.trim())
    if (key === 'warnings' && Array.isArray(item)) {
      for (const line of item) {
        if (typeof line === 'string' && line.trim()) sink.warnings.push(line.trim())
      }
    }
    const cleaned = sanitize(item, sink, depth + 1)
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

/** 本次运行真正生效的模型：显式/创作/全局解析结果，纯本机工具标 `local`。 */
function resolvedModelOf(used: readonly string[], localModel?: string): ModelRef {
  const last = [...used].reverse().find(model => model.trim() !== '')
  if (last !== undefined) return modelRefOf(last, 'aipdd')
  const engine = (localModel ?? '').trim()
  return { provider: 'local', model: engine || 'local' }
}

/**
 * 去掉一次结果里的内部路径、设置与凭据，保留相对路径和其它字段。
 *
 * 目录/状态类工具（例如产物清单、插件检查）用它裁剪整库输出，
 * 生成类工具用 {@link toToolResult}。
 * @param value - 工具原始结果。
 * @returns 同样的结构，但没有内部绝对路径与设置快照。
 */
export function stripInternalPaths(value: unknown): unknown {
  return sanitize(value, { artifacts: new Set<string>(), warnings: [] }, 0) ?? null
}

/**
 * 把一次工具运行的原始结果裁剪成契约形状。
 * @param input - 原始结果、任务 id 与本次运行使用的模型。
 * @returns `taskId`、`artifactIds`、`warnings`、`resolvedModel` 与去路径后的 `output`。
 */
export function toToolResult(input: ToolOutcomeInput): ToolOutcome {
  const sink: SanitizeSink = { artifacts: new Set<string>(), warnings: [] }
  const cleaned = sanitize(input.value, sink, 0)
  const output: Record<string, unknown> = cleaned !== null && typeof cleaned === 'object' && !Array.isArray(cleaned)
    ? { ...(cleaned as Record<string, unknown>) }
    : { value: cleaned ?? null }
  const declared = isModelRef(output.resolvedModel) ? output.resolvedModel : undefined
  // 运行期的模型列表只用于回填 resolvedModel（任务结果与调用方都可能带来），不再外泄。
  const declaredList = Array.isArray(output.resolvedModels)
    ? output.resolvedModels.filter((model): model is string => typeof model === 'string')
    : []
  const used = [...new Set([...(input.usedModels ?? []), ...declaredList])]
  delete output.resolvedModels
  delete output.resolvedModel
  return {
    ...(input.taskId === undefined || input.taskId === '' ? {} : { taskId: input.taskId }),
    artifactIds: [...sink.artifacts].sort(),
    warnings: sink.warnings,
    resolvedModel: declared ?? resolvedModelOf(used, input.localModel),
    output,
  }
}
