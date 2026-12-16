/**
 * 无类型边界（JSON 报文、宿主服务、CDP/扩展返回值）的收窄工具：
 * 缺省、nullish、结构不符时一律返回空值而不是抛错，保持旧无类型代码的宽容行为，
 * 同时让 TypeScript 看见 `unknown`。
 */

/** 一个带任意成员的 JSON 对象。 */
export interface JsonObject {
  [key: string]: unknown
}

/**
 * 收窄为非数组对象。
 * @param value - 待检查的值。
 * @returns 命中的对象；数组、标量与 nullish 一律得到空对象。
 */
export function record (value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

/**
 * 收窄为成员类型未知的数组。
 * @param value - 待检查的值。
 * @returns 命中的数组；其余值一律得到空数组。
 */
export function list (value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 收窄为对象数组，丢弃非对象成员。
 * @param value - 待检查的值。
 * @returns 存活的对象，保持源顺序。
 */
export function records (value: unknown): JsonObject[] {
  return list(value).filter((item): item is JsonObject => typeof item === 'object' && item !== null && !Array.isArray(item))
}

/**
 * 把标量渲染成面板或提示词期望的文本。
 * @param value - 待读取的值。
 * @param fallback - nullish、对象与数组的返回值。
 * @returns 字符串原样返回，有限数字与布尔转成文本，其余得到 `fallback`。
 */
export function text (value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return fallback
}

/**
 * 读取数字，接受 JSON 报文与表单常带的数字字符串。
 * @param value - 待读取的值。
 * @param fallback - 值不是有限数字时的结果。
 * @returns 数字，或 `fallback`。
 */
export function num (value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

/**
 * 读取布尔，接受表单常带的 `'1'` / `'true'` 字符串。
 * @param value - 待读取的值。
 * @returns 该值是否声明了一个真值开关。
 */
export function flag (value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}

/**
 * 把标量读成文本：假值得到空串，对象与数组得不到文本。
 * @param value - 待读取的值。
 * @returns 字符串原样返回，数字与布尔转成文本，其余得到空串。
 */
export function strOf (value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/**
 * 经函数调用读取信号取消状态：长流程里逐段自查取消，
 * 直接写 `signal.aborted` 会被编译器按上一次的分支收窄成 false。
 * @param signal - 待检查的取消信号。
 * @returns 该信号当前是否已取消。
 */
export function isAborted (signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * JSON 序列化文本：lib 把 `JSON.stringify` 标成恒为字符串，
 * 但 undefined 与函数在运行时确实返回 undefined，这里如实暴露。
 * @param value - 待序列化的值。
 * @returns 序列化文本，或 undefined。
 */
export function jsonText (value: unknown): string | undefined {
  return JSON.stringify(value)
}

/**
 * 读取一个跨轮次会变的本地布尔：直接写进条件会被编译器按上一轮的
 * 分支收窄成常量，这里经函数调用取当前值。
 * @param value - 当前标志值。
 * @returns 原值。
 */
export function liveFlag (value: boolean): boolean {
  return value
}
