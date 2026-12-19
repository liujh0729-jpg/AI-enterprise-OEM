/**
 * 参数校验器：agent 传进来的值都是不可信的，统一在这里收窄并给出可操作的错误。
 *
 * 每个校验失败都抛 {@link HarnessError}（type `invalid-input`），错误里写明字段、
 * 期望与实际值，agent 据此改参数重试，而不是猜。
 *
 * @module harness/validate
 */
import { HarnessError } from './output.js'

/** 校验失败。 */
function invalid (field: string, message: string): never {
  throw new HarnessError('invalid-input', `${field}: ${message}`)
}

/**
 * 有限数值，可选范围。
 * @param value - 原始值（数字或数字字符串）。
 * @param field - 字段名（错误信息用）。
 * @param bounds - 闭区间上下限。
 */
export function finiteNumber (value: unknown, field: string, bounds: { min?: number; max?: number } = {}): number {
  if (value === undefined || value === null || value === '') invalid(field, '必填（required）')
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  if (!Number.isFinite(parsed)) invalid(field, `必须是有限数值，收到 ${JSON.stringify(value)}`)
  if (bounds.min !== undefined && parsed < bounds.min) invalid(field, `不得小于 ${String(bounds.min)}，收到 ${String(parsed)}`)
  if (bounds.max !== undefined && parsed > bounds.max) invalid(field, `不得大于 ${String(bounds.max)}，收到 ${String(parsed)}`)
  return parsed
}

/**
 * 非空字符串。
 * @param value - 原始值。
 * @param field - 字段名。
 * @param options - 最大长度与允许的正则。
 */
export function nonEmptyString (value: unknown, field: string, options: { maxLength?: number; pattern?: RegExp; patternHint?: string } = {}): string {
  if (typeof value !== 'string' || value.trim() === '') invalid(field, '必须是非空字符串（non-empty string）')
  const text = value.trim()
  const max = options.maxLength ?? 4_000
  if (text.length > max) invalid(field, `长度 ${String(text.length)} 超过上限 ${String(max)}`)
  if (options.pattern !== undefined && !options.pattern.test(text)) {
    invalid(field, `${options.patternHint ?? `必须匹配 ${String(options.pattern)}`}，收到 ${JSON.stringify(text.slice(0, 80))}`)
  }
  return text
}

/**
 * 枚举之一。
 * @param value - 原始值。
 * @param allowed - 允许的取值。
 * @param field - 字段名。
 */
export function oneOf<T extends string> (value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    invalid(field, `只能是 ${allowed.join(' / ')} 之一，收到 ${JSON.stringify(value)}`)
  }
  return value as T
}

/**
 * 路径必须落在给定根目录内：拒绝 `..` 与绝对路径逃逸。
 * @param value - 用户给的相对路径。
 * @param root - 允许的根目录（绝对路径）。
 * @param field - 字段名。
 * @returns 归一化后的绝对路径。
 */
export function insideRoot (value: unknown, root: string, field: string): string {
  const relative = nonEmptyString(value, field, { maxLength: 1_024 })
  if (/^([A-Za-z]:|[\\/])/.test(relative)) invalid(field, '必须是相对路径（relative path）')
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const segments: string[] = []
  for (const segment of relative.replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) invalid(field, '路径越出允许的根目录（escapes the root）')
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return `${normalizedRoot}/${segments.join('/')}`
}

/**
 * JSON 对象（工具参数里的嵌套配置）。
 * @param value - 原始值。
 * @param field - 字段名。
 */
export function jsonObject (value: unknown, field: string): Record<string, unknown> {
  if (typeof value === 'string') {
    if (value.trim() === '') return {}
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) invalid(field, 'JSON 必须是对象（object）')
      return parsed as Record<string, unknown>
    } catch (error) {
      if (error instanceof HarnessError) throw error
      invalid(field, '不是合法 JSON')
    }
  }
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) invalid(field, '必须是对象（object）')
  return value as Record<string, unknown>
}
