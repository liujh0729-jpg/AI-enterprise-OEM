/**
 * 无类型 JSON 边界上的取值助手：P2P 服务面只依赖本模块，不反向依赖知识中心。
 * 语义与知识中心同名实现逐字一致，只保留 P2P 实际用到的两个函数。
 */

/**
 * 把任意值读成纯文本。
 * @param value - 待读取的值。
 * @returns 字符串原样返回，有限数字与布尔转成文本，其余（含对象、数组、假值）为空串。
 */
export function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/**
 * 读取标量文本：字符串原样，有限数字/布尔转文本，其它得到 fallback。
 * @param value - 待读取的值。
 * @param fallback - 无法读成标量文本时的返回值。
 * @returns 标量文本或 fallback。
 */
export function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return fallback
}
