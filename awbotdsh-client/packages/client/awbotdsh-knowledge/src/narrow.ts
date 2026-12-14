/**
 * 收窄辅助：把外部 JSON、HTTP 响应与宿主服务返回的不可信值收敛为
 * `Record<string, unknown>` / `string` / `number` 等可静态检查的类型。
 * 语义与各模块此前 `String(x || '')`、`x && typeof x === 'object'` 的读取保持一致。
 */

/** 任意键的 JSON 对象记录。 */
export type JsonRecord = Record<string, unknown>

/**
 * 收窄为非数组对象；数组、null、原始值一律得到空对象。
 * @param value - 待收窄的值。
 * @returns 对象本身（按记录读取），否则 `{}`。
 */
export function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : {}
}

/**
 * 收窄为数组；非数组得到空数组。
 * @param value - 待收窄的值。
 * @returns 原数组或 `[]`。
 */
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 收窄为非数组对象数组；数组里的非对象元素被丢弃。
 * @param value - 待收窄的值。
 * @returns 逐元素收窄后的新数组。
 */
export function records(value: unknown): JsonRecord[] {
  return list(value).filter((item): item is JsonRecord => typeof item === 'object' && item !== null && !Array.isArray(item))
}

/**
 * 读取标量文本：字符串原样；有限数字与布尔按 String 转写；其它得到 fallback。
 * @param value - 待读取的值。
 * @param fallback - 非标量时的回退文本，默认空串。
 * @returns 文本形式。
 */
export function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return fallback
}

/**
 * 读取有限数字；非数字或 NaN/Infinity 得到 fallback。
 * @param value - 待读取的值。
 * @param fallback - 回退值，默认 0。
 * @returns 数字形式。
 */
export function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * 读取布尔开关；仅 `true` 为真。
 * @param value - 待读取的值。
 * @returns 是否为布尔真值 true。
 */
export function flag(value: unknown): boolean {
  return value === true
}

/**
 * 读取标量文本，语义等价旧的 `String(x || '')`：假值得空串；
 * 字符串原样；数字/布尔按 String 转写；对象得到空串。
 * @param value - 待读取的值。
 * @returns 文本形式。
 */
export function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/**
 * 读取被捕获值的文本：Error 与带 message 字段的对象取 message，其余标量按文本读取，
 * 语义对齐旧的 `String(e.message || e)`。
 * @param value - catch 拿到的未知值。
 * @returns 错误文本；无法读取时为空串。
 */
export function reason(value: unknown): string {
  if (value instanceof Error) return value.message || String(value)
  const field = strOf(record(value).message)
  if (field) return field
  if (typeof value === 'object' && value !== null) return Object.prototype.toString.call(value)
  return strOf(value)
}

/** 读取错误对象上的 code；缺省得到空字符串。 */
export function codeOf (value: unknown): string {
  return text(record(value).code)
}

/** 读取 Error.message；非 Error 或无 message 时按标量文本处理，其它得到空字符串。 */
export function messageOf (value: unknown): string {
  const message = record(value).message
  return typeof message === 'string' ? message : ''
}

/** 读取正则/切分结果的组：越界或非字符串得到空串，屏蔽两套 tsconfig 的索引严格度差异。 */
export function group (values: ArrayLike<string> | null | undefined, index: number): string {
  return values === null || values === undefined ? '' : text(values[index])
}

