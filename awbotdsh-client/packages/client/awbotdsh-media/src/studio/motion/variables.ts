/**
 * 动效模板变量（纯函数）。
 *
 * 参考 OpenReel `motion/motion-template-types.ts`：模板声明变量
 * （数字/颜色/文本/选择），实例化时按用户输入求值并生成关键帧。
 * 变量绑定用 `{ "controlId": "..." }` 引用另一个变量，求值有深度上限防环。
 */

export type MotionVariableType = 'number' | 'color' | 'text' | 'select'

export interface MotionVariable {
  readonly id: string
  readonly label: string
  readonly type: MotionVariableType
  readonly defaultValue: number | string
  readonly min?: number
  readonly max?: number
  readonly options?: readonly string[]
}

/** 用户值可以是字面量，也可以引用另一个变量。 */
export type MotionValue = number | string | { readonly controlId: string }

export type MotionVariableValues = Readonly<Record<string, MotionValue>>

const MAX_DEPTH = 8

/** 变量声明规范化：未知类型回退 text，数值范围校验，选项去重。 */
export function normalizeVariables(value: unknown): MotionVariable[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: MotionVariable[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const input = item as Record<string, unknown>
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const type: MotionVariableType = input.type === 'number' || input.type === 'color' || input.type === 'select' ? input.type : 'text'
    const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 60) : id
    const defaultValue = type === 'number' ? Number(input.defaultValue) || 0 : typeof input.defaultValue === 'string' ? input.defaultValue : ''
    out.push({
      id,
      label,
      type,
      defaultValue,
      ...(type === 'number' && Number.isFinite(Number(input.min)) ? { min: Number(input.min) } : {}),
      ...(type === 'number' && Number.isFinite(Number(input.max)) ? { max: Number(input.max) } : {}),
      ...(type === 'select' && Array.isArray(input.options) ? { options: [...new Set(input.options.filter((option): option is string => typeof option === 'string'))] } : {}),
    })
  }
  return out.slice(0, 64)
}

function resolveOne(
  variables: ReadonlyMap<string, MotionVariable>,
  values: MotionVariableValues,
  id: string,
  depth: number,
): number | string | undefined {
  if (depth > MAX_DEPTH) return undefined
  const variable = variables.get(id)
  if (!variable) return undefined
  const raw = values[id]
  if (raw === undefined) return variable.defaultValue
  if (typeof raw === 'object') {
    const target = (raw as { controlId?: unknown }).controlId
    return typeof target === 'string' ? resolveOne(variables, values, target, depth + 1) : undefined
  }
  return raw
}

/**
 * 求值全部变量：返回 id → 最终值。
 *
 * 引用链按深度上限截断（环不会死循环），未解析的变量被省略。
 */
export function resolveVariables(declarations: readonly MotionVariable[], values: MotionVariableValues): Record<string, number | string> {
  const variables = new Map(declarations.map(variable => [variable.id, variable]))
  const out: Record<string, number | string> = {}
  for (const variable of declarations) {
    const resolved = resolveOne(variables, values, variable.id, 0)
    if (resolved !== undefined) out[variable.id] = resolved
  }
  return out
}

/** 数字变量取值的范围钳制。 */
export function clampVariable(variable: MotionVariable, value: number): number {
  const min = variable.min ?? Number.NEGATIVE_INFINITY
  const max = variable.max ?? Number.POSITIVE_INFINITY
  return Math.min(max, Math.max(min, value))
}
